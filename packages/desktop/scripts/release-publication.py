#!/usr/bin/env python3
"""Stage and publish one verified, complete Venaryo desktop release."""
import argparse
import importlib.util
import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
SCRIPT = importlib.util.spec_from_file_location("verify_feed", HERE / "verify-release-feed.py")
verify_feed = importlib.util.module_from_spec(SCRIPT)
SCRIPT.loader.exec_module(verify_feed)
CHANNELS = ("win-x64", "win-arm64", "osx-x64", "osx-arm64", "linux-x64", "linux-arm64")


def filename(name):
    if not isinstance(name, str) or not re.fullmatch(r"[a-zA-Z0-9_.-]+", name) or name in {".", ".."}:
        raise ValueError("Unexpected release asset name")
    return name


def file_set(directory, channel, version):
    """Only assets used by this channel's verified feed and installer links."""
    directory = Path(directory)
    verify_feed.verify(directory, channel, version)
    stem = f"venaryo-desktop-{channel}"
    release = f"releases.{channel}.json"
    assets = f"assets.{channel}.json"
    names = {release, assets, f"RELEASES-{channel}"}
    data = json.loads((directory / release).read_text(encoding="utf-8-sig"))
    names.update(row["FileName"] for row in data["Assets"])
    data = json.loads((directory / assets).read_text(encoding="utf-8-sig"))
    names.update(row["RelativeFileName"] for row in data)
    if channel.startswith("win-"):
        names.update(stem + ext for ext in ("-Setup.exe", "-Portable.zip", ".exe", ".zip"))
    elif channel.startswith("osx-"):
        names.update(stem + ext for ext in ("-Setup.pkg", "-Portable.zip", ".pkg", ".zip"))
    else:
        names.add(stem + ".AppImage")
    for name in names:
        filename(name)
        file = directory / name
        if not file.is_file() or file.is_symlink() or not file.stat().st_size:
            raise ValueError(f"Missing regular release asset: {name}")
    return {directory / name for name in names}


def stage(directory, out, channel, version):
    files = file_set(directory, channel, version)
    out = Path(out)
    out.mkdir(parents=True, exist_ok=False)
    for file in files:
        shutil.copyfile(file, out / file.name)


def collect(directory, version, suffix):
    directory = Path(directory)
    expected_dirs = {"desktop-stage-" + channel + suffix for channel in CHANNELS}
    expected_dirs.update("desktop-stage-deb-" + channel + suffix for channel in CHANNELS if channel.startswith("linux-"))
    if {path.name for path in directory.iterdir()} != expected_dirs:
        raise ValueError("Expected exactly six channels and two staged Debian packages")
    files = {}
    for target in CHANNELS:
        channel = target + suffix
        path = directory / ("desktop-stage-" + channel)
        expected = file_set(path, channel, version)
        if set(path.iterdir()) != expected:
            raise ValueError(f"Unexpected staged files for {channel}")
        for file in expected:
            if file.name in files:
                raise ValueError(f"Duplicate artifact filename: {file.name}")
            files[file.name] = file
        if target.startswith("linux-"):
            name = f"venaryo-desktop-{channel}.deb"
            path = directory / ("desktop-stage-deb-" + channel)
            file = path / name
            if set(path.iterdir()) != {file} or not file.is_file() or file.is_symlink() or not file.stat().st_size:
                raise ValueError(f"Missing or invalid staged Debian package: {name}")
            files[name] = file
    return files


def version_tuple(value):
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", value):
        raise ValueError("Invalid desktop release version")
    return tuple(map(int, value.split(".")))


def validate_identity(version, channel, archive):
    version_tuple(version)
    if channel not in {"stable", "nightly"}:
        raise ValueError("Unknown desktop release channel")
    suffix = "-nightly" if channel == "nightly" else ""
    if archive != f"desktop-v{version}{suffix}":
        raise ValueError("Unexpected desktop archive tag")
    return suffix, f"venaryo-desktop{suffix}", f"Venaryo Desktop v{version}" + (" nightly" if suffix else "")


def feed_guard(release, version, suffix, assets=None):
    if release is None:
        return
    match = re.fullmatch(r"Venaryo Desktop v([0-9]+\.[0-9]+\.[0-9]+)" + (" nightly" if suffix else ""), release["name"])
    if not match or version_tuple(match.group(1)) > version_tuple(version):
        raise ValueError("Existing desktop feed has unexpected identity or newer version")
    # A partial promotion can leave the visible title behind its uploaded
    # immutable packages. Reject an older queued run in that state too.
    for name in assets or {}:
        package = re.fullmatch(r"venaryo-desktop-([0-9]+\.[0-9]+\.[0-9]+)-"
                               r"(?:win|osx|linux)-(?:x64|arm64)" + re.escape(suffix)
                               + r"-(?:full|delta)\.nupkg", name)
        if package and version_tuple(package.group(1)) > version_tuple(version):
            raise ValueError("A newer desktop version is already staged")


def gh(*args):
    return subprocess.run(["gh", *args], check=True, capture_output=True, text=True, timeout=900).stdout


class Github:
    def __init__(self, repo, sha, prerelease):
        if repo != "isyuricunha/Venaryo" or not re.fullmatch(r"[a-f0-9]{40}", sha):
            raise ValueError("Invalid publication repository or revision")
        self.repo = repo
        self.sha = sha
        self.prerelease = f"--prerelease={str(prerelease).lower()}"

    def release(self, tag):
        # Never confuse an unavailable API or denied access with an absent release.
        pages = json.loads(gh("api", "--paginate", "--slurp", f"repos/{self.repo}/releases?per_page=100"))
        matches = [release for page in pages for release in page if release["tag_name"] == tag]
        if len(matches) > 1:
            raise ValueError(f"Duplicate release: {tag}")
        return matches[0] if matches else None

    def assets(self, release):
        if release is None:
            return {}
        pages = json.loads(gh("api", "--paginate", "--slurp", f"repos/{self.repo}/releases/{release['id']}/assets?per_page=100"))
        assets = [asset for page in pages for asset in page]
        if len({a["name"] for a in assets}) != len(assets):
            raise ValueError("Duplicate GitHub assets")
        return {a["name"]: a.get("digest") for a in assets}

    def guard_tag(self, tag):
        refs = json.loads(gh("api", f"repos/{self.repo}/git/matching-refs/tags/{tag}"))
        exact = [ref for ref in refs if ref["ref"] == "refs/tags/" + tag]
        if exact and json.loads(gh("api", f"repos/{self.repo}/commits/{tag}"))["sha"] != self.sha:
            raise ValueError("Versioned archive tag belongs to a different commit")

    def same_sha(self, release, tag):
        # A draft may not have created its tag yet. The tag is checked after
        # publishing as well; the caller independently guards existing Git refs.
        if release["draft"]:
            return release["target_commitish"] == self.sha
        return json.loads(gh("api", f"repos/{self.repo}/commits/{tag}"))["sha"] == self.sha

    def download(self, tag, directory):
        gh("release", "download", tag, "--pattern", "*", "--dir", str(directory))

    def create(self, tag, title, notes):
        gh("release", "create", tag, "--target", self.sha, "--latest=false", "--draft", self.prerelease,
           "--title", title, "--notes-file", str(notes))

    def upload(self, tag, file, replace=False):
        args = ["release", "upload", tag, str(file)]
        if replace:
            args.append("--clobber")
        gh(*args)

    def finish(self, tag, title, notes):
        gh("release", "edit", tag, "--title", title, "--notes-file", str(notes),
           "--draft=false", self.prerelease, "--latest=false")


def ensure_archive(client, archive, files, hashes, title, notes):
    client.guard_tag(archive)
    release = client.release(archive)
    if release is not None and not client.same_sha(release, archive):
        raise ValueError("Versioned archive belongs to a different commit")
    remote = client.assets(release)
    if any(name in remote and remote[name] != hashes[name] for name in files):
        raise ValueError("Incomplete archive draft differs: retry with its original staged artifacts; do not overwrite its bytes")
    if release is not None and not release["draft"] and not files.keys() <= remote.keys():
        raise ValueError("Published desktop archive is incomplete; refusing to alter it")
    if release is None:
        client.create(archive, title, notes)
    for name, file in sorted(files.items()):
        if name not in remote:
            client.upload(archive, file)
    draft = client.release(archive)
    remote = client.assets(draft)
    if any(remote.get(name) != hashes[name] for name in files):
        raise ValueError("GitHub archive asset verification failed")
    if draft["draft"]:
        client.guard_tag(archive)
        client.finish(archive, title, notes)
    release = client.release(archive)
    if release is None or release["draft"] or not client.same_sha(release, archive):
        raise ValueError("GitHub archive publication was not confirmed")


def notes_for(template, repo, tag, suffix, out):
    text = Path(template).read_text()
    out.write_text(text.replace("@BASE@", f"https://github.com/{repo}/releases/download/{tag}").replace("@SUFFIX@", suffix))
    return out


def preflight(client, version, channel, archive):
    suffix, feed, _ = validate_identity(version, channel, archive)
    rolling = client.release(feed)
    feed_guard(rolling, version, suffix, client.assets(rolling))
    client.guard_tag(archive)
    existing = client.release(archive)
    if existing is not None and not client.same_sha(existing, archive):
        raise ValueError("Versioned archive belongs to a different commit")
    return existing is not None and not existing["draft"]


def recover_archive(client, archive, release, directory, version, suffix):
    """Use the original published bytes, even after Actions artifacts expire."""
    remote = client.assets(release)
    if not remote:
        raise ValueError("Published desktop archive is empty")
    for name, digest in remote.items():
        filename(name)
        if not digest or not re.fullmatch(r"sha256:[a-f0-9]{64}", digest):
            raise ValueError("Missing authoritative GitHub archive digest")
    downloaded = directory / "downloaded"
    downloaded.mkdir()
    client.download(archive, downloaded)
    files = {file.name: file for file in downloaded.iterdir()}
    if files.keys() != remote.keys():
        raise ValueError("Published desktop archive download is incomplete")
    for name, file in files.items():
        if not file.is_file() or file.is_symlink() or "sha256:" + verify_feed.digest(file) != remote[name]:
            raise ValueError(f"Published archive digest mismatch: {name}")
    staged = directory / "staged"
    staged.mkdir()
    for channel in CHANNELS:
        name = channel + suffix
        channel_dir = staged / ("desktop-stage-" + name)
        channel_dir.mkdir()
        for file in file_set(downloaded, name, version):
            (channel_dir / file.name).hardlink_to(file)
        if channel.startswith("linux-"):
            deb = staged / ("desktop-stage-deb-" + name)
            deb.mkdir()
            asset = f"venaryo-desktop-{name}.deb"
            (deb / asset).hardlink_to(downloaded / asset)
    recovered = collect(staged, version, suffix)
    if remote.keys() - recovered.keys() - {"venaryo-desktop-bin.tar.gz"}:
        raise ValueError("Unexpected assets in published archive")
    current = client.release(archive)
    if current is None or current["draft"] or not client.same_sha(current, archive) or client.assets(current) != remote:
        raise ValueError("Published archive changed during recovery")
    return recovered


def publish(client, directory, version, channel, archive, template, work):
    suffix, feed, title = validate_identity(version, channel, archive)
    reusable = preflight(client, version, channel, archive)
    if reusable:
        # The complete, immutable version is authoritative, not a rebuild or a
        # previously successful workflow's now-expired Actions artifacts.
        release = client.release(archive)
        if release is None or release["draft"] or not client.same_sha(release, archive):
            raise ValueError("Published archive changed after preflight")
        with tempfile.TemporaryDirectory(prefix="desktop-archive-", dir=work) as tmp:
            files = recover_archive(client, archive, release, Path(tmp), version, suffix)
            publish_files(client, files, version, suffix, feed, title, archive, template, work, True)
    else:
        files = collect(directory, version, suffix)
        publish_files(client, files, version, suffix, feed, title, archive, template, work, False)


def publish_files(client, files, version, suffix, feed, title, archive, template, work, recovered):
    hashes = {name: "sha256:" + verify_feed.digest(file) for name, file in files.items()}
    rolling = client.release(feed)
    remote = client.assets(rolling)
    feed_guard(rolling, version, suffix, remote)
    # Packages of previous versions may still be referenced by old clients.
    # If an immutable package differs, do not change either public release.
    if any(name.endswith(".nupkg") and name in remote and remote[name] != hashes[name] for name in files):
        raise ValueError("Existing rolling feed package bytes differ")
    archive_notes = notes_for(template, client.repo, archive, suffix, Path(work) / "archive-notes.md")
    rolling_notes = notes_for(template, client.repo, feed, suffix, Path(work) / "rolling-notes.md")
    if not recovered:
        ensure_archive(client, archive, files, hashes, title, archive_notes)

    # No update pointer or visible title is changed before the complete archive
    # has been validated. The calling workflow serializes all desktop promotions.
    if rolling is None:
        client.create(feed, title, rolling_notes)
    descriptors = lambda name: name.startswith(("assets.", "releases.", "RELEASES-"))
    for group in (False, True):
        for name, file in sorted(files.items()):
            if descriptors(name) == group and remote.get(name) != hashes[name]:
                client.upload(feed, file, name in remote)
        current = client.assets(client.release(feed))
        if any(current.get(name) != hashes[name] for name in files if descriptors(name) == group):
            raise ValueError("Rolling desktop asset verification failed")
    client.finish(feed, title, rolling_notes)
    published = client.release(feed)
    if published is None or published["draft"] or published["name"] != title:
        raise ValueError("Rolling desktop feed publication was not confirmed")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    stage_args = sub.add_parser("stage")
    for name in ("directory", "out", "channel", "version"):
        stage_args.add_argument(name)
    for cmd in ("preflight", "publish"):
        args = sub.add_parser(cmd)
        args.add_argument("version")
        args.add_argument("channel")
        args.add_argument("archive")
        if cmd == "publish":
            for name in ("directory", "template", "work"):
                args.add_argument(name)
    args = parser.parse_args()
    if args.command == "stage":
        stage(args.directory, args.out, args.channel, args.version)
        return
    suffix, feed, _ = validate_identity(args.version, args.channel, args.archive)
    client = Github(os.environ["GITHUB_REPOSITORY"], os.environ["GITHUB_SHA"], bool(suffix))
    if args.command == "preflight":
        reusable = preflight(client, args.version, args.channel, args.archive)
        print('reuse=' + str(reusable).lower())
    else:
        publish(client, args.directory, args.version, args.channel, args.archive, args.template, args.work)


if __name__ == "__main__":
    main()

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
import time
from urllib.parse import quote
from datetime import datetime, timedelta, timezone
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
    if len({row["Version"] for row in data["Assets"]}) > 2:
        raise ValueError("Desktop package history must contain only the candidate and its latest predecessor")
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


ORDERED = r"venaryo-v[0-9]+\.[0-9]+\.[0-9]+\.[0-9]{14}-"


def archive_pattern(suffix):
    prefix = "" if suffix else rf"(?:{ORDERED})?"
    return re.compile(prefix + r"desktop-v([0-9]+\.[0-9]+\.[0-9]+)" + re.escape(suffix))


def validate_identity(version, channel, archive):
    version_tuple(version)
    if channel not in {"stable", "nightly"}:
        raise ValueError("Unknown desktop release channel")
    suffix = "-nightly" if channel == "nightly" else ""
    match = archive_pattern(suffix).fullmatch(archive)
    if not match or match[1] != version:
        raise ValueError("Unexpected desktop archive tag")
    return suffix, f"venaryo-desktop{suffix}", f"Venaryo Desktop v{version}" + (" nightly" if suffix else "")


def rolling_title(version, suffix):
    version_tuple(version)
    if suffix not in {"", "-nightly"}:
        raise ValueError("Unknown desktop release channel")
    label = "Nightly Channel" if suffix else "Updates"
    return f"Venaryo Desktop - {label} (v{version})"


def rolling_version(title, suffix):
    """Accept the previous display title and the current channel-specific title."""
    if suffix not in {"", "-nightly"}:
        raise ValueError("Unknown desktop release channel")
    if not isinstance(title, str):
        return None
    label = "Nightly Channel" if suffix else "Updates"
    version = r"([0-9]+\.[0-9]+\.[0-9]+)"
    patterns = (
        rf"Venaryo Desktop v{version}" + (" nightly" if suffix else ""),
        rf"Venaryo Desktop - {label} \(v{version}\)",
    )
    for pattern in patterns:
        match = re.fullmatch(pattern, title)
        if match:
            return match.group(1)
    return None


def feed_guard(release, version, suffix, assets=None):
    if release is None:
        return
    current = rolling_version(release["name"], suffix)
    if current is None or version_tuple(current) > version_tuple(version):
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
        self.prerelease = str(prerelease).lower()
        self._release_ids = {}

    def list_releases(self):
        pages = json.loads(gh("api", "--paginate", "--slurp", f"repos/{self.repo}/releases?per_page=100"))
        return [release for page in pages for release in page]

    def remember(self, tag, release):
        if not isinstance(release, dict):
            raise ValueError('Invalid GitHub desktop release response')
        release_id = release.get('id')
        if type(release_id) is not int or release_id <= 0 or release.get('tag_name') != tag:
            raise ValueError('GitHub returned an unexpected desktop release identity')
        if tag in self._release_ids and self._release_ids[tag] != release_id:
            raise ValueError('Desktop release ID changed')
        self._release_ids[tag] = release_id
        return release

    def release(self, tag):
        if tag in self._release_ids:
            release_id = self._release_ids[tag]
            for delay in (0, 1, 2, 4, 8, 16):
                if delay:
                    time.sleep(delay)
                try:
                    row = json.loads(gh('api', f'repos/{self.repo}/releases/{release_id}'))
                except subprocess.CalledProcessError as error:
                    if not re.search(r'\(HTTP 404\)', error.stderr or ''):
                        raise
                    continue
                return self.remember(tag, row)
            raise ValueError('Created desktop release ID is not visible yet')
        # A new process can recover an interrupted draft by its exact tag.
        matches = [release for release in self.list_releases() if release['tag_name'] == tag]
        if len(matches) > 1:
            raise ValueError(f'Duplicate release: {tag}')
        return self.remember(tag, matches[0]) if matches else None

    def require_release(self, tag):
        row = self.release(tag)
        if row is None:
            raise ValueError(f'Desktop release is missing: {tag}')
        return row

    def asset_records(self, release):
        if release is None:
            return {}
        pages = json.loads(gh("api", "--paginate", "--slurp", f"repos/{self.repo}/releases/{release['id']}/assets?per_page=100"))
        assets = [asset for page in pages for asset in page]
        if len({a["name"] for a in assets}) != len(assets):
            raise ValueError("Duplicate GitHub assets")
        return {a["name"]: a for a in assets}

    def assets(self, release):
        return {name: asset.get("digest") for name, asset in self.asset_records(release).items()}

    def prune(self, feed, expected, names):
        if not names:
            return
        if asset_signature(self.asset_records(self.release(feed))) != asset_signature(expected):
            raise ValueError("Rolling desktop assets changed before safe cleanup")
        for name in names:
            asset_id = expected[name]["id"]
            if type(asset_id) is not int or asset_id <= 0:
                raise ValueError("Invalid rolling asset ID")
            gh("api", "--method", "DELETE", f"repos/{self.repo}/releases/assets/{asset_id}")

    def tag_commit(self, tag):
        refs = json.loads(gh("api", f"repos/{self.repo}/git/matching-refs/tags/{tag}"))
        if not isinstance(refs, list):
            raise ValueError("Ambiguous desktop tag response")
        exact = [ref for ref in refs if ref["ref"] == "refs/tags/" + tag]
        if not exact:
            return None
        if len(exact) != 1:
            raise ValueError("Ambiguous desktop tag reference")
        obj = exact[0]["object"]
        for _ in range(8):
            sha = obj["sha"]
            if not re.fullmatch(r"[a-f0-9]{40}", sha):
                raise ValueError("Invalid desktop tag object")
            if obj["type"] == "commit":
                return sha
            if obj["type"] != "tag":
                break
            tagged = json.loads(gh("api", f"repos/{self.repo}/git/tags/{sha}"))
            if tagged.get("sha") != sha:
                raise ValueError("Unexpected desktop annotated tag object")
            obj = tagged["object"]
        raise ValueError("Desktop archive tag does not resolve to a commit")

    def guard_tag(self, tag):
        target = self.tag_commit(tag)
        if target is not None and target != self.sha:
            raise ValueError("Versioned archive tag belongs to a different commit")

    def reserve_tag(self, tag):
        if self.tag_commit(tag) is None:
            gh("api", "--method", "POST", f"repos/{self.repo}/git/refs",
               "-f", "ref=refs/tags/" + tag, "-f", "sha=" + self.sha)
        if self.tag_commit(tag) != self.sha:
            raise ValueError("Versioned archive tag belongs to a different commit")

    def same_sha(self, release, tag):
        if release["draft"]:
            return release["target_commitish"] == self.sha
        return self.tag_commit(tag) == self.sha

    def download(self, tag, directory):
        gh("release", "download", tag, "--pattern", "*", "--dir", str(directory))

    def create(self, tag, title, notes):
        if tag not in ('venaryo-desktop', 'venaryo-desktop-nightly') and self.tag_commit(tag) != self.sha:
            raise ValueError('Versioned archive tag is not reserved for this commit')
        # The creation result supplies the exact draft ID even when GitHub's
        # paginated release listing has not caught up with the write.
        row = json.loads(gh('api', '--method', 'POST', f'repos/{self.repo}/releases',
                            '-f', 'tag_name=' + tag, '-f', 'target_commitish=' + self.sha,
                            '-f', 'name=' + title, '-f', 'body=' + Path(notes).read_text(),
                            '-F', 'draft=true', '-F', 'prerelease=' + self.prerelease,
                            '-f', 'make_latest=false'))
        self.remember(tag, row)
        if (row.get('draft') is not True or row.get('target_commitish') != self.sha
                or row.get('prerelease') is not (self.prerelease == 'true')):
            raise ValueError('Created desktop release is not the intended private draft')
        visible = self.require_release(tag)
        if visible.get('draft') is not True or visible.get('target_commitish') != self.sha:
            raise ValueError('Created desktop draft changed')

    def upload(self, tag, file, replace=False):
        release = self.require_release(tag)
        if tag not in ('venaryo-desktop', 'venaryo-desktop-nightly') and (release.get('draft') is not True or not self.same_sha(release, tag)):
            raise ValueError('Refusing to change a nonmatching or published desktop archive')
        name = filename(file.name)
        expected = 'sha256:' + verify_feed.digest(file)
        before = self.asset_records(release).get(name)
        if replace != (before is not None):
            raise ValueError('Desktop asset existence changed before upload')
        if before is not None:
            old_id = before.get('id')
            if type(old_id) is not int or old_id <= 0:
                raise ValueError('Invalid desktop asset ID')
            gh('api', '--method', 'DELETE', f'repos/{self.repo}/releases/assets/{old_id}')
            for delay in (0, 1, 2, 4, 8, 16):
                if delay:
                    time.sleep(delay)
                old = self.asset_records(release).get(name)
                if old is None:
                    break
                if old.get('id') != old_id:
                    raise ValueError('Desktop asset was replaced by another writer')
            else:
                raise ValueError('Deleted desktop asset remains visible')
        url = f'https://uploads.github.com/repos/{self.repo}/releases/{release["id"]}/assets?name={quote(name, safe="")}'
        uploaded = json.loads(gh('api', '--method', 'POST', url, '-H', 'Content-Type: application/octet-stream', '-H', f'Content-Length: {file.stat().st_size}', '--input', str(file)))
        uploaded_id = uploaded.get('id')
        if (type(uploaded_id) is not int or uploaded_id <= 0 or uploaded.get('name') != name
                or uploaded.get('size') != file.stat().st_size or uploaded.get('state') != 'uploaded'
                or uploaded.get('digest') not in (None, expected)):
            raise ValueError('Unexpected desktop asset returned from upload')
        for delay in (0, 1, 2, 4, 8, 16):
            if delay:
                time.sleep(delay)
            visible = self.asset_records(release).get(name)
            if visible is None:
                continue
            if visible.get('id') != uploaded_id or visible.get('digest') not in (None, expected):
                raise ValueError('Desktop uploaded asset identity or digest changed')
            if visible.get('digest') == expected and visible.get('size') == file.stat().st_size and visible.get('state') == 'uploaded':
                return
        raise ValueError('Desktop uploaded asset digest is not visible yet')

    def finish(self, tag, title, notes):
        release = self.require_release(tag)
        if tag not in ('venaryo-desktop', 'venaryo-desktop-nightly') and (release.get('draft') is not True or not self.same_sha(release, tag)):
            raise ValueError('Refusing to edit a nonmatching or published desktop archive')
        updated = json.loads(gh('api', '--method', 'PATCH', f'repos/{self.repo}/releases/{release["id"]}',
                                '-f', 'name=' + title, '-f', 'body=' + Path(notes).read_text(),
                                '-F', 'draft=false', '-F', 'prerelease=' + self.prerelease,
                                '-f', 'make_latest=false'))
        self.remember(tag, updated)
        if (updated.get('draft') is not False or updated.get('name') != title
                or updated.get('prerelease') is not (self.prerelease == 'true')):
            raise ValueError('Desktop publication response did not match the requested release')
        for delay in (0, 1, 2, 4, 8, 16):
            if delay:
                time.sleep(delay)
            visible = self.require_release(tag)
            if (visible.get('draft') is False and visible.get('name') == title
                    and visible.get('prerelease') is (self.prerelease == 'true')):
                return
        raise ValueError('Desktop publication is not visible yet')


def ensure_archive(client, archive, files, hashes, title, notes):
    client.guard_tag(archive)
    release = client.release(archive)
    if release is not None and not client.same_sha(release, archive):
        raise ValueError("Versioned archive belongs to a different commit")
    remote = client.assets(release)
    if release is not None and not release["draft"]:
        if not files.keys() <= remote.keys() or any(remote[name] != hashes[name] for name in files):
            raise ValueError("Published desktop archive differs; refusing to alter it")
        return
    if not remote.keys() <= files.keys():
        raise ValueError("Unexpected private draft assets")
    if release is None:
        client.reserve_tag(archive)
        client.create(archive, title, notes)
    for name, file in sorted(files.items()):
        if remote.get(name) != hashes[name]:
            draft = client.release(archive)
            if draft is None or not draft["draft"] or not client.same_sha(draft, archive) or client.assets(draft) != remote:
                raise ValueError("Archive changed before private draft repair")
            client.guard_tag(archive)
            client.upload(archive, file, name in remote)
            remote[name] = hashes[name]
    draft = client.release(archive)
    if draft is None or not draft["draft"] or not client.same_sha(draft, archive) or client.assets(draft) != hashes:
        raise ValueError("GitHub archive asset verification failed")
    client.reserve_tag(archive)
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


MAX_ASSETS = 1000
GRACE = timedelta(days=30)
SHA256 = re.compile(r"sha256:[a-f0-9]{64}")


def instant(value):
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return parsed if parsed.tzinfo is not None else None
    except (AttributeError, ValueError, TypeError):
        return None


def descriptor(name):
    return name.startswith(("assets.", "releases.", "RELEASES-"))


def asset_signature(records):
    return {name: (row.get("id"), row.get("digest"), row.get("updated_at"))
            for name, row in records.items()}


def retention_plan(client, rolling, files, version, suffix, now=None, limit=MAX_ASSETS):
    now = now or datetime.now(timezone.utc)
    cutoff = now - GRACE
    records = client.asset_records(rolling) if rolling else {}
    wanted = set(files)
    if len(wanted) + (not suffix) > limit:
        raise ValueError("Desktop archive exceeds the GitHub release asset limit")
    obsolete = []
    if rolling and any(name.endswith(".nupkg") and name not in wanted for name in records):
        archives = {}
        tag_pattern = archive_pattern(suffix)
        for release in client.list_releases():
            match = tag_pattern.fullmatch(release["tag_name"])
            if match and release["draft"] is False:
                v = match.group(1)
                if v in archives:
                    raise ValueError("Duplicate desktop versioned archive")
                archives[v] = release
        cache = {}

        def archived(v):
            if v not in cache:
                cache[v] = client.assets(archives[v])
            return cache[v]

        protected = set(wanted)
        previous = sorted((v for v in archives if version_tuple(v) < version_tuple(version)), key=version_tuple)
        preserve = set(previous[-2:])
        current = rolling_version(rolling["name"], suffix)
        if current in archives:
            preserve.add(current)
        # Recent archived descriptor closures protect in-flight clients.
        for v, release in archives.items():
            published = instant(release.get("published_at"))
            if published is None or published >= cutoff:
                preserve.add(v)
        for v in preserve:
            protected.update(archived(v))
        known = all(
            SHA256.fullmatch(row.get("digest") or "") and
            any(archived(v).get(name) == row["digest"] for v in preserve)
            for name, row in records.items() if descriptor(name)
        )
        # Do not infer orphanhood without an attributable previous archive.
        if preserve and known and any(descriptor(n) for n in records):
            package = re.compile(r"venaryo-desktop-([0-9]+\.[0-9]+\.[0-9]+)-(?:win|osx|linux)-(?:x64|arm64)"
                                 + re.escape(suffix) + r"-(?:full|delta)\.nupkg")
            for name, row in records.items():
                match = package.fullmatch(name)
                updated = instant(row.get("updated_at"))
                digest = row.get("digest") or ""
                if (not match or name in protected or updated is None or updated >= cutoff
                        or not SHA256.fullmatch(digest) or version_tuple(match[1]) >= version_tuple(version)):
                    continue
                if match[1] in archives and archived(match[1]).get(name) == digest:
                    obsolete.append(name)
    if len((set(records) | wanted) - set(obsolete)) > limit:
        raise ValueError("Rolling desktop feed would exceed the GitHub asset limit; cannot prune safely")
    return records, sorted(obsolete)


def publish_files(client, files, version, suffix, feed, archive_title, archive, template, work, recovered):
    feed_title = rolling_title(version, suffix)
    hashes = {name: "sha256:" + verify_feed.digest(file) for name, file in files.items()}
    rolling = client.release(feed)
    remote = client.assets(rolling)
    feed_guard(rolling, version, suffix, remote)
    records, obsolete = retention_plan(client, rolling, files, version, suffix)
    # Packages of previous versions may still be referenced by old clients.
    # If an immutable package differs, do not change either public release.
    if any(name.endswith(".nupkg") and name in remote and remote[name] != hashes[name] for name in files):
        raise ValueError("Existing rolling feed package bytes differ")
    archive_notes = notes_for(template, client.repo, archive, suffix, Path(work) / "archive-notes.md")
    rolling_notes = notes_for(template, client.repo, feed, suffix, Path(work) / "rolling-notes.md")
    if not recovered:
        ensure_archive(client, archive, files, hashes, archive_title, archive_notes)
    if obsolete:
        client.prune(feed, records, obsolete)
        for name in obsolete:
            remote.pop(name, None)

    # No update pointer or visible title is changed before the complete archive
    # has been validated. The calling workflow serializes all desktop promotions.
    if rolling is None:
        client.create(feed, feed_title, rolling_notes)
    descriptors = lambda name: name.startswith(("assets.", "releases.", "RELEASES-"))
    for group in (False, True):
        for name, file in sorted(files.items()):
            if descriptors(name) == group and remote.get(name) != hashes[name]:
                client.upload(feed, file, name in remote)
        current = client.assets(client.release(feed))
        if any(current.get(name) != hashes[name] for name in files if descriptors(name) == group):
            raise ValueError("Rolling desktop asset verification failed")
    client.finish(feed, feed_title, rolling_notes)
    published = client.release(feed)
    if published is None or published["draft"] or published["name"] != feed_title:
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

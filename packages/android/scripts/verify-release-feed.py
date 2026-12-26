#!/usr/bin/env python3
"""Verify, resume and publish the Android release feed without replacing immutable APKs."""
import argparse
import hashlib
import json
import lzma
import os
import re
import shutil
import subprocess
import time
from pathlib import Path

ABIS = {"arm64-v8a", "armeabi-v7a", "x86_64"}
SEMVER = r"[0-9]+\.[0-9]+\.[0-9]+"
CODE_MAX = 2147483647
APK_MAX = 250 * 1024 * 1024


def version_key(value):
    if not isinstance(value, str) or not re.fullmatch(SEMVER, value):
        raise ValueError("Invalid Android release version")
    return tuple(map(int, value.split(".")))


def names(abi, version, code, suffix=""):
    alias = f"venaryo-android-{abi}{suffix}.apk"
    return alias, f"venaryo-android-{abi}{suffix}-v{version}-{code}.apk"


def archive_tags(version, suffix=""):
    return (f"venaryo-android-v{version}{suffix}", f"android-v{version}{suffix}")


def metadata(raw, version, suffix=""):
    data = json.loads(raw)
    version_key(version)
    if (suffix not in ("", "-nightly") or data["version"] != version
            or type(data["versionCode"]) is not int
            or not 0 < data["versionCode"] <= CODE_MAX
            or data.get("archiveTag") not in archive_tags(version, suffix)):
        raise ValueError("Invalid update version")
    if set(data["apks"]) != ABIS:
        raise ValueError("Update must include all supported ABIs")
    for abi, entry in data["apks"].items():
        _, immutable = names(abi, version, data["versionCode"], suffix)
        for item, expected in ((entry, immutable), (entry["packed"], immutable + ".xz")):
            if item["name"] != expected:
                raise ValueError("Unexpected APK name")
            if (type(item["size"]) is not int or not 0 < item["size"] <= APK_MAX
                    or not re.fullmatch(r"[a-f0-9]{64}", item["sha256"])):
                raise ValueError("Invalid APK metadata")
    return data


def digest(file, opener=open):
    with opener(file, "rb") as stream:
        return "sha256:" + hashlib.file_digest(stream, "sha256").hexdigest()


def verify(folder, version, suffix=""):
    folder = Path(folder)
    data = metadata((folder / "update.json").read_text(), version, suffix)
    for abi, entry in data["apks"].items():
        alias, immutable = names(abi, version, data["versionCode"], suffix)
        for item, extension, opener in ((entry, "", open), (entry["packed"], ".xz", lzma.open)):
            file = folder / (immutable + extension)
            link = folder / (alias + extension)
            if not file.is_file() or file.stat().st_size != item["size"]:
                raise ValueError(f"Missing or wrong-sized APK: {file.name}")
            if digest(file, opener) != "sha256:" + item["sha256"]:
                raise ValueError(f"APK checksum mismatch: {file.name}")
            if not link.is_file() or link.stat().st_size != item["size"] or digest(link) != digest(file):
                raise ValueError(f"APK alias mismatch: {link.name}")
    return data


def files(folder, data, suffix):
    immutable, aliases = [], []
    for abi in sorted(ABIS):
        alias, name = names(abi, data["version"], data["versionCode"], suffix)
        immutable.extend(folder / (name + ext) for ext in ("", ".xz"))
        aliases.extend(folder / (alias + ext) for ext in ("", ".xz"))
    return immutable, aliases, folder / "update.json"


def make_immutable(folder, version, suffix, archive=None):
    """Convert the build's friendly names into immutable names and update.json."""
    data = json.loads((folder / "update.json").read_text())
    if data["version"] != version or type(data["versionCode"]) is not int:
        raise ValueError("Invalid new build")
    data["archiveTag"] = archive or archive_tags(version, suffix)[0]
    for abi, entry in data["apks"].items():
        alias, name = names(abi, version, data["versionCode"], suffix)
        for item, ext in ((entry, ""), (entry["packed"], ".xz")):
            if item["name"] != alias + ext:
                raise ValueError("Unexpected generated name")
            shutil.copyfile(folder / (alias + ext), folder / (name + ext))
            item["name"] = name + ext
    (folder / "update.json").write_text(json.dumps(data, indent=2) + "\n")
    return verify(folder, version, suffix)


def gh(*args):
    return subprocess.check_output(["gh", *map(str, args)], text=True)


class Repository:
    def __init__(self, name, sha):
        if name != "isyuricunha/Venaryo" or not re.fullmatch(r"[a-f0-9]{40}", sha):
            raise ValueError("Invalid Android publication repository or revision")
        self.name, self.sha = name, sha
        self.base = f"repos/{name}"

    def pages(self, endpoint):
        return [item for page in json.loads(gh("api", "--paginate", "--slurp", endpoint))
                for item in page]

    def release(self, tag):
        found = [item for item in self.pages(self.base + "/releases?per_page=100")
                 if item["tag_name"] == tag]
        if not found:
            return None
        if len(found) != 1:
            raise ValueError("Release identity is ambiguous: " + tag)
        item = found[0]
        item["assets"] = {a["name"]: a for a in self.pages(
            self.base + f'/releases/{item["id"]}/assets?per_page=100')}
        return item

    def tag_commit(self, tag):
        # Read the exact live Git reference, never an ambiguous branch/tag
        # commits endpoint or the checkout's potentially stale tag cache.
        rows = json.loads(gh("api", self.base + "/git/matching-refs/tags/" + tag))
        if not isinstance(rows, list):
            raise ValueError("Ambiguous Android tag response")
        exact = [row for row in rows if row["ref"] == "refs/tags/" + tag]
        if not exact:
            return None
        if len(exact) != 1:
            raise ValueError("Ambiguous Android tag reference")
        obj = exact[0]["object"]
        for _ in range(8):
            sha = obj["sha"]
            if not re.fullmatch(r"[a-f0-9]{40}", sha):
                raise ValueError("Invalid Android tag object")
            if obj["type"] == "commit":
                return sha
            if obj["type"] != "tag":
                break
            tagged = json.loads(gh("api", self.base + "/git/tags/" + sha))
            if tagged.get("sha") != sha:
                raise ValueError("Unexpected Android annotated tag object")
            obj = tagged["object"]
        raise ValueError("Android archive tag does not resolve to a commit")

    def assert_tag(self, tag, exists=True):
        target = self.tag_commit(tag)
        if target is None and not exists:
            return
        if target != self.sha:
            raise ValueError("Archive tag targets a different commit")

    def reserve_tag(self, tag):
        target = self.tag_commit(tag)
        if target is None:
            # Atomic create: a concurrent conflicting creation fails rather than
            # publishing an archive on the wrong commit. No force update.
            gh("api", "--method", "POST", self.base + "/git/refs",
               "-f", "ref=refs/tags/" + tag, "-f", "sha=" + self.sha)
        self.assert_tag(tag)

    def download(self, tag, folder):
        gh("release", "download", tag, "--dir", folder)

    def manifest(self, tag):
        return gh("release", "download", tag, "--pattern", "update.json", "--output", "-")

    def create(self, tag, title, notes, paths, suffix):
        verify_tag = ["--verify-tag"] if re.fullmatch(r"(?:venaryo-)?android-v" + SEMVER + r"(?:-nightly)?", tag) else []
        gh("release", "create", tag, "--target", self.sha, "--latest=false", "--draft", *verify_tag,
           "--prerelease=" + str(bool(suffix)).lower(), "--title", title, "--notes-file", notes, *paths)

    def upload(self, tag, path, clobber=False):
        gh("release", "upload", tag, path, *(["--clobber"] if clobber else []))

    def edit(self, tag, title, notes, suffix):
        gh("release", "edit", tag, "--title", title, "--notes-file", notes, "--draft=false",
           "--prerelease=" + str(bool(suffix)).lower(), "--latest=false")


def matches(asset, path):
    return asset is not None and asset["size"] == path.stat().st_size and asset.get("digest") == digest(path)


def assert_remote(release, paths):
    for path in paths:
        if not matches(release["assets"].get(path.name), path):
            raise ValueError("Archive asset digest mismatch: " + path.name)


def feed_state(repo, feed, suffix):
    """The pointer or previous release title provides a monotonic watermark."""
    release = repo.release(feed)
    if release is None:
        return None, (), 0, None
    title = re.fullmatch(r"Venaryo Android v(" + SEMVER + r")" +
                         (" nightly" if suffix else ""), release["name"] or "")
    if not title:
        raise ValueError("Unexpected Android feed title")
    highest = version_key(title[1])
    if "update.json" in release["assets"]:
        raw = repo.manifest(feed)
    else:
        # --clobber may temporarily remove the pointer. Recover the prior code
        # from its published archive, never infer zero on a partially updated feed.
        archives = [tag for tag in archive_tags(title[1], suffix)
                    if (candidate := repo.release(tag)) and not candidate.get("draft")
                    and "update.json" in candidate["assets"]]
        if len(archives) != 1:
            raise ValueError("Missing Android feed pointer without a unique archive")
        raw = repo.manifest(archives[0])
    current = metadata(raw, json.loads(raw)["version"], suffix)
    highest = max(highest, version_key(current["version"]))
    highcode = current["versionCode"]
    return release, highest, highcode, current


def reject_stale(state, version, candidate=None):
    _, highest, highcode, current = state
    wanted = version_key(version)
    if wanted < highest:
        raise ValueError("A newer Android feed is already published or staged")
    if candidate is None:
        if highest == wanted:
            raise ValueError("Android version already published or staged; archive required")
    else:
        if candidate["versionCode"] < highcode:
            raise ValueError("A newer Android versionCode is already published or staged")
        if current and wanted > version_key(current["version"]) and candidate["versionCode"] <= current["versionCode"]:
            raise ValueError("New Android version requires a higher versionCode")
        if current and wanted == version_key(current["version"]) and candidate != current:
            raise ValueError("Existing Android version has different manifest metadata")


def assert_archive_identity(repo, release, archive):
    if release.get("draft"):
        if release.get("target_commitish") != repo.sha:
            raise ValueError("Archive draft targets a different commit")
        repo.assert_tag(archive, exists=False)
    else:
        repo.assert_tag(archive)


def prepare(repo, folder, archive, feed, version, suffix):
    state = feed_state(repo, feed, suffix)
    archived = repo.release(archive)
    draft_code = None
    if archived:
        assert_archive_identity(repo, archived, archive)
        if not archived.get("draft"):
            folder.mkdir(parents=True, exist_ok=True)
            repo.download(archive, folder)
            candidate = verify(folder, version, suffix)
            if candidate["archiveTag"] != archive:
                raise ValueError("Archived manifest references a different release")
            immutable, aliases, manifest = files(folder, candidate, suffix)
            assert_remote(archived, immutable + aliases + [manifest])
            reject_stale(state, version, candidate)
            return True, candidate["versionCode"]
        # An interrupted *draft* is not an immutable published release.
        # Preserve its versionCode if any immutable assets were staged.
        codes = set()
        for name in archived["assets"]:
            match = re.fullmatch(r"venaryo-android-(?:arm64-v8a|armeabi-v7a|x86_64)"
                                 + re.escape(suffix) + r"-v" + re.escape(version)
                                 + r"-([0-9]+)\.apk(?:\.xz)?", name)
            if match:
                codes.add(int(match[1]))
        if len(codes) > 1:
            raise ValueError("Archive draft has conflicting version codes")
        draft_code = next(iter(codes), None)
    else:
        repo.assert_tag(archive, exists=False)
    reject_stale(state, version)
    code = draft_code if draft_code is not None else max(int((time.time() - 1704067200) // 60), state[2] + 1)
    if not 0 < code <= CODE_MAX:
        raise ValueError("Invalid Android versionCode")
    return False, code


def publish(repo, folder, archive, feed, version, suffix, title, archive_notes, feed_notes):
    candidate = verify(folder, version, suffix)
    if candidate["archiveTag"] != archive:
        raise ValueError("Candidate manifest references a different release")
    imm, aliases, manifest = files(folder, candidate, suffix)
    paths = imm + aliases + [manifest]
    reject_stale(feed_state(repo, feed, suffix), version, candidate)

    archived = repo.release(archive)
    if not archived:
        repo.reserve_tag(archive)
        repo.create(archive, title, archive_notes, [], suffix)
        archived = repo.release(archive)
    assert_archive_identity(repo, archived, archive)
    if archived.get("draft"):
        for path in paths:
            existing = archived["assets"].get(path.name)
            if not matches(existing, path):
                # Only unpublished draft assets may be repaired.
                repo.upload(archive, path, clobber=existing is not None)
        archived = repo.release(archive)
        assert_remote(archived, paths)
        repo.reserve_tag(archive)
        repo.edit(archive, title, archive_notes, suffix)
        archived = repo.release(archive)
    if archived.get("draft"):
        raise ValueError("Android archive publication did not finish")
    repo.assert_tag(archive)
    assert_remote(archived, paths)

    current = feed_state(repo, feed, suffix)
    reject_stale(current, version, candidate)
    rolling = current[0]
    if not rolling:
        repo.create(feed, title, feed_notes, [], suffix)
        rolling = repo.release(feed)
    installed = rolling["assets"]
    # The prior pointer remains valid through its immutable archive; the
    # rolling tag carries only friendly aliases and its replacement manifest.
    rolling_paths = aliases + [manifest]
    for path in aliases + [manifest]:
        if not matches(installed.get(path.name), path):
            repo.upload(feed, path, clobber=path.name in installed)
    assert_remote(repo.release(feed), rolling_paths)
    repo.assert_tag(archive)
    repo.edit(feed, title, feed_notes, suffix)
    result = repo.release(feed)
    if result.get("draft") or result["name"] != title:
        raise ValueError("Android feed publication did not finish")
    assert_remote(result, rolling_paths)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("version")
    parser.add_argument("--suffix", default="")
    parser.add_argument("--mode", choices=("verify", "immutable", "prepare", "publish"), default="verify")
    args = parser.parse_args()
    if args.mode == "verify":
        verify(args.folder, args.version, args.suffix)
    elif args.mode == "immutable":
        make_immutable(args.folder, args.version, args.suffix, os.environ.get("RELEASE") or None)
    else:
        repo = Repository(os.environ["GITHUB_REPOSITORY"], os.environ["GITHUB_SHA"])
        archive = os.environ["RELEASE"] or f"venaryo-android-v{args.version}{args.suffix}"
        feed = os.environ["FEED"]
        if (archive not in (f"android-v{args.version}{args.suffix}",
                            f"venaryo-android-v{args.version}{args.suffix}")
                or feed != f"venaryo-android{args.suffix}"):
            raise ValueError("Unexpected Android release tag")
        if args.mode == "prepare":
            resumed, code = prepare(repo, args.folder, archive, feed, args.version, args.suffix)
            with open(os.environ["GITHUB_OUTPUT"], "a") as output:
                print("archived=" + str(resumed).lower(), f"code={code}", sep="\n", file=output)
        else:
            publish(repo, args.folder, archive, feed, args.version, args.suffix,
                    os.environ["TITLE"], "notes-version.md", "notes.md")

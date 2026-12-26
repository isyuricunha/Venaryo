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
import tempfile
from pathlib import Path
from urllib.parse import quote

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


BRIDGE = "venaryo-android-v0.1.25"
ORDERED = rf"venaryo-v{SEMVER}\.[0-9]{{14}}-android-v"


def valid_archive(tag, version, suffix):
    return tag in archive_tags(version, suffix) or (
        not suffix and isinstance(tag, str)
        and re.fullmatch(ORDERED + re.escape(version), tag) is not None
    )


def metadata(raw, version, suffix=""):
    data = json.loads(raw)
    version_key(version)
    if (suffix not in ("", "-nightly") or data["version"] != version
            or type(data["versionCode"]) is not int
            or not 0 < data["versionCode"] <= CODE_MAX
            or not valid_archive(data.get("archiveTag"), version, suffix)):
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
    return subprocess.run(["gh", *map(str, args)], check=True, capture_output=True, text=True).stdout


class Repository:
    def __init__(self, name, sha):
        if name != "isyuricunha/Venaryo" or not re.fullmatch(r"[a-f0-9]{40}", sha):
            raise ValueError("Invalid Android publication repository or revision")
        self.name, self.sha = name, sha
        self.base = f"repos/{name}"
        self.release_ids = {}
        self.uploaded_ids = {}

    def pages(self, endpoint):
        return [item for page in json.loads(gh("api", "--paginate", "--slurp", endpoint))
                for item in page]

    def hydrate(self, tag, row):
        rid = row.get("id")
        if type(rid) is not int or rid <= 0 or row.get("tag_name") != tag:
            raise ValueError("Unexpected Android release identity: " + tag)
        if self.release_ids.setdefault(tag, rid) != rid:
            raise ValueError("Android release ID changed: " + tag)
        assets = self.pages(self.base + f"/releases/{rid}/assets?per_page=100")
        row["assets"] = {asset["name"]: asset for asset in assets}
        if len(row["assets"]) != len(assets):
            raise ValueError("Ambiguous Android release asset name")
        return row

    def release(self, tag):
        if tag in self.release_ids:
            row = json.loads(gh("api", self.base + f"/releases/{self.release_ids[tag]}"))
            return self.hydrate(tag, row)
        found = [item for item in self.pages(self.base + "/releases?per_page=100")
                 if item["tag_name"] == tag]
        if not found:
            return None
        if len(found) != 1:
            raise ValueError("Release identity is ambiguous: " + tag)
        return self.hydrate(tag, found[0])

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

    def ordered_archives(self, version):
        return [row["tag_name"] for row in self.pages(self.base + "/releases?per_page=100")
                if re.fullmatch(ORDERED + re.escape(version), row["tag_name"])]

    def manifest(self, tag):
        return gh("release", "download", tag, "--pattern", "update.json", "--output", "-")

    def create(self, tag, title, notes, paths, suffix):
        if paths:
            raise ValueError("Create the draft before uploading assets")
        row = json.loads(gh("api", "--method", "POST", self.base + "/releases",
                            "-f", "tag_name=" + tag, "-f", "target_commitish=" + self.sha,
                            "-f", "name=" + title, "-f", "body=" + Path(notes).read_text(),
                            "-F", "draft=true", "-F", "prerelease=" + str(bool(suffix)).lower(),
                            "-f", "make_latest=false"))
        rid = row.get("id")
        if (type(rid) is not int or rid <= 0 or row.get("tag_name") != tag
                or row.get("name") != title or not row.get("draft")
                or row.get("target_commitish") != self.sha or row.get("assets")):
            raise ValueError("Unexpected Android draft creation response")
        if self.release_ids.setdefault(tag, rid) != rid:
            raise ValueError("Android release ID changed: " + tag)
        row["assets"] = {}
        return row

    def upload(self, tag, path, clobber=False):
        rid = self.release_ids[tag]
        if clobber:
            release = observe(self, tag)
            asset = release["assets"].get(path.name)
            if asset:
                if not release["draft"] and re.search(r"-v" + SEMVER + r"-[0-9]+\.apk", path.name):
                    raise ValueError("Cannot replace a published immutable Android APK")
                if type(asset["id"]) is not int or asset["id"] <= 0:
                    raise ValueError("Invalid Android asset ID")
                try:
                    gh("api", "--method", "DELETE", self.base + f'/releases/assets/{asset["id"]}')
                except subprocess.CalledProcessError as exc:
                    if not http404(exc):
                        raise
                observe_absent(self, tag, path.name, asset["id"])
        # The destination is the official upload endpoint for the exact draft ID.
        endpoint = f"https://uploads.github.com/{self.base}/releases/{rid}/assets?name=" + quote(path.name, safe="")
        asset = json.loads(gh("api", "--method", "POST", endpoint,
                              "-H", "Content-Type: application/octet-stream",
                              "-H", "Content-Length: " + str(path.stat().st_size), "--input", path))
        aid = asset.get("id")
        if (type(aid) is not int or aid <= 0 or asset.get("name") != path.name
                or asset.get("size") != path.stat().st_size or asset.get("state") != "uploaded"
                or (asset.get("digest") and asset["digest"] != digest(path))):
            raise ValueError("Unexpected Android asset upload response: " + path.name)
        self.uploaded_ids[(tag, path.name)] = aid

    def edit(self, tag, title, notes, suffix):
        rid = self.release_ids[tag]
        row = json.loads(gh("api", "--method", "PATCH", self.base + f"/releases/{rid}",
                            "-f", "tag_name=" + tag, "-f", "name=" + title,
                            "-f", "body=" + Path(notes).read_text(), "-F", "draft=false",
                            "-F", "prerelease=" + str(bool(suffix)).lower(), "-f", "make_latest=false"))
        if (row.get("id") != rid or row.get("tag_name") != tag or row.get("name") != title
                or row.get("draft")):
            raise ValueError("Unexpected Android release promotion response")


def matches(asset, path):
    return asset is not None and asset["size"] == path.stat().st_size and asset.get("digest") == digest(path)


def assert_remote(release, paths):
    for path in paths:
        if not matches(release["assets"].get(path.name), path):
            raise ValueError("Archive asset digest mismatch: " + path.name)


def http404(exc):
    return re.search(r"\bHTTP 404\b", exc.stderr or "") is not None


def observe(repo, tag, paths=(), draft=None, title=None, optional=False):
    # Read-after-write visibility may lag; never retry a mutation.
    expected = {p.name: (p.stat().st_size, digest(p)) for p in paths}
    last = None
    for delay in (0, 1, 2, 4, 8, 16):
        if delay:
            time.sleep(delay)
        try:
            release = repo.release(tag)
        except subprocess.CalledProcessError as exc:
            if not http404(exc):
                raise
            last = exc
            continue
        if release is None:
            last = None
            continue
        if draft is True and release.get("draft") is not True:
            raise ValueError("Android draft became unexpectedly public: " + tag)
        if (draft is False and release.get("draft")) or (title is not None and release.get("name") != title):
            last = ValueError("Android release visibility/title not yet updated")
            continue
        pending = False
        for name, (size, hashed) in expected.items():
            asset = release["assets"].get(name)
            if asset is None:
                pending = True
                continue
            aid = getattr(repo, "uploaded_ids", {}).get((tag, name))
            if aid is not None and asset.get("id") != aid:
                raise ValueError("Android uploaded asset identity mismatch: " + name)
            if not asset.get("digest") and asset.get("state") in ("starter", None):
                pending = True
                continue
            if asset.get("size") != size or (asset.get("digest") and asset["digest"] != hashed):
                raise ValueError("Android release asset digest/size mismatch: " + name)
            if not asset.get("digest"):
                pending = True
        if not pending:
            return release
        last = ValueError("Android release asset metadata not yet populated")
    if optional and last is None:
        return None
    raise ValueError("Android release could not be verified after bounded observation: " + tag) from last


def observe_absent(repo, tag, name, old_id):
    for delay in (0, 1, 2, 4, 8, 16):
        if delay:
            time.sleep(delay)
        try:
            release = repo.release(tag)
        except subprocess.CalledProcessError as exc:
            if not http404(exc):
                raise
            continue
        if release is None:
            continue
        asset = release["assets"].get(name)
        if asset is None:
            return
        if asset.get("id") != old_id:
            raise ValueError("Android asset replaced concurrently: " + name)
    raise ValueError("Android previous asset deletion was not observable: " + name)


def rolling_title(version, suffix):
    version_key(version)
    if suffix not in ("", "-nightly"):
        raise ValueError("Invalid Android channel")
    channel = "Nightly Channel" if suffix else "Updates"
    return f"Venaryo Android - {channel} (v{version})"


def rolling_version(title, suffix):
    """Read the old and current feed titles, but never another product/channel."""
    if suffix not in ("", "-nightly"):
        raise ValueError("Invalid Android channel")
    channel = "Nightly Channel" if suffix else "Updates"
    patterns = (
        r"Venaryo Android v(" + SEMVER + r")" + (" nightly" if suffix else ""),
        r"Venaryo Android - " + channel + r" \(v(" + SEMVER + r")\)",
    )
    for pattern in patterns:
        match = re.fullmatch(pattern, title or "")
        if match:
            return match[1]
    raise ValueError("Unexpected Android feed title")


def feed_state(repo, feed, suffix):
    """The pointer or previous release title provides a monotonic watermark."""
    release = repo.release(feed)
    if release is None:
        return None, (), 0, None
    title_version = rolling_version(release["name"], suffix)
    highest = version_key(title_version)
    if "update.json" in release["assets"]:
        raw = repo.manifest(feed)
    else:
        # --clobber may temporarily remove the pointer. Recover the prior code
        # from its published archive, never infer zero on a partially updated feed.
        tags = list(archive_tags(title_version, suffix))
        if not suffix and highest > (0, 1, 25):
            tags.extend(repo.ordered_archives(title_version))
        archives = [tag for tag in tags
                    if (candidate := repo.release(tag)) and not candidate.get("draft")
                    and "update.json" in candidate["assets"]]
        if len(archives) != 1:
            raise ValueError("Missing Android feed pointer without a unique archive")
        raw = repo.manifest(archives[0])
    envelope = json.loads(raw)
    if "latest" in envelope:
        if suffix or envelope["archiveTag"] != BRIDGE:
            raise ValueError("Unexpected Android bridge")
        metadata(raw, "0.1.25")
        raw = json.dumps(envelope["latest"])
    current = metadata(raw, json.loads(raw)["version"], suffix)
    if "latest" in envelope and (current["versionCode"] <= envelope["versionCode"]
                                 or not current["archiveTag"].startswith("venaryo-v")):
        raise ValueError("Invalid Android transition target")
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
    if not archived and repo.tag_commit(archive) is not None:
        repo.assert_tag(archive)
        archived = observe(repo, archive, optional=True)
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
    feed_title = rolling_title(version, suffix)
    if title != f"Venaryo Android v{version}" + (" nightly" if suffix else ""):
        raise ValueError("Unexpected Android archive title")
    if candidate["archiveTag"] != archive:
        raise ValueError("Candidate manifest references a different release")
    imm, aliases, manifest = files(folder, candidate, suffix)
    paths = imm + aliases + [manifest]
    reject_stale(feed_state(repo, feed, suffix), version, candidate)

    # Clients through 0.1.24 can only install an archive with a legacy tag.
    # Keep the signed bridge at the root. Its updater reads the nested pointer.
    envelope = None
    if archive.startswith("venaryo-v"):
        bridge = repo.release(BRIDGE)
        if not bridge or bridge["draft"]:
            raise ValueError("Publish Android 0.1.25 before switching archive tags")
        envelope = metadata(repo.manifest(BRIDGE), "0.1.25")
        if envelope["archiveTag"] != BRIDGE or envelope["versionCode"] >= candidate["versionCode"]:
            raise ValueError("Invalid Android bridge")
        # Refuse to promote a feed if legacy clients would receive a missing
        # APK, a changed digest or a file of the wrong size.
        for entry in envelope["apks"].values():
            asset = bridge["assets"].get(entry["name"])
            if not asset or asset["size"] != entry["size"] or asset["digest"] != "sha256:" + entry["sha256"]:
                raise ValueError("Android bridge APK does not match its manifest")
        envelope["latest"] = candidate

    archived = repo.release(archive)
    if not archived and repo.tag_commit(archive) is not None:
        repo.assert_tag(archive)
        archived = observe(repo, archive, optional=True)
    if not archived:
        repo.reserve_tag(archive)
        repo.create(archive, title, archive_notes, [], suffix)
        archived = observe(repo, archive, draft=True, title=title)
    assert_archive_identity(repo, archived, archive)
    if archived.get("draft"):
        for path in paths:
            existing = archived["assets"].get(path.name)
            if not matches(existing, path):
                # Only unpublished draft assets may be repaired.
                repo.upload(archive, path, clobber=existing is not None)
        archived = observe(repo, archive, paths, draft=True)
        repo.reserve_tag(archive)
        repo.edit(archive, title, archive_notes, suffix)
        archived = observe(repo, archive, paths, draft=False, title=title)
    if archived.get("draft"):
        raise ValueError("Android archive publication did not finish")
    repo.assert_tag(archive)
    assert_remote(archived, paths)

    current = feed_state(repo, feed, suffix)
    reject_stale(current, version, candidate)
    rolling = current[0]
    if not rolling:
        repo.create(feed, feed_title, feed_notes, [], suffix)
        rolling = observe(repo, feed, draft=True, title=feed_title)
    installed = rolling["assets"]
    # The prior pointer remains valid through its immutable archive; the
    # rolling tag carries only friendly aliases and its replacement manifest.
    with tempfile.TemporaryDirectory() as tmp:
        if envelope:
            manifest = Path(tmp) / "update.json"
            manifest.write_text(json.dumps(envelope, indent=2) + "\n")
            if manifest.stat().st_size > 65536:
                raise ValueError("Android feed exceeds installed client limit")
        rolling_paths = aliases + [manifest]
        for path in rolling_paths:
            if not matches(installed.get(path.name), path):
                repo.upload(feed, path, clobber=path.name in installed)
        observe(repo, feed, rolling_paths)
        repo.assert_tag(archive)
        repo.edit(feed, feed_title, feed_notes, suffix)
        observe(repo, feed, rolling_paths, draft=False, title=feed_title)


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
        if (not valid_archive(archive, args.version, args.suffix)
                or feed != f"venaryo-android{args.suffix}"):
            raise ValueError("Unexpected Android release tag")
        if args.mode == "prepare":
            resumed, code = prepare(repo, args.folder, archive, feed, args.version, args.suffix)
            with open(os.environ["GITHUB_OUTPUT"], "a") as output:
                print("archived=" + str(resumed).lower(), f"code={code}", sep="\n", file=output)
        else:
            publish(repo, args.folder, archive, feed, args.version, args.suffix,
                    os.environ["TITLE"], "notes-version.md", "notes.md")

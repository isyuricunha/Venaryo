#!/usr/bin/env python3
"""Stage native TV binaries, then explicitly publish one stable immutable release."""
import argparse
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
from pathlib import Path
from xml.etree import ElementTree
from zipfile import ZipFile
import android_tv

ROOT = Path(__file__).resolve().parents[2]
REPO = "isyuricunha/Venaryo"
NATIVE_PLATFORMS = ("webos", "tizen", "roku")
PLATFORMS = (*NATIVE_PLATFORMS, "android-tv")
LABELS = {"webos": "LG webOS", "tizen": "Samsung Tizen", "roku": "Roku"}
GUIDES = {"webos": "lg-tvs", "tizen": "samsung-tvs", "roku": "roku"}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def semver(value):
    require(isinstance(value, str) and re.fullmatch(r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)", value, re.ASCII),
            "Expected an exact stable MAJOR.MINOR.PATCH version")
    version = tuple(map(int, value.split(".")))
    require(all(n <= max_n for n, max_n in zip(version, (255, 255, 65535))),
            "TV version exceeds the common LG/Samsung/Roku version limits")
    android_tv.version_code(value)
    return version


def roku_version(manifest):
    values = []
    for name in ("major_version", "minor_version", "build_version"):
        matches = re.findall(rf"^{name}=([^\r\n]+)\r?$", manifest, re.MULTILINE)
        require(len(matches) == 1, f"Missing or duplicate Roku {name}")
        values.append(matches[0])
    version = ".".join(values)
    semver(version)
    return version


def source_version(platform, root, override=True):
    require(platform in PLATFORMS, "Invalid TV platform")
    if override and (version := os.getenv("VENARYO_TV_VERSION")) is not None:
        semver(version)
        return version
    if platform == "roku":
        return roku_version((root / "packages/roku/manifest").read_text())
    version = json.loads((root / "packages/smart-tv/package.json").read_text())["version"]
    semver(version)
    return version


def filenames(platform, version):
    semver(version)
    return {
        "webos": (f"packages/smart-tv/out/io.github.isyuricunha.venaryo_{version}_all.ipk", f"venaryo-webos-{version}.ipk"),
        "tizen": ("packages/smart-tv/out/Venaryo.wgt", f"venaryo-tizen-{version}-unsigned.wgt"),
        "roku": ("packages/roku/out/venaryo-roku.zip", f"venaryo-roku-{version}.zip"),
    }[platform]


def verify_binary(platform, version, binary):
    require(binary.is_file() and not binary.is_symlink() and binary.stat().st_size > 0,
            f"Expected a nonempty, regular {platform} package")
    if platform == "webos":
        # ares-package emits an IPK with the Debian 2.0 control/data layout.
        members = subprocess.check_output(["ar", "t", binary], text=True).splitlines()
        require("debian-binary" in members and any(n.startswith("control.tar") for n in members)
                and any(n.startswith("data.tar") for n in members), "Invalid webOS IPK")
        metadata = subprocess.check_output(["dpkg-deb", "--field", binary, "Package", "Version"], text=True)
        require(metadata.splitlines() == ["Package: io.github.isyuricunha.venaryo", f"Version: {version}"],
                "Wrong webOS package identity or version")
        data_member, = [member for member in members if member.startswith("data.tar")]
        app = "io.github.isyuricunha.venaryo"
        service = app + ".service"
        with tarfile.open(fileobj=io.BytesIO(subprocess.check_output(["ar", "p", binary, data_member])), mode="r:*") as archive:
            def manifest(path):
                matching = [m for m in archive.getmembers() if m.name.removeprefix("./") == path]
                require(len(matching) == 1 and matching[0].isfile() and matching[0].size <= 128*1024,
                        "Missing, duplicate, or oversized webOS native manifest")
                return json.load(archive.extractfile(matching[0]))
            appinfo = manifest(f"usr/palm/applications/{app}/appinfo.json")
            packageinfo = manifest(f"usr/palm/packages/{app}/packageinfo.json")
            serviceinfo = manifest(f"usr/palm/services/{service}/package.json")
            require(appinfo.get("id") == app and appinfo.get("version") == version and
                    packageinfo.get("id") == packageinfo.get("app") == app and packageinfo.get("version") == version and
                    service in packageinfo.get("services", []) and serviceinfo.get("name") == service and
                    serviceinfo.get("version") == version, "LG application, service, and package version/identity disagree")
        return
    with ZipFile(binary) as z:
        names = z.namelist()
        require(len(names) == len(set(names)), "Duplicate ZIP entries")
        require(z.testzip() is None, "Damaged ZIP package")
        if platform == "roku":
            manifest = z.read("manifest").decode()
            require(roku_version(manifest) == version and re.findall(r"^title=([^\r\n]+)\r?$", manifest, re.MULTILINE) == ["Venaryo"],
                    "Wrong Roku identity or version")
            require("source/main.brs" in names, "Missing Roku entry point")
        else:
            widget = ElementTree.fromstring(z.read("config.xml"))
            application = widget.find("{http://tizen.org/ns/widgets}application")
            require(widget.tag == "{http://www.w3.org/ns/widgets}widget" and
                    widget.attrib.get("id") == "https://github.com/isyuricunha/Venaryo" and
                    widget.attrib.get("version") == version and "index.html" in names and
                    application is not None and application.attrib.get("id") == "VenaryoTV1.Venaryo" and
                    application.attrib.get("package") == "VenaryoTV1", "Invalid Tizen widget/identity/version")
            require(not any(re.fullmatch(r"(author-signature|signature\d+)\.xml", n) for n in names),
                    "Public CI only stages unsigned Samsung development packages")


def digest(file):
    with file.open("rb") as data:
        return hashlib.file_digest(data, "sha256").hexdigest()


def assets(platform, version, directory):
    if platform == 'android-tv':
        return android_tv.verify_assets(version, directory)
    name = filenames(platform, version)[1]
    require(not directory.is_symlink() and {f.name for f in directory.iterdir()} == {name, "SHA256SUMS"},
            "Expected exactly the selected native package and SHA256SUMS")
    package, sums = directory / name, directory / "SHA256SUMS"
    verify_binary(platform, version, package)
    require(sums.is_file() and not sums.is_symlink() and sums.read_bytes() == f"{digest(package)}  {name}\n".encode(),
            "Package checksum mismatch")
    return {f.name: ("sha256:" + digest(f), f.stat().st_size) for f in (package, sums)}


def stage(platform, directory, root=ROOT):
    version = source_version(platform, root)
    if platform == 'android-tv':
        android_tv.stage(version, root / 'packages/android/app/build/outputs/apk/release', directory)
        return assets(platform, version, directory)
    source, name = filenames(platform, version)
    source = root / source
    verify_binary(platform, version, source)
    directory.mkdir(parents=True, exist_ok=False)
    package = directory / name
    shutil.copyfile(source, package)
    (directory / "SHA256SUMS").write_text(f"{digest(package)}  {name}\n")
    return assets(platform, version, directory)


def gh(*args):
    return subprocess.check_output(["gh", *map(str, args)], text=True, timeout=90)


def api(endpoint, *args):
    return json.loads(gh("api", "--hostname", "github.com", *args, f"repos/{REPO}/{endpoint}"))


PREFIX = "venaryo-tv-v"


def release_context(root):
    require(os.getenv("GITHUB_EVENT_NAME") in {"push", "workflow_dispatch"} and os.getenv("GITHUB_REF") == "refs/heads/Venaryo"
            and os.getenv("GITHUB_REPOSITORY") == REPO and os.getenv("GITHUB_REPOSITORY_ID") == "1486835197",
            "Only a trusted push or explicit recovery on the canonical Venaryo branch can release TV packages")
    sha = os.environ["GITHUB_SHA"]
    require(re.fullmatch("[0-9a-f]{40}", sha) and
            subprocess.check_output(["git", "-C", root, "rev-parse", "HEAD"], text=True).strip() == sha,
            "The checked-out commit does not match the workflow commit")
    tip = api("git/ref/heads/Venaryo")["object"]["sha"]
    require(re.fullmatch("[0-9a-f]{40}", tip), "Invalid branch tip")
    if tip != sha:
        # A documentation-only successor must not abort an otherwise valid
        # build. An unrelated/re-written branch must never be published.
        comparison = api(f"compare/{sha}...{tip}")
        require(comparison.get("merge_base_commit", {}).get("sha") == sha and
                comparison.get("status") in {"ahead", "identical"},
                "Candidate is not in the current protected branch history")
    return sha


def refs():
    ref_prefix = "refs/tags/" + PREFIX
    result = {}
    for row in api(f"git/matching-refs/tags/{PREFIX}"):
        name = row["ref"]
        require(name.startswith(ref_prefix), "Unexpected TV tag prefix")
        version = name[len(ref_prefix):]
        key = semver(version)
        target = row["object"]
        require(key not in result and target["type"] == "commit" and re.fullmatch("[0-9a-f]{40}", target["sha"]),
                "Conflicting or malformed grouped TV reservation")
        result[key] = target["sha"]
    return result


def existing():
    pages = api("releases?per_page=100", "--paginate", "--slurp")
    require(isinstance(pages, list) and all(isinstance(page, list) for page in pages),
            "Unexpected release-list response")
    result = {}
    for page in pages:
        for release in page:
            tag = release["tag_name"]
            if not tag.startswith(PREFIX):
                continue
            key = semver(tag[len(PREFIX):])
            require(key not in result and type(release.get("draft")) is bool and release.get("prerelease") is False,
                    "Duplicate, prerelease or conflicting grouped TV release")
            result[key] = release
    return result


def text_version(version):
    return ".".join(map(str, version))


def source_floor(root):
    """The native manifests declare a common minimum release version.

    Automatic versions may be higher, but never below the package baseline.
    Read tracked declarations rather than the build's version override.
    """
    source = {source_version(platform, root, override=False) for platform in PLATFORMS}
    require(len(source) == 1, "Native TV package minimum versions disagree")
    version, = source
    return semver(version)


def version_state(sha, root):
    floor = source_floor(root)
    tags, releases = refs(), existing()
    require(set(releases) <= set(tags), "Grouped TV release has no matching immutable tag")
    for version, release in releases.items():
        identity(release, text_version(version), tags[version])
        artifact_marker(release)
    same = [version for version, commit in tags.items() if commit == sha]
    require(len(same) <= 1, "Candidate has multiple reserved grouped TV versions")
    if tags and same:
        require(same[0] == max(tags), "A newer grouped TV version already exists")
    # Do not pile up drafts. Each reservation is recoverable on its own SHA.
    for version, commit in tags.items():
        if version not in releases or releases[version]["draft"]:
            require(commit == sha, f"Unfinished TV reservation {PREFIX}{text_version(version)}; rerun its original release")
    if same:
        require(same[0] >= floor, "Reserved TV version is below the declared minimum")
        return text_version(same[0]), tags, releases
    if tags:
        latest = max(tags)
        merge = subprocess.run(["git", "-C", root, "merge-base", "--is-ancestor", tags[latest], sha])
        require(merge.returncode == 0, "A newer or diverged TV commit is already tagged")
        version = text_version(max(floor, (latest[0], latest[1], latest[2] + 1)))
    else:
        version = text_version(floor)
    semver(version)
    return version, tags, releases


def changed(scope, base, sha, root):
    result = subprocess.check_output(
        ["node", root / ".github/release/scope.mjs", scope, base, sha], cwd=root, text=True).strip()
    require(result in {"eligible=true", "eligible=false"}, "Unexpected release classification")
    return result == "eligible=true"


def plan(before, root=ROOT):
    sha = release_context(root)
    manual = os.getenv("GITHUB_EVENT_NAME") == "workflow_dispatch"
    if not manual:
        require(re.fullmatch("[0-9a-f]{40}", before), "Invalid push range")
        if before == "0"*40:
            exact, validation, activation = True, True, True
        else:
            exact = changed("tv-release", before, sha, root)
            validation = any(changed(p, before, sha, root) for p in PLATFORMS)
            # This exact path activates the first grouped release; later edits
            # to release orchestration alone must never mint another version.
            activation = subprocess.check_output(
                ["git", "-C", root, "diff", "--name-only", before, sha, "--", ".github/workflows/smart-tv-release.yml"],
                text=True).strip() == ".github/workflows/smart-tv-release.yml"
        if not (exact or validation or activation):
            return None
    version, tags, releases = version_state(sha, root)
    key = semver(version)
    if key in tags:
        return version  # Only the same SHA can reuse its immutable reservation.
    if not tags:
        # The initial activation may have failed before any tag was created.
        # A TV validation/build repair retries that one first version; docs and
        # unrelated product pushes were already excluded above.
        return version
    latest = max(tags)
    # A deliberately raised native version floor itself is release-worthy.
    # It is monotonic: once published, a validation/docs-only successor does
    # not mint another version, and subsequent runtime changes increment patch.
    net = changed("tv-release", tags[latest], sha, root)
    return version if net or source_floor(root) > latest else None


def id_value(value):
    require(re.fullmatch(r"[1-9][0-9]*", value or "", re.ASCII), "Missing or invalid workflow artifact/run ID")
    return value


def group_ids(ids):
    require(len(ids) == len(PLATFORMS), "Expected four immutable TV artifact IDs")
    selected = tuple(id_value(value) for value in ids)
    require(len(set(selected)) == len(PLATFORMS), "Duplicate artifact ID across TV packages")
    return selected


def title(version):
    return f"Venaryo TV {version}"


def identity(release, version, sha):
    require(release.get("tag_name") == PREFIX + version and release.get("name") == title(version)
            and re.findall(r"<!-- venaryo-tv-source:([0-9a-f]{40}) -->", release.get("body") or "") == [sha]
            and release.get("prerelease") is False and type(release.get("draft")) is bool,
            "Refusing a conflicting grouped TV release")


def artifact_marker(release):
    matches = re.findall(r"<!-- venaryo-tv-artifacts:([1-9][0-9]*):([1-9][0-9]*(?:,[1-9][0-9]*){2,3}) -->",
                         release.get("body") or "")
    require(len(matches) == 1, "Missing or ambiguous grouped immutable artifact provenance")
    run, csv = matches[0]
    ids = tuple(csv.split(','))
    # Legacy immutable 0.1.0 and 1.0.0 predate Android TV.
    require(len(ids) in {3, len(PLATFORMS)} and len(set(ids)) == len(ids),
            'Invalid grouped immutable artifact provenance')
    return run, ids


def package_marker(expected):
    return f"<!-- venaryo-tv-packages:{expected['SHA256SUMS'][0]} -->"


def group_assets(version, directory, destination):
    require(set(p.name for p in directory.iterdir()) == set(PLATFORMS) and not directory.is_symlink(),
            "Expected one artifact directory for each of the four TV platforms")
    destination.mkdir(parents=True, exist_ok=False)
    lines = []
    for platform in PLATFORMS:
        folder = directory / platform
        expected = assets(platform, version, folder)
        for name in expected.keys() - {"SHA256SUMS"}:
            package = destination / name
            shutil.copyfile(folder / name, package)
            require(("sha256:" + digest(package), package.stat().st_size) == expected[name],
                    "Native package changed during release staging")
            lines.append(f"{digest(package)}  {name}\n")
    (destination / "SHA256SUMS").write_text("".join(sorted(lines)))
    return {f.name: ("sha256:" + digest(f), f.stat().st_size) for f in destination.iterdir()}


def download_url(tag, name):
    return f"https://github.com/{REPO}/releases/download/{tag}/{name}"


def release_asset_url(release, name):
    url = download_url(release["tag_name"], name)
    allowed = {url}
    if release["draft"]:
        # GitHub may expose a draft under an untagged-* URL even though its
        # immutable release tag already exists. Accept only the exact draft
        # locator returned for this release, never a different repo or draft.
        match = re.fullmatch(
            rf"https://github\.com/{re.escape(REPO)}/releases/tag/(untagged-[0-9a-f]{{20,64}})",
            release.get("html_url") or "")
        if match:
            allowed.add(download_url(match.group(1), name))
    return allowed


def check_release(release, version, sha, expected, complete):
    identity(release, version, sha)
    require(len(artifact_marker(release)[1]) == len(PLATFORMS), "Missing current Android TV provenance")
    require(re.findall(r"<!-- venaryo-tv-packages:sha256:([0-9a-f]{64}) -->", release["body"])
            == [expected["SHA256SUMS"][0].removeprefix("sha256:")],
            "Conflicting original package checksums; nothing will be overwritten")
    require(release["draft"] or bool(release.get("published_at")), "Missing TV release publication timestamp")
    public = expected.keys() - {"SHA256SUMS"}
    present = set()
    for asset in release["assets"]:
        name = asset["name"]
        require(name not in present and name in public and asset.get("state") == "uploaded"
                and (asset.get("digest"), asset.get("size")) == expected[name]
                and asset.get("browser_download_url") in release_asset_url(release, name),
                "Conflicting or unverifiable uploaded asset; nothing will be overwritten")
        present.add(name)
    missing = sorted(public - present)
    require(not complete or not missing, "Published TV release has missing assets")
    return missing


def select_artifacts(version, candidates, root=ROOT):
    sha = release_context(root)
    run = id_value(os.getenv("GITHUB_RUN_ID"))
    candidates = group_ids(candidates)
    chosen, tags, releases = version_state(sha, root)
    require(chosen == version, "Allocated version changed after building")
    release = releases.get(semver(version))
    if release:
        identity(release, version, sha)
        original_run, original_ids = artifact_marker(release)
        if original_run == run:
            return group_ids(original_ids)
    return candidates


def release_notes(version):
    webos, tizen, roku = (filenames(p, version)[1] for p in NATIVE_PLATFORMS)
    download = f"https://github.com/{REPO}/releases/download/{PREFIX}{version}"
    return f"""# Venaryo TV {version}

One stable version for LG webOS, Samsung Tizen, Roku and Android-based TVs. These are not store submissions or certifications.

## LG webOS
1. Download the IPK: [`{webos}`]({download}/{webos}).
2. Install LG's Developer Mode app on your TV, sign in with an LG developer account and enable the developer session.
3. Connect from a computer on the same network using [webOS Dev Manager](https://github.com/webosbrew/dev-manager-desktop) or the official [webOS TV CLI](https://webostv.developer.lge.com/develop/tools/cli-installation), then install the IPK.
4. Renew the developer session before it expires; installed development apps may be removed on expiry.

[Official developer-mode guide](https://webostv.developer.lge.com/develop/getting-started/developer-mode-app)

## Samsung Tizen
1. Download the unsigned WGT: [`{tizen}`]({download}/{tizen}). It needs your own TV-specific certificate; downloading it alone is not sufficient.
2. Enable Developer Mode and connect the TV to your computer. Use Samsung's Tizen Studio and Certificate Manager to create the Samsung certificate profile including your TV's DUID.
3. Sign and install the WGT using that profile, following the [official TV device guide](https://developer.samsung.com/smarttv/develop/getting-started/using-sdk/tv-device.html).

[Samsung certificate guide](https://developer.samsung.com/smarttv/develop/getting-started/setting-up-sdk/creating-certificates.html)

## Roku
1. Download [`{roku}`]({download}/{roku}) without extracting it.
2. Enable the TV's development mode following Roku's [official sideloading guide](https://developer.roku.com/dev/docs/developer-setup).
3. Open the Roku's local IP address in a browser on the same network; authenticate to the Development Application Installer, upload the ZIP and install. Roku allows one sideloaded development app at a time.

## Android TV / Google TV / Fire OS / TV Box
1. Download the correct TV APK (separate from Venaryo Mobile):
   - [Universal, both ARM architectures]({download}/{android_tv.filename("universal", version)}) if you are unsure.
   - [ARM64 (64-bit Android OS)]({download}/{android_tv.filename("arm64-v8a", version)}).
   - [ARMv7 (32-bit Android OS)]({download}/{android_tv.filename("armeabi-v7a", version)}).
2. Transfer it to the device and enable installation from unknown sources for the installer you use, then install the APK. On Fire OS, use the applicable [developer options / ADB guide](https://developer.amazon.com/docs/fire-tv/connecting-adb-to-device.html).
3. Open Venaryo TV from the launcher. Updates use this grouped stable TV release family. Android-based Fire OS only; Vega OS is not supported.

## Sign in
Each app uses the same stable version {version}.

Use your own Venaryo server and account. Read the [complete installation and compatibility guide](https://isyuricunha.github.io/Venaryo/docs/apps/smart-tv/). Physical TV certification and store approval are not claimed.
"""


def validate_signer_continuity(version, releases, directory):
    current = android_tv.validate_manifest(json.loads((directory / android_tv.FEED).read_text()), version)
    previous = sorted(((key, value) for key, value in releases.items()
                       if key < semver(version) and not value["draft"]), reverse=True)
    for key, release in previous:
        found = [asset for asset in release["assets"] if asset["name"] == android_tv.FEED]
        if not found:
            require(len(artifact_marker(release)[1]) == 3, "Prior Android TV release lost its feed")
            continue  # Genuine historical three-platform release
        require(bool(release.get("published_at")) and len(found) == 1 and found[0]["state"] == "uploaded" and
                found[0].get("browser_download_url") == download_url(release["tag_name"], android_tv.FEED) and
                type(found[0]["size"]) is int and 0 < found[0]["size"] <= 16384,
                "Invalid prior Android TV feed asset")
        raw = subprocess.check_output(["gh", "release", "download", release["tag_name"],
                                       "--repo", REPO, "--pattern", android_tv.FEED, "--output", "-"], timeout=90)
        require(("sha256:" + hashlib.sha256(raw).hexdigest(), len(raw)) ==
                (found[0].get("digest"), found[0]["size"]), "Prior Android TV feed checksum mismatch")
        old = android_tv.validate_manifest(json.loads(raw), text_version(key))
        for entry in old["apks"].values():
            previous_apk = [asset for asset in release["assets"] if asset["name"] == entry["name"]]
            require(len(previous_apk) == 1 and previous_apk[0].get("state") == "uploaded" and
                    previous_apk[0].get("browser_download_url") == download_url(release["tag_name"], entry["name"]) and
                    (previous_apk[0].get("digest"), previous_apk[0].get("size")) ==
                    ("sha256:" + entry["sha256"], entry["size"]), "Prior Android TV feed disagrees with APK metadata")
        require(old["signerSha256"] == current["signerSha256"] and old["versionCode"] < current["versionCode"],
                "Android TV signing certificate or versionCode continuity failed")
        return


def publish(version, directory, destination, ids, root=ROOT):
    sha = release_context(root)
    chosen, tags, releases = version_state(sha, root)
    require(chosen == version, "Allocated version changed after building")
    key = semver(version)
    expected = group_assets(version, directory, destination)
    validate_signer_continuity(version, releases, destination)
    run = id_value(os.getenv("GITHUB_RUN_ID"))
    ids = group_ids(ids)
    tag = PREFIX + version
    body = release_notes(version) + f"\n<!-- venaryo-tv-source:{sha} -->\n<!-- venaryo-tv-artifacts:{run}:{','.join(ids)} -->\n" + package_marker(expected)
    release = releases.get(key)
    if release:
        missing = check_release(release, version, sha, expected, complete=not release["draft"])
        original_run, original_ids = artifact_marker(release)
        require(original_run != run or original_ids == ids, "Only the original artifact set may resume this run")
        if not release["draft"]:
            print(f"Verified existing {tag}; no writes.")
            return
    if key not in tags:
        api("git/refs", "-X", "POST", "-f", "ref=refs/tags/" + tag, "-f", "sha=" + sha)
    if not release:
        release = api("releases", "-X", "POST", "-f", "tag_name=" + tag, "-f", "target_commitish=" + sha,
                      "-f", "name=" + title(version), "-f", "body=" + body, "-F", "draft=true", "-F", "prerelease=false",
                      "-f", "make_latest=false")
        require(release["draft"], "Expected a draft release")
        missing = check_release(release, version, sha, expected, complete=False)
    if missing:
        gh("release", "upload", tag, *(destination / name for name in missing), "--repo", REPO)
    endpoint = f"releases/{int(release['id'])}"
    ready = api(endpoint)
    check_release(ready, version, sha, expected, complete=True)
    current, current_tags, current_releases = version_state(release_context(root), root)
    require(ready["draft"] and current == version and current_tags.get(key) == sha
            and current_releases[key]["id"] == ready["id"], "Grouped release inputs changed during staging")
    published = api(endpoint, "-X", "PATCH", "-F", "draft=false", "-F", "prerelease=false", "-f", "make_latest=false")
    check_release(published, version, sha, expected, complete=True)
    require(not published["draft"], "Grouped stable release was not published")
    print(published["html_url"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    for action in ("version", "stage"):
        command = sub.add_parser(action)
        command.add_argument("platform", choices=PLATFORMS)
        if action == "stage":
            command.add_argument("directory", type=Path)
    sub.add_parser("plan").add_argument("before")
    sub.add_parser("version-code").add_argument("version")
    select = sub.add_parser("select-artifacts")
    select.add_argument("version")
    select.add_argument("ids", nargs=len(PLATFORMS))
    pub = sub.add_parser("publish")
    pub.add_argument("version")
    pub.add_argument("directory", type=Path)
    pub.add_argument("destination", type=Path)
    pub.add_argument("ids", nargs=len(PLATFORMS))
    args = parser.parse_args()
    if args.action == "version":
        print(source_version(args.platform, ROOT))
    elif args.action == "stage":
        stage(args.platform, args.directory)
    elif args.action == "version-code":
        print(android_tv.version_code(args.version))
    elif args.action == "plan":
        print(plan(args.before) or "")
    elif args.action == "select-artifacts":
        print(" ".join(select_artifacts(args.version, args.ids)))
    else:
        publish(args.version, args.directory, args.destination, args.ids)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
        sys.exit(str(error))

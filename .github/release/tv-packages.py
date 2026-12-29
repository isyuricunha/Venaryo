#!/usr/bin/env python3
"""Stage native TV binaries, then explicitly publish one stable immutable release."""
import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path
from xml.etree import ElementTree
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[2]
REPO = "isyuricunha/Venaryo"
PLATFORMS = ("webos", "tizen", "roku")
LABELS = {"webos": "LG webOS", "tizen": "Samsung Tizen", "roku": "Roku"}
GUIDES = {"webos": "lg-tvs", "tizen": "samsung-tvs", "roku": "roku"}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def semver(value):
    require(isinstance(value, str) and re.fullmatch(r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)", value, re.ASCII),
            "Expected an exact stable MAJOR.MINOR.PATCH version")
    return tuple(map(int, value.split(".")))


def roku_version(manifest):
    values = []
    for name in ("major_version", "minor_version", "build_version"):
        matches = re.findall(rf"^{name}=([^\r\n]+)\r?$", manifest, re.MULTILINE)
        require(len(matches) == 1, f"Missing or duplicate Roku {name}")
        values.append(matches[0])
    version = ".".join(values)
    semver(version)
    return version


def source_version(platform, root):
    require(platform in PLATFORMS, "Invalid TV platform")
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
        return
    with ZipFile(binary) as z:
        names = z.namelist()
        require(len(names) == len(set(names)), "Duplicate ZIP entries")
        require(z.testzip() is None, "Damaged ZIP package")
        if platform == "roku":
            require(roku_version(z.read("manifest").decode()) == version, "Wrong Roku version")
            require("source/main.brs" in names, "Missing Roku entry point")
        else:
            widget = ElementTree.fromstring(z.read("config.xml"))
            require(widget.tag == "{http://www.w3.org/ns/widgets}widget" and
                    widget.attrib.get("version") == version and "index.html" in names, "Invalid Tizen widget/version")
            require(not any(re.fullmatch(r"(author-signature|signature\d+)\.xml", n) for n in names),
                    "Public CI only stages unsigned Samsung development packages")


def digest(file):
    with file.open("rb") as data:
        return hashlib.file_digest(data, "sha256").hexdigest()


def assets(platform, version, directory):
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
    source, name = filenames(platform, version)
    source = root / source
    verify_binary(platform, version, source)
    directory.mkdir(parents=True, exist_ok=False)
    package = directory / name
    shutil.copyfile(source, package)
    (directory / "SHA256SUMS").write_text(f"{digest(package)}  {name}\n")
    return assets(platform, version, directory)


def gh(*args):
    return subprocess.check_output(["gh", *map(str, args)], text=True, timeout=75)


def api(endpoint, *args):
    return json.loads(gh("api", *args, f"repos/{REPO}/{endpoint}"))


def existing(tag):
    # Listing includes the token owner's drafts. Distinguish a genuinely
    # absent release from any HTTP/auth/network failure; never create blind.
    # gh CLI rejects --slurp together with --jq; retain the complete paginated
    # JSON and match the exact tag locally, including duplicates on other pages.
    pages = api("releases?per_page=100", "--paginate", "--slurp")
    require(isinstance(pages, list) and all(isinstance(page, list) for page in pages),
            "Unexpected release-list response")
    return [release for page in pages for release in page if release["tag_name"] == tag]


def identity(release, tag, sha, title):
    require(release.get("tag_name") == tag and f"<!-- venaryo-tv-source:{sha} -->" in (release.get("body") or "")
            and release.get("prerelease") is False and release.get("name") == title
            and isinstance(release.get("draft"), bool), "Refusing a conflicting release")


def artifact_marker(release):
    matches = re.findall(r"<!-- venaryo-tv-artifact:([1-9][0-9]*):([1-9][0-9]*) -->", release.get("body") or "")
    require(len(matches) == 1, "Missing or ambiguous immutable artifact provenance")
    return matches[0]


def package_marker(expected):
    name, = (name for name in expected if name != "SHA256SUMS")
    return f"<!-- venaryo-tv-package:{expected[name][0]} -->"


def check_release(release, tag, sha, title, expected, complete):
    identity(release, tag, sha, title)
    artifact_marker(release)
    require(package_marker(expected) in release["body"],
            "Conflicting original package checksum; nothing will be overwritten")
    present = set()
    for asset in release["assets"]:
        name = asset["name"]
        require(name not in present and name in expected and asset.get("state") == "uploaded"
                and (asset.get("digest"), asset.get("size")) == expected[name],
                "Conflicting or unverifiable uploaded asset; nothing will be overwritten")
        present.add(name)
    missing = sorted(expected.keys() - present)
    require(not complete or not missing, "Published release has missing assets")
    return missing


def check_refs(platform, version, sha):
    prefix = "refs/tags/venaryo-" + platform + "-v"
    tag_present = False
    for ref in api(f"git/matching-refs/tags/venaryo-{platform}-v"):
        name = ref["ref"]
        require(name.startswith(prefix), "Unexpected tag prefix")
        suffix = name[len(prefix):]
        require(semver(suffix) <= semver(version), "A newer stable release/tag already exists")
        if suffix == version:
            require(ref["object"]["type"] == "commit" and ref["object"]["sha"] == sha,
                    "Tag is already reserved for a different commit")
            tag_present = True
    return tag_present


def release_context(platform, version, root):
    require(os.getenv("GITHUB_EVENT_NAME") == "workflow_dispatch" and os.getenv("GITHUB_REF") == "refs/heads/Venaryo"
            and os.getenv("GITHUB_REPOSITORY") == REPO and os.getenv("GITHUB_REPOSITORY_ID") == "1486835197",
            "Only a manually dispatched release from the canonical Venaryo branch is supported")
    sha = os.environ["GITHUB_SHA"]
    require(re.fullmatch("[0-9a-f]{40}", sha) and
            subprocess.check_output(["git", "-C", root, "rev-parse", "HEAD"], text=True).strip() == sha,
            "The checked-out commit does not match the workflow commit")
    require(source_version(platform, root) == version, "Requested version differs from source")
    tag = f"venaryo-{platform}-v{version}"
    title = f"Venaryo for {LABELS[platform]} {version}"
    return sha, tag, title


def id_value(value):
    require(re.fullmatch(r"[1-9][0-9]*", value or "", re.ASCII), "Missing or invalid workflow artifact/run ID")
    return value


def select_artifact(platform, version, candidate, root=ROOT):
    # Same-run retries select the original immutable build, including a full
    # rerun that generated another archive. A different run cannot select
    # earlier artifacts; its rebuilt package must match the reserved hash.
    sha, tag, title = release_context(platform, version, root)
    run = id_value(os.environ.get("GITHUB_RUN_ID"))
    candidate = id_value(candidate)
    tag_present = check_refs(platform, version, sha)
    releases = existing(tag)
    require(len(releases) <= 1, "Multiple releases have the same tag")
    if not releases:
        return candidate
    require(tag_present, "Existing release has no matching immutable tag")
    release = releases[0]
    identity(release, tag, sha, title)
    original_run, original_artifact = artifact_marker(release)
    return original_artifact if original_run == run else candidate


def publish(platform, version, directory, root=ROOT):
    sha, tag, title = release_context(platform, version, root)
    expected = assets(platform, version, directory)
    run = id_value(os.environ.get("GITHUB_RUN_ID"))
    artifact = id_value(os.environ.get("TV_ARTIFACT_ID"))
    url = f"https://isyuricunha.github.io/Venaryo/docs/apps/smart-tv/#{GUIDES[platform]}"
    body = f"[Installation guide]({url}). Developer-mode package, not a TV store submission."
    if platform == "tizen":
        body += " The WGT is unsigned. Sign it with your personal Samsung TV certificate before installation."
    # The REST API can normalize target_commitish for an existing tag. Bind to
    # the verified Git reference and an explicit provenance marker instead.
    body += f"\n\n<!-- venaryo-tv-source:{sha} -->\n<!-- venaryo-tv-artifact:{run}:{artifact} -->\n"
    body += package_marker(expected)
    tag_present = check_refs(platform, version, sha)
    releases = existing(tag)
    require(len(releases) <= 1, "Multiple releases have the same tag")
    release = releases[0] if releases else None
    if release:
        require(tag_present, "Existing release has no matching immutable tag")
        missing = check_release(release, tag, sha, title, expected, complete=not release["draft"])
        original_run, original_artifact = artifact_marker(release)
        require(original_run != run or original_artifact == artifact,
                "Only the original artifact may resume this run")
        if not release["draft"]:
            print(f"Verified existing {tag}; no writes.")
            return
    require(api("git/ref/heads/Venaryo")["object"]["sha"] == sha, "Branch advanced; dispatch the current revision")
    if not tag_present:
        api("git/refs", "-X", "POST", "-f", "ref=refs/tags/" + tag, "-f", "sha=" + sha)
    if not release:
        release = api("releases", "-X", "POST", "-f", "tag_name=" + tag, "-f", "target_commitish=" + sha,
                      "-f", "name=" + title, "-f", "body=" + body, "-F", "draft=true", "-F", "prerelease=false",
                      "-f", "make_latest=false")
        require(release["draft"], "Expected a draft release")
        missing = check_release(release, tag, sha, title, expected, complete=False)
    if missing:
        gh("release", "upload", tag, *(directory / name for name in missing), "--repo", REPO)
    endpoint = f"releases/{int(release['id'])}"
    ready = api(endpoint)
    check_release(ready, tag, sha, title, expected, complete=True)
    require(ready["draft"] and check_refs(platform, version, sha)
            and api("git/ref/heads/Venaryo")["object"]["sha"] == sha, "Release inputs changed during staging")
    published = api(endpoint, "-X", "PATCH", "-F", "draft=false", "-F", "prerelease=false", "-f", "make_latest=false")
    check_release(published, tag, sha, title, expected, complete=True)
    require(not published["draft"], "Stable release was not published")
    print(published["html_url"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    for action in ("version", "stage", "select-artifact", "publish"):
        command = sub.add_parser(action)
        command.add_argument("platform", choices=PLATFORMS)
        if action in ("publish", "select-artifact"):
            command.add_argument("version")
        if action == "select-artifact":
            command.add_argument("candidate")
        if action in ("stage", "publish"):
            command.add_argument("directory", type=Path)
    args = parser.parse_args()
    if args.action == "version":
        print(source_version(args.platform, ROOT))
    elif args.action == "stage":
        stage(args.platform, args.directory)
    elif args.action == "select-artifact":
        print(select_artifact(args.platform, args.version, args.candidate))
    else:
        publish(args.platform, args.version, args.directory)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
        sys.exit(str(error))

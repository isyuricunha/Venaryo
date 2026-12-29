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
    return api("releases?per_page=100", "--paginate", "--slurp", "--jq",
               f'[.[][] | select(.tag_name == "{tag}")]')


def check_release(release, tag, sha, title, expected, complete):
    require(release.get("tag_name") == tag and f"<!-- venaryo-tv-source:{sha} -->" in (release.get("body") or "")
            and release.get("prerelease") is False and release.get("name") == title
            and isinstance(release.get("draft"), bool), "Refusing a conflicting release")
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


def publish(platform, version, directory, root=ROOT):
    require(os.getenv("GITHUB_EVENT_NAME") == "workflow_dispatch" and os.getenv("GITHUB_REF") == "refs/heads/Venaryo"
            and os.getenv("GITHUB_REPOSITORY") == REPO and os.getenv("GITHUB_REPOSITORY_ID") == "1486835197",
            "Only a manually dispatched release from the canonical Venaryo branch is supported")
    sha = os.environ["GITHUB_SHA"]
    require(re.fullmatch("[0-9a-f]{40}", sha) and
            subprocess.check_output(["git", "-C", root, "rev-parse", "HEAD"], text=True).strip() == sha,
            "The checked-out commit does not match the workflow commit")
    require(source_version(platform, root) == version, "Requested version differs from source")
    expected = assets(platform, version, directory)
    tag = f"venaryo-{platform}-v{version}"
    title = f"Venaryo for {LABELS[platform]} {version}"
    url = f"https://isyuricunha.github.io/Venaryo/docs/apps/smart-tv/#{GUIDES[platform]}"
    body = f"[Installation guide]({url}). Developer-mode package, not a TV store submission."
    if platform == "tizen":
        body += " The WGT is unsigned. Sign it with your personal Samsung TV certificate before installation."
    # The REST API can normalize target_commitish for an existing tag. Bind to
    # the verified Git reference and an explicit provenance marker instead.
    body += f"\n\n<!-- venaryo-tv-source:{sha} -->"
    tag_present = check_refs(platform, version, sha)
    releases = existing(tag)
    require(len(releases) <= 1, "Multiple releases have the same tag")
    release = releases[0] if releases else None
    if release:
        require(tag_present, "Existing release has no matching immutable tag")
        missing = check_release(release, tag, sha, title, expected, complete=not release["draft"])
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
    for action in ("version", "stage", "publish"):
        command = sub.add_parser(action)
        command.add_argument("platform", choices=PLATFORMS)
        if action == "publish":
            command.add_argument("version")
        if action != "version":
            command.add_argument("directory", type=Path)
    args = parser.parse_args()
    if args.action == "version":
        print(source_version(args.platform, ROOT))
    elif args.action == "stage":
        stage(args.platform, args.directory)
    else:
        publish(args.platform, args.version, args.directory)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
        sys.exit(str(error))

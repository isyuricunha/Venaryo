#!/usr/bin/env python3
"""Verify signed Venaryo TV APKs and construct the immutable product feed."""
import base64
import binascii
import hashlib
import json
import os
import re
import subprocess
from pathlib import Path
from zipfile import ZipFile

ABIS = {
    "arm64-v8a": {"arm64-v8a"},
    "armeabi-v7a": {"armeabi-v7a"},
    "universal": {"arm64-v8a", "armeabi-v7a"},
}
PACKAGE_ID = "io.github.isyuricunha.venaryo.tv"
FEED = "android-tv-update.json"
HASH = re.compile("[a-f0-9]{64}")
MAX_CODE = 2_100_000_000
MAX_APK_BYTES = 250 * 1024 * 1024


def require(condition, message):
    if not condition:
        raise ValueError(message)


def version_code(version):
    require(isinstance(version, str) and re.fullmatch(
        r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)", version), "Invalid stable TV version")
    major, minor, patch = map(int, version.split("."))
    require(major <= 255 and minor <= 255 and patch <= 65535, "TV version exceeds native limits")
    code = (major * 256 + minor) * 65536 + patch + 1
    require(code <= MAX_CODE, "TV version exceeds Android versionCode limit")
    return code


def filename(abi, version):
    require(abi in ABIS, "Invalid Android TV ABI")
    version_code(version)
    return f"venaryo-android-tv-{abi}-{version}.apk"


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def tool(name):
    # Use one SDK installation, never find arbitrary binaries in the checkout.
    home = Path(os.environ["ANDROID_HOME"])
    builds = sorted((p for p in (home / "build-tools").iterdir()
                     if re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", p.name) and (p / name).is_file()),
                    key=lambda p: tuple(map(int, p.name.split("."))))
    require(bool(builds), f"Missing Android SDK build tool: {name}")
    return builds[-1] / name


def verify_apk(path, abi, version):
    require(path.is_file() and not path.is_symlink() and 0 < path.stat().st_size <= MAX_APK_BYTES, "Missing or oversized APK")
    badging = subprocess.check_output([tool("aapt2"), "dump", "badging", path], text=True, timeout=90)
    package = re.findall(r"^package: name='([^']+)' versionCode='([^']+)' versionName='([^']+)'", badging, re.M)
    require(package == [(PACKAGE_ID, str(version_code(version)), version)], "Wrong Android TV APK identity/version")
    require(re.findall(r"^(?:minSdkVersion|sdkVersion):'([^']+)'$", badging, re.M) == ["24"] and
            re.findall(r"^targetSdkVersion:'([^']+)'$", badging, re.M) == ["36"],
            "Wrong Android TV minimum or target SDK")
    require(re.findall(r"^application-label:'([^']+)'", badging, re.M) == ["Venaryo TV"], "Wrong Android TV label")
    require(re.search(r"^leanback-launchable-activity:", badging, re.M), "Missing Android TV launcher")
    require(re.search(r"^[ \t]*uses-feature-not-required: name='android.hardware.touchscreen'", badging, re.M) and
            not re.search(r"^[ \t]*uses-feature: name='android.hardware.touchscreen'", badging, re.M),
            "TV must explicitly not require touchscreen")
    require(not re.search(r"^(?:application-debuggable|testOnly='[1-9][0-9]*')$", badging, re.M),
            "Android TV release must not be debuggable or test-only")
    with ZipFile(path) as archive:
        paths = archive.namelist()
        require(len(paths) == len(set(paths)) and archive.testzip() is None, "Invalid Android TV ZIP")
        actual = {m.group(1) for n in paths if (m := re.fullmatch(r"lib/([^/]+)/[^/]+\.so", n))}
        require(actual == ABIS[abi], "Wrong Android TV native ABI set")
    verified = subprocess.check_output(
        [tool("apksigner"), "verify", "--verbose", "--print-certs-pem", path], text=True, timeout=90)
    return signer_sha256(verified)


def signer_sha256(verified):
    # Build Tools 36 labels the digest "Signer #1", while 37 uses
    # scheme-specific labels. Hash the verified X.509 certificate's DER
    # bytes instead of depending on the human-readable digest report.
    counts = re.findall(r"^Number of signers:.*$", verified, re.M)
    certificates = re.findall(
        r"^-----BEGIN CERTIFICATE-----\n((?:[A-Za-z0-9+/=]+\n)+)-----END CERTIFICATE-----$",
        verified, re.M)
    require(counts == ["Number of signers: 1"] and len(certificates) == 1
            and verified.count("-----BEGIN CERTIFICATE-----") == 1
            and verified.count("-----END CERTIFICATE-----") == 1,
            "Missing or multiple Android TV signing certificates")
    try:
        der = base64.b64decode("".join(certificates[0].splitlines()), validate=True)
    except binascii.Error as exc:
        raise ValueError("Invalid Android TV signing certificate encoding") from exc
    require(bool(der), "Invalid Android TV signing certificate encoding")
    return hashlib.sha256(der).hexdigest()


def manifest_for(version, directory):
    items, signers = {}, set()
    for abi in ABIS:
        name = filename(abi, version)
        path = directory / name
        signers.add(verify_apk(path, abi, version))
        items[abi] = {"name": name, "sha256": digest(path), "size": path.stat().st_size}
    require(len(signers) == 1, "Android TV APKs have different signing certificates")
    return {"version": version, "versionCode": version_code(version), "packageId": PACKAGE_ID,
            "signerSha256": signers.pop(), "apks": items}


def validate_manifest(data, version):
    require(type(data) is dict and set(data) == {"version", "versionCode", "packageId", "signerSha256", "apks"}
            and data["version"] == version and type(data["versionCode"]) is int
            and data["versionCode"] == version_code(version) and data["packageId"] == PACKAGE_ID
            and isinstance(data["signerSha256"], str) and HASH.fullmatch(data["signerSha256"]), "Invalid Android TV feed identity")
    require(type(data["apks"]) is dict and set(data["apks"]) == set(ABIS), "Invalid Android TV feed ABI set")
    for abi, entry in data["apks"].items():
        require(type(entry) is dict and set(entry) == {"name", "sha256", "size"}
                and entry["name"] == filename(abi, version) and isinstance(entry["sha256"], str)
                and HASH.fullmatch(entry["sha256"]) and type(entry["size"]) is int and 0 < entry["size"] <= MAX_APK_BYTES,
                "Invalid Android TV feed asset")
    return data


def stage(version, source, destination):
    import shutil
    destination.mkdir(parents=True, exist_ok=False)
    for abi in ABIS:
        path = source / f"app-{abi}-release.apk"
        require(path.is_file() and not path.is_symlink() and 0 < path.stat().st_size <= MAX_APK_BYTES,
                "Missing signed Android TV build output or APK exceeds size cap")
        shutil.copyfile(path, destination / filename(abi, version))
    manifest = manifest_for(version, destination)
    (destination / FEED).write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n")
    sums = [f"{digest(destination / name)}  {name}\n" for name in names(version)]
    (destination / "SHA256SUMS").write_text("".join(sorted(sums)))
    verify_assets(version, destination)


def names(version):
    return [*[filename(abi, version) for abi in ABIS], FEED]


def verify_assets(version, directory):
    files = names(version)
    require(not directory.is_symlink() and {p.name for p in directory.iterdir()} == set(files + ["SHA256SUMS"]),
            "Expected all three signed Android TV APKs and feed")
    for name in files + ["SHA256SUMS"]:
        p = directory / name
        require(p.is_file() and not p.is_symlink() and p.stat().st_size > 0, "Invalid Android TV artifact file")
    manifest = validate_manifest(json.loads((directory / FEED).read_text()), version)
    require(manifest == manifest_for(version, directory), "Android TV feed does not match signed APKs")
    require((directory / "SHA256SUMS").read_text() ==
            "".join(sorted(f"{digest(directory / name)}  {name}\n" for name in files)), "Android TV checksums mismatch")
    return {name: ("sha256:" + digest(directory / name), (directory / name).stat().st_size) for name in files}

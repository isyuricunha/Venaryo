#!/usr/bin/env python3
"""Verify the exact APK assets advertised by the Android update feed."""
import argparse
import hashlib
import json
import lzma
from pathlib import Path

ABIS = {"arm64-v8a", "armeabi-v7a", "x86_64"}


def verify(folder, version, suffix=""):
    folder = Path(folder)
    data = json.loads((folder / "update.json").read_text())
    if data["version"] != version or type(data["versionCode"]) is not int or data["versionCode"] <= 0:
        raise ValueError("Invalid update version")
    if set(data["apks"]) != ABIS:
        raise ValueError("Update must include all supported ABIs")
    for abi, entry in data["apks"].items():
        for item, extension, opener in ((entry, ".apk", open), (entry["packed"], ".apk.xz", lzma.open)):
            expected = f"venaryo-android-{abi}{suffix}{extension}"
            if item["name"] != expected:
                raise ValueError("Unexpected APK name")
            file = folder / expected
            if not file.is_file() or file.stat().st_size != item["size"]:
                raise ValueError(f"Missing or wrong-sized APK: {expected}")
            with opener(file, "rb") as stream:
                digest = hashlib.file_digest(stream, "sha256").hexdigest()
            if digest != item["sha256"]:
                raise ValueError(f"APK checksum mismatch: {expected}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder")
    parser.add_argument("version")
    parser.add_argument("--suffix", default="")
    args = parser.parse_args()
    verify(args.folder, args.version, args.suffix)

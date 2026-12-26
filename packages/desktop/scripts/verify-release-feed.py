#!/usr/bin/env python3
"""Check the Velopack manifest and branded public aliases before uploading."""
import argparse
import hashlib
import json
from pathlib import Path

PACKAGE_ID = "venaryo-desktop"


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def verify(directory, channel, version):
    directory = Path(directory)
    canonical = f"{PACKAGE_ID}-{channel}"
    branded = f"venaryo-desktop-{channel}"

    def asset(name):
        if not isinstance(name, str) or not name or "/" in name or "\\" in name:
            raise ValueError("Invalid release asset name")
        path = directory / name
        if not path.is_file() or path.stat().st_size == 0:
            raise ValueError(f"Missing or empty release asset: {name}")
        return path

    def manifest(name):
        return json.loads(asset(name).read_text(encoding="utf-8-sig"))

    def parsed_version(value):
        parts = value.split(".")
        if len(parts) != 3 or not all(part.isdecimal() for part in parts):
            raise ValueError("Unexpected package version")
        return tuple(int(part) for part in parts)

    releases = manifest(f"releases.{channel}.json")["Assets"]
    if not any(row["Type"] == "Full" and row["Version"] == version for row in releases):
        raise ValueError("No full update package for the requested version")
    for row in releases:
        if row["PackageId"] != PACKAGE_ID or parsed_version(row["Version"]) > parsed_version(version):
            raise ValueError("Unexpected package identity or version")
        file = asset(row["FileName"])
        if file.stat().st_size != row["Size"] or digest(file) != row["SHA256"].lower():
            raise ValueError(f"Invalid update package: {file.name}")

    entries = manifest(f"assets.{channel}.json")
    for row in entries:
        asset(row["RelativeFileName"])
    asset(f"RELEASES-{channel}")
    if channel.startswith("win-"):
        pairs = [("-Setup.exe", ".exe"), ("-Portable.zip", ".zip")]
    elif channel.startswith("osx-"):
        pairs = [("-Setup.pkg", ".pkg"), ("-Portable.zip", ".zip")]
    elif channel.startswith("linux-"):
        pairs = [(".AppImage", ".AppImage")]
    else:
        raise ValueError("Unexpected platform")
    for source, extension in pairs:
        expected = digest(asset(canonical + source))
        for alias in {branded + extension}:
            if digest(asset(alias)) != expected:
                raise ValueError(f"Installer alias does not match: {alias}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory")
    parser.add_argument("channel")
    parser.add_argument("version")
    args = parser.parse_args()
    verify(args.directory, args.channel, args.version)

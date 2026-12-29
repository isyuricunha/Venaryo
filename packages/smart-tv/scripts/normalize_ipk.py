#!/usr/bin/env python3
"""Normalize unsigned, format-2 IPKs emitted by the pinned LG ares packager.

The official SDK continues to create the package/control/service manifests.
Only archive metadata and member order change here; file contents and modes
stay the same. Fail closed if a future SDK emits a different format.
"""

import gzip
import io
import os
import re
import sys
import tarfile
from pathlib import Path, PurePosixPath

MAGIC = b"!<arch>\n"
MEMBERS = (b"debian-binary", b"control.tar.gz", b"data.tar.gz")
EPOCH = 946684800  # 2000-01-01 UTC, matching the Tizen archive date.


def read_ar(data):
    if not data.startswith(MAGIC):
        raise ValueError("Expected a Debian-format webOS package")
    pos = len(MAGIC)
    for expected in MEMBERS:
        header = data[pos:pos + 60]
        if (len(header) != 60 or header[58:] != b"`\n"
                or header[:16].rstrip(b" ").rstrip(b"/") != expected
                or not re.fullmatch(rb"[0-9]+", header[48:58].strip())):
            raise ValueError("Unexpected webOS package member")
        size = int(header[48:58])
        start = pos + 60
        end = start + size
        if end > len(data) or (size % 2 and data[end:end + 1] != b"\n"):
            raise ValueError("Truncated webOS archive")
        yield expected, data[start:end]
        pos = end + size % 2
    if pos != len(data):
        raise ValueError("Unexpected extra webOS package members")


def normalized_tar(data):
    output = io.BytesIO()
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as source:
        seen = set()
        entries = sorted(source.getmembers(), key=lambda member: member.name.encode("utf-8"))
        with tarfile.open(fileobj=output, mode="w", format=tarfile.USTAR_FORMAT) as result:
            for member in entries:
                name = PurePosixPath(member.name)
                if (name.is_absolute() or ".." in name.parts or not name.parts
                        or name in seen or member.type not in (tarfile.REGTYPE, tarfile.AREGTYPE, tarfile.DIRTYPE)
                        or member.pax_headers or member.linkname):
                    raise ValueError("Unexpected webOS payload entry")
                seen.add(name)
                # Eliminate builder-specific account names and timestamps.
                # The standard USTAR writer also drops the SDK's extension
                # timestamps (atime/ctime) and writes fresh header checksums.
                member.uid = member.gid = 0
                member.uname = member.gname = "root"
                member.mtime = EPOCH
                if member.isfile():
                    with source.extractfile(member) as body:
                        result.addfile(member, body)
                else:
                    result.addfile(member)
    compressed = io.BytesIO()
    with gzip.GzipFile(
        filename="", fileobj=compressed, mode="wb", mtime=0, compresslevel=6
    ) as stream:
        stream.write(output.getvalue())
    return compressed.getvalue()


def normalize(data):
    parts = [MAGIC]
    for name, payload in read_ar(data):
        if name == b"debian-binary":
            if payload != b"2.0\n":
                raise ValueError("Unsupported Debian package format")
        else:
            payload = normalized_tar(payload)
        fields = (
            name.ljust(16),
            str(EPOCH).encode("ascii").ljust(12),
            b"0".ljust(6), b"0".ljust(6), b"100644".ljust(8),
            str(len(payload)).encode("ascii").ljust(10),
            b"`\n",
        )
        header = b"".join(fields)
        if len(header) != 60:
            raise ValueError("webOS archive member is too large")
        parts.extend((header, payload))
        if len(payload) % 2:
            parts.append(b"\n")
    return b"".join(parts)


def main():
    file = Path(sys.argv[1])
    result = normalize(file.read_bytes())
    staging = file.with_suffix(".normalized.tmp")
    try:
        staging.write_bytes(result)
        os.replace(staging, file)
    finally:
        staging.unlink(missing_ok=True)


if __name__ == "__main__":
    main()

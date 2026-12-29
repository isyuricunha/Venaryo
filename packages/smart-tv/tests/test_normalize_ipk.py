"""Exercise the official IPK envelope with synthetic unsigned SDK entries."""

import gzip
import importlib.util
import io
import tarfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    "normalize_ipk", Path(__file__).resolve().parents[1] / "scripts/normalize_ipk.py"
)
pack = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pack)


def sdk_tar(entries, account, mtime):
    tar = io.BytesIO()
    with tarfile.open(fileobj=tar, mode="w", format=tarfile.USTAR_FORMAT) as archive:
        for name, mode, body in entries:
            entry = tarfile.TarInfo(name)
            entry.uid, entry.gid = (1001, 1001) if account == "builder" else (20, 33)
            entry.uname = entry.gname = account
            entry.mode, entry.mtime = mode, mtime
            if body is None:
                entry.type = tarfile.DIRTYPE
                archive.addfile(entry)
            else:
                entry.size = len(body)
                archive.addfile(entry, io.BytesIO(body))
    return gzip.compress(tar.getvalue(), mtime=mtime)


def sdk_ipk(entries, account="builder", mtime=123456, extra=False):
    members = [
        (b"debian-binary", b"2.0\n"),
        (b"control.tar.gz", sdk_tar([("control", 0o666, b"Package: test\n")], account, mtime)),
        (b"data.tar.gz", sdk_tar(entries, account, mtime)),
    ]
    if extra:
        members.append((b"signature", b"unsigned test marker"))
    data = [pack.MAGIC]
    for name, body in members:
        data += [
            name.ljust(16), str(mtime).encode().ljust(12),
            b"1001".ljust(6), b"1001".ljust(6), b"100644".ljust(8),
            str(len(body)).encode().ljust(10), b"`\n", body,
        ]
        if len(body) % 2:
            data.append(b"\n")
    return b"".join(data)


class Normalization(unittest.TestCase):
    entries = [
        ("usr", 0o777, None),
        ("usr/palm", 0o755, None),
        ("usr/palm/service.js", 0o644, b"console.log('fixture');"),
        ("usr/palm/index.html", 0o644, b"<html>fixture</html>"),
    ]

    def test_repeated_builds_preserve_bytes_and_modes(self):
        first = pack.normalize(sdk_ipk(self.entries))
        second = pack.normalize(sdk_ipk(reversed(self.entries), "other", 98765))
        self.assertEqual(first, second)
        self.assertEqual(pack.normalize(first), first)
        members = dict(pack.read_ar(first))
        self.assertEqual(members[b"debian-binary"], b"2.0\n")
        for name in [b"control.tar.gz", b"data.tar.gz"]:
            with tarfile.open(fileobj=io.BytesIO(members[name]), mode="r:gz") as archive:
                actual = []
                for entry in archive.getmembers():
                    self.assertEqual((entry.uid, entry.gid, entry.uname, entry.gname), (0, 0, "root", "root"))
                    self.assertEqual(entry.mtime, pack.EPOCH)
                    body = archive.extractfile(entry).read() if entry.isfile() else None
                    actual.append((entry.name, entry.mode, body))
                expected = [("control", 0o666, b"Package: test\n")] if name.startswith(b"control") else self.entries
                self.assertEqual(actual, sorted(expected))

    def test_unexpected_member_or_path_is_rejected(self):
        variants = [
            sdk_ipk(self.entries, extra=True),
            sdk_ipk(self.entries)[:-4],
            sdk_ipk(self.entries + [("../outside", 0o644, b"outside")]),
            sdk_ipk(self.entries + [self.entries[0]]),
        ]
        for data in variants:
            with self.subTest(length=len(data)), self.assertRaises(ValueError):
                pack.normalize(data)


if __name__ == "__main__":
    unittest.main()

#!/usr/bin/env python3
import hashlib
import importlib.util
import json
import lzma
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("feed", Path(__file__).with_name("verify-release-feed.py"))
feed = importlib.util.module_from_spec(spec)
spec.loader.exec_module(feed)


class AndroidReleaseFeed(unittest.TestCase):
    def test_all_abis_and_modified_asset(self):
        for suffix in ("", "-nightly"):
            with self.subTest(suffix=suffix), tempfile.TemporaryDirectory() as directory:
                folder = Path(directory)
                apks = {}
                for abi in feed.ABIS:
                    base = f"venaryo-android-{abi}{suffix}.apk"
                    plain = b"APK fixture " + abi.encode()
                    packed = lzma.compress(plain)
                    (folder / base).write_bytes(plain)
                    (folder / (base + ".xz")).write_bytes(packed)
                    sha = hashlib.sha256(plain).hexdigest()
                    apks[abi] = {"name": base, "size": len(plain), "sha256": sha,
                                 "packed": {"name": base + ".xz", "size": len(packed), "sha256": sha}}
                (folder / "update.json").write_text(json.dumps({"version": "0.1.8", "versionCode": 20, "apks": apks}))
                feed.verify(folder, "0.1.8", suffix)
                abi = "arm64-v8a"
                file = folder / apks[abi]["name"]
                file.write_bytes(b"X" * file.stat().st_size)
                with self.assertRaisesRegex(ValueError, "checksum"):
                    feed.verify(folder, "0.1.8", suffix)


if __name__ == "__main__":
    unittest.main()

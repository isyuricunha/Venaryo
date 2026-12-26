#!/usr/bin/env python3
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("feed", Path(__file__).with_name("verify-release-feed.py"))
feed = importlib.util.module_from_spec(spec)
spec.loader.exec_module(feed)


class FeedContract(unittest.TestCase):
    def fixture(self, directory, channel, pairs):
        old = f"venaryo-desktop-{channel}"
        new = f"venaryo-desktop-{channel}"
        package = directory / f"venaryo-desktop-0.1.2-{channel}-full.nupkg"
        package.write_bytes(b"fixture package")
        (directory / f"releases.{channel}.json").write_text(json.dumps({"Assets": [
            {"PackageId": "venaryo-desktop", "Version": "0.1.2", "Type": "Full",
             "FileName": package.name, "Size": package.stat().st_size,
             "SHA256": feed.digest(package).upper()}
        ]}))
        entries = [{"RelativeFileName": package.name, "Type": "Full"}]
        for source, alias in pairs:
            for file in {old + source, old + alias, new + alias}:
                (directory / file).write_bytes(b"installer")
            entries.append({"RelativeFileName": old + source, "Type": "Installer"})
        (directory / f"assets.{channel}.json").write_text(json.dumps(entries))
        (directory / f"RELEASES-{channel}").write_text("fixture")
        return package

    def test_all_channels_and_manifest_names(self):
        for platform, pairs in (("win", [("-Setup.exe", ".exe"), ("-Portable.zip", ".zip")]),
                                ("osx", [("-Setup.pkg", ".pkg"), ("-Portable.zip", ".zip")]),
                                ("linux", [(".AppImage", ".AppImage")])):
            for arch in ("x64", "arm64"):
                for suffix in ("", "-nightly"):
                    channel = f"{platform}-{arch}{suffix}"
                    with self.subTest(channel=channel), tempfile.TemporaryDirectory() as folder:
                        directory = Path(folder)
                        self.fixture(directory, channel, pairs)
                        feed.verify(directory, channel, "0.1.2")
                        # Missing metadata-targeted originals used to pass publication.
                        (directory / ("venaryo-desktop-" + channel + pairs[0][0])).unlink()
                        with self.assertRaisesRegex(ValueError, "Missing"):
                            feed.verify(directory, channel, "0.1.2")

    def test_second_release_keeps_previous_full_package(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            self.fixture(directory, "linux-x64", [(".AppImage", ".AppImage")])
            previous = directory / "venaryo-desktop-0.1.1-linux-x64-full.nupkg"
            previous.write_bytes(b"previous package")
            path = directory / "releases.linux-x64.json"
            data = json.loads(path.read_text())
            data["Assets"].append({"PackageId": "venaryo-desktop", "Version": "0.1.1", "Type": "Full",
                                   "FileName": previous.name, "Size": previous.stat().st_size,
                                   "SHA256": feed.digest(previous)})
            path.write_text(json.dumps(data))
            feed.verify(directory, "linux-x64", "0.1.2")
            previous.unlink()
            with self.assertRaisesRegex(ValueError, "Missing"):
                feed.verify(directory, "linux-x64", "0.1.2")

    def test_wrong_identity_and_bad_hash_are_rejected(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            package = self.fixture(directory, "linux-x64", [(".AppImage", ".AppImage")])
            package.write_bytes(b"wrong")
            with self.assertRaisesRegex(ValueError, "Invalid update package"):
                feed.verify(directory, "linux-x64", "0.1.2")
            path = directory / "releases.linux-x64.json"
            data = json.loads(path.read_text())
            data["Assets"][0]["PackageId"] = "aiostreams-desktop"
            path.write_text(json.dumps(data))
            with self.assertRaisesRegex(ValueError, "identity"):
                feed.verify(directory, "linux-x64", "0.1.2")


if __name__ == "__main__":
    unittest.main()

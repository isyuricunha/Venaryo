#!/usr/bin/env python3
"""Offline tests of the staged desktop release transaction."""
import copy
import importlib.util
import json
import shutil
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("publisher", Path(__file__).with_name("release-publication.py"))
pub = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pub)


class FakeGithub:
    repo = "isyuricunha/Venaryo"
    sha = "a" * 40

    def __init__(self):
        self.releases = {}
        self.writes = []
        self.bytes = {}
        self.fail = None

    def release(self, tag):
        return copy.deepcopy(self.releases.get(tag))

    def assets(self, release):
        return {} if release is None else copy.deepcopy(release["assets"])

    def guard_tag(self, tag):
        pass

    def same_sha(self, release, tag):
        return release["sha"] == self.sha

    def download(self, tag, directory):
        for name, data in self.bytes[tag].items():
            (directory / name).write_bytes(data)

    def create(self, tag, title, notes):
        if tag in self.releases:
            raise ValueError("release exists")
        self.writes.append(("create", tag, title))
        self.releases[tag] = dict(name=title, draft=True, assets={}, sha=self.sha)
        self.bytes[tag] = {}

    def upload(self, tag, file, replace=False):
        self.writes.append(("upload", tag, file.name))
        if self.fail == (tag, file.name):
            raise RuntimeError("simulated GitHub upload failure")
        assets = self.releases[tag]["assets"]
        if file.name in assets and not replace:
            raise ValueError("asset exists")
        if replace and tag.startswith("desktop-v"):
            raise AssertionError("immutable archive overwritten")
        assets[file.name] = "sha256:" + pub.verify_feed.digest(file)
        self.bytes.setdefault(tag, {})[file.name] = file.read_bytes()

    def finish(self, tag, title, notes):
        self.writes.append(("finish", tag, title))
        self.releases[tag].update(name=title, draft=False)


class DesktopPublication(unittest.TestCase):
    archive = "desktop-v0.1.20"
    feed = "venaryo-desktop"
    version = "0.1.20"

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.staged = self.root / "staged"
        self.staged.mkdir()
        self.template = self.root / "template.md"
        self.template.write_text("@BASE@/file@SUFFIX@")
        self.client = FakeGithub()
        self.old_archive = None
        for channel in pub.CHANNELS:
            build = self.root / channel
            build.mkdir()
            stem = "venaryo-desktop-" + channel
            payloads = []
            for version in (self.version, "0.1.19"):
                name = f"venaryo-desktop-{version}-{channel}-full.nupkg"
                path = build / name
                path.write_bytes(name.encode())
                payloads.append(dict(PackageId="venaryo-desktop", Type="Full",
                                     Version=version, FileName=name, Size=path.stat().st_size,
                                     SHA256=pub.verify_feed.digest(path)))
            (build / ("releases." + channel + ".json")).write_text(json.dumps({"Assets": payloads}))
            (build / ("RELEASES-" + channel)).write_text("fixture")
            if channel.startswith("win"):
                pairs = [("-Setup.exe", ".exe"), ("-Portable.zip", ".zip")]
            elif channel.startswith("osx"):
                pairs = [("-Setup.pkg", ".pkg"), ("-Portable.zip", ".zip")]
            else:
                pairs = [(".AppImage", ".AppImage")]
                deb = self.staged / ("desktop-stage-deb-" + channel)
                deb.mkdir()
                (deb / (stem + ".deb")).write_bytes(b"mock deb")
            assets = []
            for canonical, alias in pairs:
                data = (stem + canonical).encode()
                (build / (stem + canonical)).write_bytes(data)
                (build / (stem + alias)).write_bytes(data)
                assets.append(dict(RelativeFileName=stem + canonical))
            (build / ("assets." + channel + ".json")).write_text(json.dumps(assets))
            # Unreferenced files in the original output are not staged.
            (build / "unused").write_bytes(b"unused")
            pub.stage(build, self.staged / ("desktop-stage-" + channel), channel, self.version)

    def publish(self):
        pub.publish(self.client, self.staged, self.version, "stable", self.archive, self.template, self.root)

    def test_complete_archive_precedes_rolling_payloads_and_pointers(self):
        self.publish()
        events = self.client.writes
        archive_done = next(i for i, event in enumerate(events) if event[:2] == ("finish", self.archive))
        rolling = events[archive_done + 1:]
        self.assertEqual(rolling[0][:2], ("create", self.feed))
        self.assertEqual(rolling[-1][:2], ("finish", self.feed))
        seen_descriptor = False
        for event in rolling[1:-1]:
            self.assertEqual(event[:2], ("upload", self.feed))
            if event[2].startswith(("assets.", "releases.", "RELEASES-")):
                seen_descriptor = True
            else:
                self.assertFalse(seen_descriptor)
        expected = pub.collect(self.staged, self.version, "")
        self.assertEqual(set(expected), set(self.client.releases[self.archive]["assets"]))
        self.assertEqual(set(expected), set(self.client.releases[self.feed]["assets"]))
        self.assertFalse(self.client.releases[self.archive]["draft"])
        self.assertFalse(self.client.releases[self.feed]["draft"])

    def test_missing_or_corrupt_channel_never_writes(self):
        bad = self.staged / "desktop-stage-win-x64" / "venaryo-desktop-win-x64.exe"
        original = bad.read_bytes()
        bad.write_bytes(b"corrupt")
        with self.assertRaises(ValueError):
            self.publish()
        self.assertEqual(self.client.writes, [])
        bad.write_bytes(original)
        (self.staged / "desktop-stage-deb-linux-arm64" / "venaryo-desktop-linux-arm64.deb").unlink()
        with self.assertRaises(ValueError):
            self.publish()
        self.assertEqual(self.client.writes, [])

    def test_stale_feed_and_wrong_archive_commit_do_not_write(self):
        self.client.releases[self.feed] = dict(name="Venaryo Desktop v0.1.21", draft=False, assets={}, sha=self.client.sha)
        with self.assertRaisesRegex(ValueError, "newer version"):
            self.publish()
        self.assertEqual(self.client.writes, [])
        self.client.releases.clear()
        self.client.releases[self.archive] = dict(name="archive", draft=False, assets={}, sha="b" * 40)
        with self.assertRaisesRegex(ValueError, "different commit"):
            self.publish()
        self.assertEqual(self.client.writes, [])

    def test_staged_newer_package_rejects_older_promotion(self):
        self.client.releases[self.feed] = dict(
            name="Venaryo Desktop v0.1.19", draft=False,
            assets={"venaryo-desktop-0.1.21-win-x64-full.nupkg": "sha256:already-staged"},
            sha=self.client.sha)
        with self.assertRaisesRegex(ValueError, "newer desktop version"):
            self.publish()
        self.assertEqual(self.client.writes, [])

    def test_archive_conflict_and_rolling_nupkg_conflict_do_not_write(self):
        self.publish()
        self.client.writes.clear()
        name = "venaryo-desktop-0.1.20-win-x64-full.nupkg"
        self.client.releases[self.archive]["assets"][name] = "sha256:bad"
        with self.assertRaisesRegex(ValueError, "authoritative GitHub archive digest|Published archive digest mismatch"):
            self.publish()
        self.assertEqual(self.client.writes, [])
        self.client.releases[self.archive]["assets"][name] = self.client.releases[self.feed]["assets"][name]
        self.client.releases[self.feed]["assets"][name] = "sha256:bad"
        with self.assertRaisesRegex(ValueError, "feed package bytes differ"):
            self.publish()
        self.assertEqual(self.client.writes, [])

    def test_retry_reuses_archive_and_completes_failed_promotion(self):
        self.client.fail = (self.feed, "releases.linux-x64.json")
        with self.assertRaisesRegex(RuntimeError, "simulated"):
            self.publish()
        self.assertFalse(self.client.releases[self.archive]["draft"])
        self.assertTrue(self.client.releases[self.feed]["draft"])
        self.client.writes.clear()
        self.client.fail = None
        self.publish()
        self.assertFalse(self.client.releases[self.feed]["draft"])
        self.assertTrue(all(event[1] == self.feed for event in self.client.writes))
        self.assertEqual(self.client.releases[self.feed]["assets"], self.client.releases[self.archive]["assets"])

    def test_retry_resumes_matching_draft_archive_before_any_rolling_write(self):
        self.client.fail = (self.archive, "releases.linux-x64.json")
        with self.assertRaisesRegex(RuntimeError, "simulated"):
            self.publish()
        self.assertTrue(self.client.releases[self.archive]["draft"])
        self.assertNotIn(self.feed, self.client.releases)
        self.client.fail = None
        self.publish()
        self.assertFalse(self.client.releases[self.archive]["draft"])
        self.assertFalse(self.client.releases[self.feed]["draft"])

    def test_rebuild_conflict_and_expired_artifacts_use_original_archive(self):
        self.client.fail = (self.feed, "releases.linux-x64.json")
        with self.assertRaises(RuntimeError):
            self.publish()
        original = copy.deepcopy(self.client.releases[self.archive]["assets"])
        self.client.writes.clear()
        self.client.fail = None
        # Simulate rerun-all producing different bytes. Do not even inspect them.
        (self.staged / "desktop-stage-win-x64" / "venaryo-desktop-win-x64.exe").write_bytes(b"rebuilt bytes")
        self.assertTrue(pub.preflight(self.client, self.version, "stable", self.archive))
        self.publish()
        self.assertEqual(self.client.releases[self.feed]["assets"], original)
        self.assertTrue(all(event[1] != self.archive for event in self.client.writes))
        # Simulate rerun-failed after all Actions artifacts expired.
        shutil.rmtree(self.staged)
        self.client.writes.clear()
        self.publish()
        self.assertEqual(self.client.releases[self.feed]["assets"], original)
        self.assertTrue(all(event[1] != self.archive for event in self.client.writes))

    def test_draft_mismatch_requires_original_stage_and_never_changes_feed(self):
        self.client.fail = (self.archive, "releases.linux-x64.json")
        with self.assertRaises(RuntimeError):
            self.publish()
        self.client.fail = None
        self.client.writes.clear()
        # The draft's uploaded assets no longer match; do not silently replace.
        self.client.releases[self.archive]["assets"]["RELEASES-win-x64"] = "sha256:bad"
        with self.assertRaisesRegex(ValueError, "original staged artifacts"):
            self.publish()
        self.assertNotIn(self.feed, self.client.releases)
        self.assertEqual(self.client.writes, [])

    def test_archive_download_tampering_blocks_without_feed_writes(self):
        self.publish()
        self.client.writes.clear()
        self.client.bytes[self.archive]["venaryo-desktop-win-x64.exe"] = b"tampered"
        with self.assertRaisesRegex(ValueError, "digest mismatch"):
            self.publish()
        self.assertEqual(self.client.writes, [])

    def test_existing_feed_title_waits_until_all_descriptors_succeed(self):
        self.client.releases[self.feed] = dict(name="Venaryo Desktop v0.1.19", draft=False, assets={}, sha=self.client.sha)
        self.client.fail = (self.feed, "releases.linux-x64.json")
        with self.assertRaises(RuntimeError):
            self.publish()
        self.assertEqual(self.client.releases[self.feed]["name"], "Venaryo Desktop v0.1.19")
        self.assertFalse(self.client.releases[self.archive]["draft"])
        self.client.fail = None
        self.publish()
        self.assertEqual(self.client.releases[self.feed]["name"], "Venaryo Desktop v0.1.20")


if __name__ == "__main__":
    unittest.main()

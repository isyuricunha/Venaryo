#!/usr/bin/env python3
"""Offline tests of the staged desktop release transaction."""
import copy
import importlib.util
import json
import shutil
import subprocess
import time
import tempfile
import unittest
from unittest.mock import patch
from datetime import datetime, timezone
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
        self.asset_dates = {}

    def release(self, tag):
        return copy.deepcopy(self.releases.get(tag))

    def assets(self, release):
        return {} if release is None else copy.deepcopy(release["assets"])

    def asset_records(self, release):
        return {name: dict(id=i+1, digest=digest,
                          updated_at=self.asset_dates.get(name, "2020-01-01T00:00:00Z"))
                for i, (name, digest) in enumerate(sorted(self.assets(release).items()))}

    def list_releases(self):
        return [dict(release, tag_name=tag) for tag, release in self.releases.items()]

    def prune(self, feed, expected, names):
        if pub.asset_signature(self.asset_records(self.release(feed))) != pub.asset_signature(expected):
            raise ValueError("Rolling changed")
        for name in names:
            self.writes.append(("prune", feed, name))
            del self.releases[feed]["assets"][name]
            self.bytes.get(feed, {}).pop(name, None)

    def guard_tag(self, tag):
        pass

    def reserve_tag(self, tag):
        self.guard_tag(tag)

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
        if replace and tag.startswith("desktop-v") and not self.releases[tag]["draft"]:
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

    def test_ordered_release_reuses_exact_archive(self):
        self.archive = "venaryo-v1.19.0.20261226184500-desktop-v" + self.version
        self.publish()
        self.assertTrue(pub.preflight(self.client, self.version, "stable", self.archive))
        self.assertEqual(set(self.client.releases), {self.archive, self.feed})
        with self.assertRaises(ValueError):
            pub.validate_identity(self.version, "stable", self.archive.replace("desktop", "android"))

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
        self.assertEqual(self.client.releases[self.archive]["name"], "Venaryo Desktop v0.1.20")
        self.assertEqual(self.client.releases[self.feed]["name"], "Venaryo Desktop - Updates (v0.1.20)")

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

    def test_private_same_sha_draft_mismatch_is_repaired(self):
        self.client.fail = (self.archive, "releases.linux-x64.json")
        with self.assertRaises(RuntimeError):
            self.publish()
        self.client.fail = None
        self.client.writes.clear()
        name = "RELEASES-win-x64"
        self.client.releases[self.archive]["assets"][name] = "sha256:bad"
        self.client.bytes[self.archive][name] = b"rebuilt"
        self.publish()
        self.assertFalse(self.client.releases[self.archive]["draft"])
        self.assertEqual(self.client.releases[self.feed]["assets"], self.client.releases[self.archive]["assets"])
        finish = next(i for i,event in enumerate(self.client.writes) if event[:2] == ("finish",self.archive))
        self.assertTrue(all(event[1] == self.archive for event in self.client.writes[:finish]))

    def test_wrong_sha_draft_is_not_repaired(self):
        self.client.releases[self.archive] = dict(name="archive", draft=True, assets={}, sha="b"*40)
        with self.assertRaisesRegex(ValueError, "different commit"):
            self.publish()
        self.assertEqual(self.client.writes, [])

    def test_rolling_retention_preserves_all_references_and_archived_bytes(self):
        now = datetime(2026,12,26,tzinfo=timezone.utc)
        old = "venaryo-desktop-0.1.1-win-x64-full.nupkg"
        descriptor = "releases.win-x64.json"
        old_digest = "sha256:" + "a"*64
        meta_digest = "sha256:" + "b"*64
        old_stamp = "2026-10-01T00:00:00Z"
        for version, assets in (("0.1.1",{old:old_digest}),
                                ("0.1.18",{descriptor:meta_digest}),
                                ("0.1.19",{descriptor:meta_digest})):
            self.client.releases["desktop-v"+version] = dict(name=version,draft=False,assets=assets,
                sha=self.client.sha,published_at=old_stamp)
        self.client.releases[self.feed] = dict(name="Venaryo Desktop v0.1.19",draft=False,
            assets={old:old_digest,descriptor:meta_digest},sha=self.client.sha)
        def planned(files=None, limit=1000):
            return pub.retention_plan(self.client,self.client.release(self.feed),files or {"new.nupkg":None},
                                      self.version,"",now,limit)[1]
        self.assertEqual(planned(),[old])
        self.client.asset_dates[old] = "2026-12-20T00:00:00Z"
        self.assertEqual(planned(),[])
        del self.client.asset_dates[old]
        self.client.releases["desktop-v0.1.1"]["assets"][old] = "sha256:" + "c"*64
        self.assertEqual(planned(),[])
        self.client.releases["desktop-v0.1.1"]["assets"][old] = old_digest
        self.client.releases["desktop-v0.1.1"]["draft"] = True
        self.assertEqual(planned(),[])
        self.client.releases["desktop-v0.1.1"]["draft"] = False
        self.assertEqual(planned({old:None,"new.nupkg":None}),[])
        self.client.releases["desktop-v0.1.2"] = dict(name="recent",draft=False,
            assets={old:old_digest},sha=self.client.sha,published_at="2026-12-20T00:00:00Z")
        self.assertEqual(planned(),[])
        del self.client.releases["desktop-v0.1.2"]
        self.client.releases[self.feed]["assets"][descriptor] = "sha256:" + "d"*64
        self.assertEqual(planned(),[])
        with self.assertRaisesRegex(ValueError,"asset limit"):
            planned(limit=2)
        self.assertEqual(self.client.writes, [])

    def test_archive_then_prune_only_verified_rolling_copy(self):
        self.publish()
        # Simulate an older archived package no longer referenced by any visible descriptor.
        old = "venaryo-desktop-0.1.1-win-x64-full.nupkg"
        old_digest = "sha256:" + "a"*64
        self.client.releases["desktop-v0.1.1"] = dict(name="old",draft=False,assets={old:old_digest},
            sha=self.client.sha,published_at="2020-01-01T00:00:00Z")
        self.client.releases["desktop-v0.1.18"] = dict(name="previous",draft=False,assets={},
            sha=self.client.sha,published_at="2020-01-01T00:00:00Z")
        self.client.releases["desktop-v0.1.19"] = dict(name="previous",draft=False,assets={},
            sha=self.client.sha,published_at="2020-01-01T00:00:00Z")
        self.client.releases[self.feed]["assets"][old] = old_digest
        self.client.writes.clear()
        self.publish()
        self.assertNotIn(old,self.client.releases[self.feed]["assets"])
        self.assertEqual(self.client.releases["desktop-v0.1.1"]["assets"][old],old_digest)

    def test_exact_remote_tag_prevents_wrong_archive(self):
        current, other = "a"*40, "b"*40
        repo = pub.Github("isyuricunha/Venaryo",current,False)
        tag = "desktop-v1.2.3"
        ref = "refs/tags/" + tag
        with patch.object(pub,"gh",return_value=json.dumps([{"ref":ref,"object":{"sha":other,"type":"commit"}}])):
            with self.assertRaisesRegex(ValueError,"different commit"):
                repo.reserve_tag(tag)
        # Exact ref is missing; atomic reservation then verifies it.
        with patch.object(pub,"gh",side_effect=["[]","{}",json.dumps([{"ref":ref,"object":{"sha":current,"type":"commit"}}])]) as gh:
            repo.reserve_tag(tag)
            self.assertIn("POST",gh.call_args_list[1].args)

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
        self.assertEqual(self.client.releases[self.feed]["name"], "Venaryo Desktop - Updates (v0.1.20)")


    def test_title_migration_reuses_archive_without_replacing_assets(self):
        self.publish()
        self.client.releases[self.feed]["name"] = "Venaryo Desktop v0.1.20"
        archived = copy.deepcopy(self.client.releases[self.archive])
        current = copy.deepcopy(self.client.releases[self.feed]["assets"])
        self.client.writes.clear()
        shutil.rmtree(self.staged)
        self.publish()
        self.assertEqual(self.client.releases[self.archive], archived)
        self.assertEqual(self.client.releases[self.feed]["assets"], current)
        self.assertEqual(self.client.writes, [("finish", self.feed,
            "Venaryo Desktop - Updates (v0.1.20)")])

    def test_title_guards_accept_legacy_and_new_but_enforce_exact_channel(self):
        cases = [
            ("", "Venaryo Desktop v0.1.20", "Venaryo Desktop - Updates (v0.1.20)"),
            ("-nightly", "Venaryo Desktop v0.1.20 nightly", "Venaryo Desktop - Nightly Channel (v0.1.20)"),
        ]
        for suffix, legacy, current in cases:
            with self.subTest(channel=suffix):
                self.assertEqual(pub.rolling_title(self.version, suffix), current)
                for title in (legacy, current):
                    self.assertEqual(pub.rolling_version(title, suffix), self.version)
                    pub.feed_guard({"name": title}, self.version, suffix)
                    with self.assertRaisesRegex(ValueError, "unexpected identity or newer version"):
                        pub.feed_guard({"name": title}, "0.1.19", suffix)
                    other = "-nightly" if suffix == "" else ""
                    with self.assertRaisesRegex(ValueError, "unexpected identity or newer version"):
                        pub.feed_guard({"name": title}, self.version, other)
                for title in (current + " extra", "Venaryo Android - Stable Channel (v0.1.20)", None):
                    with self.assertRaisesRegex(ValueError, "unexpected identity or newer version"):
                        pub.feed_guard({"name": title}, self.version, suffix)
        self.assertEqual(pub.validate_identity(self.version, "stable", self.archive),
                         ("", self.feed, "Venaryo Desktop v0.1.20"))
        self.assertEqual(pub.validate_identity(self.version, "nightly", self.archive + "-nightly"),
                         ("-nightly", self.feed + "-nightly", "Venaryo Desktop v0.1.20 nightly"))

    def test_rolling_title_retention_preserves_current_descriptor_closure(self):
        old = "venaryo-desktop-0.1.1-win-x64-full.nupkg"
        protected = "venaryo-desktop-0.1.2-win-x64-full.nupkg"
        descriptor = "releases.win-x64.json"
        old_digest = "sha256:" + "a"*64
        protected_digest = "sha256:" + "b"*64
        meta_digest = "sha256:" + "c"*64
        old_stamp = "2026-10-01T00:00:00Z"
        for version, assets in (
            ("0.1.1", {old: old_digest}), ("0.1.2", {protected: protected_digest}),
            ("0.1.18", {}), ("0.1.19", {}),
            (self.version, {descriptor: meta_digest, protected: protected_digest}),
        ):
            self.client.releases["desktop-v"+version] = dict(name=version, draft=False,
                assets=assets, sha=self.client.sha, published_at=old_stamp)
        for title in ("Venaryo Desktop v0.1.20", "Venaryo Desktop - Updates (v0.1.20)"):
            self.client.releases[self.feed] = dict(name=title, draft=False, sha=self.client.sha,
                assets={old: old_digest, protected: protected_digest, descriptor: meta_digest})
            planned = pub.retention_plan(self.client, self.client.release(self.feed), {"new.nupkg": None},
                self.version, "", datetime(2026, 12, 26, tzinfo=timezone.utc))[1]
            self.assertEqual(planned, [old])
        self.assertEqual(self.client.writes, [])


class DesktopRestTransport(unittest.TestCase):
    repo_name = 'isyuricunha/Venaryo'
    sha = 'a' * 40
    feed = 'venaryo-desktop'

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.notes = self.root / 'notes.md'
        self.notes.write_text('release notes')
        self.file = self.root / 'venaryo-desktop-win-x64.exe'
        self.file.write_bytes(b'fixture')
        self.content_digest = 'sha256:' + pub.verify_feed.digest(self.file)
        self.title = 'Venaryo Desktop v0.1.20'
        self.release = dict(id=73, tag_name=self.feed, target_commitish=self.sha,
                            draft=True, name=self.title, prerelease=False)
        self.client = pub.Github(self.repo_name, self.sha, False)
        self.endpoint = f'repos/{self.repo_name}/releases'

    def test_created_id_visible_late_without_listing_or_duplicate_post(self):
        absent = subprocess.CalledProcessError(1, ['gh'], stderr='gh: Not Found (HTTP 404)')
        uploaded = dict(id=74, name=self.file.name, digest=self.content_digest,
                        size=self.file.stat().st_size, state='uploaded')
        finished = dict(self.release, draft=False)
        responses = [json.dumps(self.release), absent, json.dumps(self.release),
                     json.dumps(self.release), json.dumps([[]]), json.dumps(uploaded),
                     json.dumps([[]]), json.dumps([[uploaded]]), json.dumps(self.release),
                     json.dumps(finished), json.dumps(self.release), json.dumps(finished)]
        with patch.object(pub, 'gh', side_effect=responses) as command:
            with patch.object(time, 'sleep') as sleep:
                self.client.create(self.feed, self.title, self.notes)
                self.client.upload(self.feed, self.file)
                self.client.finish(self.feed, self.title, self.notes)
            self.assertEqual(sleep.call_count, 3)
        calls = [call.args for call in command.call_args_list]
        self.assertEqual(calls[0][:4], ('api', '--method', 'POST', self.endpoint))
        self.assertIn('draft=true', calls[0])
        self.assertIn('make_latest=false', calls[0])
        self.assertEqual(calls[1], ('api', self.endpoint + '/73'))
        binary = [call for call in calls if call[:3] == ('api', '--method', 'POST')][1]
        self.assertEqual(binary[3], 'https://uploads.github.com/' + self.endpoint + '/73/assets?name=' + self.file.name)
        self.assertIn('Content-Type: application/octet-stream', binary)
        self.assertIn(f'Content-Length: {self.file.stat().st_size}', binary)
        self.assertEqual(binary[-2:], ('--input', str(self.file)))
        edits = [call for call in calls if call[:3] == ('api', '--method', 'PATCH')]
        self.assertEqual(len(edits), 1)
        self.assertEqual(edits[0][3], self.endpoint + '/73')
        self.assertIn('draft=false', edits[0])
        self.assertNotIn(self.endpoint + '?per_page=100', [call[-1] for call in calls])

    def test_interrupted_rolling_draft_pins_id_from_listing_and_replaces_only_matching_asset(self):
        old = dict(id=91, name=self.file.name, digest='sha256:' + '0'*64)
        new = dict(id=92, name=self.file.name, digest=self.content_digest,
                   size=self.file.stat().st_size, state='uploaded')
        responses = [json.dumps([[self.release]]), json.dumps(self.release),
                     json.dumps([[old]]), '', json.dumps([[old]]), json.dumps([[]]),
                     json.dumps(new), json.dumps([[new]])]
        with patch.object(pub, 'gh', side_effect=responses) as command:
            with patch.object(time, 'sleep') as sleep:
                self.assertEqual(self.client.release(self.feed)['id'], 73)
                self.client.upload(self.feed, self.file, replace=True)
            sleep.assert_called_once_with(1)
        calls = [call.args for call in command.call_args_list]
        self.assertEqual(calls[3], ('api', '--method', 'DELETE', self.endpoint + '/assets/91'))
        self.assertTrue(calls[6][3].startswith('https://uploads.github.com/' + self.endpoint + '/73/assets?name='))
        self.assertEqual(sum(call[:3] == ('api', '--method', 'POST') for call in calls), 1)

    def test_create_timeout_never_repeats_post_or_uploads(self):
        missing = subprocess.CalledProcessError(1, ['gh'], stderr='gh: Not Found (HTTP 404)')
        with patch.object(pub, 'gh', side_effect=[json.dumps(self.release)] + [missing]*6) as command:
            with patch.object(time, 'sleep') as sleep:
                with self.assertRaisesRegex(ValueError, 'not visible'):
                    self.client.create(self.feed, self.title, self.notes)
            self.assertEqual(sleep.call_count, 5)
        self.assertEqual(sum(c.args[:3] == ('api', '--method', 'POST') for c in command.call_args_list), 1)
        self.assertEqual(command.call_count, 7)

    def test_wrong_id_and_public_archive_never_mutated(self):
        with patch.object(pub, 'gh', side_effect=[json.dumps([[self.release]]), json.dumps(dict(self.release, id=99))]) as command:
            self.client.release(self.feed)
            with self.assertRaisesRegex(ValueError, 'ID changed'):
                self.client.release(self.feed)
            self.assertEqual(command.call_count, 2)
        archive = 'desktop-v0.1.20'
        published = dict(self.release, tag_name=archive, draft=False)
        with patch.object(pub, 'gh', side_effect=[json.dumps([[published]]), json.dumps(published)]) as command:
            with self.assertRaisesRegex(ValueError, 'published desktop archive'):
                self.client.upload(archive, self.file, replace=True)
            with self.assertRaisesRegex(ValueError, 'published desktop archive'):
                self.client.finish(archive, self.title, self.notes)
            self.assertEqual(command.call_count, 2)

    def test_upload_rejects_wrong_digest_or_id(self):
        good = dict(id=74, name=self.file.name, digest=self.content_digest,
                    size=self.file.stat().st_size, state='uploaded')
        # Neither an inconsistent upload response nor a different visible asset
        # may be mistaken for the bytes selected by the verified staging step.
        for response, visible in ((dict(good, digest='sha256:' + '0'*64), None),
                                  (good, dict(good, id=75))):
            client = pub.Github(self.repo_name, self.sha, False)
            responses = [json.dumps([[self.release]]), json.dumps([[]]), json.dumps(response)]
            if visible is not None:
                responses.append(json.dumps([[visible]]))
            with patch.object(pub, 'gh', side_effect=responses) as command:
                with self.assertRaisesRegex(ValueError, 'asset returned|identity or digest changed'):
                    client.upload(self.feed, self.file)
                self.assertEqual(sum(c.args[:3] == ('api', '--method', 'POST') for c in command.call_args_list), 1)
                self.assertFalse(any(c.args[:3] == ('api', '--method', 'PATCH') for c in command.call_args_list))


if __name__ == "__main__":
    unittest.main()

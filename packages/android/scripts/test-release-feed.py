#!/usr/bin/env python3
import hashlib
import importlib.util
import json
import lzma
import tempfile
import unittest
from unittest.mock import patch
import subprocess
from pathlib import Path

spec = importlib.util.spec_from_file_location("feed", Path(__file__).with_name("verify-release-feed.py"))
feed = importlib.util.module_from_spec(spec)
spec.loader.exec_module(feed)


def fixture(folder, version, code, suffix=""):
    folder.mkdir(parents=True, exist_ok=True)
    apks = {}
    for abi in feed.ABIS:
        name, _ = feed.names(abi, version, code, suffix)
        raw = f"{abi}-{version}-{code}".encode()
        packed = lzma.compress(raw)
        (folder / name).write_bytes(raw)
        (folder / (name + ".xz")).write_bytes(packed)
        sha = hashlib.sha256(raw).hexdigest()
        apks[abi] = {"name": name, "size": len(raw), "sha256": sha,
                     "packed": {"name": name + ".xz", "size": len(packed), "sha256": sha}}
    (folder / "update.json").write_text(json.dumps(
        {"version": version, "versionCode": code, "apks": apks}))
    return feed.make_immutable(folder, version, suffix)


class FakeRepo:
    def __init__(self):
        self.rows, self.events, self.failed = {}, [], None
        self.sha = "abc"

    def release(self, tag):
        if tag not in self.rows:
            return None
        title, contents, sha, draft = self.rows[tag]
        return {"name": title, "draft": draft, "target_commitish": sha, "assets": {name: {"size": len(raw),
                "digest": "sha256:" + hashlib.sha256(raw).hexdigest()} for name, raw in contents.items()}}

    def assert_tag(self, tag, exists=True):
        if tag in self.rows and self.rows[tag][2] != self.sha:
            raise ValueError("Archive tag mismatch")

    def reserve_tag(self, tag):
        self.assert_tag(tag, exists=False)

    def download(self, tag, folder):
        for name, raw in self.rows[tag][1].items():
            (folder / name).write_bytes(raw)

    def manifest(self, tag):
        return self.rows[tag][1]["update.json"].decode()

    def create(self, tag, title, notes, paths, suffix):
        self.events.append(("create", tag))
        self.rows[tag] = [title, {p.name: p.read_bytes() for p in paths}, self.sha, True]

    def upload(self, tag, path, clobber=False):
        if self.failed in (path.name, (tag, path.name)):
            self.failed = None
            raise RuntimeError("Interrupted")
        contents = self.rows[tag][1]
        assert clobber or path.name not in contents
        self.events.append(("upload", path.name))
        contents[path.name] = path.read_bytes()

    def edit(self, tag, title, notes, suffix):
        self.rows[tag][0] = title
        self.rows[tag][3] = False
        self.events.append(("title", title))


class AndroidReleaseFeed(unittest.TestCase):
    def test_all_abis_and_modified_asset(self):
        for suffix in ("", "-nightly"):
            with self.subTest(suffix=suffix), tempfile.TemporaryDirectory() as directory:
                folder = Path(directory)
                data = fixture(folder, "0.1.8", 20, suffix)
                feed.verify(folder, "0.1.8", suffix)
                file = folder / data["apks"]["arm64-v8a"]["name"]
                file.write_bytes(b"X" * file.stat().st_size)
                with self.assertRaisesRegex(ValueError, "checksum"):
                    feed.verify(folder, "0.1.8", suffix)

    def test_interruption_resume_keeps_old_manifest_valid(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            repo = FakeRepo()
            tag = "venaryo-android"
            older = fixture(root / "old", "0.1.1", 20)
            feed.publish(repo, root / "old", "venaryo-android-v0.1.1", tag, "0.1.1", "",
                         "Venaryo Android v0.1.1", "archive notes", "feed notes")
            old_archive = older["archiveTag"]
            old_assets = dict(repo.rows[old_archive][1])
            newer = fixture(root / "new", "0.1.2", 21)
            repo.failed = (tag, "update.json")
            with self.assertRaisesRegex(RuntimeError, "Interrupted"):
                feed.publish(repo, root / "new", "venaryo-android-v0.1.2", tag, "0.1.2", "",
                             "Venaryo Android v0.1.2", "archive notes", "feed notes")
            self.assertEqual(json.loads(repo.manifest(tag)), older)
            for item in older["apks"].values():
                for entry in (item, item["packed"]):
                    self.assertEqual(repo.rows[old_archive][1][entry["name"]], old_assets[entry["name"]])
            # A clean runner must reuse the archived versionCode and exact APK bytes.
            resumed, code = feed.prepare(repo, root / "retry", "venaryo-android-v0.1.2", tag, "0.1.2", "")
            self.assertTrue(resumed)
            self.assertEqual(code, 21)
            self.assertEqual(feed.verify(root / "retry", "0.1.2"), newer)
            feed.publish(repo, root / "retry", "venaryo-android-v0.1.2", tag, "0.1.2", "",
                         "Venaryo Android v0.1.2", "archive notes", "feed notes")
            self.assertEqual(json.loads(repo.manifest(tag)), newer)
            self.assertEqual(repo.events[-2:], [("upload", "update.json"), ("title", "Venaryo Android v0.1.2")])
            # A complete rerun uploads nothing.
            before = len(repo.events)
            feed.publish(repo, root / "retry", "venaryo-android-v0.1.2", tag, "0.1.2", "",
                         "Venaryo Android v0.1.2", "archive notes", "feed notes")
            self.assertEqual(repo.events[before:], [("title", "Venaryo Android v0.1.2")])
            with self.assertRaisesRegex(ValueError, "newer"):
                feed.prepare(repo, root / "stale", "venaryo-android-v0.1.1", tag, "0.1.1", "")
            repo.sha = "wrong"
            with self.assertRaisesRegex(ValueError, "tag mismatch"):
                feed.prepare(repo, root / "wrong", "venaryo-android-v0.1.2", tag, "0.1.2", "")

    def test_interrupted_archive_draft_can_resume_without_feeding_partial_release(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            repo = FakeRepo()
            tag, archive, v = "venaryo-android", "venaryo-android-v0.1.1", "0.1.1"
            data = fixture(root / "first", v, 20)
            repo.failed = data["apks"]["arm64-v8a"]["packed"]["name"]
            with self.assertRaisesRegex(RuntimeError, "Interrupted"):
                feed.publish(repo, root / "first", archive, tag, v, "",
                             "Venaryo Android v" + v, "archive", "feed")
            self.assertTrue(repo.release(archive)["draft"])
            self.assertIsNone(repo.release(tag))
            resumed, code = feed.prepare(repo, root / "retry", archive, tag, v, "")
            self.assertFalse(resumed)
            self.assertEqual(code, 20)
            fixture(root / "retry", v, code)
            feed.publish(repo, root / "retry", archive, tag, v, "",
                         "Venaryo Android v" + v, "archive", "feed")
            self.assertFalse(repo.release(archive)["draft"])
            self.assertFalse(repo.release(tag)["draft"])

    def test_immutable_conflict_and_archive_digest(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            tag = "venaryo-android"
            repo = FakeRepo()
            old = fixture(root / "old", "0.1.1", 20)
            feed.publish(repo, root / "old", "venaryo-android-v0.1.1", tag, "0.1.1", "",
                         "Venaryo Android v0.1.1", "archive", "feed")
            new = fixture(root / "new", "0.1.2", 21)
            conflict = new["apks"]["arm64-v8a"]["name"]
            repo.failed = (tag, "update.json")
            with self.assertRaisesRegex(RuntimeError, "Interrupted"):
                feed.publish(repo, root / "new", "venaryo-android-v0.1.2", tag, "0.1.2", "",
                             "Venaryo Android v0.1.2", "archive", "feed")
            archived = repo.rows[new["archiveTag"]][1]
            correct = archived[conflict]
            archived[conflict] = b"bad"
            with self.assertRaisesRegex(ValueError, "Archive asset digest mismatch"):
                feed.publish(repo, root / "new", "venaryo-android-v0.1.2", tag, "0.1.2", "",
                             "Venaryo Android v0.1.2", "archive", "feed")
            self.assertEqual(json.loads(repo.manifest(tag)), old)
            archived[conflict] = correct
            # A well-formed archive must have every exact asset, including aliases and manifest.
            del repo.rows["venaryo-android-v0.1.2"][1]["update.json"]
            with self.assertRaises(FileNotFoundError):
                feed.prepare(repo, root / "incomplete", "venaryo-android-v0.1.2", tag, "0.1.2", "")
            repo.rows["venaryo-android-v0.1.2"][1]["update.json"] = (root / "new" / "update.json").read_bytes()
            repo.rows["venaryo-android-v0.1.2"][1][conflict] = b"X" * len(repo.rows["venaryo-android-v0.1.2"][1][conflict])
            with self.assertRaisesRegex(ValueError, "checksum"):
                feed.prepare(repo, root / "corrupt", "venaryo-android-v0.1.2", tag, "0.1.2", "")


    def test_rolling_keeps_only_aliases_and_manifest(self):
        with tempfile.TemporaryDirectory() as directory:
            repo, root = FakeRepo(), Path(directory)
            for n in range(1, 13):
                v = f"0.1.{n}"
                data = fixture(root / v, v, 20 + n)
                feed.publish(repo, root / v, data["archiveTag"], "venaryo-android", v, "",
                             "Venaryo Android v" + v, "archive", "feed")
                self.assertEqual(len(repo.rows["venaryo-android"][1]), 7)
                self.assertEqual(len(repo.rows[data["archiveTag"]][1]), 13)
            self.assertIn("venaryo-android-v0.1.1", repo.rows)
            rolling = repo.rows["venaryo-android"][1]
            del rolling["update.json"]  # interrupted --clobber
            _, version, code, _ = feed.feed_state(repo, "venaryo-android", "")
            self.assertEqual((version, code), ((0, 1, 12), 32))

    def test_live_tag_collision_and_annotated_ref(self):
        current, other, annotated = "a" * 40, "b" * 40, "c" * 40
        repo = feed.Repository("isyuricunha/Venaryo", current)
        tag = "venaryo-android-v1.2.3"
        ref = "refs/tags/" + tag
        def item(name, sha, kind="commit"):
            return {"ref": name, "object": {"sha": sha, "type": kind}}
        with patch.object(feed, "gh", return_value=json.dumps([item(ref + "0", other)])):
            repo.assert_tag(tag, exists=False)
        with patch.object(feed, "gh", return_value=json.dumps([item(ref, other)])) as api:
            with self.assertRaisesRegex(ValueError, "different commit"):
                repo.reserve_tag(tag)
            self.assertEqual(api.call_count, 2)
        with patch.object(feed, "gh", side_effect=["[]", subprocess.CalledProcessError(1, "gh")]) as api:
            with self.assertRaises(subprocess.CalledProcessError):
                repo.reserve_tag(tag)
            self.assertIn("POST", api.call_args.args)
        with patch.object(feed, "gh", side_effect=[json.dumps([item(ref, annotated, "tag")]),
                json.dumps({"sha": annotated, "object": {"sha": current, "type": "commit"}})]):
            repo.assert_tag(tag)
        with patch.object(feed, "gh", return_value=json.dumps([item(ref, current), item(ref, other)])):
            with self.assertRaisesRegex(ValueError, "Ambiguous"):
                repo.assert_tag(tag)

    def test_manifest_rejects_archive_path_and_unbounded_size(self):
        with tempfile.TemporaryDirectory() as directory:
            data = fixture(Path(directory), "0.1.4", 22)
            data["archiveTag"] = "../android"
            with self.assertRaises(ValueError):
                feed.metadata(json.dumps(data), "0.1.4")
            data["archiveTag"] = "venaryo-android-v0.1.4"
            data["apks"]["arm64-v8a"]["size"] = feed.APK_MAX + 1
            with self.assertRaisesRegex(ValueError, "metadata"):
                feed.metadata(json.dumps(data), "0.1.4")


if __name__ == "__main__":
    unittest.main()

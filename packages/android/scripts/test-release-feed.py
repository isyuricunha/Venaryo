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

    def tag_commit(self, tag):
        return self.rows[tag][2] if tag in self.rows else None

    def reserve_tag(self, tag):
        self.assert_tag(tag, exists=False)

    def download(self, tag, folder):
        for name, raw in self.rows[tag][1].items():
            (folder / name).write_bytes(raw)

    def ordered_archives(self, version):
        return [tag for tag in self.rows if tag.endswith("-android-v" + version)]

    def manifest(self, tag):
        return self.rows[tag][1]["update.json"].decode()

    def create(self, tag, title, notes, paths, suffix):
        self.events.append(("create", tag))
        self.rows[tag] = [title, {p.name: p.read_bytes() for p in paths}, self.sha, True]
        return FakeRepo.release(self, tag)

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
    def test_legacy_and_current_clients_share_one_feed(self):
        with tempfile.TemporaryDirectory() as directory:
            root, repo, channel = Path(directory), FakeRepo(), "venaryo-android"
            for n in (25, 26, 27):
                version = f"0.1.{n}"
                archive = feed.BRIDGE if n == 25 else f"venaryo-v1.19.0.202612261800{n}-android-v{version}"
                folder = root / version
                data = fixture(folder, version, n)
                data["archiveTag"] = archive
                (folder / "update.json").write_text(json.dumps(data))
                feed.publish(repo, folder, archive, channel, version, "",
                             "Venaryo Android v" + version, "archive", "feed")
                pointer = json.loads(repo.manifest(channel))
                self.assertEqual(pointer["archiveTag"], feed.BRIDGE)
                self.assertEqual(pointer["versionCode"], 25)
                self.assertEqual(pointer.get("latest", pointer), data)
                self.assertEqual(feed.feed_state(repo, channel, "")[2], n)
                self.assertEqual(json.loads(repo.manifest(archive)), data)
                for client in (pointer, pointer.get("latest", pointer)):
                    for entry in client["apks"].values():
                        payload = repo.rows[client["archiveTag"]][1][entry["name"]]
                        self.assertEqual(hashlib.sha256(payload).hexdigest(), entry["sha256"])
            self.assertEqual(len(repo.rows), 4)
            self.assertFalse(feed.valid_archive(archive, "0.1.26", ""))
            self.assertFalse(feed.valid_archive(archive, version, "-nightly"))
            del repo.rows[channel][1]["update.json"]
            self.assertEqual(feed.feed_state(repo, channel, "")[2], 27)
            pointer["latest"]["versionCode"] = 25
            repo.rows[channel][1]["update.json"] = json.dumps(pointer).encode()
            with self.assertRaises(ValueError):
                feed.feed_state(repo, channel, "")
            del repo.rows[channel][1]["update.json"]
            del repo.rows[feed.BRIDGE][1][pointer["apks"]["arm64-v8a"]["name"]]
            with self.assertRaisesRegex(ValueError, "bridge APK"):
                feed.publish(repo, folder, archive, channel, version, "",
                             "Venaryo Android v" + version, "archive", "feed")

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
            self.assertEqual(repo.events[-2:], [("upload", "update.json"), ("title", "Venaryo Android - Updates (v0.1.2)")])
            # A complete rerun uploads nothing.
            before = len(repo.events)
            feed.publish(repo, root / "retry", "venaryo-android-v0.1.2", tag, "0.1.2", "",
                         "Venaryo Android v0.1.2", "archive notes", "feed notes")
            self.assertEqual(repo.events[before:], [("title", "Venaryo Android - Updates (v0.1.2)")])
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

    def test_draft_creation_visibility_lag(self):
        class DelayedRepo(FakeRepo):
            def __init__(self):
                super().__init__()
                self.unindexed = set()

            def create(self, tag, title, notes, paths, suffix):
                row = super().create(tag, title, notes, paths, suffix)
                self.unindexed.add(tag)
                return row

            def release(self, tag):
                if tag in self.unindexed:
                    self.unindexed.remove(tag)
                    return None
                return super().release(tag)

            def upload(self, tag, path, clobber=False):
                if tag in self.unindexed:
                    raise AssertionError("Upload before draft visibility")
                return super().upload(tag, path, clobber)

        with tempfile.TemporaryDirectory() as directory, patch.object(feed.time, "sleep"):
            root = Path(directory)
            repo = DelayedRepo()
            data = fixture(root, "0.1.4", 22)
            archive, rolling = data["archiveTag"], "venaryo-android"
            feed.publish(repo, root, archive, rolling, "0.1.4", "", "Venaryo Android v0.1.4",
                         "archive", "rolling")
            self.assertEqual(repo.events.count(("create", archive)), 1)
            self.assertEqual(repo.events.count(("create", rolling)), 1)
            self.assertEqual(json.loads(repo.manifest(rolling)), data)

    def test_rest_draft_create_upload_publish_by_id(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(feed.time, "sleep"):
            root = Path(directory)
            notes = root / "notes.md"
            notes.write_text("Notes")
            path = root / "sample.apk"
            path.write_bytes(b"1234")
            repo = feed.Repository("isyuricunha/Venaryo", "a" * 40)
            tag, title = "android-v1.2.3", "Venaryo Android v1.2.3"
            row = {"id": 100, "tag_name": tag, "name": title, "draft": True,
                   "target_commitish": repo.sha, "assets": []}
            asset = {"id": 200, "name": path.name, "size": 4, "state": "uploaded",
                     "digest": feed.digest(path)}
            published = dict(row, draft=False)
            missing = subprocess.CalledProcessError(1, "gh", stderr="gh: Not Found (HTTP 404)")
            with patch.object(feed, "gh", side_effect=[json.dumps(row), missing, json.dumps(row), "[[]]",
                        json.dumps(asset), json.dumps(row), json.dumps([[asset]]), json.dumps(published),
                        json.dumps(published), json.dumps([[asset]])]) as api:
                result = repo.create(tag, title, notes, [], "")
                self.assertEqual(result["id"], 100)
                # Immediately after POST the exact ID is temporarily unreadable.
                feed.observe(repo, tag, draft=True, title=title)
                repo.upload(tag, path)
                checked = feed.observe(repo, tag, [path], draft=True)
                self.assertEqual(checked["assets"][path.name]["id"], 200)
                repo.edit(tag, title, notes, "")
                feed.observe(repo, tag, [path], draft=False, title=title)
                calls = [call.args for call in api.call_args_list]
                self.assertEqual(calls[0][3], "repos/isyuricunha/Venaryo/releases")
                self.assertIn("https://uploads.github.com/repos/isyuricunha/Venaryo/releases/100/assets?name=sample.apk", calls[4])
                self.assertIn("repos/isyuricunha/Venaryo/releases/100", calls[1])
                self.assertIn("PATCH", calls[7])
                self.assertIn("repos/isyuricunha/Venaryo/releases/100", calls[7])
                self.assertEqual(sum("POST" in c for c in calls), 2)
                self.assertFalse(any("releases?per_page=100" in str(a) for c in calls for a in c))

    def test_observation_retries_only_transient_reads(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(feed.time, "sleep") as sleep:
            path = Path(directory) / "asset.apk"
            path.write_bytes(b"1234")
            repo = feed.Repository("isyuricunha/Venaryo", "a" * 40)
            tag = "android-v1.2.3"
            repo.uploaded_ids[(tag, path.name)] = 10
            missing = subprocess.CalledProcessError(1, "gh", stderr="gh: Not Found (HTTP 404)")
            forbidden = subprocess.CalledProcessError(1, "gh", stderr="gh: Forbidden (HTTP 403)")
            good = {"id": 10, "size": 4, "digest": feed.digest(path), "state": "uploaded"}
            def row(asset):
                return {"draft": True, "assets": {path.name: asset}}
            with patch.object(repo, "release", side_effect=[missing, row(dict(good, digest=None)), row(good)]) as read:
                self.assertEqual(feed.observe(repo, tag, [path]), row(good))
                self.assertEqual(read.call_count, 3)
            self.assertEqual(sleep.call_count, 2)
            for value in (row(dict(good, digest="sha256:" + "f" * 64)), row(dict(good, id=11)), row(dict(good, size=3))):
                with patch.object(repo, "release", return_value=value) as read:
                    with self.assertRaisesRegex(ValueError, "mismatch"):
                        feed.observe(repo, tag, [path])
                    self.assertEqual(read.call_count, 1)
            with patch.object(repo, "release", side_effect=forbidden) as read:
                with self.assertRaises(subprocess.CalledProcessError):
                    feed.observe(repo, tag, [path])
                self.assertEqual(read.call_count, 1)

    def test_clobber_waits_for_deletion_and_never_repeats_mutation(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(feed.time, "sleep"):
            path = Path(directory) / "alias.apk"
            path.write_bytes(b"1234")
            repo = feed.Repository("isyuricunha/Venaryo", "a" * 40)
            tag = "venaryo-android"
            repo.release_ids[tag] = 100
            old = {"draft": False, "assets": {path.name: {"id": 11}}}
            empty = {"draft": False, "assets": {}}
            response = {"id": 12, "name": path.name, "size": 4, "digest": feed.digest(path),
                        "state": "uploaded"}
            missing = subprocess.CalledProcessError(1, "gh", stderr="gh: Not Found (HTTP 404)")
            with patch.object(repo, "release", side_effect=[old, old, empty]) as read, \
                    patch.object(feed, "gh", side_effect=[missing, json.dumps(response)]) as api:
                repo.upload(tag, path, clobber=True)
                self.assertEqual(read.call_count, 3)
                self.assertEqual(api.call_count, 2)
                self.assertIn("repos/isyuricunha/Venaryo/releases/assets/11", api.call_args_list[0].args)
                self.assertIn("POST", api.call_args_list[1].args)
                self.assertEqual(repo.uploaded_ids[(tag, path.name)], 12)
            with patch.object(repo, "release", return_value=old), \
                    patch.object(feed, "gh", return_value=json.dumps(dict(response, digest="sha256:" + "f" * 64))):
                with self.assertRaisesRegex(ValueError, "upload response"):
                    repo.upload(tag, path)

    def test_rolling_and_archive_titles_are_distinct_and_compatible(self):
        for suffix, channel in (("", "Updates"), ("-nightly", "Nightly Channel")):
            with self.subTest(suffix=suffix), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                repo = FakeRepo()
                version = "0.1.15"
                data = fixture(root, version, 1569835, suffix)
                archive = data["archiveTag"]
                tag = "venaryo-android" + suffix
                former_title = "Venaryo Android v" + version + (" nightly" if suffix else "")
                distinct_title = f"Venaryo Android - {channel} (v{version})"
                feed.publish(repo, root, archive, tag, version, suffix,
                             former_title, "archive", "feed")
                self.assertEqual(repo.rows[archive][0], former_title)
                self.assertEqual(repo.rows[tag][0], distinct_title)
                raw = repo.rows[tag][1]["update.json"]
                self.assertEqual(raw, repo.rows[archive][1]["update.json"])
                for title in (former_title, distinct_title):
                    # Current release migration and future retries both retain the
                    # version watermark, even when the pointer is momentarily absent.
                    repo.rows[tag][0] = title
                    for has_pointer in (True, False):
                        if has_pointer:
                            repo.rows[tag][1]["update.json"] = raw
                        else:
                            repo.rows[tag][1].pop("update.json", None)
                        state = feed.feed_state(repo, tag, suffix)
                        self.assertEqual(state[1:3], ((0, 1, 15), 1569835))
                        with self.assertRaisesRegex(ValueError, "newer"):
                            feed.reject_stale(state, "0.1.14")
                repo.rows[tag][1]["update.json"] = raw
                opposite = "Nightly Channel" if channel == "Updates" else "Updates"
                for invalid in (f"Venaryo Android - {opposite} (v{version})",
                                f"Venaryo Desktop - {channel} (v{version})",
                                distinct_title + " extra"):
                    repo.rows[tag][0] = invalid
                    with self.assertRaisesRegex(ValueError, "Unexpected Android feed title"):
                        feed.feed_state(repo, tag, suffix)
                # A title-only migration of an already published version changes
                # no release bytes, tags, assets, pointers or version codes.
                repo.rows[tag][0] = former_title
                before = dict(repo.rows[tag][1])
                event_index = len(repo.events)
                feed.publish(repo, root, archive, tag, version, suffix,
                             former_title, "archive", "feed")
                self.assertEqual(repo.rows[tag][0], distinct_title)
                self.assertEqual(repo.rows[archive][0], former_title)
                self.assertEqual(repo.rows[tag][1], before)
                self.assertEqual(repo.events[event_index:], [("title", distinct_title)])


if __name__ == "__main__":
    unittest.main()

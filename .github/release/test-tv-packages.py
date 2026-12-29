#!/usr/bin/env python3
"""Exercise native package staging and release failure paths without network writes."""
import copy
import importlib.util
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

spec = importlib.util.spec_from_file_location("tv_packages", Path(__file__).with_name("tv-packages.py"))
tv = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tv)
V = "0.1.0"
MANIFEST = "title=Venaryo\nmajor_version=0\nminor_version=1\nbuild_version=0\n"


class Packages(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        smart = self.root / "packages/smart-tv"
        smart.mkdir(parents=True)
        (smart / "package.json").write_text(json.dumps({"version": V}))
        roku = self.root / "packages/roku"
        roku.mkdir()
        (roku / "manifest").write_text(MANIFEST)
        for platform in tv.PLATFORMS:
            path = self.root / tv.filenames(platform, V)[0]
            path.parent.mkdir(exist_ok=True)
            if platform == "webos":
                build = self.root / "ipk"/"DEBIAN"
                build.mkdir(parents=True)
                build.chmod(0o755)
                (build / "control").write_text(
                    f"Package: io.github.isyuricunha.venaryo\nVersion: {V}\nArchitecture: all\n"
                    "Maintainer: Venaryo <fixture@example.invalid>\nDescription: Test fixture\n")
                subprocess.run(["dpkg-deb", "--build", "--root-owner-group", "-Zgzip", build.parent, path],
                               stdout=subprocess.DEVNULL, check=True)
            else:
                with ZipFile(path, "w") as z:
                    if platform == "roku":
                        z.writestr("manifest", MANIFEST)
                        z.writestr("source/main.brs", "sub Main()\nend sub\n")
                    else:
                        z.writestr("config.xml", '<widget xmlns="http://www.w3.org/ns/widgets" version="0.1.0"/>')
                        z.writestr("index.html", "<!doctype html>")
        subprocess.run(["git", "init", "-q", self.root], check=True)
        subprocess.run(["git", "-C", self.root, "-c", "user.name=Test", "-c", "user.email=t@example.invalid",
                        "commit", "--allow-empty", "-qm", "fixture"], check=True)
        self.sha = subprocess.check_output(["git", "-C", self.root, "rev-parse", "HEAD"], text=True).strip()

    def test_staging_all_native_packages(self):
        names = set()
        for p in tv.PLATFORMS:
            folder = self.root / p
            self.assertEqual(tv.source_version(p, self.root), V)
            uploaded = tv.stage(p, folder, self.root)
            self.assertEqual(uploaded, tv.assets(p, V, folder))
            names.update(uploaded.keys() - {"SHA256SUMS"})
            with self.assertRaises(FileExistsError):
                tv.stage(p, folder, self.root)
        self.assertEqual(names, {"venaryo-webos-0.1.0.ipk", "venaryo-tizen-0.1.0-unsigned.wgt", "venaryo-roku-0.1.0.zip"})

    def test_invalid_versions_and_raw_manifests(self):
        for bad in ["01.1.0", "1.2", "1.0.0-beta", "1.0.0+foo", "1.0.0\n", "1.1.٣", "v1.0.0", True]:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                tv.semver(bad)
        for bad in [MANIFEST + "major_version=3\n", MANIFEST.replace("0\n", "0 \n", 1), MANIFEST.replace("build_version=", "other=")]:
            with self.assertRaises(ValueError):
                tv.roku_version(bad)

    def test_reject_wrong_version_signed_widget_extras_symlinks_and_tampering(self):
        folder = self.root / "staged"
        tv.stage("roku", folder, self.root)
        with self.assertRaises(ValueError):
            tv.assets("roku", "0.1.1", folder)
        extra = folder / "oops.txt"
        extra.touch()
        with self.assertRaises(ValueError):
            tv.assets("roku", V, folder)
        extra.unlink()
        sums, saved = folder / "SHA256SUMS", self.root / "saved-sums"
        sums.rename(saved)
        sums.symlink_to(saved)
        with self.assertRaises(ValueError):
            tv.assets("roku", V, folder)
        sums.unlink()
        sums.write_text("wrong")
        with self.assertRaises(ValueError):
            tv.assets("roku", V, folder)
        widget = self.root / tv.filenames("tizen", V)[0]
        with ZipFile(widget, "a") as z:
            z.writestr("author-signature.xml", "<sig/>")
        with self.assertRaisesRegex(ValueError, "unsigned"):
            tv.stage("tizen", self.root / "signed", self.root)

    def fake(self):
        folder = self.root / "upload"
        expected = tv.stage("roku", folder, self.root)
        sha, tag = self.sha, "venaryo-roku-v" + V
        state = {"tip": sha, "refs": {}, "releases": [], "writes": [], "uploads": [], "expected": expected}
        def release():
            return state["releases"][0]
        def api(endpoint, *args):
            if endpoint.startswith("git/matching-refs/tags/"):
                return [{"ref": "refs/tags/" + name, "object": {"sha": commit, "type": "commit"}} for name, commit in state["refs"].items()]
            if endpoint == "git/ref/heads/Venaryo":
                return {"object": {"sha": state["tip"]}}
            if endpoint.startswith("releases?"):
                self.assertEqual(args, ("--paginate", "--slurp"))
                other = {"tag_name": "venaryo-v1.2.3"}
                return [[other, *copy.deepcopy(state["releases"][:1])], copy.deepcopy(state["releases"][1:])]
            if not args and endpoint == "releases/13":
                return copy.deepcopy(release())
            state["writes"].append((endpoint, args))
            if endpoint == "git/refs":
                self.assertNotIn(tag, state["refs"])
                self.assertIn("sha=" + sha, args)
                state["refs"][tag] = sha
                return {}
            self.assertIn("make_latest=false", args)
            self.assertIn("prerelease=false", args)
            if endpoint == "releases":
                self.assertFalse(state["releases"])
                self.assertIn("draft=true", args)
                state["releases"].append({"tag_name": tag, "target_commitish": sha, "name": "Venaryo for Roku " + V,
                                          "body": next(a[5:] for a in args if a.startswith("body=")),
                                          "draft": True, "prerelease": False, "id": 13, "assets": []})
            elif endpoint == "releases/13":
                self.assertIn("draft=false", args)
                release().update(draft=False, html_url="fixture://release")
            else:
                raise AssertionError(endpoint)
            return copy.deepcopy(release())
        def gh(*args):
            self.assertEqual(args[:3], ("release", "upload", tag))
            self.assertEqual(args[-2:], ("--repo", tv.REPO))
            for path in args[3:-2]:
                name = path.name
                self.assertNotIn(name, [a["name"] for a in release()["assets"]])
                state["uploads"].append(name)
                digest, size = expected[name]
                release()["assets"].append({"name": name, "size": size, "digest": digest, "state": "uploaded"})
            return ""
        env = dict(GITHUB_EVENT_NAME="workflow_dispatch", GITHUB_REF="refs/heads/Venaryo", GITHUB_REPOSITORY=tv.REPO,
                   GITHUB_REPOSITORY_ID="1486835197", GITHUB_SHA=sha, GITHUB_RUN_ID="22", TV_ARTIFACT_ID="33")
        def publish(**overrides):
            with patch.dict(os.environ, {**env, **overrides}), patch.object(tv, "api", api), patch.object(tv, "gh", gh):
                tv.publish("roku", V, folder, self.root)
        def select(candidate="44", **overrides):
            with patch.dict(os.environ, {**env, **overrides}), patch.object(tv, "api", api), patch.object(tv, "gh", gh):
                return tv.select_artifact("roku", V, candidate, self.root)
        return state, publish, select

    def test_publish_and_idempotent_no_writes(self):
        state, publish, _ = self.fake()
        publish()
        self.assertEqual((len(state["writes"]), len(state["uploads"])), (3, 2))
        self.assertFalse(state["releases"][0]["draft"])
        publish()
        self.assertEqual((len(state["writes"]), len(state["uploads"])), (3, 2))

    def test_retry_selects_original_artifact_and_other_run_must_match_reserved_hash(self):
        state, publish, select = self.fake()
        self.assertEqual(select(), "44")
        for bad in ("", "0", "1,2", "bad"):
            with self.assertRaises(ValueError):
                select(bad)
        self.assertEqual(state["writes"], [])
        publish()
        release = state["releases"][0]
        release["draft"] = True
        release["assets"] = []
        count = len(state["writes"])
        self.assertEqual(select(), "33")
        self.assertEqual(select("999", GITHUB_RUN_ID="555"), "999")
        with self.assertRaisesRegex(ValueError, "original artifact"):
            publish(TV_ARTIFACT_ID="44")
        self.assertEqual(len(state["writes"]), count)
        saved = release["body"]
        release["body"] = saved.replace(tv.package_marker(state["expected"]), "<!-- venaryo-tv-package:sha256:bad -->")
        # A newly dispatched run may rebuild the same version, but even if
        # no asset made it to the draft, it must match the original bytes.
        with self.assertRaisesRegex(ValueError, "original package checksum"):
            publish(GITHUB_RUN_ID="555", TV_ARTIFACT_ID="999")
        self.assertEqual(len(state["writes"]), count)
        release["body"] = saved
        publish(GITHUB_RUN_ID="555", TV_ARTIFACT_ID="999")
        self.assertFalse(release["draft"])
        self.assertEqual(select("999"), "33")

    def test_stale_branch_collision_downgrade_wrong_workflow(self):
        state, publish, _ = self.fake()
        for change in [{"GITHUB_EVENT_NAME": "push"}, {"GITHUB_REF": "refs/heads/main"}, {"GITHUB_REPOSITORY_ID": "1"},
                       {"GITHUB_SHA": "1"*40}, {"GITHUB_REPOSITORY": "other/repo"}]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                publish(**change)
        state["tip"] = "1"*40
        with self.assertRaisesRegex(ValueError, "Branch advanced"):
            publish()
        state["tip"] = self.sha
        state["refs"]["venaryo-roku-v0.1.0"] = "2"*40
        with self.assertRaisesRegex(ValueError, "different commit"):
            publish()
        state["refs"] = {"venaryo-roku-v0.2.0": self.sha}
        with self.assertRaisesRegex(ValueError, "newer"):
            publish()
        self.assertEqual(state["writes"], [])

    def test_resume_only_own_draft_and_never_overwrite(self):
        state, publish, _ = self.fake()
        publish()
        release = state["releases"][0]
        release["draft"] = True
        missing = release["assets"].pop()
        state["uploads"].clear()
        publish()
        self.assertEqual(state["uploads"], [missing["name"]])
        count = len(state["writes"])
        release["assets"][0]["digest"] = "sha256:bad"
        with self.assertRaisesRegex(ValueError, "Conflicting"):
            publish()
        state["releases"].append(copy.deepcopy(release))
        with self.assertRaisesRegex(ValueError, "Multiple"):
            publish()
        self.assertEqual(len(state["writes"]), count)


if __name__ == "__main__":
    unittest.main()

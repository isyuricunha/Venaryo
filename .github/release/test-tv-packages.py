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
        signing = patch.object(tv.android_tv, "verify_apk", return_value="a"*64)
        signing.start()
        self.addCleanup(signing.stop)
        native = self.root / "packages/android/app/build/outputs/apk/release"
        native.mkdir(parents=True)
        for abi in tv.android_tv.ABIS:
            (native / f"app-{abi}-release.apk").write_bytes(abi.encode())
        for platform in tv.NATIVE_PLATFORMS:
            path = self.root / tv.filenames(platform, V)[0]
            path.parent.mkdir(exist_ok=True)
            if platform == "webos":
                build = self.root / "ipk"/"DEBIAN"
                build.mkdir(parents=True)
                build.chmod(0o755)
                (build / "control").write_text(
                    f"Package: io.github.isyuricunha.venaryo\nVersion: {V}\nArchitecture: all\n"
                    "Maintainer: Venaryo <fixture@example.invalid>\nDescription: Test fixture\n")
                app="io.github.isyuricunha.venaryo"
                service=app+".service"
                manifests={
                    f"usr/palm/applications/{app}/appinfo.json": {"id":app, "version":V},
                    f"usr/palm/packages/{app}/packageinfo.json": {"id":app, "app":app, "version":V, "services":[service]},
                    f"usr/palm/services/{service}/package.json": {"name":service, "version":V},
                }
                for name, data in manifests.items():
                    meta=build.parent/name
                    meta.parent.mkdir(parents=True, exist_ok=True)
                    meta.write_text(json.dumps(data))
                subprocess.run(["dpkg-deb", "--build", "--root-owner-group", "-Zgzip", build.parent, path],
                               stdout=subprocess.DEVNULL, check=True)
            else:
                with ZipFile(path, "w") as z:
                    if platform == "roku":
                        z.writestr("manifest", MANIFEST)
                        z.writestr("source/main.brs", "sub Main()\nend sub\n")
                    else:
                        z.writestr("config.xml", '<widget xmlns="http://www.w3.org/ns/widgets" xmlns:tizen="http://tizen.org/ns/widgets" id="https://github.com/isyuricunha/Venaryo" version="0.1.0"><tizen:application id="VenaryoTV1.Venaryo" package="VenaryoTV1"/></widget>')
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
        self.assertEqual(names, {"venaryo-webos-0.1.0.ipk", "venaryo-tizen-0.1.0-unsigned.wgt", "venaryo-roku-0.1.0.zip", *tv.android_tv.names(V)})

    def test_invalid_versions_and_raw_manifests(self):
        for bad in ["256.0.0", "0.256.0", "0.0.65536", "01.1.0", "1.2", "1.0.0-beta", "1.0.0+foo", "1.0.0\n", "1.1.٣", "v1.0.0", True]:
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
        for platform in tv.PLATFORMS:
            tv.stage(platform, folder / platform, self.root)
        expected = tv.group_assets(V, folder, self.root / "expected")
        sha, tag = self.sha, tv.PREFIX + V
        draft_tag = "untagged-" + "a"*20
        state = {"tip": sha, "ancestor": True, "refs": {}, "releases": [], "writes": [], "uploads": [], "expected": expected}
        def release():
            return state["releases"][0]
        def api(endpoint, *args):
            if endpoint.startswith("git/matching-refs/tags/"):
                return [{"ref": "refs/tags/" + name, "object": {"sha": commit, "type": "commit"}} for name, commit in state["refs"].items()]
            if endpoint == "git/ref/heads/Venaryo":
                return {"object": {"sha": state["tip"]}}
            if endpoint.startswith("compare/"):
                return {"status": "ahead" if state["ancestor"] else "diverged", "merge_base_commit": {"sha": sha if state["ancestor"] else "2"*40}}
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
                state["releases"].append({"tag_name": tag, "target_commitish": sha, "name": "Venaryo TV " + V,
                                          "body": next(a[5:] for a in args if a.startswith("body=")),
                                          "draft": True, "prerelease": False, "id": 13, "assets": [],
                                          "html_url": f"https://github.com/{tv.REPO}/releases/tag/{draft_tag}"})
            elif endpoint == "releases/13":
                self.assertIn("draft=false", args)
                release().update(draft=False, html_url="fixture://release", published_at="2026-12-29T08:00:00Z")
                for asset in release()["assets"]:
                    asset["browser_download_url"] = tv.download_url(tag, asset["name"])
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
                locator = draft_tag if release()["html_url"].endswith("/" + draft_tag) else tag
                release()["assets"].append({"name": name, "size": size, "digest": digest, "state": "uploaded", "browser_download_url": tv.download_url(locator, name)})
            return ""
        env = dict(GITHUB_EVENT_NAME="workflow_dispatch", GITHUB_REF="refs/heads/Venaryo", GITHUB_REPOSITORY=tv.REPO,
                   GITHUB_REPOSITORY_ID="1486835197", GITHUB_SHA=sha, GITHUB_RUN_ID="22")
        counter = 0
        def publish(ids=("33","34","35","36"), **overrides):
            nonlocal counter
            counter += 1
            with patch.dict(os.environ, {**env, **overrides}), patch.object(tv, "api", api), patch.object(tv, "gh", gh):
                tv.publish(V, folder, self.root / f"promoted-{counter}", ids, self.root)
        def select(ids=("44","45","46","47"), **overrides):
            with patch.dict(os.environ, {**env, **overrides}), patch.object(tv, "api", api), patch.object(tv, "gh", gh):
                return tv.select_artifacts(V, ids, self.root)
        def plan(changes, before="1"*40, **overrides):
            with patch.dict(os.environ, {**env, **overrides}), patch.object(tv, "api", api), patch.object(tv, "changed", side_effect=lambda scope,*a: scope in changes):
                return tv.plan(before, self.root)
        return state, publish, select, plan, folder

    def test_publish_one_release_seven_assets_and_idempotent_no_writes(self):
        state, publish, _, _, _ = self.fake()
        publish(GITHUB_EVENT_NAME="push")
        self.assertEqual((len(state["writes"]), len(state["uploads"])), (3, 7))
        release = state["releases"][0]
        self.assertFalse(release["draft"])
        self.assertEqual(set(state["uploads"]), set(state["expected"]) - {"SHA256SUMS"})
        for text in ["LG webOS", "Samsung Tizen", "Roku", "DUID", "unsigned", "0.1.0", "Android TV", "Fire OS", "Universal", "ARM64", "ARMv7"]:
            self.assertIn(text, release["body"])
        self.assertNotIn("SHA256SUMS", release["body"])
        publish()
        self.assertEqual((len(state["writes"]), len(state["uploads"])), (3, 7))

    def test_retry_uses_original_group_ids_and_reserved_hash(self):
        state, publish, select, _, _ = self.fake()
        self.assertEqual(select(), ("44","45","46","47"))
        for bad in [("", "1", "2", "3"), ("1","1","2","3"), ("0","1","2","3"), ("1,2","3","4","5"), ("a","1","2","3"), ("1","2","3")]:
            with self.assertRaises(ValueError):
                select(bad)
        self.assertEqual(state["writes"], [])
        publish()
        release = state["releases"][0]
        release["draft"] = True
        release["assets"] = []
        count = len(state["writes"])
        self.assertEqual(select(), ("33","34","35","36"))
        self.assertEqual(select(GITHUB_RUN_ID="555"), ("44","45","46","47"))
        with self.assertRaisesRegex(ValueError, "original artifact set"):
            publish(ids=("44","45","46","47"))
        self.assertEqual(len(state["writes"]), count)
        saved = release["body"]
        release["body"] = saved.replace(tv.package_marker(state["expected"]), "<!-- venaryo-tv-packages:sha256:" + "0"*64 + " -->")
        with self.assertRaisesRegex(ValueError, "original package checksums"):
            publish(ids=("44","45","46","47"), GITHUB_RUN_ID="555")
        self.assertEqual(len(state["writes"]), count)
        release["body"] = saved
        publish(ids=("44","45","46","47"), GITHUB_RUN_ID="555")
        self.assertFalse(release["draft"])
        self.assertEqual(select(), ("33","34","35","36"))

    def test_ancestry_collision_and_wrong_workflow(self):
        state, publish, _, _, _ = self.fake()
        for change in [{"GITHUB_EVENT_NAME": "pull_request"}, {"GITHUB_REF": "refs/heads/main"}, {"GITHUB_REPOSITORY_ID": "1"},
                       {"GITHUB_SHA": "1"*40}, {"GITHUB_REPOSITORY": "other/repo"}]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                publish(**change)
        state["tip"] = "1"*40
        state["ancestor"] = False
        with self.assertRaisesRegex(ValueError, "branch history"):
            publish()
        state["ancestor"] = True
        state["refs"][tv.PREFIX + V] = "2"*40
        with self.assertRaisesRegex(ValueError, "Unfinished TV reservation"):
            publish()
        state["refs"] = {tv.PREFIX + "0.2.0": self.sha}
        with self.assertRaisesRegex(ValueError, "version changed"):
            publish()
        self.assertEqual(state["writes"], [])
        state["refs"] = {}
        publish()  # a docs-only branch advance is not a competing release

    def test_missing_package_tampering_and_partial_draft(self):
        state, publish, _, _, folder = self.fake()
        missing = folder / "roku"
        moved = self.root / "reserved-roku"
        missing.rename(moved)
        with self.assertRaisesRegex(ValueError, "four TV platforms"):
            publish()
        self.assertFalse(state["writes"])
        moved.rename(missing)
        publish()
        release = state["releases"][0]
        release["draft"] = True
        removed = release["assets"].pop()
        state["uploads"].clear()
        publish()
        self.assertEqual(state["uploads"], [removed["name"]])
        count = len(state["writes"])
        release["assets"][0]["digest"] = "sha256:bad"
        with self.assertRaisesRegex(ValueError, "Conflicting"):
            publish()
        state["releases"].append(copy.deepcopy(release))
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            publish()
        self.assertEqual(len(state["writes"]), count)

    def test_only_the_exact_draft_locator_is_accepted_before_promotion(self):
        state, publish, _, _, _ = self.fake()
        publish()
        release = state["releases"][0]
        asset = release["assets"][0]
        draft_tag = "untagged-" + "a"*20
        draft_url = f"https://github.com/{tv.REPO}/releases/tag/{draft_tag}"
        release.update(draft=True, html_url=draft_url)
        asset["browser_download_url"] = tv.download_url(draft_tag, asset["name"])
        self.assertEqual(tv.check_release(release, V, self.sha, state["expected"], True), [])
        expected_url = asset["browser_download_url"]
        for invalid in (tv.download_url("untagged-" + "b"*20, asset["name"]),
                        expected_url.replace(tv.REPO, "another/repo"), expected_url + "?unexpected=1"):
            asset["browser_download_url"] = invalid
            with self.assertRaisesRegex(ValueError, "Conflicting"):
                tv.check_release(release, V, self.sha, state["expected"], True)
        asset["browser_download_url"] = expected_url
        release["html_url"] = draft_url.replace(tv.REPO, "another/repo")
        with self.assertRaisesRegex(ValueError, "Conflicting"):
            tv.check_release(release, V, self.sha, state["expected"], True)
        release.update(draft=False, html_url=draft_url)
        with self.assertRaisesRegex(ValueError, "Conflicting"):
            tv.check_release(release, V, self.sha, state["expected"], True)

    def test_signer_continuity_and_previous_manifest_checksum(self):
        import hashlib
        state, publish, _, _, folder = self.fake()
        publish()
        previous = state["releases"][0]
        old = (folder / "android-tv" / tv.android_tv.FEED).read_bytes()
        destination = self.root / "next"
        destination.mkdir()
        v = "0.1.1"
        feed = json.loads(old)
        feed["version"] = v
        feed["versionCode"] = tv.android_tv.version_code(v)
        for abi, entry in feed["apks"].items():
            entry["name"] = tv.android_tv.filename(abi, v)
        path = destination / tv.android_tv.FEED
        path.write_text(json.dumps(feed))
        releases = {tv.semver(V): previous}
        with patch.object(tv.subprocess, "check_output", return_value=old):
            tv.validate_signer_continuity(v, releases, destination)
        apk_asset = next(asset for asset in previous["assets"] if asset["name"].endswith(".apk"))
        url = apk_asset["browser_download_url"]
        apk_asset["browser_download_url"] = "https://example.invalid/untrusted"
        with patch.object(tv.subprocess, "check_output", return_value=old):
            with self.assertRaisesRegex(ValueError, "APK metadata"):
                tv.validate_signer_continuity(v, releases, destination)
        apk_asset["browser_download_url"] = url
        with patch.object(tv.subprocess, "check_output", return_value=old + b" "):
            with self.assertRaisesRegex(ValueError, "checksum"):
                tv.validate_signer_continuity(v, releases, destination)
        feed["signerSha256"] = "b"*64
        path.write_text(json.dumps(feed))
        with patch.object(tv.subprocess, "check_output", return_value=old):
            with self.assertRaisesRegex(ValueError, "continuity"):
                tv.validate_signer_continuity(v, releases, destination)
        previous["assets"] = [asset for asset in previous["assets"] if asset["name"] != tv.android_tv.FEED]
        with self.assertRaisesRegex(ValueError, "lost its feed"):
            tv.validate_signer_continuity(v, releases, destination)

    def test_plan_initial_and_low_risk_push_no_release(self):
        state, _, _, plan, _ = self.fake()
        before=self.sha
        self.assertIsNone(plan(set(), before, GITHUB_EVENT_NAME="push"))
        self.assertEqual(plan({"roku"}, before, GITHUB_EVENT_NAME="push"), V)  # initial validation repair
        self.assertEqual(plan({"tv-release","roku"}, before, GITHUB_EVENT_NAME="push"), V)
        self.assertEqual(plan(set(), before), V)  # deliberate first recovery
        self.assertEqual(state["writes"], [])

    def test_monotonic_group_version_and_net_validation_repair(self):
        state, publish, _, _, _ = self.fake()
        publish()
        sha2 = self.sha
        subprocess.run(["git","-C",self.root,"-c","user.name=Test","-c","user.email=t@example.invalid",
                        "commit","--allow-empty","-qm","next"],check=True)
        next_sha = subprocess.check_output(["git","-C",self.root,"rev-parse","HEAD"],text=True).strip()
        release = state["releases"][0]
        with patch.object(tv, "refs", return_value={(0,1,0):sha2}), patch.object(tv, "existing", return_value={(0,1,0):release}):
            version,_,_ = tv.version_state(next_sha,self.root)
            self.assertEqual(version,"0.1.1")
            release["draft"]=True
            with self.assertRaisesRegex(ValueError,"Unfinished"):
                tv.version_state(next_sha,self.root)


    def test_floor_upgrade_monotonic_retry_and_validation_only_no_duplicate(self):
        state, publish, _, plan, _ = self.fake()
        publish()
        old_sha = self.sha
        old_release = state["releases"][0]
        old_release["body"] = old_release["body"].replace("33,34,35,36", "33,34,35")
        old_release["assets"] = [asset for asset in old_release["assets"]
                                 if asset["name"] not in tv.android_tv.names(V)]
        self.assertEqual(tv.artifact_marker(old_release), ("22", ("33", "34", "35")))
        def commit(name):
            subprocess.run(["git", "-C", self.root, "-c", "user.name=Test", "-c", "user.email=t@example.invalid",
                            "commit", "--allow-empty", "-qm", name], check=True)
            return subprocess.check_output(["git", "-C", self.root, "rev-parse", "HEAD"], text=True).strip()
        smart = self.root / "packages/smart-tv/package.json"
        roku = self.root / "packages/roku/manifest"
        smart.write_text(json.dumps({"version": "1.0.0"}))
        # A mismatched default must fail even when a prior stable tag exists.
        with patch.object(tv, "refs", return_value={(0,1,0):old_sha}), patch.object(tv, "existing", return_value={(0,1,0):old_release}):
            with self.assertRaisesRegex(ValueError, "minimum versions disagree"):
                tv.version_state(old_sha, self.root)
        roku.write_text(MANIFEST.replace("major_version=0", "major_version=1").replace("minor_version=1", "minor_version=0"))
        old_sha = self.sha
        major_sha = commit("raise native version floor")
        state["tip"] = major_sha
        with patch.dict(os.environ, {"VENARYO_TV_VERSION":"9.0.0"}):
            self.assertEqual(tv.source_floor(self.root), (1,0,0))
        # Only a native floor bump, with no other content changes, is enough.
        self.assertEqual(plan({"roku","webos","tizen"}, old_sha, GITHUB_EVENT_NAME="push", GITHUB_SHA=major_sha), "1.0.0")
        self.assertEqual(state["refs"],{tv.PREFIX+V:old_sha})
        self.assertFalse(old_release["draft"])
        body=old_release["body"].replace(old_sha,major_sha)
        major_release={**old_release, "tag_name":tv.PREFIX+"1.0.0", "name":"Venaryo TV 1.0.0", "body":body, "id":14}
        state["refs"][tv.PREFIX+"1.0.0"]=major_sha
        state["releases"].append(major_release)
        self.assertEqual(plan(set(), old_sha, GITHUB_SHA=major_sha), "1.0.0")
        next_sha=commit("validation or payload change")
        state["tip"]=next_sha
        self.assertIsNone(plan({"roku"}, major_sha, GITHUB_EVENT_NAME="push", GITHUB_SHA=next_sha))
        self.assertIsNone(plan(set(), major_sha, GITHUB_EVENT_NAME="push", GITHUB_SHA=next_sha))
        self.assertEqual(plan({"tv-release","roku"}, major_sha, GITHUB_EVENT_NAME="push", GITHUB_SHA=next_sha), "1.0.1")
        # Even deliberately lowering the declaration cannot roll back the feed.
        smart.write_text(json.dumps({"version": V}))
        roku.write_text(MANIFEST)
        self.assertEqual(plan({"tv-release","roku"}, major_sha, GITHUB_EVENT_NAME="push", GITHUB_SHA=next_sha), "1.0.1")
        self.assertEqual(len(state["writes"]), 3)


if __name__ == "__main__":
    unittest.main()

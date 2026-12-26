#!/usr/bin/env python3
"""Exercise app version selection against a real temporary Git repository."""
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("app-version.sh").resolve()


class Version(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.path = Path(root.name)
        self.out = self.path / "output.txt"
        self.env = {**os.environ, "GIT_AUTHOR_NAME": "Fixture", "GIT_AUTHOR_EMAIL": "fixture@example.invalid",
                    "GIT_COMMITTER_NAME": "Fixture", "GIT_COMMITTER_EMAIL": "fixture@example.invalid"}
        self.git("init", "-q")
        self.older = self.commit("older")

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.path, env=self.env, text=True).strip()

    def commit(self, message):
        self.git("commit", "--allow-empty", "-qm", message)
        return self.git("rev-parse", "HEAD")

    def run_version(self, product, requested, number, sha=None):
        self.out.unlink(missing_ok=True)
        return subprocess.run(["bash", str(SCRIPT), product, requested, str(number), sha or self.git("rev-parse", "HEAD"), str(self.out)],
                              cwd=self.path, env=self.env, text=True, capture_output=True)

    def assert_version(self, product, requested, number, version, sha=None):
        result = self.run_version(product, requested, number, sha)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.out.read_text(), f"version={version}\nrelease={product}-v{version}\n")

    def assert_blocked(self, product, requested, number, message, sha=None):
        result = self.run_version(product, requested, number, sha)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(message, result.stderr)
        self.assertFalse(self.out.exists())

    def test_bootstrap_and_independent_product_namespaces(self):
        self.git("tag", "venaryo-v999.0.0")
        self.git("tag", "android-v9.9.9")
        self.git("tag", "desktop-nightly")
        self.assert_version("desktop", "", 8, "0.1.1")
        self.assert_version("android", "", 8, "9.9.9")

    def test_manual_release_advances_every_following_automatic(self):
        self.git("tag", "-a", "desktop-v1.2.300", "-m", "prior manual")
        self.git("tag", "android-v4.5.6")
        self.commit("candidate")
        self.assert_version("desktop", "", 7, "1.2.301")
        self.assert_version("desktop", "", 8, "1.2.301")
        self.assert_version("desktop", "", 301, "1.2.301")
        self.assert_version("android", "", 7, "4.5.7")
        self.git("tag", "desktop-v1.2.301")
        self.assert_version("desktop", "", 7, "1.2.301")
        self.assert_version("desktop", "", 8, "1.2.301")
        self.commit("following candidate")
        self.assert_version("desktop", "", 8, "1.2.302")

    def test_manual_provenance_and_no_downgrade(self):
        self.git("tag", "desktop-v1.2.3")
        self.git("tag", "android-v2.0.0")
        self.commit("candidate")
        self.assert_blocked("desktop", "desktop-v1.2.3", 8, "different commit")
        self.assert_blocked("desktop", "desktop-v1.2.2", 8, "downgrade")
        self.assert_blocked("android", "desktop-v1.2.3", 8, "Expected android")
        self.assert_blocked("android", "android-v02.0.0", 8, "Expected android")
        self.assert_version("desktop", "desktop-v1.3.0", 8, "1.3.0")
        self.git("tag", "-a", "desktop-v1.3.0", "-m", "candidate")
        self.assert_version("desktop", "desktop-v1.3.0", 8, "1.3.0")
        self.assert_version("desktop", "", 42, "1.3.0")
        self.assert_blocked("desktop", "desktop-v1.3.1", 42, "already has a reserved version")

    def test_stale_candidate_cannot_publish_even_with_larger_tag(self):
        self.git("tag", "desktop-v0.1.7")
        candidate = self.commit("candidate")
        self.git("tag", "desktop-v0.1.15")
        self.commit("newest")
        self.git("tag", "desktop-v0.1.16")
        self.assert_blocked("desktop", "", 20, "newer app commit", candidate)
        self.assert_blocked("desktop", "desktop-v99.0.0", 20, "newer app commit", candidate)
        self.assert_version("android", "", 20, "0.1.1", candidate)

    def test_exact_reserved_version_rechecked_after_newer_app_commit(self):
        for product in ("desktop", "android"):
            original = self.commit("queued candidate")
            requested = product + "-v9.0.0"
            self.assert_version(product, requested, 21, "9.0.0", original)
            self.commit("newer publishes before queued job")
            self.git("tag", product + "-v1.2.0")
            self.assert_blocked(product, requested, 21, "newer app commit", original)

    def test_same_commit_multiple_tags_and_numeric_version_order(self):
        self.git("tag", "desktop-v1.10.0")
        self.git("tag", "desktop-v1.9.999")
        self.assert_version("desktop", "", 9, "1.10.0")
        self.assert_blocked("desktop", "desktop-v1.9.999", 9, "downgrade")
        self.commit("candidate")
        self.assert_version("desktop", "", 9, "1.10.1")

    def test_current_venaryo_baselines_and_serialized_reservations(self):
        self.git("tag", "desktop-v0.1.7")
        self.git("tag", "android-v0.1.22")
        candidate = self.commit("first queued slot")
        self.assert_version("desktop", "", 1000, "0.1.8", candidate)
        self.assert_version("android", "", 1001, "0.1.23", candidate)
        # A reservation occupies that number even if the build failed.
        self.git("tag", "desktop-v0.1.8")
        self.git("tag", "android-v0.1.23")
        self.assert_version("desktop", "", 2000, "0.1.8", candidate)
        self.assert_version("android", "", 2001, "0.1.23", candidate)
        second = self.commit("second queued slot, fresh tag checkout")
        self.assert_version("desktop", "", 2000, "0.1.9", second)
        self.assert_version("android", "", 2001, "0.1.24", second)
        self.git("tag", "desktop-v0.1.9")
        self.git("tag", "android-v0.1.24")
        self.assert_blocked("desktop", "", 3000, "newer app commit", candidate)
        self.assert_blocked("android", "android-v0.1.99", 3001, "newer app commit", candidate)

    def test_ordered_reservations(self):
        self.git("tag", "venaryo-v1.19.0")
        self.git("tag", "desktop-v0.1.9")
        self.git("tag", "android-v0.1.24")
        self.commit("bridge")
        self.env["ORDERED_RELEASE"] = "1"
        def select(product):
            result = self.run_version(product, "", 1)
            self.assertEqual(result.returncode, 0, result.stderr)
            return self.out.read_text().split("release=")[1].strip()
        self.assertEqual(select("android"), "venaryo-android-v0.1.25")
        self.git("tag", select("android"))
        self.commit("apps")
        for product, version in (("android", "0.1.26"), ("desktop", "0.1.10")):
            tag = select(product)
            self.assertRegex(tag, rf"^venaryo-v1\.19\.0\.[0-9]{{14}}-{product}-v{version}$")
            self.env["CHECK_ORDERED"] = "1"
            del self.env["ORDERED_RELEASE"]
            self.assertEqual(self.run_version(product, tag, 1).returncode, 0)
            self.git("tag", tag)
            self.env["ORDERED_RELEASE"] = "1"
            self.assertEqual(select(product), tag)
        self.git("tag", "venaryo-v1.20.0")
        self.commit("newer")
        self.assertTrue(select("desktop").startswith("venaryo-v1.20.0."))
        self.assertTrue(select("android").endswith("-android-v0.1.27"))

    def test_invalid_run_and_candidate_fail_closed(self):
        self.assert_blocked("desktop", "", 0, "Invalid")
        self.assert_blocked("desktop", "", -1, "Invalid")
        result = self.run_version("desktop", "", 2, "a" * 40)
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(self.out.exists())


if __name__ == "__main__":
    unittest.main()

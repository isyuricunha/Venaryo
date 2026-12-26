#!/usr/bin/env python3
"""Test the exact version/tag selection shared by the two app workflows."""
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("app-version.sh").resolve()


class Version(unittest.TestCase):
    def test_tag_provenance_for_automatic_and_manual(self):
        env = {**os.environ, "GIT_AUTHOR_NAME": "Fixture", "GIT_AUTHOR_EMAIL": "fixture@example.invalid",
               "GIT_COMMITTER_NAME": "Fixture", "GIT_COMMITTER_EMAIL": "fixture@example.invalid"}
        with tempfile.TemporaryDirectory() as path:
            def git(*args):
                return subprocess.check_output(["git", *args], cwd=path, env=env, text=True).strip()
            git("init", "-q")
            git("commit", "--allow-empty", "-qm", "older")
            git("tag", "desktop-v0.1.7")
            git("tag", "android-v1.2.3")
            git("commit", "--allow-empty", "-qm", "candidate")
            sha = git("rev-parse", "HEAD")
            out = Path(path) / "output.txt"

            def run(product, tag, number):
                out.unlink(missing_ok=True)
                return subprocess.run(["bash", str(SCRIPT), product, tag, number, sha, str(out)],
                                      cwd=path, env=env, text=True, capture_output=True)

            self.assertNotEqual(run("desktop", "", "7").returncode, 0)
            self.assertNotEqual(run("android", "android-v1.2.3", "7").returncode, 0)
            self.assertNotEqual(run("android", "desktop-v1.2.3", "7").returncode, 0)
            self.assertEqual(run("desktop", "", "8").returncode, 0)
            self.assertEqual(out.read_text(), "version=0.1.8\nrelease=desktop-v0.1.8\n")
            git("tag", "-a", "android-v1.2.4", "-m", "candidate")
            self.assertEqual(run("android", "android-v1.2.4", "8").returncode, 0)


if __name__ == "__main__":
    unittest.main()

#!/usr/bin/env python3
"""Offline publication gates. Tests do not reach GitHub or touch a real export."""
import importlib.util
from pathlib import Path
import tempfile
import unittest

path = Path(__file__).with_name("pack-pages.py")
spec = importlib.util.spec_from_file_location("pages", path)
pages = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pages)


class ArtifactTest(unittest.TestCase):
    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.root = Path(t.name)
        self.out = self.root / "out"
        self.public = self.root / "public"
        self.public.mkdir()
        self.dest = self.root / "deploy"
        for file in pages.REQUIRED:
            self.write(self.out, file)
    def write(self, root, name):
        f = root / name
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text("fixture")

    def pack(self):
        pages.pack(self.out, self.public, self.dest, "/Venaryo")

    def test_project_artifact(self):
        for name in ("logo.png", "venaryo/diagram.svg", "changelog/v1/demo.mp4",
                     "apps/tablet.webp", "private.txt"):
            self.write(self.out, name)
            self.write(self.public, name)
        self.pack()
        self.assertTrue((self.dest / ".nojekyll").exists())
        self.assertIn('href="/Venaryo/docs/"', (self.dest / "index.html").read_text())
        self.assertEqual((self.dest / "404.html").read_text(), "fixture")
        for name in ("logo.png", "venaryo/diagram.svg", "apps/index.html"):
            self.assertTrue((self.dest / "docs" / name).is_file())
        for name in ("changelog/v1/demo.mp4", "apps/tablet.webp", "private.txt"):
            self.assertFalse((self.dest / "docs" / name).exists())

    def test_missing_app_guide(self):
        (self.out / "apps/index.html").unlink()
        with self.assertRaisesRegex(ValueError, "Incomplete"):
            self.pack()

    def test_rejects_unknown_export(self):
        self.write(self.out, "private/settings.json")
        with self.assertRaisesRegex(ValueError, "Unknown file"):
            self.pack()

    def test_no_overwrite(self):
        self.dest.mkdir()
        with self.assertRaisesRegex(ValueError, "new output"):
            self.pack()

    def test_refuses_symlink(self):
        (self.out / "leak").symlink_to(self.root)
        with self.assertRaisesRegex(ValueError, "symbolic link"):
            self.pack()

    def test_excludes_secrets_and_custom_domains(self):
        for file in (".env.production", "CNAME", "backup.sqlite", "prod.key"):
            with self.subTest(file=file):
                self.write(self.out, file)
                with self.assertRaisesRegex(ValueError, "private/build"):
                    pages.pack(self.out, self.public, self.root / ("test-" + file), "/Venaryo")
                (self.out / file).unlink()


if __name__ == "__main__":
    unittest.main()

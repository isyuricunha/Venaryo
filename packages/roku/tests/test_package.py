"""Sideload ZIP structure, deterministic bytes, platform versions and scope."""
import importlib.util
import os
import struct
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("pack", ROOT / "tools/package.py")
PACK = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(PACK)


class PackageTests(unittest.TestCase):
    def test_reproducible_sideload(self):
        with tempfile.TemporaryDirectory() as tmp:
            a, b = [PACK.build(Path(tmp) / f"{k}.zip") for k in "ab"]
            self.assertEqual(a.read_bytes(), b.read_bytes())
            self.assertLess(a.stat().st_size, 1024 * 1024)
            with ZipFile(a) as z:
                self.assertIsNone(z.testzip())
                names = z.namelist()
                self.assertIn("manifest", names)
                self.assertIn("source/main.brs", names)
                self.assertNotIn("tests/DomainSpec.brs", names)
                self.assertEqual(names, sorted(set(names)))
                self.assertTrue(all(p == "manifest" or p.startswith(("components/", "source/", "images/")) for p in names))

    def test_release_version_changes_only_archived_manifest(self):
        original = (ROOT / "manifest").read_bytes()
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ):
            os.environ.pop("VENARYO_TV_VERSION", None)
            default = PACK.build(Path(tmp) / "default.zip")
            os.environ["VENARYO_TV_VERSION"] = "1.0.0"
            explicit = PACK.build(Path(tmp) / "explicit.zip")
            self.assertEqual(default.read_bytes(), explicit.read_bytes())
            with ZipFile(default) as source:
                props = dict(line.split("=", 1) for line in source.read("manifest").decode().splitlines())
                self.assertEqual([props[field] for field in ("major_version", "minor_version", "build_version")], ["1", "0", "0"])
            os.environ["VENARYO_TV_VERSION"] = "2.14.37"
            a, b = [PACK.build(Path(tmp) / f"{k}.zip") for k in "xy"]
            self.assertEqual(a.read_bytes(), b.read_bytes())
            self.assertEqual((ROOT / "manifest").read_bytes(), original)
            with ZipFile(default) as base, ZipFile(a) as versioned:
                self.assertEqual(base.read("manifest"), original)
                self.assertEqual(base.namelist(), versioned.namelist())
                expected = original.replace(b"major_version=1", b"major_version=2")
                expected = expected.replace(b"minor_version=0", b"minor_version=14")
                expected = expected.replace(b"build_version=0", b"build_version=37")
                self.assertEqual(versioned.read("manifest"), expected)
                for name in base.namelist():
                    if name != "manifest":
                        self.assertEqual(base.read(name), versioned.read(name))

    def test_reject_invalid_release_versions_without_overwriting_package(self):
        invalid = ["", "v1.2.3", "01.2.3", "1.02.3", "1.2.03", "1.2", "1.2.3-beta",
                   "1.2.3+build", "-1.2.3", "1.2.3\ntitle=Other", "1.٢.3",
                   "256.2.3", "1.256.3", "1.2.65536", "99999999999999999999.0.0"]
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ):
            target = Path(tmp) / "existing.zip"
            target.write_bytes(b"prior-package")
            for version in invalid:
                with self.subTest(version=version):
                    os.environ["VENARYO_TV_VERSION"] = version
                    with self.assertRaises(ValueError):
                        PACK.build(target)
                    self.assertEqual(target.read_bytes(), b"prior-package")

    def test_release_manifest_rejects_duplicate_and_missing_versions(self):
        original = (ROOT / "manifest").read_bytes()
        self.assertIn(b"major_version=255", PACK.release_manifest(original, "255.255.65535"))
        for raw in (original + b"major_version=1\n", original.replace(b"build_version=0\n", b"")):
            with self.assertRaises(ValueError):
                PACK.release_manifest(raw, "1.2.3")

    def test_icons(self):
        for name, size in [("channel-hd",(540,405)),("channel-sd",(246,140)),("splash-hd",(1280,720))]:
            blob = (ROOT / f"images/{name}.png").read_bytes()
            self.assertEqual(blob[:8], b"\x89PNG\r\n\x1a\n")
            self.assertEqual(struct.unpack(">II",blob[16:24]), size)

    def test_component_scripts(self):
        for f in (ROOT / "components").glob("*.xml"):
            for script in ET.parse(f).getroot().findall("script"):
                self.assertTrue((ROOT / script.attrib["uri"][5:]).is_file())

    def test_remote_focus_uses_native_labellist_fields(self):
        row = ET.parse(ROOT / "components/VenaryoScene.xml").find(".//LabelList")
        self.assertIsNotNone(row)
        native = {"id", "translation", "itemSize", "itemSpacing", "numRows", "color", "focusedColor", "font", "focusedFont", "focusBitmapBlendColor", "vertFocusAnimationStyle"}
        self.assertTrue(set(row.attrib) <= native)
        self.assertNotEqual(row.attrib["color"], row.attrib["focusedColor"])

    def test_brand_and_entry(self):
        props = dict(line.split("=",1) for line in (ROOT / "manifest").read_text().splitlines())
        self.assertEqual(props["title"], "Venaryo")
        for name in ["major_version", "minor_version","build_version"]:
            self.assertTrue(props[name].isdecimal())
        self.assertIn('createScene("VenaryoScene")', (ROOT / "source/main.brs").read_text())

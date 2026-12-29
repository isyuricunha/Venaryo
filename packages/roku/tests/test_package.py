"""Sideload ZIP structure, deterministic bytes, platform versions and scope."""
import importlib.util
import struct
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path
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

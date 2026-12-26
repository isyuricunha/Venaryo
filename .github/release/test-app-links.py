#!/usr/bin/env python3
"""Check shared installer URLs against the two app release note contracts."""
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def source(path):
    return (ROOT / path).read_text(encoding="utf-8")


def aliases(product):
    notes = source(f"packages/{product}/feed-release.md")
    return set(re.findall(r"@BASE@/([^ )]+)", notes.replace("@SUFFIX@", "")))


class AppLinks(unittest.TestCase):
    def test_release_notes_and_web_downloads(self):
        about = source("packages/web/src/app/settings/about.tsx")
        self.assertIn("https://github.com/isyuricunha/Venaryo", about)
        for product, num in (("desktop", 6), ("android", 3)):
            links = re.findall(rf"'{re.escape('venaryo-'+product)}/([^']+)'", about)
            self.assertEqual(len(links), num)
            self.assertLessEqual(set(links), aliases(product))
            self.assertTrue(all(link.startswith("venaryo-"+product+"-") for link in links))

    def test_linux_and_android_configuration_downloads(self):
        frontend = source("packages/frontend/src/components/menu/save-install.tsx")
        self.assertIn("releases/download/venaryo-desktop/venaryo-desktop-", frontend)
        self.assertIn("releases/download/venaryo-android/venaryo-android-arm64-v8a.apk", frontend)
        for arch in ("x64", "arm64"):
            self.assertIn(f"venaryo-desktop-linux-{arch}.AppImage", aliases("desktop"))
        self.assertRegex(frontend, r"DESKTOP_ASSET_URL\}linux-\$\{arch \?\? 'x64'\}\.AppImage")
        self.assertNotRegex(frontend, r"DESKTOP_ASSET_URL[^\n]+\.flatpak")

    def test_native_updaters_use_only_fork_channels(self):
        desktop = source("packages/desktop/app/src/updates.rs")
        self.assertIn("https://github.com/isyuricunha/Venaryo/releases/download", desktop)
        self.assertIn("{RELEASES}/venaryo-desktop/", desktop)
        android = source("packages/android/app/build.gradle.kts")
        self.assertIn("https://github.com/isyuricunha/Venaryo/releases/download", android)
        self.assertIn('applicationId = "io.github.isyuricunha.venaryo"', android)
        updater = source("packages/android/app/src/main/kotlin/io/github/viren070/aiostreams/Updater.kt")
        self.assertIn("venaryo-android$suffix", updater)
        self.assertIn("${BuildConfig.UPDATE_FEED}/$archive/$name", updater)

    def test_docs_list_only_published_formats(self):
        docs = source("packages/docs/src/lib/downloads.ts")
        for product in ("desktop", "android"):
            links = set(re.findall(rf"{product}\('(venaryo-[^']+)'\)", docs))
            self.assertTrue(links)
            self.assertLessEqual(links, aliases(product))
        self.assertNotIn("aiostreams-android-", docs)
        self.assertNotIn("aiostreams-desktop-", docs)
        self.assertNotRegex(docs, r"[.]flatpak['\"]")


if __name__ == "__main__":
    unittest.main()

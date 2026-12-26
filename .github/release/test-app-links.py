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

    def test_tv_downloads_are_explicitly_upstream(self):
        about = source("packages/web/src/app/settings/about.tsx")
        tv = re.findall(r"\[\s*'([^']+)',\s*'(smart-tv/[^']+)',?\s*\]", about)
        self.assertEqual(
            tv,
            [
                ("LG webOS · AIOStreams IPK (upstream)", "smart-tv/aiostreams-webos.ipk"),
                ("Samsung Tizen · AIOStreams WGT (upstream)", "smart-tv/aiostreams-tizen.wgt"),
            ],
        )
        self.assertIn("https://github.com/Viren070/AIOStreams/releases/download", about)
        self.assertRegex(
            about,
            r"asset\.startsWith\('smart-tv/'\)\s*\? upstreamTvRelease\s*: release",
        )

    def test_linux_and_android_configuration_downloads(self):
        frontend = source("packages/frontend/src/components/menu/save-install.tsx")
        self.assertIn("releases/download/venaryo-desktop/venaryo-desktop-", frontend)
        self.assertIn("releases/download/venaryo-android/venaryo-android-arm64-v8a.apk", frontend)
        for arch in ("x64", "arm64"):
            self.assertIn(f"venaryo-desktop-linux-{arch}.AppImage", aliases("desktop"))
        self.assertRegex(frontend, r"DESKTOP_ASSET_URL\}linux-\$\{arch \?\? 'x64'\}\.AppImage")
        self.assertNotRegex(frontend, r"DESKTOP_ASSET_URL[^\n]+\.flatpak")

    def test_web_documentation_and_upstream_credit(self):
        root = "packages/web/src/app/settings/"
        common = source(root + "_components/common.tsx")
        about = source(root + "about.tsx")
        theme = source(root + "theme.tsx")
        versions = source(root + "_components/version-settings.tsx")
        self.assertIn(
            "export const DOCS_URL = 'https://isyuricunha.github.io/Venaryo/docs';",
            common,
        )
        for text, suffix in (
            (about, "apps/"),
            (theme, "reference/web-app-css/"),
            (versions, "reference/version-badges/"),
        ):
            self.assertIn("${DOCS_URL}/" + suffix, text)
            self.assertNotIn("https://aiostreams.org", text)
        credits = about.split("function credits(", 1)[1]
        names = re.findall(r"name: '([^']+)'", credits)
        self.assertEqual(
            names, ["AIOStreams (Viren070)", "Seanime", "Jellyfin", "mpv", "FFmpeg", "MPVKit"]
        )
        self.assertIn("https://github.com/Viren070/AIOStreams'", credits)
        self.assertIn("<LicensesSetting />", about)
        self.assertIn("https://github.com/Viren070/AIOStreams/releases/download", about)
        for filename, text in (
            ("en-GB.po", "The original project that Venaryo is based on."),
            ("pt-BR.po", "Projeto original que deu origem ao Venaryo."),
        ):
            catalog = source("packages/web/src/locales/" + filename)
            self.assertIn(
                'msgid "The original project that Venaryo is based on."\n'
                + f'msgstr "{text}"',
                catalog,
            )

    def test_configuration_documentation_uses_published_pages_routes(self):
        root = "packages/frontend/src/"
        links = source(root + "lib/venaryo-release.ts")
        self.assertIn(
            "export const DOCS_BASE_URL = 'https://isyuricunha.github.io/Venaryo/docs';",
            links,
        )
        self.assertNotIn("/blob/Venaryo/packages/docs/content/docs", links)
        expected = {
            "components/menu/about/_components/resources.tsx": (
                "/", "/configuration/setup/"
            ),
            "components/menu/addons/_components/addon-fetching-behavior.tsx": (
                "/guides/groups/", "/reference/stream-expressions/"
            ),
            "components/menu/app-preview.tsx": ("/download/",),
            "components/menu/filters/index.tsx": (
                "/reference/stream-expressions/",
                "/reference/stream-expressions/#function-reference",
            ),
            "components/menu/formatter/formatter-selection.tsx": (
                "/reference/custom-formatter/",
            ),
            "components/menu/miscellaneous/_components/variants/index.tsx": (
                "/reference/config-expressions/",
            ),
            "components/menu/profiles/trackers.tsx": (
                "/reference/addon-protocol/watch-state/",
            ),
            "components/menu/save-install.tsx": ("/apps",),
            "components/shared/templates/export-modal.tsx": (
                "/reference/templates/",
            ),
            "routes/index-page.tsx": ("/",),
        }
        for path, suffixes in expected.items():
            text = source(root + path)
            for suffix in suffixes:
                with self.subTest(path=path, suffix=suffix):
                    self.assertIn("${DOCS_BASE_URL}" + suffix, text)
            if path != "components/menu/save-install.tsx":
                self.assertNotIn("https://aiostreams.org", text)
        install = source(root + "components/menu/save-install.tsx")
        for suffix in ("/#get-the-app", "/smart-tv/#lg-tvs", "/smart-tv/#samsung-tvs"):
            self.assertIn("${DOCS_APPS_URL}" + suffix, install)
        self.assertIn("AIOStreams public instances (upstream)", install)
        self.assertEqual(
            re.findall(r'https://aiostreams\.org/[^"\s]+', install),
            ["https://aiostreams.org/getting-started/public-instances/"],
        )

    def test_inherited_provider_help_identifies_upstream_guides(self):
        constants = source("packages/core/src/utils/constants.ts")
        self.assertIn(
            "[Upstream AIOStreams Usenet guide]"
            "(https://aiostreams.org/guides/usenet/#client-or-server)",
            constants,
        )
        self.assertEqual(
            constants.count(
                "[Upstream AIOStreams Usenet guide]"
                "(https://aiostreams.org/guides/usenet/#nzbdav-altmount-and-stremthru-newz)"
            ),
            2,
        )
        feature = source("packages/core/src/utils/feature.ts")
        self.assertIn(
            "[Upstream AIOStreams setup guide]"
            "(https://aiostreams.org/guides/qbittorrent/)",
            feature,
        )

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

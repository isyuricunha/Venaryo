#!/usr/bin/env python3
"""Check installer URLs, native identities, and the generated product release catalog."""
import json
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

    def test_tv_packages_link_to_first_party_installation_guides(self):
        about = source("packages/web/src/app/settings/about.tsx")
        anchors = re.findall(r"\${DOCS_URL}/apps/smart-tv/#([a-z-]+)", about)
        self.assertCountEqual(anchors, ["lg-tvs", "samsung-tvs", "roku"])
        self.assertNotIn("smart-tv/aiostreams-", about)
        self.assertNotIn("https://github.com/Viren070/AIOStreams/releases/download", about)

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
        self.assertRegex(
            android,
            r'applicationId\s*=\s*if \(tvEdition\) "io\.github\.isyuricunha\.venaryo\.tv"'
            r'\s*else "io\.github\.isyuricunha\.venaryo"',
        )
        self.assertIn('buildConfigField("boolean", "TV_EDITION", tvEdition.toString())', android)
        native = "packages/android/app/src/main/kotlin/io/github/viren070/aiostreams/"
        updater = source(native + "Updater.kt")
        tv_feed = source(native + "TvUpdateFeed.kt")
        self.assertRegex(updater, r"if \(BuildConfig\.TV_EDITION\) \{\s*checkTv\(\)\s*return@execute")
        self.assertIn("venaryo-android$suffix", updater)
        self.assertIn("${BuildConfig.UPDATE_FEED}/$archive/$name", updater)
        self.assertIn('PACKAGE_ID = "io.github.isyuricunha.venaryo.tv"', tv_feed)
        self.assertIn('MANIFEST_NAME = "android-tv-update.json"', tv_feed)
        self.assertIn('https://github.com/isyuricunha/Venaryo/releases/download', tv_feed)
        self.assertIn('"venaryo-tv-v$version"', tv_feed)

    def test_docs_list_only_published_formats(self):
        docs = source("packages/docs/src/lib/downloads.ts")
        # The export now reads a verified, immutable per-product snapshot.
        # Check its actual installer contract against the independent feed notes,
        # not the obsolete literal URL calls on the documentation page.
        snapshot = json.loads(source("packages/docs/src/lib/releases.generated.json"))
        self.assertEqual(snapshot["schemaVersion"], 1)
        self.assertEqual(set(snapshot["latest"]), {"server", "desktop", "android", "tv"})
        supported = {
            "desktop": {"venaryo-desktop-" + name for name in
                        re.findall(r"desktopFile\(\s*'([^']+)'", docs)},
            "android": {"venaryo-android-" + abi + ".apk" for abi in
                        re.findall(r"androidFile\(\s*'([^']+)'", docs)},
        }
        base = "https://github.com/isyuricunha/Venaryo/releases"
        for product, names in supported.items():
            with self.subTest(product=product):
                release = snapshot["latest"][product]
                tag, version = release["tag"], release["version"]
                self.assertRegex(version, r"^[0-9]+\.[0-9]+\.[0-9]+$")
                self.assertRegex(
                    tag, rf"^(venaryo-v[0-9]+\.[0-9]+\.[0-9]+\.[0-9]{{14}}-|venaryo-)"
                         rf"{product}-v{re.escape(version)}$",
                )
                self.assertEqual(release["url"], f"{base}/tag/{tag}")
                self.assertEqual(names, aliases(product))
                self.assertEqual(set(release["assets"]), names)
                self.assertEqual(
                    release["assets"],
                    {name: f"{base}/download/{tag}/{name}" for name in names},
                )
        tv = snapshot["latest"]["tv"]
        tv_version = tv["version"]
        self.assertRegex(tv_version, r"^[0-9]+\.[0-9]+\.[0-9]+$")
        self.assertEqual(tv["tag"], f"venaryo-tv-v{tv_version}")
        self.assertEqual(tv["url"], f"{base}/tag/{tv['tag']}")
        tv_names = {
            f"venaryo-webos-{tv_version}.ipk",
            f"venaryo-tizen-{tv_version}-unsigned.wgt",
            f"venaryo-roku-{tv_version}.zip",
        }
        if tuple(map(int, tv_version.split("."))) > (1, 0, 0):
            tv_names.update(
                f"venaryo-android-tv-{abi}-{tv_version}.apk"
                for abi in ("arm64-v8a", "armeabi-v7a", "universal")
            )
            tv_names.add("android-tv-update.json")
            self.assertNotIn("SHA256SUMS", tv["assets"])
        elif "SHA256SUMS" in tv["assets"]:
            tv_names.add("SHA256SUMS")  # Historical public assets remain available.
        self.assertEqual(
            tv["assets"],
            {name: f"{base}/download/{tv['tag']}/{name}" for name in tv_names},
        )
        for product, release in snapshot["latest"].items():
            with self.subTest(history=product):
                history = snapshot["history"][product]
                newest = max(history, key=lambda item: tuple(map(int, item["version"].split("."))))
                self.assertEqual(release["tag"], newest["tag"])
                self.assertEqual(release["version"], newest["version"])
        page = source("packages/docs/src/components/download-page.tsx")
        self.assertIn("import snapshot from '@/lib/releases.generated.json'", page)
        self.assertIn("buildDownloads(snapshot)", page)
        # Both locale routes must use the same verified catalog consumer.
        # Do not allow either language to silently switch to a fixed URL list.
        for locale, route in (
            ("en", "packages/docs/src/app/(en)/(home)/download/page.tsx"),
            ("pt-br", "packages/docs/src/app/pt-br/(home)/download/page.tsx"),
        ):
            with self.subTest(locale=locale):
                localized_page = source(route)
                self.assertIn(
                    "from '@/components/download-page'", localized_page
                )
                self.assertIn(f'<DownloadPage locale="{locale}" />', localized_page)
                self.assertIn(f"downloadMetadata('{locale}')", localized_page)
        self.assertIn("release.assets[name] === url ? url : undefined", docs)
        self.assertNotIn("aiostreams-android-", docs)
        self.assertNotIn("aiostreams-desktop-", docs)
        self.assertNotRegex(docs, r"[.]flatpak['\"]")


if __name__ == "__main__":
    unittest.main()

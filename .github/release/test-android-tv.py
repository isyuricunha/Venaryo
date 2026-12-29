#!/usr/bin/env python3
"""Focused packaging and signing contract tests (no production key or GH writes)."""
import hashlib
import json
import os
import subprocess
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

import android_tv as tv


class AndroidTV(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)

    def apk(self, path, abis):
        with ZipFile(path, "w") as archive:
            for abi in abis:
                archive.writestr(f"lib/{abi}/libplayer.so", b"test")
            archive.writestr("AndroidManifest.xml", b"synthetic")

    def test_version_code_unique_and_monotonic(self):
        versions = ["0.0.0", "0.0.65535", "0.1.0", "0.255.65535", "1.0.0", "1.0.1", "124.255.65535"]
        codes = [tv.version_code(version) for version in versions]
        self.assertEqual(codes, sorted(set(codes)))
        self.assertEqual(tv.version_code("1.0.1"), 16777218)
        for version in ("125.255.65535", "1.0.65536", "01.0.0", "1.256.0", "1.0.0-beta", "1.0.0\n"):
            with self.subTest(version=version), self.assertRaises(ValueError):
                tv.version_code(version)

    def test_identity_signatures_and_abis(self):
        version = "1.0.1"
        path = self.root / "fixture.apk"
        badging = ("package: name='io.github.isyuricunha.venaryo.tv' versionCode='16777218' versionName='1.0.1'\n"
                   "sdkVersion:'24'\ntargetSdkVersion:'36'\napplication-label:'Venaryo TV'\nleanback-launchable-activity: name='Activity'\n"
                   "uses-feature-not-required: name='android.hardware.touchscreen'\n")
        certificate = "-----BEGIN CERTIFICATE-----\nY2VydGlmaWNhdGU=\n-----END CERTIFICATE-----\n"
        fingerprint = hashlib.sha256(b"certificate").hexdigest()
        signer = "Number of signers: 1\nSigner #1 certificate SHA-256 digest: " + fingerprint + "\n" + certificate
        with patch.object(tv, "tool", side_effect=lambda name: name):
            for abi, abis in tv.ABIS.items():
                self.apk(path, abis)
                with patch.object(tv.subprocess, "check_output", side_effect=[badging, signer]):
                    self.assertEqual(tv.verify_apk(path, abi, version), fingerprint)
            # New AAPT2 versions corrected the field label to minSdkVersion.
            with patch.object(tv.subprocess, "check_output", side_effect=[badging.replace("sdkVersion", "minSdkVersion"), signer]):
                self.assertEqual(tv.verify_apk(path, "universal", version), fingerprint)
            # Build Tools 37 reports scheme-specific signer labels.
            new_signer = signer.replace("Signer #1", "V2 Signer:")
            with patch.object(tv.subprocess, "check_output", side_effect=[badging, new_signer]) as calls:
                self.assertEqual(tv.verify_apk(path, "universal", version), fingerprint)
                self.assertEqual(calls.call_args_list[1].args[0],
                                 ["apksigner", "verify", "--verbose", "--print-certs-pem", path])
            with patch.object(tv.subprocess, "check_output", side_effect=[badging, subprocess.CalledProcessError(1, "apksigner")]):
                with self.assertRaises(subprocess.CalledProcessError):
                    tv.verify_apk(path, "universal", version)
            for invalid in [badging.replace(".venaryo.tv", ".venaryo"), badging.replace("16777218", "1"),
                            badging.replace("1.0.1", "1.0.2"), badging.replace("sdkVersion:'24'", "sdkVersion:'25'"),
                            badging.replace("targetSdkVersion:'36'", "targetSdkVersion:'35'"), badging.replace("leanback-launchable-activity", "launchable-activity"),
                            badging.replace("feature-not-required", "feature"), badging + " uses-feature: name='android.hardware.touchscreen'\n",
                            badging + "application-debuggable\n", badging.replace("Venaryo TV", "Venaryo")]:
                with patch.object(tv.subprocess, "check_output", side_effect=[invalid, signer]), self.assertRaises(ValueError):
                    tv.verify_apk(path, "universal", version)
            with patch.object(tv.subprocess, "check_output", side_effect=[badging, ""]):
                with self.assertRaisesRegex(ValueError, "signing certificates"):
                    tv.verify_apk(path, "universal", version)
            self.apk(path, ["arm64-v8a", "x86_64"])
            with patch.object(tv.subprocess, "check_output", side_effect=[badging, signer]), self.assertRaisesRegex(ValueError, "ABI"):
                tv.verify_apk(path, "universal", version)

    def test_reject_ambiguous_or_invalid_signing_certificates(self):
        certificate = "-----BEGIN CERTIFICATE-----\nY2VydGlmaWNhdGU=\n-----END CERTIFICATE-----\n"
        valid = "Number of signers: 1\n" + certificate
        for invalid in ("", certificate, "Number of signers: 1\n", valid + certificate,
                        valid + "Number of signers: 1\n", valid.replace(": 1", ": 2"),
                        valid.replace(": 1", ": 0"), valid.replace("Y2VydGlmaWNhdGU=", "AAA"),
                        valid.replace("Y2VydGlmaWNhdGU=", "!!!"), valid + "-----BEGIN CERTIFICATE-----\n"):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                tv.signer_sha256(invalid)

    def test_manifest_is_exact_and_bound_to_every_signed_apk(self):
        source = self.root / "source"
        source.mkdir()
        version = "1.0.1"
        for abi, libs in tv.ABIS.items():
            self.apk(source / f"app-{abi}-release.apk", libs)
        staged = self.root / "staged"
        with patch.object(tv, "verify_apk", return_value="a"*64):
            tv.stage(version, source, staged)
            self.assertEqual(set(tv.verify_assets(version, staged)), set(tv.names(version)))
            feed = staged / tv.FEED
            original = feed.read_text()
            data = json.loads(original)
            data["apks"].pop("universal")
            with self.assertRaises(ValueError):
                tv.validate_manifest(data, version)
            data = json.loads(original)
            data["apks"]["arm64-v8a"]["size"] = tv.MAX_APK_BYTES + 1
            with self.assertRaises(ValueError):
                tv.validate_manifest(data, version)
            data = json.loads(original)
            data["apks"]["arm64-v8a"]["name"] = "venaryo-android-arm64-v8a.apk"
            with self.assertRaises(ValueError):
                tv.validate_manifest(data, version)
            path = staged / tv.filename("arm64-v8a", version)
            path.write_bytes(path.read_bytes() + b"tampered")
            with self.assertRaisesRegex(ValueError, "feed does not match"):
                tv.verify_assets(version, staged)
        with patch.object(tv, "verify_apk", side_effect=["a"*64, "b"*64, "a"*64]), self.assertRaisesRegex(ValueError, "different signing"):
            tv.stage(version, source, self.root / "wrong-key")
        (source / "app-universal-release.apk").unlink()
        with patch.object(tv, "verify_apk", return_value="a"*64), self.assertRaisesRegex(ValueError, "Missing signed"):
            tv.stage(version, source, self.root / "partial")


if __name__ == "__main__":
    unittest.main()

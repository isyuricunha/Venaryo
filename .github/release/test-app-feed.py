#!/usr/bin/env python3
import importlib.util
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("guard", Path(__file__).with_name("check-app-feed.py"))
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)


class AppFeed(unittest.TestCase):
    def test_monotonic_version(self):
        for product in ("desktop", "android"):
            brand = "Venaryo " + product.title()
            for title in (
                brand + " - Updates (v0.1.10)",
                brand + " - Nightly Channel (v0.1.10)",
                brand + " v0.1.10",
                brand + " v0.1.10 nightly",
            ):
                with self.subTest(product=product, title=title):
                    guard.check("0.1.10", title, product)
                    guard.check("0.1.11", title, product)
                    with self.assertRaisesRegex(ValueError, "newer"):
                        guard.check("0.1.9", title, product)
            guard.check("0.1.1", "", product)

    def test_cross_product_and_malformed_titles_are_rejected(self):
        for product, other in (("desktop", "Android"), ("android", "Desktop")):
            brand = "Venaryo " + product.title()
            for title in (
                "Venaryo " + other + " - Updates (v0.1.10)",
                "Venaryo " + other + " - Nightly Channel (v0.1.10)",
                "Venaryo " + other + " v0.1.10",
                brand + " - Release (v0.1.10)",
                brand + " - Updates v0.1.10",
                brand + " - updates (v0.1.10)",
                brand + " - Nightly channel (v0.1.10)",
                brand + " - Stable Channel (v0.1.10)",
                brand + " - Updates (v0.1)",
                brand + " - Updates (v00.1.10)",
                brand + " - Updates (v0.1.10) nightly",
                brand + " - Updates (v0.1.10) unexpected",
                "other product",
            ):
                with self.subTest(product=product, title=title):
                    with self.assertRaisesRegex(ValueError, "unexpected"):
                        guard.check("0.1.11", title, product)
        with self.assertRaisesRegex(ValueError, "unexpected"):
            guard.check("0.1.11", "", "server")

    def test_numeric_version_order_and_invalid_candidate(self):
        for product in ("desktop", "android"):
            title = "Venaryo " + product.title() + " - Updates (v1.10.2)"
            guard.check("1.10.10", title, product)
            with self.assertRaisesRegex(ValueError, "newer"):
                guard.check("1.9.999", title, product)
            with self.assertRaisesRegex(ValueError, "SemVer"):
                guard.check("1.010.10", title, product)


if __name__ == "__main__":
    unittest.main()

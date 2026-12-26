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
            title = "Venaryo " + product.title() + " v0.1.10"
            guard.check("0.1.10", title, product)
            guard.check("0.1.11", title, product)
            guard.check("0.1.1", "", product)
            with self.assertRaisesRegex(ValueError, "newer"):
                guard.check("0.1.9", title, product)
            with self.assertRaisesRegex(ValueError, "unexpected"):
                guard.check("0.1.11", "other product", product)


if __name__ == "__main__":
    unittest.main()

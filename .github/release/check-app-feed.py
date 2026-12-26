#!/usr/bin/env python3
"""Reject a queued app build that would replace a newer release feed."""
import re
import sys


SEMVER = r"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)"


def version(value):
    if not re.fullmatch(SEMVER, value):
        raise ValueError("Expected an app SemVer")
    return tuple(map(int, value.split(".")))


def check(candidate, title, product):
    wanted = version(candidate)
    if product not in {"desktop", "android"}:
        raise ValueError("Existing app feed has an unexpected identity")
    if not title:
        return
    brand = "Venaryo " + product.title()
    # Existing releases remain valid during the display-title migration.
    # Stable feeds use Updates; retain the internal nightly title form.
    match = re.fullmatch(re.escape(brand) + rf" - (?:Updates|Nightly Channel) \(v({SEMVER})\)", title)
    if match is None:
        match = re.fullmatch(re.escape(brand) + rf" v({SEMVER})(?: nightly)?", title)
    if match is None:
        raise ValueError("Existing app feed has an unexpected identity")
    if version(match.group(1)) > wanted:
        raise ValueError("A newer app feed is already published")


if __name__ == "__main__":
    check(*sys.argv[1:])

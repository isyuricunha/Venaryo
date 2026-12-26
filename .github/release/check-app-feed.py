#!/usr/bin/env python3
"""Reject a queued app build that would replace a newer release feed."""
import re
import sys


def version(value):
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", value):
        raise ValueError("Expected an app SemVer")
    return tuple(map(int, value.split(".")))


def check(candidate, title, product):
    wanted = version(candidate)
    if not title:
        return
    match = re.fullmatch(r"Venaryo (Desktop|Android) v([0-9]+\.[0-9]+\.[0-9]+)(?: nightly)?", title)
    if not match or match.group(1).lower() != product:
        raise ValueError("Existing app feed has an unexpected identity")
    if version(match.group(2)) > wanted:
        raise ValueError("A newer app feed is already published")


if __name__ == "__main__":
    check(*sys.argv[1:])

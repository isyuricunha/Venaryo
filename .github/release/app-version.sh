#!/usr/bin/env bash
set -euo pipefail
# Python integers avoid shell arithmetic overflow and octal parsing. The
# workflow has already checked out the exact pushed SHA and fetched all tags.
exec python3 - "$@" <<'PYTHON'
import os
from datetime import datetime, timezone
import re
import subprocess
import sys

product, requested, run, sha, output = sys.argv[1:]
if product not in {"desktop", "android"}:
    sys.exit("Unknown app release product")
if not re.fullmatch(r"[1-9][0-9]*", run) or not re.fullmatch(r"[0-9a-f]{40}", sha):
    sys.exit("Invalid app release run or commit")

prefix = product + "-v"
semver = r"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)"
# A fourth numeric component sorts after its server and is not SemVer.
ordered = rf"venaryo-v{semver}\.[0-9]{{14}}-"
pattern = re.compile(rf"(?:{ordered})?{prefix}({semver})")
server = re.compile(rf"venaryo-v({semver})")


def git(*args):
    return subprocess.check_output(["git", *args], text=True).strip()


def version(tag):
    if tag == "venaryo-android-v0.1.25" and product == "android":
        return (0, 1, 25)
    match = pattern.fullmatch(tag)
    return tuple(map(int, match.group(1).split("."))) if match else None


def ancestor(old, new):
    result = subprocess.run(["git", "merge-base", "--is-ancestor", old, new])
    if result.returncode not in (0, 1):
        sys.exit("Could not verify app release history")
    return result.returncode == 0


if git("rev-parse", "--verify", sha + "^{commit}") != sha:
    sys.exit("App release candidate is not a commit")

tags, names, servers = {}, {}, []
for tag in git("tag", "--list", prefix + "*", "venaryo-v*", "venaryo-android-v0.1.25").splitlines():
    if match := server.fullmatch(tag):
        servers.append(tuple(map(int, match[1].split("."))))
    v = version(tag)
    if v is not None:
        target = git("rev-parse", "--verify", "refs/tags/" + tag + "^{commit}")
        if v in names:
            sys.exit("Duplicate app archive version")
        names[v] = tag
        tags[v] = target

highest = max(tags, default=(0, 0, 0))
# A later release on this push's descendants must never be replaced by an
# out-of-order build, even if the caller explicitly requests a higher number.
if any(target != sha and ancestor(sha, target) for target in set(tags.values())):
    sys.exit("A newer app commit has already been tagged")

same = [v for v, target in tags.items() if target == sha]
if requested:
    chosen = version(requested)
    if chosen is None:
        sys.exit("Expected " + prefix + "1.2.3")
    if chosen in tags and tags[chosen] != sha:
        sys.exit("Tag targets a different commit")
    if chosen < highest:
        sys.exit("App release version would downgrade the current feed")
    if same and chosen not in same:
        sys.exit("App release candidate already has a reserved version")
else:
    # Reuse the authoritative release number on an exact-SHA rerun. Never
    # downgrade to a superseded tag on this same commit.
    if same:
        chosen = max(same)
        if chosen < highest:
            sys.exit("App release version would downgrade the current feed")
    else:
        # The caller holds the per-product release slot from fresh checkout
        # through publish. Count existing tags, including failed reservations:
        # never reclaim a number assigned to another SHA.
        major, minor, base_patch = max(highest, (0, 1, 0))
        chosen = (major, minor, base_patch + 1)

if chosen in tags and tags[chosen] != sha:
    sys.exit("Tag targets a different commit")
number = ".".join(map(str, chosen))
release = names.get(chosen, prefix + number)
if requested and requested != prefix + number and chosen not in names and os.getenv("CHECK_ORDERED") == "1":
    release = requested
if requested and requested not in (prefix + number, release):
    sys.exit("Unknown ordered archive")
# Only the publisher assigns the timestamp, after compilation. A retry always
# reuses the previously reserved tag. Android 0.1.25 bridges legacy clients.
if os.getenv("ORDERED_RELEASE") == "1" and chosen not in names:
    if not servers:
        sys.exit("Missing stable server release")
    if product == "android" and chosen == (0, 1, 25):
        release = "venaryo-android-v0.1.25"
    elif product != "android" or chosen > (0, 1, 25):
        anchor = ".".join(map(str, max(servers)))
        stamp = datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")
        release = f"venaryo-v{anchor}.{stamp}-{prefix}{number}"
with open(output, "a", encoding="utf-8") as file:
    print("version=" + number, file=file)
    print("release=" + release, file=file)
PYTHON

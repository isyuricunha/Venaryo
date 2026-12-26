#!/usr/bin/env bash
set -euo pipefail
# Python integers avoid shell arithmetic overflow and octal parsing. The
# workflow has already checked out the exact pushed SHA and fetched all tags.
exec python3 - "$@" <<'PYTHON'
import re
import subprocess
import sys

product, requested, run, sha, output = sys.argv[1:]
if product not in {"desktop", "android"}:
    sys.exit("Unknown app release product")
if not re.fullmatch(r"[1-9][0-9]*", run) or not re.fullmatch(r"[0-9a-f]{40}", sha):
    sys.exit("Invalid app release run or commit")

prefix = product + "-v"
pattern = re.compile(re.escape(prefix) + r"((?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*))")


def git(*args):
    return subprocess.check_output(["git", *args], text=True).strip()


def version(tag):
    match = pattern.fullmatch(tag)
    return tuple(map(int, match.group(1).split("."))) if match else None


def ancestor(old, new):
    result = subprocess.run(["git", "merge-base", "--is-ancestor", old, new])
    if result.returncode not in (0, 1):
        sys.exit("Could not verify app release history")
    return result.returncode == 0


if git("rev-parse", "--verify", sha + "^{commit}") != sha:
    sys.exit("App release candidate is not a commit")

tags = {}
for tag in git("for-each-ref", "--format=%(refname:strip=2)", "refs/tags/" + prefix + "*").splitlines():
    v = version(tag)
    if v is not None:
        target = git("rev-parse", "--verify", "refs/tags/" + tag + "^{commit}")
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
with open(output, "a", encoding="utf-8") as file:
    print("version=" + number, file=file)
    print("release=" + prefix + number, file=file)
PYTHON

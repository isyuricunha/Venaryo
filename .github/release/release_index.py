"""Keep the latest stable downloads together without changing any release tags."""

import json
import re
import subprocess

REPO = "isyuricunha/Venaryo"
API = f"repos/{REPO}/releases"
PRODUCTS = {
    "venaryo": "Venaryo",
    "desktop": "Venaryo Desktop",
    "android": "Venaryo Android",
}
TV_TAG = re.compile(r"venaryo-tv-v([0-9]+\.[0-9]+\.[0-9]+)")
TAG = re.compile(
    r"(?:venaryo-(?=android-v0\.1\.25$)|venaryo-v[0-9]+\.[0-9]+\.[0-9]+\.[0-9]{14}-(?=desktop|android))?"
    r"(venaryo|desktop|android)-v([0-9]+\.[0-9]+\.[0-9]+)"
)
START = "<!-- venaryo-downloads:start -->"
END = "<!-- venaryo-downloads:end -->"


def api(path, body=None):
    args = ["gh", "api", path]
    data = None
    if body is not None:
        args.extend(["--method", "PATCH", "--input", "-"])
        data = json.dumps({"body": body})
    return json.loads(subprocess.check_output(args, input=data, text=True))


def changes(releases):
    stable = []
    for release in releases:
        match = TAG.fullmatch(release["tag_name"])
        tv = TV_TAG.fullmatch(release["tag_name"])
        if (
            (match or tv)
            and not release["draft"]
            and not release["prerelease"]
            and release["published_at"]
        ):
            stable.append((release, *(match.groups() if match else ("tv", tv[1]))))

    stable.sort(key=lambda row: (row[0]["published_at"], row[0]["id"]), reverse=True)
    latest = {}
    for release, product, version in stable:
        latest.setdefault(product, (release, version))
    if not PRODUCTS.keys() <= latest.keys():
        raise ValueError("Missing a stable product release")

    lines = [
        START,
        "### Latest downloads",
        "",
        "| Product | Version | Published (UTC) |",
        "| --- | --- | --- |",
    ]
    for product, (release, version) in latest.items():
        url = f"https://github.com/{REPO}/releases/tag/{release['tag_name']}"
        date = release["published_at"][:16].replace("T", " ")
        label = (PRODUCTS | {"tv": "Venaryo TV"})[product]
        lines.append(f"| [{label}]({url}) | **{version}** | {date} |")
    block = "\n".join([*lines, "", END, "", ""])

    for release, product, _ in stable:
        old = release["body"] or ""
        original = old
        if old.startswith(START):
            _, marker, original = old.partition(END)
            if not marker:
                raise ValueError("Incomplete download index")
            original = original.removeprefix("\n\n")
        # Remove our block when a version becomes historical.
        new = (block if latest[product][0] is release else "") + original
        if new != old:
            yield release, new


def main():
    # The REST list is not guaranteed to follow publication time.
    releases = []
    page = 1
    while True:
        batch = api(f"{API}?per_page=100&page={page}")
        releases.extend(batch)
        if len(batch) < 100:
            break
        page += 1
    updates = list(changes(releases))
    for release, body in updates:
        path = f"{API}/{release['id']}"
        current = api(path)
        if any(
            current[k] != release[k]
            for k in ("body", "tag_name", "draft", "prerelease", "published_at")
        ):
            raise RuntimeError("Release changed during indexing")
        result = api(path, body)
        if result["body"] != body:
            raise RuntimeError("Release notes did not match")
        print("Updated", release["tag_name"])
    print(f"{len(updates)} release notes updated")


if __name__ == "__main__":
    main()

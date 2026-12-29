#!/usr/bin/env python3
"""Create the static per-product release catalog from a complete public GitHub release listing."""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / ".github/release"))
from release_index import REPO, TAG, TV_TAG, START, END

BASE = f"https://github.com/{REPO}/releases"
PRODUCTS = ("server", "desktop", "android", "tv")
SEMVER = re.compile(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)")
DIGEST = re.compile(r"sha256:[a-f0-9]{64}")


def require(condition, message):
    if not condition:
        raise ValueError(message)


class FeedInTransition(ValueError):
    """A rolling update feed does not match its archive, usually mid-promotion."""


def semver(value):
    require(isinstance(value, str) and SEMVER.fullmatch(value), "Invalid stable version")
    return tuple(map(int, value.split(".")))


def product_version(tag):
    match = TAG.fullmatch(tag)
    tv = TV_TAG.fullmatch(tag)
    if tv:
        return "tv", tv[1]
    if match:
        return ("server" if match[1] == "venaryo" else match[1]), match[2]
    return None


def installer_names(product, version):
    if product == "server":
        return []
    if product == "desktop":
        return [f"venaryo-desktop-{platform}-{arch}.{ext}"
                for platform, exts in (("win", ("exe", "zip")), ("osx", ("pkg", "zip")),
                                       ("linux", ("AppImage", "deb")))
                for arch in ("x64", "arm64") for ext in exts]
    if product == "android":
        return [f"venaryo-android-{arch}.apk" for arch in ("arm64-v8a", "armeabi-v7a", "x86_64")]
    return [f"venaryo-webos-{version}.ipk", f"venaryo-tizen-{version}-unsigned.wgt",
            f"venaryo-roku-{version}.zip"]


def is_public_stable(row):
    # JSON bools must be literal false, not null or strings.
    return row.get("draft") is False and row.get("prerelease") is False and bool(row.get("published_at"))


def date(value):
    require(isinstance(value, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z", value),
            "Invalid release publication timestamp")
    datetime.fromisoformat(value.replace("Z", "+00:00"))
    return value


def notes(body):
    body = body or ""
    require(isinstance(body, str), "Invalid release notes")
    if body.startswith(START):
        _, marker, body = body.partition(END)
        require(bool(marker), "Incomplete release index in notes")
    # The index, internal provenance comments and hidden HTML comments are not
    # user-facing changelog content. Preserve the rest as plain text, never MDX.
    return re.sub(r"<!--.*?-->", "", body, flags=re.S).strip()


def summary(row, version):
    tag = row["tag_name"]
    return {"tag": tag, "version": version, "publishedAt": date(row["published_at"]),
            "url": f"{BASE}/tag/{tag}", "notes": notes(row.get("body"))}


def asset_map(row):
    result = {}
    for a in row["assets"]:
        name = a["name"]
        require(name not in result, f"Duplicate asset in {row['tag_name']}: {name}")
        result[name] = a
    return result


def checked_asset(assets, name, tag):
    a = assets.get(name, {})
    expected = f"{BASE}/download/{tag}/{name}"
    require(a.get("state") == "uploaded" and type(a.get("size")) is int and a["size"] > 0
            and isinstance(a.get("digest"), str) and DIGEST.fullmatch(a["digest"])
            and a.get("browser_download_url") == expected,
            f"Missing, unfinished, or invalid installer {tag}/{name}")
    return a


def flatten(pages):
    require(isinstance(pages, list) and pages and all(isinstance(p, list) for p in pages),
            "Expected a complete GitHub paginated release list")
    rows = [row for page in pages for row in page]
    require(all(isinstance(r, dict) and type(r.get("id")) is int and isinstance(r.get("tag_name"), str)
                for r in rows), "Malformed release list")
    require(len({r["id"] for r in rows}) == len(rows), "Release listing changed during pagination; retry")
    return rows


def catalog(pages):
    rows = flatten(pages)
    histories = {p: {} for p in PRODUCTS}
    rolling = {}
    for row in rows:
        if not is_public_stable(row):
            continue
        tag = row["tag_name"]
        if tag in ("venaryo-desktop", "venaryo-android"):
            require(tag not in rolling, "Duplicate current installer feed")
            rolling[tag] = row
        pv = product_version(tag)
        if pv is None:
            continue
        product, version = pv
        number = semver(version)
        require(number not in histories[product], f"Duplicate {product} stable version {version}")
        histories[product][number] = row
    latest, history = {}, {}
    for product, releases in histories.items():
        require(bool(releases), f"No published stable {product} release")
        history[product] = [summary(releases[v], ".".join(map(str, v))) for v in sorted(releases, reverse=True)]
        newest = max(releases)
        row, version = releases[newest], ".".join(map(str, newest))
        assets = asset_map(row)
        selected = {}
        names = installer_names(product, version)
        if product == "tv":
            if "SHA256SUMS" in assets:  # Historical public checksum assets remain intact.
                names.append("SHA256SUMS")
            # Historical grouped releases predate Android TV. Once any Android
            # TV artifact appears all three APKs plus the feed are mandatory.
            tv_android = [f"venaryo-android-tv-{abi}-{version}.apk"
                          for abi in ("arm64-v8a", "armeabi-v7a", "universal")]
            tv_android.append("android-tv-update.json")
            if (semver(version) > (1, 0, 0) or
                    any(name.startswith("venaryo-android-tv-") or name == "android-tv-update.json" for name in assets)):
                names += tv_android
        feed = None
        if product in ("desktop", "android"):
            feed_tag = "venaryo-" + product
            require(feed_tag in rolling, f"Missing current {product} update feed")
            feed = asset_map(rolling[feed_tag])
        for name in names:
            original = checked_asset(assets, name, row["tag_name"])
            if feed is not None:
                # A release must be promoted consistently: don't describe a
                # stale archive or a partially updated rolling installer feed.
                try:
                    current = checked_asset(feed, name, feed_tag)
                    require((original["size"], original["digest"]) == (current["size"], current["digest"]),
                            f"{product} archive and current feed disagree for {name}; retry after promotion")
                except ValueError as error:
                    raise FeedInTransition(str(error)) from error
            selected[name] = original["browser_download_url"]
        latest[product] = {**summary(row, version), "assets": dict(sorted(selected.items()))}
    return {"schemaVersion": 1, "latest": latest, "history": history}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, help="gh api releases --paginate --slurp JSON")
    parser.add_argument("output", type=Path, help="generated release manifest")
    args = parser.parse_args()
    result = catalog(json.loads(args.input.read_text(encoding="utf-8")))
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    for kind, item in result["latest"].items():
        print(f"{kind}: {item['version']} ({item['tag']}), {len(item['assets'])} installers/checksums")


if __name__ == "__main__":
    try:
        main()
    except FeedInTransition as error:
        print(error, file=sys.stderr)
        sys.exit(75)  # EX_TEMPFAIL: the caller may fetch the listing again.
    except (OSError, ValueError, KeyError, TypeError) as error:
        sys.exit(str(error))

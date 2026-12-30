#!/usr/bin/env python3
"""Build a public GitHub Pages artifact from the static export, never the checkout."""
from __future__ import annotations

import argparse
import html
from pathlib import Path
import re
import shutil

# Public source media is not implicitly a request to republish it. The archive of
# upstream screenshots, videos and old domain-specific redirect files stays in Git.
# Add new project images under public/venaryo/ so they can be reviewed separately.
PUBLIC_FILES = {
    "logo.png", "logo-dark.png", "logo-light.png",
    "web-app-manifest-192x192.png", "web-app-manifest-512x512.png",
}
# Explicit legacy redirects are authored and tested by Venaryo; do not expose
# arbitrary HTML from the upstream public tree.
LEGACY_REDIRECTS = {
    f"{locale}{route}/index.html"
    for locale in ("", "pt-br/")
    for route in ("guides/app", "guides/desktop-app", "guides/jellyfin",
                  "guides/media-server", "apps/media-server")
}
SAFE_ASSET_TYPES = {".svg", ".webp", ".png", ".jpg", ".jpeg", ".avif", ".woff2"}
# Next consumes these public build artifacts, including hashed static JS/RSC data.
FORBIDDEN_NAMES = {"CNAME", ".env", ".git", "node_modules", ".next", "credentials.json"}
FORBIDDEN_SUFFIXES = {".map", ".pem", ".key", ".p12", ".sqlite", ".sqlite3", ".db", ".log"}
REQUIRED = ("index.html", "apps/index.html", "reference/web-app-css/index.html",
            "reference/version-badges/index.html", "api/search", "sitemap.xml", "404.html",
            "pt-br/index.html", "pt-br/apps/index.html", "pt-br/download/index.html",
            "api/search-pt-br", "pt-br/llms.mdx/apps/index.mdx", "pt-br/og/apps/image.webp")


def public_asset(relative: Path) -> bool:
    return relative.as_posix() in PUBLIC_FILES | LEGACY_REDIRECTS or (
        relative.parts[0] == "venaryo" and relative.suffix.lower() in SAFE_ASSET_TYPES
    )


def exported_file(relative: Path) -> bool:
    parts, name = relative.parts, relative.name
    if relative.as_posix() in {
        "404.html", "favicon.ico", "icon0.svg", "icon1.png", "apple-icon.png",
        "manifest.json", "robots.txt", "sitemap.xml", "llms.txt", "llms-full.txt",
        "api/search", "api/search-pt-br", "api/changelog.json",
    }:
        return True
    if parts[:2] == ("_next", "static"):
        return relative.suffix.lower() in SAFE_ASSET_TYPES | {".js", ".css", ".ico", ".jpg"}
    # Localized og and Markdown outputs are produced by the same compiler.
    # Do not broaden public assets or allow arbitrary static JSON files.
    localized = parts[1:] if parts[0] == "pt-br" else parts
    return (name in {"index.html", "index.txt"}
            or (name.startswith("__next.") and name.endswith(".txt"))
            or (localized and localized[0] == "og" and relative.suffix == ".webp")
            or (localized and localized[0] == "llms.mdx" and name == "index.mdx"))


def pack(out: Path, public: Path, dest: Path, project: str):
    if not re.fullmatch(r"/[a-zA-Z0-9_-]+", project):
        raise ValueError("A single, absolute GitHub Pages project path is required")
    if not out.is_dir() or not public.is_dir():
        raise ValueError("A static export and public directory are required")
    for required in REQUIRED:
        if not (out / required).is_file() or not (out / required).stat().st_size:
            raise ValueError(f"Incomplete documentation export: {required}")
    out, public, dest = (p.resolve() for p in (out, public, dest))
    if (dest.exists() or out == dest or dest.is_relative_to(out)
            or dest.is_relative_to(public) or dest == public):
        raise ValueError("Use a new output directory outside the input trees")
    (dest / "docs").mkdir(parents=True)
    count = 0
    for entry in sorted(out.rglob("*")):
        rel = entry.relative_to(out)
        if entry.is_symlink():
            raise ValueError(f"Refusing symbolic link in public artifact: {rel}")
        if (any(part.startswith(".") or part in FORBIDDEN_NAMES for part in rel.parts)
                or rel.suffix.lower() in FORBIDDEN_SUFFIXES):
            raise ValueError(f"Unexpected private/build file in public artifact: {rel}")
        if entry.is_dir():
            continue
        if not entry.is_file():
            raise ValueError(f"Unsupported file in public artifact: {rel}")
        if (public / rel).is_file():
            if not public_asset(rel):
                continue
        elif not exported_file(rel):
            raise ValueError(f"Unknown file in static export: {rel}")
        target = dest / "docs" / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(entry, target)
        count += 1
    # GitHub Pages project sites have no server redirect configuration. The
    # project root has a static, usable link (even without JavaScript).
    url = html.escape(f"{project}/docs/", quote=True)
    (dest / "index.html").write_text(
        '<!doctype html><html lang="en"><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        f'<meta http-equiv="refresh" content="0;url={url}">'
        '<title>Venaryo documentation</title>'
        f'<p><a href="{url}">Read the Venaryo documentation</a></p></html>\n',
        encoding="utf-8",
    )
    # Pages looks for the site's 404 document at the artifact root, not at
    # /docs/404.html. Next built this file with the correct asset base path.
    shutil.copyfile(out / "404.html", dest / "404.html")
    (dest / ".nojekyll").touch()
    print(f"Packaged {count} documentation files under {project}/docs/.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="new Pages artifact directory")
    parser.add_argument("--project", default="/Venaryo")
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    pack(root / "out", root / "public", args.output, args.project)

#!/usr/bin/env python3
"""Check every internal link, document fragment and linked static asset in the Pages export."""
import sys
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import quote, unquote, urljoin, urlsplit

ORIGIN = "https://isyuricunha.github.io"
MOUNT = "/Venaryo/"


class Page(HTMLParser):
    def __init__(self, file):
        super().__init__(convert_charrefs=True)
        self.targets = set()
        self.links = []
        self.feed(file.read_text(encoding="utf-8"))

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        for key in ("id", "name"):
            if a.get(key):
                self.targets.add(a[key])
        for key in ({"a": ("href",), "link": ("href",), "img": ("src",),
                     "script": ("src",), "source": ("src",), "video": ("src", "poster"),
                     "audio": ("src",)}.get(tag, ())):
            if a.get(key):
                self.links.append(a[key])


def validate(root):
    parsed = {file: Page(file) for file in sorted(root.rglob("*.html"))}
    failures = set()
    checked = 0
    for file, doc in parsed.items():
        relative = file.relative_to(root).as_posix()
        route = relative.removesuffix("index.html") if relative.endswith("/index.html") or relative == "index.html" else relative
        url = ORIGIN + MOUNT + quote(route)
        for href in doc.links:
            target = urlsplit(urljoin(url, href))
            if target.scheme == "javascript":
                failures.add(f"{relative}: unexpected javascript: link")
                continue
            if target.netloc != urlsplit(ORIGIN).netloc or target.scheme not in ("https", "http"):
                continue
            checked += 1
            pathname = unquote(target.path)
            if not pathname.startswith(MOUNT):
                failures.add(f"{relative}: escapes project base: {pathname}")
                continue
            internal = (root / pathname[len(MOUNT):]).resolve()
            if not internal.is_relative_to(root):
                failures.add(f"{relative}: escapes artifact")
                continue
            if internal.is_dir():
                internal /= "index.html"
            if not internal.is_file():
                failures.add(f"{relative}: missing {pathname}")
            elif (target.fragment and internal in parsed and unquote(target.fragment) not in
                    parsed[internal].targets and target.fragment.lower() != "top"):
                failures.add(f"{relative}: missing target {pathname}#{target.fragment}")
    if failures:
        for finding in sorted(failures)[:40]:
            print(finding, file=sys.stderr)
        raise SystemExit(f"{len(failures)} unresolved documentation links or assets")
    print(f"Checked {len(parsed)} HTML files and {checked} local links, anchors and assets.")


if __name__ == "__main__":
    validate(Path(sys.argv[1]).resolve())

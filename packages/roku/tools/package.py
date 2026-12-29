#!/usr/bin/env python3
"""Build a reproducible developer-mode Roku ZIP using only the standard library."""
from argparse import ArgumentParser
from os import environ, replace
from pathlib import Path
import re
from tempfile import NamedTemporaryFile
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]


def files(root):
    members = [root / "manifest"]
    for directory, allowed in [("source", {".brs"}), ("components", {".brs", ".xml"}), ("images", {".png"})]:
        for p in (root / directory).rglob("*"):
            if p.suffix in allowed:
                if not p.is_file() or p.is_symlink() or not p.resolve().is_relative_to(root):
                    raise ValueError(f"Unsafe package input: {p.name}")
                members.append(p)
    if not (root / "source/main.brs").is_file():
        raise ValueError("Missing Roku entry point")
    paths = sorted(p.relative_to(root).as_posix() for p in members)
    for key in ("splash_screen_hd", "mm_icon_focus_hd", "mm_icon_focus_sd"):
        props = dict(line.split("=", 1) for line in (root / "manifest").read_text().splitlines() if "=" in line)
        if props.get(key, "").removeprefix("pkg:/") not in paths:
            raise ValueError(f"Missing manifest resource: {key}")
    for component in (root / "components").rglob("*.xml"):
        for item in ET.parse(component).iter():
            uri = item.attrib.get("uri", "")
            if uri.startswith("pkg:/") and uri[5:] not in paths:
                raise ValueError(f"Missing component resource: {uri}")
    return paths


def release_manifest(raw, version):
    """Apply the stable, shared TV version only to the archived manifest."""
    if version is None:
        return raw
    if not re.fullmatch(r"(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,4})", version):
        raise ValueError("Expected canonical stable VENARYO_TV_VERSION (MAJOR.MINOR.PATCH)")
    components = version.split(".")
    if any(int(value) > limit for value, limit in zip(components, (255, 255, 65535))):
        raise ValueError("VENARYO_TV_VERSION exceeds the shared TV version bounds (255.255.65535)")
    for field, value in zip((b"major_version", b"minor_version", b"build_version"), components):
        raw, count = re.subn(rb"(?m)^" + field + rb"=[^\r\n]*", field + b"=" + value.encode("ascii"), raw)
        if count != 1:
            raise ValueError("Missing or duplicate Roku manifest version field")
    return raw


def build(target, root=ROOT):
    paths = files(root)
    manifest = release_manifest((root / "manifest").read_bytes(), environ.get("VENARYO_TV_VERSION"))
    target.parent.mkdir(parents=True, exist_ok=True)
    scratch_path = None
    try:
        with NamedTemporaryFile(dir=target.parent, prefix=".venaryo-roku-", suffix=".zip", delete=False) as scratch:
            scratch_path = Path(scratch.name)
            with ZipFile(scratch, "w") as archive:
                for name in paths:
                    info = ZipInfo(name, date_time=(2000, 1, 1, 0, 0, 0))
                    info.create_system = 3
                    info.external_attr = 0o100644 << 16
                    data = manifest if name == "manifest" else (root / name).read_bytes()
                    archive.writestr(info, data, compress_type=ZIP_DEFLATED, compresslevel=9)
        replace(scratch_path, target)
    finally:
        if scratch_path is not None:
            scratch_path.unlink(missing_ok=True)
    return target


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "out/venaryo-roku.zip")
    print(build(parser.parse_args().output))

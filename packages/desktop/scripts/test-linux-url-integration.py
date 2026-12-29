#!/usr/bin/env python3
"""Exercise Linux desktop URI dispatch using a disposable home/D-Bus session.

    dbus-run-session -- xvfb-run -a python3 test-linux-url-integration.py [built.AppImage]

No real browser account, network request, or desktop settings are used.
"""
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

DESKTOP = Path(__file__).resolve().parents[1]
ID = "io.github.isyuricunha.venaryo.appimage-links.desktop"
SYSTEM_ID = "io.github.isyuricunha.venaryo.desktop"
SCHEME = "x-scheme-handler/aiostreams"
URI = "aiostreams://auth?code=fixture-only&server=https%3A%2F%2Fvenaryo.invalid&alias=a%2Bb"
APP_NAME = """Venáryo = "A" ' % $ ` \\ .AppImage"""


def command(env, *args, check=True, timeout=10):
    return subprocess.run(args, env=env, capture_output=True, text=True,
                          timeout=timeout, check=check)


def fixture(root):
    root.mkdir()
    for name in ("home", "data/applications", "cache", "config", "run", "etc",
                 "system/share/applications", "payload/usr", "bin"):
        (root / name).mkdir(parents=True, exist_ok=True, mode=0o700)
    env = dict(os.environ, HOME=str(root / "home"),
               XDG_DATA_HOME=str(root / "data"), XDG_CONFIG_HOME=str(root / "config"),
               XDG_CACHE_HOME=str(root / "cache"), XDG_RUNTIME_DIR=str(root / "run"),
               XDG_CONFIG_DIRS=str(root / "etc"), XDG_DATA_DIRS=str(root / "system/share"),
               XDG_CURRENT_DESKTOP="GNOME", GIO_USE_VFS="local", GSETTINGS_BACKEND="memory",
               PATH=str(root / "bin") + ":" + os.environ["PATH"], PAYLOAD=str(root / "payload"))
    # This is a fake AppImage runtime and receiver, not a fake desktop dispatcher.
    # GIO/xdg-open must launch the chosen absolute file and preserve a single URI.
    image = root / APP_NAME
    image.write_text('#!/bin/sh\nexport APPIMAGE="$0"\nexec "$PAYLOAD/AppRun" "$@"\n')
    image.chmod(0o700)
    shutil.copy2(DESKTOP / "linux/appimage-launch.sh", root / "payload/AppRun")
    binary = root / "payload/usr/AppRun"
    binary.write_text('#!/bin/sh\nprintf "%s\\n" "$#" "$@" > "$HOME/delivered"\n')
    binary.chmod(0o700)
    return env, image, root / "data/applications" / ID


def delivery(env, opener):
    result = Path(env["HOME"]) / "delivered"
    result.unlink(missing_ok=True)
    command(env, *opener, URI)
    till = time.monotonic() + 3
    while not result.exists() or not result.read_text().endswith("\n"):
        if time.monotonic() >= till:
            raise AssertionError("No callback was delivered by the desktop")
        time.sleep(0.025)
    assert result.read_text().splitlines() == ["1", URI], "Desktop changed callback arguments"


def preferred(env):
    return command(env, "xdg-mime", "query", "default", SCHEME).stdout.strip()


def run(root):
    env, image, entry = fixture(root / "plain")
    assert command(env, "gio", "open", URI, check=False).returncode != 0
    command(env, image, "--notice-worker")
    assert not entry.exists(), "Background launches must not claim links"
    command(env, image)
    assert preferred(env) == ID
    delivery(env, ("gio", "open"))
    stamp = entry.stat().st_mtime_ns
    command(env, image)
    assert entry.stat().st_mtime_ns == stamp, "Unchanged entry was rewritten"
    delivery(env, ("xdg-open",))
    moved = image.with_name("Moved % version.AppImage")
    image.rename(moved)
    command(env, moved)
    delivery(env, ("gio", "open"))
    print("PASS fresh AppImage, callback as single URI, idempotence and relocation")

    env, image, entry = fixture(root / "other")
    app = root / "other/bin/venaryo-desktop"
    shutil.copy2(root / "other/payload/usr/AppRun", app)
    apps = Path(env["XDG_DATA_DIRS"]) / "applications"
    shutil.copy2(DESKTOP / "linux" / SYSTEM_ID, apps / SYSTEM_ID)
    if shutil.which("update-desktop-database", path=env["PATH"]):
        command(env, "update-desktop-database", apps)
        assert preferred(env) == SYSTEM_ID
        delivery(env, ("gio", "open"))
        print("PASS system package entry resolved from generated MIME cache")
    command(env, "gio", "mime", SCHEME, SYSTEM_ID)
    command(env, image)
    assert not entry.exists() and preferred(env) == SYSTEM_ID
    delivery(env, ("gio", "open"))
    # Higher-priority desktop preferences can survive successful GIO/xdg
    # setters. The helper must not claim success or rewrite that user's file.
    override = Path(env["XDG_CONFIG_HOME"]) / "gnome-mimeapps.list"
    policy = f"[Default Applications]\n{SCHEME}={SYSTEM_ID};\n"
    override.write_text(policy)
    result = command(env, image, "--venaryo-register-links", check=False)
    if preferred(env) == SYSTEM_ID:  # Different XDG implementations may honor the setter.
        assert result.returncode != 0 and "still prefers" in result.stderr
    else:
        assert result.returncode == 0 and preferred(env) == ID
    assert override.read_text() == policy
    override.unlink()
    command(env, image, "--venaryo-register-links")
    assert preferred(env) == ID
    delivery(env, ("gio", "open"))
    print("PASS existing default, desktop-specific override, explicit switch and delivery")

    env, image, entry = fixture(root / "unsafe")
    entry.write_text("[Desktop Entry]\nName=User entry\n")
    before = entry.read_bytes()
    assert command(env, image, "--venaryo-register-links", check=False).returncode != 0
    assert entry.read_bytes() == before
    entry.unlink()
    image.chmod(0o777)
    command(env, image)
    assert not entry.exists()
    print("PASS foreign entry and untrusted executable preserved")

    if len(sys.argv) > 1:
        env, fake, entry = fixture(root / "packed")
        image = fake.with_name("Venaryo.AppImage")
        try:
            source = Path(sys.argv[1]).resolve()
            # Never chmod a hard link to a CI artifact. GitHub downloads need +x.
            if source.stat().st_mode & 0o022 or not os.access(source, os.X_OK):
                raise PermissionError("Make the isolated copy executable")
            os.link(source, image)
        except OSError:
            shutil.copyfile(source, image)
            image.chmod(0o700)
        env["APPIMAGE_EXTRACT_AND_RUN"] = "1"
        command(env, image, "--venaryo-register-links", timeout=90)
        assert preferred(env) == ID and entry.exists()
        actual = entry.parent / ".venaryo-appimage-callback"
        assert actual.resolve() == image, "Handler must target the durable AppImage, not a temporary mount"
        print("PASS actual AppImage runtime and per-user callback registration")


if __name__ == "__main__":
    if not os.environ.get("DISPLAY") or not os.environ.get("DBUS_SESSION_BUS_ADDRESS"):
        sys.exit("Run under dbus-run-session and xvfb-run (or a disposable graphical session).")
    # A portable handler may only refer to a permanent, user-controlled image path.
    # Use a temporary *private* directory in HOME, never a shared /tmp pathname.
    with tempfile.TemporaryDirectory(prefix=".venaryo-link-qa-", dir=Path.home()) as tmp:
        run(Path(tmp))

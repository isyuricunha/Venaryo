#!/usr/bin/env python3
"""Read-only CI smoke of the released macOS app's native auth handoff.

Uses an immutable public application artifact, the real bundled WKWebView and
native URL bridge, and a loopback mock. It does not contact Discord or any
Venaryo server and does not establish a real user session.
"""
import argparse
import base64
from contextlib import contextmanager
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path, PurePosixPath
import platform
import plistlib
import re
import secrets
import subprocess
import tempfile
import threading
import time
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen
import unittest
import zipfile

REPO = "isyuricunha/Venaryo"
TAG = "desktop-v0.1.7"
COMMIT = "21f6e532c8b25531dd6205e47856b6f44427a0f4"
RELEASE_ID = 498048021
BUNDLE_ID = "io.github.isyuricunha.venaryo"
PIN = {
    "arm64": ("venaryo-desktop-osx-arm64-Portable.zip", 34128950,
              "8592e9f5c85261a1453d238be8728abaa31f1b79b503a013d58797dc47fd5412"),
    "x86_64": ("venaryo-desktop-osx-x64-Portable.zip", 36726093,
               "bbad3ee2c32aac3e22efc0cfa591da4905c2f607cfb9b099937cd7f4c2d6c1ba"),
}


def run(*args, timeout=60, env=None):
    return subprocess.run(args, check=True, timeout=timeout, capture_output=True, env=env)


def gh_json(endpoint):
    return json.loads(run("gh", "api", endpoint).stdout)


def asset_url(release, arch):
    name, size, digest = PIN[arch]
    expected = f"https://github.com/{REPO}/releases/download/{TAG}/{name}"
    if (release.get("id") != RELEASE_ID or release.get("tag_name") != TAG
            or release.get("draft") is not False or release.get("prerelease") is not False):
        raise ValueError("Unexpected public desktop release identity")
    matches = [asset for asset in release.get("assets", []) if asset.get("name") == name]
    if len(matches) != 1:
        raise ValueError("Expected exactly one pinned portable asset")
    asset = matches[0]
    if (asset.get("size") != size or asset.get("digest") != "sha256:" + digest
            or asset.get("browser_download_url") != expected or asset.get("state") != "uploaded"):
        raise ValueError("Pinned macOS asset metadata differs")
    return expected


def unpack_app(root, arch):
    release = gh_json(f"repos/{REPO}/releases/tags/{TAG}")
    if gh_json(f"repos/{REPO}/commits/{TAG}").get("sha") != COMMIT:
        raise ValueError("Pinned desktop release tag no longer resolves to its expected commit")
    url = asset_url(release, arch)
    archive = root / "portable.zip"
    run("curl", "--fail", "--silent", "--show-error", "--location", "--retry", "3",
        "--max-time", "180", "--proto", "=https", "--proto-redir", "=https",
        "--output", str(archive), url, timeout=240)
    _, size, digest = PIN[arch]
    with archive.open("rb") as stream:
        actual = hashlib.file_digest(stream, "sha256").hexdigest()
    if archive.stat().st_size != size or actual != digest:
        raise ValueError("Downloaded portable artifact differs from the pinned bytes")
    with zipfile.ZipFile(archive) as package:
        for entry in package.infolist():
            path = PurePosixPath(entry.filename)
            if path.is_absolute() or ".." in path.parts or "\\" in entry.filename:
                raise ValueError("Unsafe path in the pinned archive")
    directory = root / "extracted"
    directory.mkdir()
    run("ditto", "-x", "-k", str(archive), str(directory), timeout=120)
    apps = []
    for candidate in directory.rglob("*.app"):
        manifest = candidate / "Contents/Info.plist"
        if candidate.is_symlink() or not candidate.is_dir() or not manifest.is_file():
            continue
        with manifest.open("rb") as stream:
            if plistlib.load(stream).get("CFBundleIdentifier") == BUNDLE_ID:
                apps.append(candidate)
    if len(apps) != 1:
        raise ValueError("Expected exactly one extracted Venaryo bundle")
    app = apps[0].resolve()
    if not app.is_relative_to(directory.resolve()):
        raise ValueError("Extracted app escapes temporary directory")
    with (app / "Contents/Info.plist").open("rb") as stream:
        info = plistlib.load(stream)
    schemes = {scheme for item in info.get("CFBundleURLTypes", [])
               for scheme in item.get("CFBundleURLSchemes", [])}
    executable = app / "Contents/MacOS/venaryo-desktop"
    if (info.get("CFBundleIdentifier") != BUNDLE_ID
            or info.get("CFBundleExecutable") != "venaryo-desktop"
            or info.get("CFBundleShortVersionString") != "0.1.7"
            or "aiostreams" not in schemes or not executable.is_file()):
        raise ValueError("Unexpected Venaryo bundle identity or missing callback scheme")
    run("codesign", "--verify", "--deep", "--strict", str(app), timeout=90)
    print(f"Verified released {TAG} {arch} bytes, signing and bundle callback declaration", flush=True)
    return app, executable


def challenge(verifier):
    return base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")


class Mock:
    def __init__(self):
        self.nonce = secrets.token_hex(16)
        self.code = secrets.token_hex(32)
        self.probe = None
        self.challenge = None
        self.consumed = False
        self.replay = False
        self.rejected = False
        self.done = False
        self.failure = None
        self.lock = threading.Lock()

    def handle(self, path, data):
        if not isinstance(data, dict):
            return 400, {}
        with self.lock:
            if path == "/probe":
                self.probe = {key: data.get(key) for key in ("secure", "subtle", "native", "origin")}
                return 200, {}
            if path == "/begin":
                value = data.get("challenge")
                if self.challenge is not None or not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]{43}", value):
                    return 400, {}
                self.challenge = value
                return 200, {}
            if path == "/exchange":
                verifier = data.get("verifier")
                if data.get("code") != self.code or not isinstance(verifier, str) or not re.fullmatch(r"[A-Za-z0-9._~-]{43,128}", verifier):
                    return 401, {}
                if self.consumed:
                    self.replay = True
                    return 401, {}
                if not self.challenge or not secrets.compare_digest(challenge(verifier), self.challenge):
                    self.rejected = True
                    return 401, {}
                self.consumed = True
                return 200, {"token": "synthetic-session"}
            if path == "/done":
                if not (self.consumed and self.replay and self.rejected and data.get("persisted") is True):
                    return 400, {}
                self.done = True
                return 200, {}
            if path == "/failure":
                # Only the known bounded phase label, never a raw error or token.
                phase = data.get("phase")
                self.failure = phase if phase in {"probe", "pkce", "handoff", "exchange", "reload"} else "unknown"
                return 200, {}
            return 404, {}

    def snapshot(self):
        with self.lock:
            return self.probe, self.challenge is not None, self.done, self.failure


@contextmanager
def local_mock(mock):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def respond(self, status, data=None):
            body = json.dumps(data or {}).encode() if status != 204 else b""
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS")
            self.send_header("Access-Control-Allow-Private-Network", "true")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if body:
                self.wfile.write(body)

        def do_OPTIONS(self):
            self.respond(204)

        def do_POST(self):
            prefix = "/" + mock.nonce
            if not self.path.startswith(prefix + "/"):
                return self.respond(404)
            try:
                length = int(self.headers.get("Content-Length", "-1"))
                if not 0 < length <= 4096:
                    return self.respond(400)
                self.connection.settimeout(5)
                data = json.loads(self.rfile.read(length))
            except (ValueError, OSError):
                return self.respond(400)
            status, body = mock.handle(self.path[len(prefix):], data)
            self.respond(status, body)

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    worker = threading.Thread(target=server.serve_forever, daemon=True)
    worker.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}"
    finally:
        server.shutdown()
        server.server_close()
        worker.join(timeout=5)


def fixture(origin, nonce):
    # Use the same browser primitives as app-auth.ts. This synthetic fixture is
    # deliberately not an OAuth server or a replacement for the real sign-in.
    js = r"""
const origin = __ORIGIN__;
const nonce = __NONCE__;
const bridge = window.aiostreamsApp;
const pendingKey = 'venaryo-auth-smoke-pending-' + nonce;
const sessionKey = 'venaryo-auth-smoke-session-' + nonce;
function mark(message) {
  if (bridge) bridge.send({type:'web-error', message:'AUTH_SMOKE ' + nonce + ' ' + message});
}
function post(path, body) {
  return fetch(origin + '/' + nonce + path, {
    method:'POST', credentials:'omit', headers:{'Content-Type':'application/json'},
    body:JSON.stringify(body)
  });
}
async function ok(path, body) {
  const response = await post(path, body);
  if (!response.ok) throw new Error('mock-status');
  return response;
}
function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}
async function failure(phase) {
  mark('FAIL ' + phase);
  try { await post('/failure', {phase}); } catch (_) {}
}
async function main() {
  let phase = 'probe';
  try {
    const probe = {secure:window.isSecureContext === true, subtle:!!globalThis.crypto?.subtle,
      native:bridge?.platform === 'macos',
      origin:location.protocol + '//' + location.hostname};
    mark('secure=' + probe.secure + ' subtle=' + probe.subtle + ' native=' + probe.native);
    await ok('/probe', probe);
    if (!probe.subtle || !probe.native || probe.origin !== 'aiostreams://localhost') return;
    if (localStorage.getItem(sessionKey) === 'synthetic-session') {
      phase = 'reload';
      localStorage.removeItem(sessionKey);
      localStorage.removeItem(pendingKey);
      await ok('/done', {persisted:true});
      return;
    }
    phase = 'pkce';
    const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    const pending = {verifier, origin};
    localStorage.setItem(pendingKey, JSON.stringify(pending));
    if (localStorage.getItem(pendingKey) !== JSON.stringify(pending)) throw new Error('storage');
    let received = false;
    bridge.subscribe(async message => {
      if (message.type !== 'link' || received) return;
      received = true;
      let callbackPhase = 'handoff';
      try {
        const route = new URL(message.url);
        const code = route.searchParams.get('code');
        if (route.protocol !== 'aiostreams:' || route.hostname !== 'auth'
            || !/^[0-9a-f]{64}$/.test(code || '') || route.searchParams.get('server') !== origin)
          throw new Error('callback-identity');
        const saved = JSON.parse(localStorage.getItem(pendingKey));
        if (saved.origin !== origin) throw new Error('callback-origin');
        callbackPhase = 'exchange';
        const wrong = 'A'.repeat(43) === saved.verifier ? 'B'.repeat(43) : 'A'.repeat(43);
        const denied = await post('/exchange', {code, verifier:wrong});
        if (denied.status !== 401) throw new Error('wrong-verifier');
        const response = await ok('/exchange', {code, verifier:saved.verifier});
        const result = await response.json();
        if (result.token !== 'synthetic-session') throw new Error('mock-token');
        const replay = await post('/exchange', {code, verifier:saved.verifier});
        if (replay.status !== 401) throw new Error('replay');
        localStorage.removeItem(pendingKey);
        localStorage.setItem(sessionKey, result.token);
        location.reload();
      } catch (_) { await failure(callbackPhase); }
    });
    bridge.send({type:'links-ready'});
    await ok('/begin', {challenge:base64url(new Uint8Array(digest))});
  } catch (_) { await failure(phase); }
}
void main();
"""
    return js.replace("__ORIGIN__", json.dumps(origin)).replace("__NONCE__", json.dumps(nonce))


SWIFT_REGISTER = """
import Foundation
import AppKit
import CoreServices
let app = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true).resolvingSymlinksInPath()
let status = LSRegisterURL(app as CFURL, true)
guard status == 0 else {
    FileHandle.standardError.write(Data("LaunchServices registration failed\\n".utf8))
    exit(1)
}
let callback = URL(string: "aiostreams://auth")!
guard let handler = NSWorkspace.shared.urlForApplication(toOpen: callback),
      handler.resolvingSymlinksInPath().path == app.path else {
    FileHandle.standardError.write(Data("The registered default callback handler is not the extracted Venaryo.app\\n".utf8))
    exit(2)
}
"""


def markers(roots, nonce):
    prefix = "AUTH_SMOKE " + nonce + " "
    seen = []
    for root in roots:
        for path in root.glob("venaryo-desktop-*.log"):
            # Only this run's bounded diagnostic labels, never whole log lines.
            for line in path.read_text(errors="replace").splitlines()[-200:]:
                if prefix in line:
                    label = line.split(prefix, 1)[1]
                    if re.fullmatch(r"secure=(true|false) subtle=(true|false) native=(true|false)|FAIL (probe|pkce|handoff|exchange|reload)", label):
                        seen.append(label)
    return sorted(set(seen))


def wait_until(process, mock, condition, roots, timeout, step):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        probe, started, done, failure = mock.snapshot()
        if probe is not None:
            if probe.get("native") is not True or probe.get("origin") != "aiostreams://localhost":
                raise RuntimeError("Fixture did not run on the bundled macOS native origin")
            if probe.get("subtle") is not True:
                raise RuntimeError(f"WKWebView crypto.subtle unavailable (isSecureContext={probe.get('secure')})")
        if failure:
            raise RuntimeError(f"Native synthetic auth failed during {failure}; loopback mock is not real HTTPS OAuth")
        if process.poll() is not None:
            raise RuntimeError(f"Venaryo exited before {step}")
        if condition(probe, started, done):
            return
        time.sleep(0.25)
    raise TimeoutError(f"Timed out during {step}; native diagnostics: {markers(roots, mock.nonce)}")


def native(arch):
    if platform.system() != "Darwin" or platform.machine() != arch or os.environ.get("GITHUB_ACTIONS") != "true":
        raise RuntimeError("Native test must run on its matching disposable macOS Actions runner")
    real_data = Path.home() / "Library/Application Support/Venaryo Desktop"
    # Do not attach to or alter another pre-existing user session.
    if real_data.exists():
        raise RuntimeError("Runner already has Venaryo data; refusing to share its app profile")
    with tempfile.TemporaryDirectory(prefix="venaryo-mac-auth-") as directory:
        root = Path(directory)
        app, executable = unpack_app(root, arch)
        home = root / "home"
        home.mkdir()
        env = {key: value for key, value in os.environ.items()
               if not re.search(r"TOKEN|SECRET|PASSWORD|PRIVATE_KEY", key, re.I)}
        env["HOME"] = str(home)
        # Use the supported system video path; no playback/network media is requested.
        env["AIOSTREAMS_VIDEO_OUTPUT"] = "system"
        roots = [home / "Library/Application Support/Venaryo Desktop/logs", real_data / "logs"]
        mock = Mock()
        with local_mock(mock) as origin:
            web = root / "fixture"
            web.mkdir()
            (web / "index.html").write_text('<!doctype html><meta charset="utf-8"><script src="auth.js" defer></script>')
            (web / "auth.js").write_text(fixture(origin, mock.nonce))
            swift = root / "register.swift"
            swift.write_text(SWIFT_REGISTER)
            process = subprocess.Popen([str(executable), "--web-dir", str(web)], cwd=home, env=env,
                                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            try:
                wait_until(process, mock, lambda p, started, done: p is not None and started,
                           roots, 60, "WKWebView/PKCE setup")
                print(f"WKWebView probe: {mock.snapshot()[0]}", flush=True)
                # Register only on this disposable runner, then confirm the exact
                # app is the default before asking LaunchServices to route a URL.
                run("swift", str(swift), str(app), timeout=60, env=env)
                link = "aiostreams://auth?" + urlencode({"code":mock.code, "server":origin, "alias":"smoke"})
                run("open", link, timeout=20, env=env)
                wait_until(process, mock, lambda p, started, done: done,
                           roots, 60, "native callback, mock exchange and reload")
                print("PASS: exact bundle is registered, native link received, PKCE proof and replay checks passed, synthetic session survived reload.", flush=True)
                print("No Discord consent, real token or production sign-in was attempted.", flush=True)
            except Exception:
                print(f"Native diagnostics: {markers(roots, mock.nonce)}", flush=True)
                raise
            finally:
                if process.poll() is None:
                    process.terminate()
                    try:
                        process.wait(timeout=8)
                    except subprocess.TimeoutExpired:
                        process.kill()
                        process.wait(timeout=8)


class LocalTests(unittest.TestCase):
    def test_pinned_release_metadata(self):
        for arch, (name, size, digest) in PIN.items():
            release = {"id":RELEASE_ID, "tag_name":TAG, "draft":False, "prerelease":False,
                       "assets":[{"name":name, "size":size, "digest":"sha256:"+digest, "state":"uploaded",
                                  "browser_download_url":f"https://github.com/{REPO}/releases/download/{TAG}/{name}"}]}
            self.assertTrue(asset_url(release, arch).endswith(name))
            for key, value in (("id",RELEASE_ID+1), ("tag_name","wrong"), ("draft",True)):
                with self.assertRaises(ValueError):
                    asset_url(dict(release, **{key:value}), arch)
            for key,value in (("digest","sha256:"+"0"*64), ("size",size+1), ("browser_download_url","https://example.invalid/archive.zip")):
                bad = dict(release, assets=[dict(release["assets"][0], **{key:value})])
                with self.assertRaises(ValueError):
                    asset_url(bad, arch)

    def test_local_mock_rejects_wrong_verifier_then_redeems_once(self):
        mock = Mock()
        verifier = "a"*43
        with local_mock(mock) as origin:
            def post(path, value):
                request = Request(origin + "/" + mock.nonce + path, data=json.dumps(value).encode(),
                                  headers={"Content-Type":"application/json"}, method="POST")
                try:
                    with urlopen(request, timeout=5) as reply:
                        return reply.status, json.load(reply)
                except HTTPError as reply:
                    return reply.code, json.load(reply)
            self.assertEqual(post("/probe", {"secure":True, "subtle":True, "native":True,
                                             "origin":"aiostreams://localhost"})[0], 200)
            self.assertEqual(post("/begin", {"challenge":challenge(verifier)})[0], 200)
            self.assertEqual(post("/exchange", {"code":"0"*64, "verifier":verifier})[0], 401)
            self.assertEqual(post("/exchange", {"code":mock.code, "verifier":"b"*43})[0], 401)
            self.assertEqual(post("/exchange", {"code":mock.code, "verifier":verifier}),
                             (200, {"token":"synthetic-session"}))
            self.assertEqual(post("/exchange", {"code":mock.code, "verifier":verifier})[0], 401)
            self.assertEqual(post("/done", {"persisted":True})[0], 200)
            self.assertTrue(mock.snapshot()[2])
            self.assertIsNone(mock.snapshot()[3])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--self-test", action="store_true")
    mode.add_argument("--arch", choices=PIN.keys())
    args = parser.parse_args()
    if args.self_test:
        unittest.main(argv=[__file__])
    else:
        native(args.arch)

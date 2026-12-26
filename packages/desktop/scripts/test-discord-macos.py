#!/usr/bin/env python3
"""Read-only CI smoke of the released macOS app's native auth handoff.

Uses an immutable public application artifact, the real bundled WKWebView and
native URL bridge, and a loopback mock. It does not contact Discord or any
Venaryo server and does not establish a real user session.
"""
import argparse
import base64
from contextlib import contextmanager, redirect_stdout
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import io
import os
from pathlib import Path, PurePosixPath
import platform
import plistlib
import re
import secrets
import shutil
import subprocess
import tempfile
import threading
import time
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen
import unittest
from unittest.mock import patch
import zipfile

REPO = "isyuricunha/Venaryo"
VERSION = "0.1.8"
TAG = f"desktop-v{VERSION}"
COMMIT = "cc5e9b03aeaf0b83a9ca3ca506e5a8da08a42200"
RELEASE_ID = 498098833
BUNDLE_ID = "io.github.isyuricunha.venaryo"
PIN = {
    "arm64": ("venaryo-desktop-osx-arm64-Portable.zip", 34129717,
              "d29273e3ae9d84d9aa628ae74efff21fc397d843ec567230aa9f161180dbfb89"),
    "x86_64": ("venaryo-desktop-osx-x64-Portable.zip", 36726966,
               "3bd4d037261e153a57e774d1caac6f22a0c014d7e2b3213e54c98399c6533d09"),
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


def verify_tag_ref(reference):
    # This exact published pin was independently observed as a lightweight tag.
    if (reference.get("ref") != "refs/tags/" + TAG
            or reference.get("object", {}).get("type") != "commit"
            or reference.get("object", {}).get("sha") != COMMIT):
        raise ValueError("Pinned desktop release tag no longer resolves to its expected commit")


def unpack_app(root, arch):
    release = gh_json(f"repos/{REPO}/releases/tags/{TAG}")
    verify_tag_ref(gh_json(f"repos/{REPO}/git/ref/tags/{TAG}"))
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
            or info.get("CFBundleShortVersionString") != VERSION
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


SWIFT_REGISTER = r"""
import Foundation
import CoreServices
let app = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true).resolvingSymlinksInPath()
let status = LSRegisterURL(app as CFURL, true)
guard status == 0 else {
    FileHandle.standardError.write(Data("AUTH_SMOKE_SWIFT register-status=\(status)\n".utf8))
    exit(1)
}
"""

# Use supported AppKit URL opening, not an injected WebView event. The explicit
# form exercises the real native callback even when a clean runner hasn't
# chosen a default for the custom scheme. The default form is only used when
# LaunchServices has selected the exact extracted bundle.
SWIFT_OPEN = r"""
import Foundation
import AppKit
func fail(_ reason: String) -> Never {
    FileHandle.standardError.write(Data("AUTH_SMOKE_SWIFT \(reason)\n".utf8))
    exit(1)
}
guard CommandLine.arguments.count == 6,
      let callback = URL(string: CommandLine.arguments[2]),
      callback.scheme == "aiostreams", callback.host == "auth",
      let expectedPID = Int32(CommandLine.arguments[3]) else {
    fail("invalid-arguments")
}
let app = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true).resolvingSymlinksInPath()
let mode = CommandLine.arguments[4]
guard mode == "default" || mode == "directed" else { fail("invalid-arguments") }
let bundleID = "io.github.isyuricunha.venaryo"
guard let expected = NSRunningApplication(processIdentifier: expectedPID),
      expected.bundleIdentifier == bundleID,
      expected.bundleURL?.resolvingSymlinksInPath().path == app.path,
      NSRunningApplication.runningApplications(withBundleIdentifier: bundleID).allSatisfy({
          $0.isEqual(expected)
      }) else {
    fail("unexpected-running-app")
}
let workspace = NSWorkspace.shared
let scheme = URL(string: "aiostreams://auth")!
let handler = workspace.urlForApplication(toOpen: scheme)?.resolvingSymlinksInPath().path
let candidates = workspace.urlsForApplications(toOpen: scheme).map { $0.resolvingSymlinksInPath().path }
guard (handler == nil || handler == app.path),
      candidates.allSatisfy({ $0 == app.path }) else {
    fail("foreign-handler")
}
guard mode != "default" || handler == app.path else { fail("default-lost") }
let configuration = NSWorkspace.OpenConfiguration()
configuration.createsNewApplicationInstance = false
configuration.allowsRunningApplicationSubstitution = false
configuration.activates = false
configuration.addsToRecentItems = false
configuration.promptsUserIfNeeded = false
// In case the OS unexpectedly launches another instance, do not give it a real
// profile or CI credentials. The completion check will still fail that run.
configuration.arguments = ["--web-dir", CommandLine.arguments[5]]
configuration.environment = ProcessInfo.processInfo.environment
let completion: (NSRunningApplication?, Error?) -> Void = { running, error in
    if let error = error as NSError? { fail("open-error=\(error.code)") }
    guard let running = running, running.isEqual(expected),
          running.bundleURL?.resolvingSymlinksInPath().path == app.path else {
        fail("target-mismatch")
    }
    exit(0)
}
if mode == "default" {
    workspace.open(callback, configuration: configuration, completionHandler: completion)
} else {
    workspace.open([callback], withApplicationAt: app, configuration: configuration,
                   completionHandler: completion)
}
let deadline = Date().addingTimeInterval(20)
while Date() < deadline {
    RunLoop.current.run(until: Date().addingTimeInterval(0.1))
}
fail("open-timeout")
"""

# The original process is stopped by Python. If AppKit did launch a second
# process, stop only instances whose bundle is the exactly extracted fixture.
SWIFT_STOP_FIXTURE = r"""
import Foundation
import AppKit
let app = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true).resolvingSymlinksInPath()
func fixtureApps() -> [NSRunningApplication] {
    NSRunningApplication.runningApplications(withBundleIdentifier: "io.github.isyuricunha.venaryo")
        .filter { !$0.isTerminated && $0.bundleURL?.resolvingSymlinksInPath().path == app.path }
}
for running in fixtureApps() { _ = running.terminate() }
let graceful = Date().addingTimeInterval(5)
while !fixtureApps().isEmpty && Date() < graceful {
    RunLoop.current.run(until: Date().addingTimeInterval(0.1))
}
for running in fixtureApps() { _ = running.forceTerminate() }
let forced = Date().addingTimeInterval(5)
while !fixtureApps().isEmpty && Date() < forced {
    RunLoop.current.run(until: Date().addingTimeInterval(0.1))
}
guard fixtureApps().isEmpty else {
    FileHandle.standardError.write(Data("AUTH_SMOKE_SWIFT cleanup-timeout\n".utf8))
    exit(1)
}
"""


SWIFT_STATE = """
import Foundation
import AppKit
let callback = URL(string: "aiostreams://auth")!
let workspace = NSWorkspace.shared
let handler = workspace.urlForApplication(toOpen: callback)?.resolvingSymlinksInPath().path
let candidates = workspace.urlsForApplications(toOpen: callback).map { $0.resolvingSymlinksInPath().path }
let handlerValue: Any = handler.map { $0 as Any } ?? NSNull()
let state: [String: Any] = ["handler": handlerValue, "candidates": candidates]
let data = try JSONSerialization.data(withJSONObject: state)
print(String(decoding: data, as: UTF8.self))
"""

EMPTY_SCHEME_STATE = (None, ())


def child_environment(home, temp, source=None):
    """Native child and LaunchServices helpers get no CI credentials or agent sockets."""
    source = os.environ if source is None else source
    locale = {"LANG", "LC_ALL", "LC_CTYPE", "LC_COLLATE", "LC_MESSAGES",
              "LC_MONETARY", "LC_NUMERIC", "LC_TIME"}
    env = {key: source[key] for key in locale if key in source}
    env.update(PATH="/usr/bin:/bin:/usr/sbin:/sbin", HOME=str(home),
               TMPDIR=str(temp), AIOSTREAMS_VIDEO_OUTPUT="system")
    return env


def run_swift(script, *args, timeout=60, env):
    # subprocess error messages print argv (including the synthetic callback).
    # Report only the fixed fixture diagnostics and bounded numeric status codes.
    try:
        return run("swift", str(script), *args, timeout=timeout, env=env)
    except subprocess.CalledProcessError as error:
        stderr = (error.stderr or b"").decode(errors="replace")
        diagnostic = re.findall(
            r"^AUTH_SMOKE_SWIFT (register-status=-?\d+|open-error=-?\d+|"
            r"invalid-arguments|unexpected-running-app|foreign-handler|default-lost|"
            r"target-mismatch|open-timeout|cleanup-timeout)$", stderr, re.MULTILINE)
        print(f"Swift {script.stem}: exit={error.returncode} diagnostics={diagnostic or ['unrecognized stderr']}", flush=True)
        raise RuntimeError(f"Swift {script.stem} failed (exit {error.returncode})") from None
    except subprocess.TimeoutExpired:
        raise RuntimeError(f"Swift {script.stem} timed out") from None


def scheme_state(script, env):
    state = json.loads(run_swift(script, timeout=60, env=env).stdout)
    handler, candidates = state.get("handler"), state.get("candidates")
    if ((handler is not None and not isinstance(handler, str))
            or not isinstance(candidates, list)
            or not all(isinstance(path, str) for path in candidates)):
        raise ValueError("Unexpected LaunchServices state")
    paths = [path for path in [handler, *candidates] if path is not None]
    if not all(Path(path).is_absolute() for path in paths):
        raise ValueError("LaunchServices state contains a nonabsolute path")
    return (str(Path(handler).resolve()) if handler else None,
            tuple(sorted({str(Path(path).resolve()) for path in candidates})))


def require_clean_handler(state):
    if state != EMPTY_SCHEME_STATE:
        raise RuntimeError("Runner already has an aiostreams callback handler; refusing to change it")


def registration_route(app, script, env, attempts=6):
    """Poll discovery after successful LSRegisterURL without assigning a default."""
    if attempts < 1:
        raise ValueError("Registration polling needs at least one attempt")
    target = str(app.resolve())
    candidate = False
    for attempt in range(attempts):
        handler, candidates = scheme_state(script, env)
        if handler not in (None, target) or any(path != target for path in candidates):
            raise RuntimeError("LaunchServices discovered an unrelated callback handler")
        candidate = target in candidates
        if handler == target:
            return "default", candidate
        if attempt + 1 < attempts:
            time.sleep(1)
    # No default was chosen; an explicitly addressed OS callback is a separate
    # check. Even if no candidate is discoverable, its distinction stays visible.
    return "directed", candidate


def dispatch_callback(app, state_script, open_script, env, process, link, web):
    mode, candidate = registration_route(app, state_script, env)
    print("LaunchServices LSRegisterURL status=0 "
          f"exactCandidate={candidate} exactDefault={mode == 'default'} route={mode}", flush=True)
    if process.poll() is not None:
        raise RuntimeError("Venaryo exited before native callback dispatch")
    # The Swift helper rechecks the handler and verifies the actual running app
    # before sending the URL. It also verifies the same instance on completion.
    run_swift(open_script, str(app), link, str(process.pid), mode, str(web),
              timeout=60, env=env)
    return mode


def unregister_tool():
    # macOS has no documented public unregister counterpart to LSRegisterURL.
    # The system-supplied tool is used ONLY for exact cleanup on a disposable
    # Actions runner, never in the shipped app or on a user's workstation.
    base = Path("/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework")
    for path in (base / "Support/lsregister", base / "Versions/A/Support/lsregister"):
        if path.is_file():
            return str(path)
    raise RuntimeError("Exact fixture-unregistration tool is unavailable")


def cleanup_registration(root, app, script, env, tool, baseline, registration_attempted=False):
    require_clean_handler(baseline)
    if app.is_symlink() or not app.is_dir() or app.suffix != ".app" or not app.resolve().is_relative_to(root.resolve()):
        raise ValueError("Refusing to unregister or remove a nonfixture app")
    target = str(app.resolve())
    state = scheme_state(script, env)
    unregister_error = None
    try:
        if registration_attempted or state[0] == target or target in state[1]:
            try:
                run(tool, "-u", target, timeout=20, env=env)
            except subprocess.SubprocessError as error:
                unregister_error = error
    finally:
        shutil.rmtree(app)
    for _ in range(6):
        if scheme_state(script, env) == baseline:
            if unregister_error:
                raise RuntimeError("Fixture unregistration command failed") from unregister_error
            print("Verified the temporary callback registration was removed", flush=True)
            return
        time.sleep(1)
    raise RuntimeError("LaunchServices callback state did not return to its clean baseline")


def remove_created_data(path, absent_before):
    if not absent_before:
        raise RuntimeError("Refusing to remove a pre-existing app data path")
    if os.path.lexists(path):
        if path.is_symlink() or not path.is_dir():
            raise RuntimeError("Refusing to remove unexpected test-created app data path")
        shutil.rmtree(path)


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
            if probe.get("secure") is not True or probe.get("subtle") is not True:
                raise RuntimeError(f"WKWebView secure context/WebCrypto unavailable (isSecureContext={probe.get('secure')}, subtle={probe.get('subtle')})")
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
    # Do not attach to or alter another pre-existing user session, including a
    # symlink or broken symlink. The clean baseline also gates data cleanup.
    absent_before = not os.path.lexists(real_data)
    if not absent_before:
        raise RuntimeError("Runner already has Venaryo data; refusing to share its app profile")
    with tempfile.TemporaryDirectory(prefix="venaryo-mac-auth-") as directory:
        root = Path(directory)
        home, temp = root / "home", root / "tmp"
        home.mkdir()
        temp.mkdir()
        env = child_environment(home, temp)
        state_script = root / "state.swift"
        state_script.write_text(SWIFT_STATE)
        baseline = scheme_state(state_script, env)
        require_clean_handler(baseline)
        tool = unregister_tool()
        app, executable = unpack_app(root, arch)
        roots = [home / "Library/Application Support/Venaryo Desktop/logs", real_data / "logs",
                 app / "Contents/data/logs"]
        mock = Mock()
        process = None
        registration_attempted = False
        callback_attempted = False
        stop_script = root / "stop-fixture.swift"
        stop_script.write_text(SWIFT_STOP_FIXTURE)
        try:
            with local_mock(mock) as origin:
                web = root / "fixture"
                web.mkdir()
                (web / "index.html").write_text('<!doctype html><meta charset="utf-8"><script src="auth.js" defer></script>')
                (web / "auth.js").write_text(fixture(origin, mock.nonce))
                swift = root / "register.swift"
                swift.write_text(SWIFT_REGISTER)
                open_script = root / "open-callback.swift"
                open_script.write_text(SWIFT_OPEN)
                process = subprocess.Popen([str(executable), "--web-dir", str(web)], cwd=home, env=env,
                                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                wait_until(process, mock, lambda p, started, done: p is not None and started,
                           roots, 60, "WKWebView/PKCE setup")
                print(f"WKWebView probe: {mock.snapshot()[0]}", flush=True)
                # LSRegisterURL success doesn't select a default automatically.
                # A targeted AppKit callback is still an OS event, but cannot
                # establish that a browser would route this scheme by default.
                registration_attempted = True
                run_swift(swift, str(app), timeout=60, env=env)
                link = "aiostreams://auth?" + urlencode({"code":mock.code, "server":origin, "alias":"smoke"})
                callback_attempted = True
                route = dispatch_callback(app, state_script, open_script, env, process, link, web)
                wait_until(process, mock, lambda p, started, done: done,
                           roots, 60, "native callback, mock exchange and reload")
                route_result = ("default OS route verified" if route == "default"
                                else "targeted OS callback verified; default/browser routing not verified")
                print(f"PASS: {route_result}; the native link was received, PKCE proof and replay checks passed, synthetic session survived reload.", flush=True)
                print("No Discord consent, real token or production sign-in was attempted.", flush=True)
        except Exception:
            print(f"Native diagnostics: {markers(roots, mock.nonce)}", flush=True)
            raise
        finally:
            try:
                if process is not None and process.poll() is None:
                    process.terminate()
                    try:
                        process.wait(timeout=8)
                    except subprocess.TimeoutExpired:
                        process.kill()
                        process.wait(timeout=8)
            finally:
                try:
                    if callback_attempted:
                        # Check only the extracted fixture path for an unexpected
                        # extra instance before removing its registration.
                        run_swift(stop_script, str(app), timeout=60, env=env)
                finally:
                    try:
                        cleanup_registration(root, app, state_script, env, tool, baseline,
                                             registration_attempted=registration_attempted)
                    finally:
                        remove_created_data(real_data, absent_before)


class LocalTests(unittest.TestCase):
    def test_registration_routes_only_to_exact_fixture(self):
        app = Path("/fixture/Venaryo.app")
        target = str(app.resolve())
        with patch(__name__ + ".scheme_state", side_effect=[
                 EMPTY_SCHEME_STATE, (None, (target,)), (target, (target,))]) as state, \
             patch(__name__ + ".time.sleep"):
            self.assertEqual(registration_route(app, Path("state.swift"), {}), ("default", True))
            self.assertEqual(state.call_count, 3)
        for observed, expected in ((EMPTY_SCHEME_STATE, ("directed", False)),
                                   ((None, (target,)), ("directed", True))):
            with patch(__name__ + ".scheme_state", return_value=observed) as state, \
                 patch(__name__ + ".time.sleep"):
                self.assertEqual(registration_route(app, Path("state.swift"), {}, attempts=2), expected)
                self.assertEqual(state.call_count, 2)
        for unrelated in (("/other.app", (target,)), (None, (target, "/other.app"))):
            with patch(__name__ + ".scheme_state", return_value=unrelated), \
                 self.assertRaisesRegex(RuntimeError, "unrelated"):
                registration_route(app, Path("state.swift"), {})

    def test_dispatch_is_single_and_does_not_hide_open_failure(self):
        class Running:
            pid = 123
            @staticmethod
            def poll():
                return None

        app, state, opening, web = map(Path, ("/fixture/Venaryo.app", "/state.swift", "/open.swift", "/fixture/web"))
        env = {"HOME":"/private"}
        link = "aiostreams://auth?code=synthetic"
        for mode in ("default", "directed"):
            with patch(__name__ + ".registration_route", return_value=(mode, True)), \
                 patch(__name__ + ".run_swift") as command, redirect_stdout(io.StringIO()):
                self.assertEqual(dispatch_callback(app, state, opening, env, Running(), link, web), mode)
                command.assert_called_once_with(
                    opening, str(app), link, "123", mode, str(web), timeout=60, env=env)
        with patch(__name__ + ".registration_route", return_value=("default", True)), \
             patch(__name__ + ".run_swift", side_effect=RuntimeError("native open failed")) as command, \
             self.assertRaisesRegex(RuntimeError, "native open failed"), redirect_stdout(io.StringIO()):
            dispatch_callback(app, state, opening, env, Running(), link, web)
        self.assertEqual(command.call_count, 1)

    def test_swift_diagnostics_do_not_expose_arguments_or_arbitrary_stderr(self):
        error = subprocess.CalledProcessError(1, ["swift", "synthetic-secret"], stderr=(
            b"private-path arbitrary output\nAUTH_SMOKE_SWIFT register-status=-10810\n"))
        with patch(__name__ + ".run", side_effect=error), redirect_stdout(io.StringIO()) as out, \
             self.assertRaisesRegex(RuntimeError, "Swift register failed"):
            run_swift(Path("register.swift"), "synthetic-secret", env={})
        self.assertIn("register-status=-10810", out.getvalue())
        self.assertNotIn("synthetic-secret", out.getvalue())
        self.assertNotIn("private-path", out.getvalue())

    def test_cleanup_unregisters_even_when_registration_is_not_discoverable(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            app = root / "Venaryo.app"
            app.mkdir()
            target = str(app.resolve())
            with patch(__name__ + ".scheme_state", side_effect=[EMPTY_SCHEME_STATE, EMPTY_SCHEME_STATE]), \
                 patch(__name__ + ".run") as command:
                cleanup_registration(root, app, root / "state.swift", {}, "/system/lsregister",
                                     EMPTY_SCHEME_STATE, registration_attempted=True)
            command.assert_called_once_with("/system/lsregister", "-u", target, timeout=20, env={})
            self.assertFalse(app.exists())

    def test_probe_requires_secure_context(self):
        mock = Mock()
        mock.probe = {"secure":False, "subtle":True, "native":True, "origin":"aiostreams://localhost"}
        with self.assertRaisesRegex(RuntimeError, "secure context/WebCrypto unavailable"):
            wait_until(None, mock, lambda p, started, done: True, [], 1, "probe")

    def test_child_environment_has_fixed_allowlist(self):
        source = {"PATH":"/untrusted/bin", "LANG":"en_US.UTF-8", "LC_CTYPE":"UTF-8",
                  "GH_TOKEN":"placeholder", "GITHUB_TOKEN":"placeholder", "SSH_AUTH_SOCK":"/agent",
                  "AWS_ACCESS_KEY_ID":"placeholder", "GOOGLE_APPLICATION_CREDENTIALS":"/credential",
                  "AZURE_CONFIG_DIR":"/cloud", "HOME":"/original", "TMPDIR":"/original-tmp",
                  "GIT_ASKPASS":"/askpass", "HTTP_PROXY":"http://local.invalid"}
        env = child_environment(Path("/private-home"), Path("/private-tmp"), source)
        self.assertEqual(env, {"PATH":"/usr/bin:/bin:/usr/sbin:/sbin", "LANG":"en_US.UTF-8",
                              "LC_CTYPE":"UTF-8", "HOME":"/private-home", "TMPDIR":"/private-tmp",
                              "AIOSTREAMS_VIDEO_OUTPUT":"system"})

    def test_cleanup_unregisters_only_exact_temporary_bundle(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            app = root / "Venaryo.app"
            app.mkdir()
            target = str(app.resolve())
            registered = (target, (target,))
            env = {"HOME":str(root)}
            with patch(__name__ + ".scheme_state", side_effect=[registered, EMPTY_SCHEME_STATE]), \
                 patch(__name__ + ".run") as command:
                cleanup_registration(root, app, root / "state.swift", env, "/system/lsregister", EMPTY_SCHEME_STATE)
            command.assert_called_once_with("/system/lsregister", "-u", target, timeout=20, env=env)
            self.assertFalse(app.exists())
            existing = root / "Other.app"
            existing.mkdir()
            with patch(__name__ + ".run") as command:
                with self.assertRaisesRegex(RuntimeError, "already has"):
                    cleanup_registration(root, existing, root / "state.swift", env, "/system/lsregister",
                                         (str(existing), (str(existing),)))
            command.assert_not_called()
            self.assertTrue(existing.is_dir())

    def test_cleanup_refuses_nonfixture_and_preexisting_data(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            fixture = root / "fixture"
            fixture.mkdir()
            outside = root / "Outside.app"
            outside.mkdir()
            with patch(__name__ + ".run") as command:
                with self.assertRaisesRegex(ValueError, "nonfixture"):
                    cleanup_registration(fixture, outside, fixture / "state.swift", {},
                                         "/system/lsregister", EMPTY_SCHEME_STATE)
            command.assert_not_called()
            self.assertTrue(outside.exists())
            data = root / "data"
            data.mkdir()
            (data / "preserve").write_text("existing")
            with self.assertRaisesRegex(RuntimeError, "pre-existing"):
                remove_created_data(data, False)
            self.assertTrue((data / "preserve").is_file())
            symlink = root / "link"
            symlink.symlink_to(data, target_is_directory=True)
            with self.assertRaisesRegex(RuntimeError, "unexpected"):
                remove_created_data(symlink, True)
            self.assertTrue((data / "preserve").is_file())
            created = root / "created"
            created.mkdir()
            remove_created_data(created, True)
            self.assertFalse(created.exists())

    def test_exact_pinned_tag_ref(self):
        good = {"ref":"refs/tags/"+TAG, "object":{"type":"commit", "sha":COMMIT}}
        verify_tag_ref(good)
        for bad in (dict(good, ref="refs/heads/"+TAG), dict(good, object={"type":"tag", "sha":COMMIT}),
                    dict(good, object={"type":"commit", "sha":"0"*40})):
            with self.assertRaisesRegex(ValueError, "expected commit"):
                verify_tag_ref(bad)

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

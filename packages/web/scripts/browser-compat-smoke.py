#!/usr/bin/env python3
"""Exercise the production web bundle in a real Chromium against a local fixture.

No account credentials, real media, or external server are required.
Run with a sandbox-capable Chromium, or use --isolated-container ONLY in a
disposable, unprivileged, network-isolated container with read-only fixtures.
"""
import argparse
import http.server
import json
import os
from pathlib import Path
import re
import subprocess
import socket
import time
import urllib.request
import websocket  # websocket-client; test-only dependency
import tempfile
import threading
import urllib.parse

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("dist", type=Path)
parser.add_argument("chromium", type=Path)
parser.add_argument("--webos", action="store_true", help="Simulate the webOS bridge (not hardware)")
parser.add_argument("--isolated-container", action="store_true")
parser.add_argument("--language", default="en-GB")
args = parser.parse_args()
dist = args.dist.resolve()
if not (dist / "index.html").is_file():
    parser.error("dist must contain index.html")
if args.isolated_container and not Path("/.dockerenv").exists():
    parser.error("Do not disable the browser sandbox on the host")

# Capture bootstrap exceptions before loading any application code. The HTML is
# the production entry point; only this diagnostic script is injected.
instrument = """<script>
window.addEventListener('error', function (e) {
  if (e.error || e.message) document.documentElement.setAttribute('data-test-error', String(e.message || e.error));
  else if (e.target && e.target.tagName === 'SCRIPT') document.documentElement.setAttribute('data-test-error', 'Script load failed');
}, true);
window.addEventListener('unhandledrejection', function(e) {
  document.documentElement.setAttribute('data-test-error', String(e.reason));
});
</script>"""
if args.webos:
    instrument += "<script>window.webOSSystem = {deviceInfo: '{\"modelName\":\"Fixture\",\"platformVersion\":\"22\"}'};</script>"
html = (dist / "index.html").read_text().replace("<head>", "<head>" + instrument, 1).encode()
api_requests = []
page_requests = []
class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(dist), **kw)
    def log_message(self, *_):
        pass
    def respond(self, data, mime="application/json"):
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)
    def do_GET(self):
        path = urllib.parse.urlsplit(self.path).path
        if path == "/jellyfin/u/fixture/web/":
            page_requests.append(path)
            return self.respond(html, "text/html; charset=utf-8")
        if path.endswith("/System/Info/Public"):
            api_requests.append("info")
            return self.respond(json.dumps({
                "ServerName": "Fixture", "Version": "10.11.0",
                "Id": "fixture", "StartupWizardCompleted": True,
                "aiostreams": {"features": {"configSignIn": 1}}
            }).encode())
        if path.endswith("/QuickConnect/Enabled"):
            return self.respond(b"false")
        if path.endswith("/Users/Public"):
            return self.respond(b"[]")
        if path.startswith("/jellyfin-web/"):
            self.path = path.removeprefix("/jellyfin-web")
        return super().do_GET()

server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
try:
    with tempfile.TemporaryDirectory(prefix="venaryo-browser-") as profile:
        version = subprocess.check_output([str(args.chromium), "--version"], text=True).strip()
        major = re.search(r"(\d+)\.", version)
        with socket.socket() as port:
            port.bind(("127.0.0.1", 0))
            debug_port = port.getsockname()[1]
        flags = ["--headless", "--disable-gpu", "--disable-dev-shm-usage",
                 "--disable-background-networking", "--disable-component-update",
                 "--disable-sync", "--no-first-run", "--no-default-browser-check",
                 "--no-proxy-server", "--window-size=1280,720",
                 "--lang=" + args.language, "--user-data-dir=" + profile,
                 "--remote-debugging-port=" + str(debug_port)]
        user_agent = ("Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/" + major.group(1) + ".0.0.0 Safari/537.36 WebAppManager") if args.webos and major else None
        if user_agent:
            flags.append("--user-agent=" + user_agent)
        if args.isolated_container:
            flags.append("--no-sandbox")
        url = f"http://127.0.0.1:{server.server_port}/jellyfin/u/fixture/web/"
        with tempfile.TemporaryFile(mode="w+b") as log:
            env = {**os.environ, "HOME": profile, "XDG_CONFIG_HOME": profile, "XDG_CACHE_HOME": profile}
            proc = subprocess.Popen([str(args.chromium), *flags, "about:blank"],
                                    stdout=log, stderr=log, env=env)
            ws = None
            try:
                endpoint = f"http://127.0.0.1:{debug_port}/json/list"
                deadline = time.monotonic() + 15
                while True:
                    if proc.poll() is not None:
                        raise RuntimeError("Chromium exited during startup")
                    try:
                        with urllib.request.urlopen(endpoint, timeout=1) as response:
                            tabs = json.load(response)
                        tab = next(t for t in tabs if t["type"] == "page")
                        break
                    except (OSError, StopIteration):
                        if time.monotonic() > deadline:
                            raise
                        time.sleep(0.2)
                ws = websocket.create_connection(tab["webSocketDebuggerUrl"], timeout=5, suppress_origin=True)
                seq = 0
                exceptions = []
                def cdp(method, params=None):
                    global seq
                    seq += 1
                    request_id = seq
                    ws.send(json.dumps({"id": request_id, "method": method, "params": params or {}}))
                    while True:
                        message = json.loads(ws.recv())
                        if message.get("method") == "Runtime.exceptionThrown":
                            detail = message["params"]["exceptionDetails"]
                            exceptions.append(detail.get("exception", {}).get("description", detail.get("text", "")))
                        if message.get("id") == request_id:
                            if "error" in message:
                                raise RuntimeError(message["error"])
                            return message.get("result", {})
                cdp("Page.enable")
                cdp("Runtime.enable")
                if not user_agent:
                    user_agent = cdp("Runtime.evaluate", {"expression": "navigator.userAgent", "returnByValue": True})["result"]["value"]
                cdp("Network.setUserAgentOverride", {"userAgent": user_agent, "acceptLanguage": args.language})
                cdp("Page.navigate", {"url": url})
                status = {}
                deadline = time.monotonic() + 18
                while time.monotonic() < deadline:
                    time.sleep(0.5)
                    result = cdp("Runtime.evaluate", {
                        "expression": "({ready:document.readyState,password:!!document.querySelector('input[type=password]'),root:!!document.getElementById('root'),error:document.documentElement.getAttribute('data-test-error'),tv:document.documentElement.hasAttribute('data-tv'),language:navigator.language,polyfills:typeof Object.hasOwn==='function' && Object.hasOwn({x:1},'x') && typeof Array.prototype.at==='function' && [1,2].at(-1)===2 && typeof Array.prototype.toSorted==='function' && [2,1].toSorted()[0]===1})",
                        "returnByValue": True
                    })
                    status = result.get("result", {}).get("value", {})
                    if status.get("password") or status.get("error") or exceptions:
                        break
                print(f"{version}: webos={args.webos}, language={args.language}, page requests={len(page_requests)}, API calls={len(api_requests)}, status={status}, exceptions={exceptions[:2]}")
                if (not status.get("password") or not api_requests or status.get("error")
                        or exceptions or not status.get("polyfills")
                        or status.get("language", "").lower() != args.language.lower()
                        or (args.webos and not status.get("tv"))):
                    raise SystemExit(1)
            finally:
                if ws:
                    ws.close()
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()
                log.seek(0)
                diagnostics = log.read().decode(errors="replace")
                if diagnostics and not locals().get("status", {}).get("password"):
                    print("Browser log:", diagnostics[-1600:])
finally:
    server.shutdown()
    server.server_close()

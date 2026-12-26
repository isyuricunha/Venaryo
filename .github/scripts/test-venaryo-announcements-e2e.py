"""Exercise Venaryo notices against a fresh, loopback-only app and synthetic viewers.

From a checkout with the core, web and frontend builds: python this_file.py.
Playwright for Python is required; CHROMIUM_PATH may select an installed browser.
--api-only needs the core build and server workspace dependencies, not browser assets.
No live URL, existing credentials, production DB or external media are accepted.
"""
import argparse
import json
import os
import re
import secrets
import selectors
import subprocess
import time
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
ADMIN = "/api/v1/dashboard/notices"
VIEW = "/jellyfin/Venaryo/Notices"
BRIDGE = """
const { fork } = require('node:child_process');
const { createInterface } = require('node:readline');
const child = fork('test/fixtures/self-pin.mjs', [], {
  execArgv: ['--import','tsx'], silent: true
});
child.stdout.resume();
child.stderr.resume();
child.on('message', value => process.stdout.write(JSON.stringify(value)+'\\n'));
const input = createInterface({input:process.stdin});
input.on('line', line => { if(child.connected) child.send(JSON.parse(line)); });
input.once('close', () => { if(child.connected) child.send('stop'); });
child.on('exit', code => process.exit(code || 0));
"""


def ipc(proc, command=None):
    if command is not None:
        proc.stdin.write(json.dumps(command) + "\n")
        proc.stdin.flush()
    with selectors.DefaultSelector() as sel:
        sel.register(proc.stdout, selectors.EVENT_READ)
        if not sel.select(45):
            raise RuntimeError("Isolated fixture did not answer within 45s")
    line = proc.stdout.readline()
    if not line:
        raise RuntimeError("Isolated app stopped before sending synthetic fixture metadata")
    return json.loads(line)



@contextmanager
def mock_discord():
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    from threading import Thread
    class Mock(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass
        def send_json(self, data):
            raw = json.dumps(data).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
        def do_POST(self):
            if self.path == "/oauth2/token":
                self.rfile.read(int(self.headers.get("Content-Length", "0")))
                return self.send_json({"access_token": "isolated-fixture-token"})
            self.send_error(404)
        def do_GET(self):
            if self.path == "/users/@me":
                return self.send_json({"id": "12345678900123456", "username": "NoticesViewer",
                                       "email": "notices@example.test", "verified": True})
            if self.path.endswith("/member"):
                return self.send_json({"user":{"id":"12345678900123456"},
                                       "roles":["800000000000000002"], "pending":False})
            self.send_error(404)
    with ThreadingHTTPServer(("127.0.0.1", 0), Mock) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}"
        finally:
            server.shutdown()
            thread.join(timeout=2)


def discord_viewer(pw, f, admin):
    import base64
    from urllib.parse import urlencode
    origin = f["origin"]
    scoped = pw.request.new_context(base_url=origin)
    req(admin, "PUT", "/api/v1/dashboard/discord", body={
        "enabled": True, "clientId": "800000000000000001", "clientSecret": secrets.token_urlsafe(16),
        "guildId": "800000000000000003", "allowedRoleIds": "800000000000000002", "maxAccounts": 0})
    basic = base64.b64encode((f["uuid"] + ":" + f["password"]).encode()).decode()
    assert scoped.post("/api/v1/user/session", headers={"Authorization": "Basic "+basic},
                       data={"remember": False}, max_redirects=0).status == 200
    req(admin, "PUT", "/api/v1/dashboard/mail/inheritance", body={
        "uuid": f["uuid"], "password": f["password"]})
    # Requests to provider-facing endpoints are served by mock_discord. The test
    # never follows the authorization redirect or sends data to Discord itself.
    login = pw.request.new_context(base_url=origin)
    start = login.get("/api/v1/auth/discord/start?next=/jellyfin/u/stream/web/", max_redirects=0)
    assert start.status == 302
    nonce = parse_qs(urlsplit(start.headers["location"]).query)["state"][0]
    callback = login.get("/api/v1/auth/discord/callback?"+urlencode({
        "iss":"https://discord.com", "code":"local-test-code", "state":nonce}), max_redirects=0)
    assert callback.status == 302
    loc = urlsplit(callback.headers["location"])
    assert not loc.netloc or loc.netloc == urlsplit(origin).netloc
    assert loc.path == "/jellyfin/u/noticesviewer/web/index.html"
    token = parse_qs(loc.fragment)["discord-token"][0]
    mounted = loc.path.removesuffix("/web/index.html")
    me = req(login, "GET", mounted+"/Users/Me", token=token)
    assert me["Name"] == "NoticesViewer"
    result = req(login, "GET", mounted+"/Venaryo/Notices", token=token)
    assert result["unreadCount"] > 0 and not any(row["read"] for row in result["items"])
    one = result["items"][0]
    req(login, "POST", mounted+"/Venaryo/Notices/"+one["id"]+"/read", token=token,
        body={"revision": one["revision"]})
    assert req(login, "GET", mounted+"/Venaryo/Notices", token=token)["unreadCount"] == result["unreadCount"]-1
    login.dispose()
    scoped.dispose()
    print("PASS: local Discord OAuth callback created an isolated viewer with a working, scoped inbox", flush=True)
    return loc.path + "?" + loc.query + "#" + loc.fragment if loc.query else loc.path + "#" + loc.fragment


@contextmanager
def isolated_app(root=ROOT, discord=None):
    operator_password = secrets.token_urlsafe(24)
    env = {k: os.environ[k] for k in ("PATH", "HOME", "LANG", "LD_LIBRARY_PATH") if k in os.environ}
    env.update(AIOSTREAMS_AUTH="admin:" + operator_password + ",reader:" + operator_password,
               AIOSTREAMS_AUTH_PERMISSIONS="admin=admin,reader=none",
               DISABLE_RATE_LIMITS="true")
    if discord:
        assert re.fullmatch(r"http://127\.0\.0\.1:\d+", discord)
        env["AIOSTREAMS_DISCORD_API_URL"] = discord
    proc = subprocess.Popen(["node", "-e", BRIDGE], cwd=root / "packages/server",
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, env=env)
    try:
        data = ipc(proc)
        assert re.fullmatch(r"http://127\.0\.0\.1:\d+", data["origin"]), "Refusing a non-fixture origin"
        yield proc, data, operator_password
    finally:
        if proc.poll() is None:
            proc.stdin.close()
        try:
            proc.wait(timeout=15)
        except subprocess.TimeoutExpired:
            proc.terminate()
            proc.wait(timeout=5)


def req(ctx, method, path, *, body=None, status=(200,), token=None):
    # Never let a fixture token leave its isolated origin; redirects are inspected, not followed.
    assert path.startswith("/") and not path.startswith("//"), "Absolute request rejected"
    headers = {"Accept": "application/json"}
    if token:
        headers["X-Emby-Token"] = token
    result = ctx.fetch(path, method=method, headers=headers, data=body,
                       max_redirects=0, timeout=10000)
    assert result.status in status, f"{method} {path.partition('?')[0]}: HTTP {result.status}; expected {status}"
    if "json" not in result.headers.get("content-type", ""):
        return None
    return result.json()


def operator(ctx, password, user="admin"):
    req(ctx, "POST", "/api/v1/auth/login", body={"username": user, "password": password})


def authenticate(ctx, fixture, profile=None, pin=None):
    name = fixture["uuid"] + ("/" + profile if profile else "")
    pw = fixture["password"] + ("/" + pin if pin else "")
    return req(ctx, "POST", "/jellyfin/Users/AuthenticateByName", body={"Username": name, "Pw": pw})


def content(title, **kwargs):
    return dict({"title": title, "body": "Only synthetic QA data.", "severity": "warning",
                 "banner": False, "target": None, "startsAt": None, "expiresAt": None}, **kwargs)


def transition(admin, notice, action, *, status=(200,)):
    path = f"{ADMIN}/{notice['id']}"
    return req(admin, "DELETE" if action == "delete" else "POST",
               path if action == "delete" else path + "/" + action,
               body={"expectedUpdatedAt": notice["updatedAt"]}, status=status)


def create(admin, payload, publish=False):
    n = req(admin, "POST", ADMIN, body=payload, status=(200, 201))["data"]["notice"]
    if publish:
        n = transition(admin, n, "publish")["data"]["notice"]
    return n


def feed(ctx, session, suffix=""):
    return req(ctx, "GET", VIEW + suffix, token=session["AccessToken"])


def active_ids(result):
    return [i["id"] for i in result["items"]]


def read(ctx, session, notice, status=(200,)):
    return req(ctx, "POST", f"{VIEW}/{notice['id']}/read", token=session["AccessToken"],
               body={"revision": notice["revision"]}, status=status)


def check_api(pw, proc, f, password):
    new_request = lambda: pw.request.new_context(base_url=f["origin"])
    anon, admin, limited = new_request(), new_request(), new_request()
    operator(admin, password)
    operator(limited, password, "reader")
    req(anon, "GET", ADMIN, status=(401, 403))
    req(limited, "POST", ADMIN, body=content("Forbidden"), status=(403,))
    req(anon, "GET", VIEW, status=(401, 403))
    req(anon, "GET", VIEW, token=f["apiKey"], status=(401, 403))
    a = authenticate(anon, f, "viewer", f["current"])
    b = authenticate(anon, f, "sibling", f["sibling"])
    req(anon, "POST", ADMIN, body=content("Viewer cannot publish"), token=a["AccessToken"], status=(401, 403))
    req(admin, "POST", ADMIN, body=content(""), status=(400, 422))
    print("PASS: operator, unprivileged login, profile and API-key boundaries", flush=True)
    plain = create(admin, content("Silent inbox maintenance"), True)
    payload = content("Synthetic announcement", banner=True, severity="critical")
    draft = create(admin, payload)
    assert active_ids(feed(anon, a)) == [plain["id"]]
    n = transition(admin, draft, "publish")["data"]["notice"]
    assert feed(anon, a)["unreadCount"] == 2 and feed(anon, b)["unreadCount"] == 2
    assert feed(anon, a, "?limit=1&offset=1")["banner"]["id"] == n["id"]
    read(anon, a, n)
    read(anon, a, n)
    assert feed(anon, a)["unreadCount"] == 1 and feed(anon, a)["banner"] is None
    # A separately minted device token for the same profile sees the same receipt.
    a2 = authenticate(anon, f, "viewer", f["current"])
    assert feed(anon, a2)["unreadCount"] == 1 and feed(anon, a2)["banner"] is None
    assert feed(anon, b)["unreadCount"] == 2 and feed(anon, b)["banner"]["id"] == n["id"]
    transition(admin, n, "publish")
    assert feed(anon, a)["unreadCount"] == 1
    amended = req(admin, "PUT", f"{ADMIN}/{n['id']}",
                  body=dict(payload, body="Updated maintenance details.", expectedUpdatedAt=n["updatedAt"]))["data"]["notice"]
    assert amended["revision"] > n["revision"]
    read(anon, a, n, status=(409,))
    assert feed(anon, a)["unreadCount"] == 2
    req(anon, "POST", VIEW + "/read-all", token=a["AccessToken"])
    assert feed(anon, a)["unreadCount"] == 0 and feed(anon, b)["unreadCount"] == 2
    late = ipc(proc, {"type": "create-linked-viewer", "name": "notices-e2e-late"})
    assert late["type"] == "linked-created"
    late_session = authenticate(anon, late)
    assert feed(anon, late_session)["unreadCount"] == 2
    withdrawn = transition(admin, amended, "withdraw")["data"]["notice"]
    assert all(n["id"] not in active_ids(feed(anon, s)) for s in (a, b, late_session))
    republished = transition(admin, withdrawn, "publish")["data"]["notice"]
    assert feed(anon, a)["unreadCount"] == 1
    read(anon, a, republished)
    now = int(time.time() * 1000)
    future = create(admin, content("Future", startsAt=now + 60000, expiresAt=now + 120000), True)
    assert future["id"] not in active_ids(feed(anon, b))
    short = create(admin, content("Short lived", expiresAt=int(time.time()*1000) + 4000), True)
    assert short["id"] in active_ids(feed(anon, b))
    deadline = time.monotonic() + 7
    while short["id"] in active_ids(feed(anon, b)):
        assert time.monotonic() < deadline, "Expired notice remained visible"
        time.sleep(0.15)
    print("PASS: publication/republish/edit, independent reads and later account, schedule/expiry", flush=True)
    targets = [("series", "imdb", "tt8900001", "Same title"),
               ("movie", "tmdb", "890002", "Same title"), ("series", "kitsu", "890002", "Same title"),
               ("series", "tmdb", "111", "Catalog canonical"), ("series", "tmdb", "222", "Different item")]
    notices = []
    for index, (kind, provider, value, label) in enumerate(targets):
        target = {"kind":kind,"provider":provider,"id":value,"label":label}
        headline = "Atenção à segunda versão" if index == 0 else f"Scoped note {index}"
        guidance = "A versão 2 leva a outra série. As outras versões deste episódio estão corretas." if index == 0 else "Somente no título selecionado."
        entry = create(admin, content(headline, target=target, body=guidance), True)
        notices.append(entry)
        assert active_ids(feed(anon, a, f"/Title?kind={kind}&{provider}={value}")) == [entry["id"]]
        wrong_kind = "series" if kind == "movie" else "movie"
        assert not active_ids(feed(anon, a, f"/Title?kind={wrong_kind}&{provider}={value}"))
    assert not active_ids(feed(anon, a, "/Title?kind=series&tmdb=890002"))
    # A detail request identifies exactly one work. Combining two real unrelated
    # notices into a merged audience would make their warnings misleading.
    for query in ("kind=series&imdb=tt8900001&tmdb=111",
                  "kind=series&tmdb=111&tmdb=222", "kind=series&tmdb=111&tmdb=111",
                  "kind=series", "kind=series&tmdb=111&extra=222"):
        req(anon, "GET", f"{VIEW}/Title?{query}", token=a["AccessToken"], status=(400,))
    assert active_ids(feed(anon, a, "/Title?kind=series&tmdb=111")) == [notices[3]["id"]]
    assert active_ids(feed(anon, a, "/Title?kind=series&tmdb=222")) == [notices[4]["id"]]
    assert not any(n["id"] in active_ids(feed(anon, a)) for n in notices)
    transition(admin, future, "withdraw")
    req(anon, "POST", VIEW + "/read-all", token=a["AccessToken"])
    assert active_ids(feed(anon, a, "/Title?kind=series&imdb=tt8900001")) == [notices[0]["id"]]
    transition(admin, short, "delete", status=(200, 204))
    assert short["id"] not in active_ids(req(admin, "GET", ADMIN)["data"])
    # Two operators racing on a title-to-global change must never accidentally
    # publish the expanded audience or withdraw/delete someone else's revision.
    second = new_request()
    operator(second, password)
    first = create(admin, content("Race fixture", target={"kind":"series","provider":"imdb","id":"tt8900001","label":"Fixture"}))
    broad_data = content("Not authorized for publication")
    second_edit = req(second, "PUT", f"{ADMIN}/{first['id']}",
                      body=dict(broad_data, expectedUpdatedAt=first["updatedAt"]))["data"]["notice"]
    req(admin, "POST", f"{ADMIN}/{first['id']}/publish", body={}, status=(400, 422))
    transition(admin, first, "publish", status=(409,))
    transition(admin, first, "delete", status=(409,))
    assert second_edit["id"] not in active_ids(feed(anon, b))
    assert next(r for r in req(second, "GET", ADMIN)["data"]["items"] if r["id"] == first["id"])["status"] == "draft"
    published = transition(second, second_edit, "publish")["data"]["notice"]
    changed = req(second, "PUT", f"{ADMIN}/{published['id']}", body=dict(broad_data,
                  body="Operator B changed this first.", expectedUpdatedAt=published["updatedAt"]))["data"]["notice"]
    transition(admin, published, "withdraw", status=(409,))
    assert changed["id"] in active_ids(feed(anon, b))
    withdrawn = transition(second, changed, "withdraw")["data"]["notice"]
    transition(second, withdrawn, "delete")
    second.dispose()
    print("PASS: stale publish, withdraw and delete cannot change another operator's revision", flush=True)
    # Existing protocol probes and public paths still use their pre-feature shape.
    assert req(anon, "GET", "/jellyfin/System/Info/Public")["Id"]
    assert req(anon, "GET", "/jellyfin/Users/Me", token=a["AccessToken"])["Id"] == a["User"]["Id"]
    assert "Items" in req(anon, "GET", "/jellyfin/UserViews", token=a["AccessToken"])
    assert "Notifications" in req(anon, "GET", f"/jellyfin/Notifications/{a['User']['Id']}", token=a["AccessToken"])
    assert "id" in req(anon, "GET", "/stremio/manifest.json")
    print("PASS: title kind/provider identity, no global leak, Jellyfin and Stremio smoke", flush=True)
    anon.dispose()
    limited.dispose()
    return admin, b, notices


def scoped_catalog_and_egress(context, origin, asset):
    # Only media metadata/video are synthetic. Sessions, permissions, feature
    # capability, notice requests/receipts and persistence hit the real server.
    catalog = {
        "11" * 16: ("Series", {"Imdb": "tt8900001"}),
        "22" * 16: ("Movie", {"Tmdb": "890002"}),
        "33" * 16: ("Series", {"Kitsu": "890002"}),
        "44" * 16: ("Series", {"Imdb": "tt8900002"}),
        "55" * 16: ("Episode", {}),
        "77" * 16: ("Series", {"Tmdb": "222"}),
        "88" * 16: ("Series", {"Tmdb": "222"}),
    }
    def handle(route):
        request = route.request
        u = urlsplit(request.url)
        if u.scheme in ("http", "https") and u.netloc != urlsplit(origin).netloc:
            return route.abort()
        if u.path == "/notice-fixture.webm":
            data = asset
            headers = {"Accept-Ranges": "bytes", "Content-Type": "video/webm"}
            raw = request.headers.get("range")
            if raw:
                match = re.fullmatch(r"bytes=(\d+)-(\d*)", raw)
                if not match:
                    return route.fulfill(status=416)
                start, end = int(match[1]), int(match[2]) if match[2] else len(data)-1
                end = min(end, len(data)-1)
                if start > end:
                    return route.fulfill(status=416)
                headers["Content-Range"] = f"bytes {start}-{end}/{len(data)}"
                return route.fulfill(status=206, headers=headers, body=data[start:end+1])
            return route.fulfill(headers=headers, body=data)
        q = {k.lower(): v for k, v in parse_qs(u.query).items()}
        item_id = q.get("ids", [""])[0]
        if u.path.endswith("/Items") and item_id in catalog:
            kind, ids = catalog[item_id]
            dto = {"Id": item_id, "Name": "O Mistério do Farol", "Type": kind,
                   "Overview": "Uma luz no farol marca o início de uma investigação na costa.",
                   "ProductionYear": 2020, "ProviderIds": ids, "MediaType": "Video",
                   "MediaStreams": [], "UserData": {}}
            if kind in ("Movie","Series") and item_id != "88"*16:
                provider, value = next(iter(ids.items()))
                # Top-level identity is authoritative even when arbitrary enrichment disagrees.
                dto["VenaryoNoticeTarget"] = {"kind":kind.lower(), "provider":provider.lower(),
                                               "id":"111" if item_id == "77"*16 else value}
            if item_id == "88"*16:
                dto["Name"] = "Only unverified enrichment"
            if kind == "Episode":
                dto.update(SeriesId="11" * 16, SeasonId="66" * 16, IndexNumber=1)
            return route.fulfill(json={"Items": [dto], "TotalRecordCount": 1, "StartIndex": 0})
        if any("/"+i+"/" in u.path for i in catalog) and u.path.endswith(("/Seasons","/Episodes","/Similar")):
            return route.fulfill(json={"Items": [], "TotalRecordCount": 0, "StartIndex": 0})
        return route.continue_()
    context.route("**/*", handle)


def fits_width(page, label):
    sizes = page.evaluate("() => [innerWidth, document.documentElement.scrollWidth]")
    assert sizes[1] <= sizes[0] + 1, f"{label} overflow at {sizes[0]}px (content {sizes[1]}px)"


def capture(page, out, name):
    if out is not None:
        out.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(out / (name + ".png")), animations="disabled")


def admin_ui(browser, origin, password, admin, out=None):
    with browser.new_context(base_url=origin, viewport={"width": 390, "height": 844},
                             locale="en-US", service_workers="block") as ctx:
        scoped_catalog_and_egress(ctx, origin, b"")
        operator(ctx.request, password)
        page = ctx.new_page()
        page.goto(origin + "/dashboard/notices", wait_until="domcontentloaded")
        new = page.get_by_role("button", name="New notice", exact=True)
        new.click()
        fits_width(page, "admin form")
        headline, message = page.get_by_label("Headline"), page.get_by_label(re.compile(r"^Message"))
        headline.fill("Written in the dashboard")
        message.fill("This operator is using a disposable server.")
        page.get_by_role("checkbox", name=re.compile("Show a banner")).check()
        page.get_by_role("button", name="Save draft", exact=True).click()
        expect(page.get_by_text("Written in the dashboard", exact=True).first).to_be_visible()
        current = next(n for n in req(admin, "GET", ADMIN)["data"]["items"]
                       if n["title"] == "Written in the dashboard")
        assert current['banner'] is True
        row = page.locator(f'[data-notice-id="{current["id"]}"]')
        expect(row).to_be_visible()
        row.get_by_role("button", name="Edit", exact=True).click()
        page.get_by_label(re.compile(r"^Message")).fill("Edited via the dashboard.")
        page.get_by_role("button", name="Save changes", exact=True).click()
        for action in ("Publish", "Withdraw"):
            row.get_by_role("button", name=action, exact=True).click()
            dialog = page.get_by_role("dialog").or_(page.get_by_role("alertdialog"))
            dialog.get_by_role("button", name=action, exact=True).click()
            expect(dialog).to_be_hidden()
            expected = "published" if action == "Publish" else "withdrawn"
            edited = next(n for n in req(admin, "GET", ADMIN)["data"]["items"] if n["id"] == current["id"])
            assert edited["status"] == expected and edited["body"] == "Edited via the dashboard."
        fits_width(page, "admin list")
        capture(page, out, "operator-list-390")
        # This database starts without the search index. The operator can still target
        # a real catalog ID without guessing by name or accidentally showing a banner.
        new.click()
        page.get_by_label("Headline").fill("Aviso sobre a segunda versão")
        page.get_by_label(re.compile(r"^Message")).fill("A segunda versão leva a outra série. As outras versões estão corretas.")
        page.get_by_role("checkbox", name=re.compile("Show a banner")).check()
        page.get_by_role("radio", name=re.compile("^One title")).check()
        expect(page.get_by_role("checkbox", name=re.compile("Show a banner"))).to_have_count(0)
        # Searching by title is separate from entering an exact catalog ID. An
        # operator who pastes an IMDb ID receives the manual targeting guidance.
        search = page.get_by_label("Search the catalog", exact=True)
        expect(search).to_have_attribute("placeholder", "Search by title")
        search.fill("tt8900100")
        expect(page.get_by_text(re.compile("provider IDs are entered below", re.I))).to_be_visible()
        search.fill("")
        page.get_by_text("Enter an exact catalog ID", exact=True).click()
        page.get_by_label("Media type").select_option("series")
        page.get_by_label("Catalog provider").select_option("tmdb")
        page.get_by_label("Provider ID", exact=True).fill("890009")
        page.get_by_label("Title for your records").fill("O Mistério do Farol")
        page.get_by_role("button", name="Use this title", exact=True).click()
        capture(page, out, "operator-target-390")
        if out is not None:
            page.set_viewport_size({"width":1366, "height":900})
            page.get_by_label("Headline").scroll_into_view_if_needed()
            capture(page, out, "operator-editor-1366")
            page.set_viewport_size({"width":390, "height":844})
        page.get_by_role("button", name="Save draft", exact=True).click()
        expect(page.get_by_text("Aviso sobre a segunda versão", exact=True).first).to_be_visible()
        titled = next(n for n in req(admin, "GET", ADMIN)["data"]["items"] if n["title"] == "Aviso sobre a segunda versão")
        assert titled["target"]["provider"] == "tmdb" and titled["target"]["id"] == "890009" and not titled["banner"]
        row = page.locator(f'[data-notice-id="{titled["id"]}"]')
        row.get_by_role("button", name="Publish", exact=True).click()
        dialog = page.get_by_role("dialog").or_(page.get_by_role("alertdialog"))
        expect(dialog).to_be_visible()
        # Acting as a second authenticated operator while the first confirmation
        # is still open must NOT publish a silently enlarged audience.
        editable = {k: titled[k] for k in ("title","body","severity","banner","target","startsAt","expiresAt")}
        changed = req(admin, "PUT", f"{ADMIN}/{titled['id']}",
                      body=dict(editable, target=None, expectedUpdatedAt=titled["updatedAt"]))["data"]["notice"]
        with page.expect_response(lambda r: r.url.endswith("/publish") and r.request.method == "POST") as stale:
            dialog.get_by_role("button", name="Publish", exact=True).click()
        assert stale.value.status == 409
        expect(dialog).to_be_hidden()
        expect(page.get_by_text(re.compile("review the updated announcement", re.IGNORECASE)).first).to_be_visible()
        assert next(n for n in req(admin, "GET", ADMIN)["data"]["items"] if n["id"] == changed["id"])["status"] == "draft"
        req(admin, "PUT", f"{ADMIN}/{titled['id']}", body=dict(editable, expectedUpdatedAt=changed["updatedAt"]))
        page.reload(wait_until="domcontentloaded")
        row.get_by_role("button", name="Publish", exact=True).click()
        dialog.get_by_role("button", name="Publish", exact=True).click()
        expect(dialog).to_be_hidden()
        assert next(n for n in req(admin, "GET", ADMIN)["data"]["items"] if n["id"] == titled["id"])["status"] == "published"
    print("PASS: real mobile operator, optional banner and exact title selection/publication", flush=True)


def username_login_ui(browser, proc, origin):
    name = "notices-ui-viewer"
    fresh = ipc(proc, {"type":"create-linked-viewer", "name":name})
    with browser.new_context(base_url=origin, locale="en-US", service_workers="block") as ctx:
        scoped_catalog_and_egress(ctx, origin, b"")
        page = ctx.new_page()
        page.goto(origin + "/jellyfin/web/#/", wait_until="domcontentloaded")
        page.get_by_role("textbox").first.fill(name)
        page.locator('input[type="password"]:visible').first.fill(fresh["password"])
        page.get_by_role("button", name="Sign in", exact=True).click()
        bell = page.locator('[data-name="notices"]:visible').first
        expect(bell).to_be_visible()
        bell.click()
        expect(page.locator('[data-ui="notice-inbox"]:visible')).to_contain_text("Silent inbox maintenance")
    print("PASS: username/password through the published player sign-in form reached the inbox", flush=True)


def player_ui(browser, origin, admin, session, w, h, video_bytes, out=None):
    from urllib.parse import urlencode
    with browser.new_context(base_url=origin, viewport={"width": w, "height": h}, locale="pt-BR",
                             is_mobile=w < 600, has_touch=w < 900,
                             service_workers="block") as ctx:
        scoped_catalog_and_egress(ctx, origin, video_bytes)
        viewer = ctx.request
        page = ctx.new_page()
        saved_session(page, origin, session)
        plain = create(admin, content(f"Na caixa de avisos · {w}", body="Você pode ler este recado quando quiser."), True)
        banner = create(admin, content(f"Boas-vindas ao Venaryo · {w}", banner=True, severity="critical",
                                      body="Os recados da equipe agora ficam no sino, ao lado do seu perfil."), True)
        base = origin + "/jellyfin/web/#"
        page.goto(base + "/", wait_until="domcontentloaded")
        component = page.locator('[data-ui="notice-banner"]')
        expect(component).to_contain_text(banner["title"], timeout=20000)
        expect(component).not_to_contain_text(plain["title"])
        fits_width(page, "home")
        capture(page, out, f"home-{w}")
        # Follow the actual navigation via keyboard. Use the visible element
        # only, because the responsive shell mounts desktop and mobile rails.
        nav = page.locator('[data-name="notices"]:visible, [data-vertical-menu-item="notices"]:visible').first
        if not nav.count():
            nav = page.get_by_role("button", name=re.compile(r"Avisos|Notices"))
            if nav.count() == 0:
                nav = page.get_by_role("link", name=re.compile(r"Avisos|Notices"))
            nav = nav.first
        nav.focus()
        expect(nav).to_be_focused()
        nav.press("Enter")
        inbox = page.locator('[data-ui="notice-inbox"]:visible')
        expect(inbox).to_contain_text(plain["title"])
        expect(inbox).to_contain_text(banner["title"])
        fits_width(page, "inbox")
        capture(page, out, f"inbox-{w}")
        card = inbox.locator(f'li[data-notice-id="{plain["id"]}"]')
        control = card.locator('[data-action="mark-notice-read"]')
        control.focus()
        control.press("Enter")
        expect(control).to_have_count(0)
        other = next(i for i in feed(viewer, session)["items"] if i["id"] == plain["id"])
        assert other["read"], "Receipt not visible to a different API client"
        for itemid, expected in [("11"*16, "Atenção à segunda versão"), ("44"*16, None),
                                 ("22"*16, "Scoped note 1"), ("33"*16, "Scoped note 2"),
                                 ("55"*16, "Atenção à segunda versão"), ("77"*16, "Scoped note 3")]:
            if not expected:
                # Verify the empty state after the endpoint answers for the new
                # title, not during the preceding skeleton/loading interval.
                with page.expect_response(lambda r: "/Venaryo/Notices/Title?" in r.url
                                          and "tt8900002" in r.url) as miss:
                    page.goto(base + "/item/" + itemid)
                assert miss.value.status == 200 and miss.value.json()["total"] == 0
            else:
                page.goto(base + "/item/" + itemid)
            region = page.locator('[data-ui="item-notices"]:visible')
            if expected is not None:
                expect(region).to_contain_text(expected)
                expect(region.locator('[data-ui="item-notice"]')).to_have_count(1)
            else:
                expect(region).to_have_count(0)
            fits_width(page, "title")
            if itemid == "11"*16:
                capture(page, out, f"series-details-{w}")
        # ProviderIds alone are untrusted enrichment. Even an exact name/ID in them
        # must not inherit a known warning. Wait for that item's heading to mount.
        mistaken_queries = []
        page.on("request", lambda r: mistaken_queries.append(r.url)
                if "/Venaryo/Notices/Title?" in r.url and "tmdb=222" in r.url else None)
        page.goto(base + "/item/" + "88"*16)
        expect(page.get_by_role("heading", name="Only unverified enrichment").first).to_be_visible()
        expect(page.locator('[data-ui="item-notices"]:visible')).to_have_count(0)
        assert not mistaken_queries
        # A currently published banner must not overlay playback; assert actual
        # decoded progress with a short, silent local clip, not a 200 alone.
        page.goto(base + "/play/link?" + urlencode({"url": origin + "/notice-fixture.webm",
                                                    "name": "Isolated notice QA"}))
        page.wait_for_function("""() => [...document.querySelectorAll('video')].some(
            v => v.readyState >= 2 && v.currentTime > 0.25 && v.videoWidth > 0)""", timeout=20000)
        expect(component).not_to_be_visible()
        assert feed(viewer, session)["unreadCount"] > 0
    print(f"PASS: {w}×{h} banner, inbox, exact film/series/anime/episode and playing frames", flush=True)



def count_expiry(browser, origin, admin, session):
    # The expiring notice is deliberately absent from the first page. Counting
    # DOM rows or subtracting only locally loaded notices cannot give a correct total.
    anchor = create(admin, content("Older expiring notice"), True)
    for index in range(22):
        create(admin, content(f"New persistent notice {index + 1}"), True)
    deadline = int(time.time() * 1000) + 10000
    req(admin, "PUT", f"{ADMIN}/{anchor['id']}",
        body=dict(content(anchor["title"], expiresAt=deadline), expectedUpdatedAt=anchor["updatedAt"]))
    with browser.new_context(base_url=origin, viewport={"width":390,"height":844},
                             locale="en-US", service_workers="block") as ctx:
        scoped_catalog_and_egress(ctx, origin, b"")
        before = feed(ctx.request, session)
        assert anchor["id"] not in active_ids(before) and len(before["items"]) == 20
        assert before["countValidUntil"] == deadline and before["unreadCount"] > len(before["items"])
        page = ctx.new_page()
        saved_session(page, origin, session)
        page.goto(origin+"/jellyfin/web/#/notices", wait_until="domcontentloaded")
        count_label = page.locator('[data-ui="notice-unread-count"]:visible')
        expect(count_label).to_contain_text(str(before["unreadCount"]))
        nav = page.locator('[data-name="notices"]:visible').first
        expect(nav).to_have_accessible_name(re.compile(rf"\({before['unreadCount']}\)"))
        ctx.set_offline(True)
        expect(count_label).to_have_count(0, timeout=16000)
        expect(nav).not_to_have_accessible_name(re.compile(r"\(\d+\)"))
        expect(page.locator('[data-action="mark-all-notices-read"]:visible')).to_have_count(0)
        # Verify actual server time as well as the client clock; this cannot pass
        # through an offline message that hides everything immediately.
        page.wait_for_function("(at) => Date.now() >= at", arg=deadline, timeout=16000)
        with page.expect_response(lambda r: urlsplit(r.url).path.endswith("/Venaryo/Notices")
                                  and r.status == 200, timeout=18000):
            ctx.set_offline(False)
        after = feed(ctx.request, session)
        assert after["unreadCount"] == before["unreadCount"] - 1
        expect(count_label).to_contain_text(str(after["unreadCount"]))
    print("PASS: off-page expiration suppresses stale unread totals offline; reconnection refreshes exact count", flush=True)


def saved_session(page, origin, session):
    servers = {"Servers": [{"Id": session["User"]["ServerId"], "ManualAddress": origin + "/jellyfin",
                            "AccessToken": session["AccessToken"], "UserId": session["User"]["Id"],
                            "DateLastAccessed": 0, "LastConnectionMode": 2}]}
    # Native packages ship a default server. Seed only this disposable server before
    # the bundle starts; the browser additionally blocks traffic to every other origin.
    base = json.dumps(origin + "/jellyfin")
    page.add_init_script("const base=" + base + ";localStorage.setItem('aiostreams-web-server', JSON.stringify(base));"
                         "localStorage.setItem('aiostreams-web-servers', JSON.stringify([{base,name:'QA',logo:null,lastUsed:1}]));"
                         "if (!localStorage.getItem('jellyfin_credentials')) localStorage.setItem("
                         "'jellyfin_credentials'," + json.dumps(json.dumps(servers)) + ");")


def cross_release(browser, dist, origin, session, media):
    """Pair an actual built client with a real isolated server of another revision."""
    from urllib.parse import urlencode
    dist = dist.resolve()
    html = (dist / "index.html").read_text()
    assert (dist / "static").is_dir(), "Build packages/web before checking compatibility"
    with browser.new_context(base_url=origin, viewport={"width": 390, "height": 844},
                             is_mobile=True, has_touch=True, locale="pt-BR",
                             service_workers="block") as context:
        scoped_catalog_and_egress(context, origin, media)
        def client_files(route):
            path = urlsplit(route.request.url).path
            if path in ("/jellyfin/web/", "/jellyfin/web/index.html"):
                return route.fulfill(content_type="text/html", body=html)
            if path.startswith(("/jellyfin-web/static/", "/jellyfin/web/static/")):
                asset = (dist / "static" / path.split("/static/", 1)[1]).resolve()
                if asset.is_relative_to(dist) and asset.is_file():
                    return route.fulfill(path=asset)
                return route.fulfill(status=404)
            return route.fallback()
        context.route("**/*", client_files)
        page = context.new_page()
        notices = []
        page.on("request", lambda r: notices.append(r.url) if "/Venaryo/Notices" in r.url else None)
        saved_session(page, origin, session)
        me = "/jellyfin/Users/Me"
        with page.expect_response(lambda r: urlsplit(r.url).path.lower() == me.lower()) as login:
            page.goto(origin + "/jellyfin/web/#/", wait_until="domcontentloaded")
        assert login.value.status == 200
        expect(page.locator("[data-ui=notice-banner]:visible, [data-name=notices]:visible")).to_have_count(0)
        page.goto(origin + "/jellyfin/web/#/play/link?" +
                  urlencode({"url": origin+"/notice-fixture.webm", "name": "Local QA"}))
        page.wait_for_function("() => [...document.querySelectorAll('video')].some("
                               "v=>v.currentTime>0.25 && v.videoWidth>0)", timeout=20000)
        assert not notices, "Unsupported clients/servers must not try the notices API"


def rollout(pw, browser, before, new_fixture, new_session, video_bytes, released_assets):
    before = before.resolve()
    old_sha = subprocess.check_output(["git","rev-parse","HEAD"], cwd=before, text=True).strip()
    new_sha = subprocess.check_output(["git","rev-parse","HEAD"], cwd=ROOT, text=True).strip()
    assert old_sha != new_sha, "Two different, explicit checkout revisions are required"
    # The public old client talks to the new service using its unchanged token/API contract.
    for dist in (released_assets or [before / "packages/web/dist"]):
        cross_release(browser, dist, new_fixture["origin"], new_session, video_bytes)
    # A new client talking to the former service hides the feature, without failing sign-in or play.
    with isolated_app(before) as (_, previous, _):
        reqctx = pw.request.new_context(base_url=previous["origin"])
        previous_session = authenticate(reqctx, previous, "viewer", previous["current"])
        reqctx.dispose()
        cross_release(browser, ROOT / "packages/web/dist", previous["origin"], previous_session, video_bytes)
    print("PASS: real old/new browser bundle pairings both authenticated and played local video", flush=True)


def main():
    import tempfile
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--api-only", action="store_true", help="skip Chromium and FFmpeg")
    parser.add_argument("--evidence-dir", type=Path, help="optional destination for screenshots of synthetic notices")
    parser.add_argument("--previous-root", type=Path, help="optional previously released checkout with web/core built; exercises both rollout directions")
    parser.add_argument("--released-client-dist", action="append", type=Path, help="web directory from a verified released desktop/Android binary (repeatable with --previous-root)")
    args = parser.parse_args()
    with mock_discord() as discord, isolated_app(discord=discord) as (proc, fixture, password), sync_playwright() as pw:
        admin, viewer, _ = check_api(pw, proc, fixture, password)
        landing = discord_viewer(pw, fixture, admin)
        if not args.api_only:
            with tempfile.TemporaryDirectory(prefix="venaryo-notices-") as tmp:
                path = Path(tmp) / "fixture.webm"
                subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-f", "lavfi", "-i",
                                "color=c=blue:s=64x64:r=8", "-t", "4", "-an", "-c:v", "libvpx",
                                "-threads", "1", "-deadline", "realtime", str(path)], check=True, timeout=20)
                browser = pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH"),
                                             args=["--disable-dev-shm-usage",
                                                   "--autoplay-policy=no-user-gesture-required"])
                try:
                    with browser.new_context(base_url=fixture["origin"], service_workers="block") as dc:
                        scoped_catalog_and_egress(dc, fixture["origin"], b"")
                        dp = dc.new_page()
                        with dp.expect_response(lambda r: urlsplit(r.url).path.lower().endswith("/users/me") and r.status == 200):
                            dp.goto(fixture["origin"] + landing, wait_until="domcontentloaded")
                        dp.goto(fixture["origin"] + landing.split("#")[0] + "#/notices")
                        expect(dp.locator('[data-ui="notice-inbox"]:visible')).to_contain_text("Silent inbox maintenance")
                    admin_ui(browser, fixture["origin"], password, admin, args.evidence_dir)
                    username_login_ui(browser, proc, fixture["origin"])
                    for width, height in ((320, 720), (390, 844), (768, 1024), (1366, 768)):
                        player_ui(browser, fixture["origin"], admin, viewer, width, height, path.read_bytes(), args.evidence_dir)
                    count_expiry(browser, fixture["origin"], admin, viewer)
                    if args.previous_root:
                        rollout(pw, browser, args.previous_root, fixture, viewer, path.read_bytes(), args.released_client_dist)
                finally:
                    browser.close()
        admin.dispose()


if __name__ == "__main__":
    main()

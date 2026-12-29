"""Exercise the compiled standalone login screen on loopback, without Discord.

Requires Playwright and a Chromium build. The system browser / OS scheme
handler is simulated at the native shell boundary, not claimed as tested here.
Run from the repository root after building @aiostreams/web in standalone mode:
    python .github/scripts/test-venaryo-discord-app-handoff.py
"""

import argparse
import base64
import hashlib
import json
import mimetypes
import os
import secrets
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlsplit

from playwright.sync_api import expect, sync_playwright

APP = "http://127.0.0.1:48971"
SERVER = "http://127.0.0.1:48972"
BASE = SERVER + "/jellyfin/u/demo"
OTHER = SERVER + "/jellyfin/u/other"
ENTRY = APP + "/index.html"
KEY = "aiostreams-app-auth"


def exercise(browser, dist, platform, *, cold=False, without_crypto=False, cancel=None):
    ctx = browser.new_context(locale="pt-BR", reduced_motion="reduce", service_workers="block")
    ctx.add_init_script("""(() => {
      if (location.origin !== APP) return;
      if (!localStorage.getItem('aiostreams-web-servers')) {
        localStorage.setItem('aiostreams-web-servers', JSON.stringify([
          { base: BASE, name: 'Fixture', logo: null, lastUsed: 1 },
          { base: ALT_SERVER, name: 'Other', logo: null, lastUsed: 0 }
        ]));
        localStorage.setItem('aiostreams-web-server', JSON.stringify(BASE));
      }
      if (!PLATFORM) return;
      if (NO_CRYPTO)
        Object.defineProperty(crypto, 'subtle', {value: undefined, configurable: true});
      const listeners = new Set();
      window.venaryoTestCallback = (url) => {
        for (const fn of listeners) fn({type: 'link', url});
      };
      window.aiostreamsApp = { protocol: 2, version: '0.0.0', platform: PLATFORM, device: 'Fixture',
        send() {}, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); } };
    })();""".replace("APP", json.dumps(APP)).replace("BASE", json.dumps(BASE))
        .replace("ALT_SERVER", json.dumps(OTHER)).replace("PLATFORM", json.dumps(platform)).replace("NO_CRYPTO", json.dumps(without_crypto)))
    code = secrets.token_hex(32)
    starts, exchanges, accepted, outside = [], [], [], []
    me_calls, waiting = [], []
    quick_approved = False
    def user(id_):
        return {"Id": id_, "Name": id_, "ServerId": "fixture-server",
                "Policy": {"EnableMediaPlayback": True}, "Configuration": {}}
    alternate = {"ServerId": "fixture-server", "AccessToken": "alternate-session",
                 "User": user("alternate-user")}
    cors = {"access-control-allow-origin": "*", "access-control-allow-headers": "*",
            "access-control-allow-methods": "GET, POST, OPTIONS", "cache-control": "no-store"}

    def handle(route):
        req = route.request
        url = urlsplit(req.url)
        origin = f"{url.scheme}://{url.netloc}"
        if origin == APP:
            path = (dist / url.path.lstrip("/")).resolve()
            if not path.is_relative_to(dist) or not path.is_file():
                return route.fulfill(status=404, body="")
            return route.fulfill(body=path.read_bytes(), content_type=mimetypes.guess_type(path)[0] or "application/octet-stream")
        if origin != SERVER:
            outside.append(url.hostname)
            return route.abort("blockedbyclient")
        if req.method == "OPTIONS":
            return route.fulfill(status=204, headers=cors)
        if url.path == "/api/v1/auth/discord/start":
            # Native shell intercepts this navigation and opens the system browser.
            # A 204 keeps the rendered app on the same document in this fixture.
            starts.append(parse_qs(url.query))
            return route.fulfill(status=204, headers=cors)
        if url.path == "/api/v1/auth/app/exchange":
            body = req.post_data_json
            expected = starts[0].get("code_challenge", [""])[0] if starts else ""
            challenge = base64.urlsafe_b64encode(hashlib.sha256(body["verifier"].encode()).digest()).decode().rstrip("=")
            ok = body["code"] == code and challenge == expected and not accepted
            exchanges.append(ok)
            if ok:
                accepted.append(True)
            result = {"server": SERVER, "base": BASE, "serverId": "fixture-server", "userId": "fixture-user",
                      "token": "synthetic-only", "name": "Fixture"} if ok else {"error": "invalid_code"}
            if cancel in ("during-server", "during-quick") and ok:
                waiting.append(lambda: route.fulfill(status=200, headers=cors, json=result))
                return
            return route.fulfill(status=200 if ok else 401, headers=cors, json=result)
        if url.path.endswith("/System/Info/Public"):
            data = {"Id": "fixture-server", "ServerName": "Fixture", "StartupWizardCompleted": True,
                    "aiostreams": {"features": {"discordSignIn": 1, "appAuth": 1}}}
        elif url.path.endswith("/Users/Me"):
            auth = req.headers.get("authorization", "") + req.headers.get("x-emby-authorization", "") + req.headers.get("x-emby-token", "")
            id_ = "alternate-user" if "alternate-session" in auth else "fixture-user" if "synthetic-only" in auth else ""
            assert id_, "authenticated UI must query for the actual issued user"
            me_calls.append(id_)
            data = user(id_)
        elif url.path.endswith(("/Users/Public", "/AIOStreams/Users")):
            data = []
        elif url.path.endswith("/QuickConnect/Enabled"):
            data = True
        elif url.path.endswith(("/QuickConnect/Initiate", "/QuickConnect/Connect")):
            data = {"Code": "123456", "Secret": "synthetic-quick-connect", "Authenticated": quick_approved}
        elif url.path.endswith(("/Users/AuthenticateByName", "/Users/AuthenticateWithQuickConnect")):
            data = alternate
        elif url.path.endswith("/Venaryo/Access"):
            data = {"reason": None}
        elif "/DisplayPreferences/" in url.path:
            data = {"CustomPrefs": {"saved": "1"}}
        else:
            data = {"Items": [], "TotalRecordCount": 0}
        return route.fulfill(headers=cors, json=data)

    ctx.route("**/*", handle)
    ctx.route_web_socket("**/*", lambda socket: socket.close())
    errors = []

    def open_app():
        p = ctx.new_page()
        p.set_default_timeout(6000)
        p.on("pageerror", lambda _: errors.append(True))
        p.goto(ENTRY, wait_until="domcontentloaded")
        expect(p.locator('[data-ui="discord-sign-in"]')).to_be_visible()
        return p

    try:
        page = open_app()
        button = page.locator('[data-ui="discord-sign-in"]')
        if not platform:
            query = parse_qs(urlsplit(button.get_attribute("href")).query)
            assert "client" not in query and "code_challenge" not in query
            assert page.evaluate("(k) => localStorage.getItem(k)", KEY) is None
            return
        if without_crypto:
            button.click()
            expect(page.get_by_text("Não foi possível iniciar o login", exact=False)).to_be_visible()
            assert not starts, "a native app without PKCE must not open browser-only authentication"
            return
        with page.expect_request(lambda req: urlsplit(req.url).path == "/api/v1/auth/discord/start"):
            button.click()
        page.wait_for_function("(k) => !!localStorage.getItem(k)", arg=KEY)
        assert starts[0]["client"] == ["android" if platform == "android" else "desktop"]
        assert len(starts[0]["code_challenge"][0]) == 43
        assert "verifier" not in starts[0]
        if cold:
            page.close()
            page = open_app()
            button = page.locator('[data-ui="discord-sign-in"]')
            # Wait for the authenticated component to finish mounting before the OS callback.
            # This is a newly launched app, not just an in-page route navigation.
            page.wait_for_function("""() => {
              const control = document.querySelector('[data-ui="discord-sign-in"]');
              return control && (control.tagName !== 'A' || control.hasAttribute('href'));
            }""", timeout=5000)
        link = "aiostreams://auth?" + urlencode({"server": SERVER, "code": code})
        def callback():
            page.evaluate("(url) => window.venaryoTestCallback(url)", link)

        if cancel and cancel.startswith("during-"):
            with page.expect_request(lambda r: urlsplit(r.url).path == "/api/v1/auth/app/exchange"):
                callback()
            for _ in range(20):
                if waiting:
                    break
                page.wait_for_timeout(50)
            assert len(waiting) == 1, "fixture must hold the actual exchange response"

        if cancel in ("late-server", "during-server"):
            page.get_by_role("button", name="Alterar servidor").click()
            expect(page.get_by_role("heading", name="Escolher um servidor")).to_be_visible()
            page.get_by_role("button", name="jellyfin/u/other", exact=False).click()
            expect(button).to_be_visible()
        elif cancel in ("late-quick", "during-quick"):
            page.get_by_role("button", name="Conexão rápida").click()
            expect(page.locator('[data-ui="quick-connect-code"]')).to_be_visible()
        elif cancel in ("late-password", "late-logout"):
            page.locator('input[autocomplete="username"]').fill("alternate-user")
            page.locator('input[autocomplete="current-password"]').fill("test-password")
            # Access via the form's native submit control.
            page.locator('[data-ui="auth-card"] button[type="submit"]').click()
            expect(button).to_have_count(0)
            if cancel == "late-logout":
                page.evaluate("() => { location.hash = '#/settings?tab=account'; }")
                page.get_by_role("button", name="Sair", exact=True).click()
                page.get_by_role("dialog").get_by_role("button", name="Sair", exact=True).click()
                expect(button).to_be_visible()

        if cancel:
            assert page.evaluate("(k) => localStorage.getItem(k)", KEY) is None
            if waiting:
                with page.expect_response(lambda r: urlsplit(r.url).path == "/api/v1/auth/app/exchange"):
                    waiting.pop()()
                # A task turn after the real fetch, before asserting the UI.
                page.wait_for_timeout(150)
            else:
                callback()
                expect(page.get_by_text("O link de login expirou.", exact=False)).to_be_visible()
            if cancel.endswith("server"):
                expect(button).to_be_visible()
                assert page.evaluate("() => JSON.parse(localStorage.getItem('aiostreams-web-server'))") == OTHER
            if cancel.endswith("quick"):
                expect(page.locator('[data-ui="quick-connect-code"]')).to_be_visible()
                quick_approved = True
                expect(page.locator('[data-ui="quick-connect-code"]')).to_have_count(0, timeout=8000)
            assert exchanges == ([True] if cancel.startswith("during-") else [])
            assert page.evaluate("""() => !JSON.parse(localStorage.getItem('jellyfin_credentials') || '{"Servers":[]}').Servers
              .some(s => s.AccessToken === 'synthetic-only')""")
            if cancel == "late-logout":
                assert page.evaluate("""() => !JSON.parse(localStorage.getItem('jellyfin_credentials')).Servers.length""")
            if cancel.endswith(("quick", "password")):
                assert page.evaluate("""() => JSON.parse(localStorage.getItem('jellyfin_credentials')).Servers
                  .some(s => s.UserId === 'alternate-user' && s.AccessToken === 'alternate-session')""")
            return

        callback()
        page.wait_for_function("() => document.querySelector('[data-sonner-toast]') || JSON.parse(localStorage.getItem('jellyfin_credentials') || '{}').Servers?.length", timeout=6000)
        assert exchanges == [True], "return must redeem the original verifier, even after the app restarts"
        assert page.evaluate("(k) => localStorage.getItem(k)", KEY) is None
        assert page.evaluate("""(base) => JSON.parse(localStorage.getItem('jellyfin_credentials')).Servers
          .some(s => s.ManualAddress === base && s.UserId === 'fixture-user' && s.AccessToken === 'synthetic-only')""", BASE)
        expect(button).to_have_count(0)
        expect(page.get_by_text("Ainda não há catálogos", exact=True)).to_be_visible()
        for _ in range(30):
            if me_calls:
                break
            page.wait_for_timeout(100)
        assert me_calls and set(me_calls) == {"fixture-user"}
    finally:
        ctx.close()
        assert not errors, "unexpected application error"
        assert not outside, "all network traffic must stay on loopback"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dist", default="packages/web/dist-standalone", type=Path)
    args = parser.parse_args()
    dist = args.dist.resolve()
    assert (dist / "index.html").is_file(), "build @aiostreams/web in standalone mode first"
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.environ.get("CHROME"))
        scenarios = [("linux", True, False), ("linux", False, False), ("linux", False, True),
                     ("windows", False, False), ("macos", False, False), ("android", False, False),
                     (None, False, False)]
        try:
            for platform, cold, no_crypto in scenarios:
                exercise(browser, dist, platform, cold=cold, without_crypto=no_crypto)
                print(f"PASS simulated bridge={platform or 'web'}, restart={cold}, unavailable-PKCE={no_crypto}", flush=True)
            for case in ("late-password", "late-quick", "during-quick", "late-server", "during-server", "late-logout"):
                exercise(browser, dist, "linux", cancel=case)
                print(f"PASS canceled Discord attempt: {case}", flush=True)
        finally:
            browser.close()


if __name__ == "__main__":
    main()

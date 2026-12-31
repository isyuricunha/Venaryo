"""Quick Connect through the built UI, using two isolated linked-account fixtures."""
import json
import os
from pathlib import Path
import re
import subprocess

from playwright.sync_api import sync_playwright


BRIDGE = r"""
const { fork } = require('node:child_process');
const child = fork('test/fixtures/self-pin.mjs', ['--mail-picker'], {
  execArgv: ['--import', 'tsx'], silent: true,
  env: {...process.env, AIOSTREAMS_AUTH:'admin:quick-connect-fixture-password',
    AIOSTREAMS_AUTH_ADMINS:'admin', DISABLE_RATE_LIMITS:'true'},
});
child.stdout.resume(); child.stderr.resume();
child.once('message', async fixture => {
  child.once('message', linked => console.log(JSON.stringify({fixture,linked})));
  child.send({type:'create-linked-viewer', name:'quick-viewer',
    discord:{id:'987654321098765432',username:'quick-viewer'}});
});
process.stdin.once('data', () => child.send('stop'));
child.on('exit', code => process.exit(code || 0));
"""


def run(browser, fixture, linked, viewport, cancel=False, redirect=False):
    origin = fixture['origin']
    root = origin + '/jellyfin'
    entry = root + '/u/stream'
    account = root + '/u/quick-viewer'
    sender = browser.new_context(locale='pt-BR', viewport={'width': 390, 'height': 844})
    receiver = browser.new_context(locale='pt-BR', viewport=viewport)
    try:
        for ctx in (sender, receiver):
            ctx.route('**/*', lambda route: route.continue_() if route.request.url.startswith(origin + '/') else route.abort())
        member = sender.request.post(account + '/Users/AuthenticateByName', data={
            'Username': 'quick-viewer', 'Pw': linked['password'],
        })
        assert member.status == 200
        auth = member.json()
        member_headers = {'X-Emby-Token': auth['AccessToken']}
        assert sender.request.get(entry + '/Users/Me', headers=member_headers).status == 401
        p = receiver.new_page()
        held = []
        token_requests = []
        redirect_sent = []
        redirected_requests = []
        redirect_failed = []
        if redirect:
            sentinel = 'https://quick-connect-redirect.invalid/never'
            def redirect_redeem(route):
                redirect_sent.append(True)
                route.fulfill(status=307, headers={'Location':sentinel})
            def deny_redirect(route):
                redirected_requests.append(True)
                route.abort()
            receiver.route(root + '/Users/AuthenticateWithQuickConnect', redirect_redeem)
            receiver.route(sentinel, deny_redirect)
            p.on('requestfailed', lambda req: redirect_failed.append(True) if req.url == root + '/Users/AuthenticateWithQuickConnect' else None)

        if cancel:
            # Keep the genuine redeem response from our isolated server behind
            # a deterministic barrier. Unlike delaying the request itself,
            # this reproduces cancellation after the server has minted a token.
            def delay_redeem(route):
                response = route.fetch(max_redirects=0, timeout=15000)
                assert response.status == 200
                held.append((route, response, response.json()['AccessToken']))

            receiver.route(root + '/Users/AuthenticateWithQuickConnect', delay_redeem)

            def track_token(request):
                if held:
                    token = held[0][2]
                    headers = request.headers
                    if (headers.get('x-emby-token') == token or
                            ('Token="' + token + '"') in headers.get('authorization','')):
                        token_requests.append(request.url.split('?')[0])

            p.on('request', track_token)
            p.add_init_script("""window.__quickStoredToken = false;
                const originalSet = Storage.prototype.setItem;
                Storage.prototype.setItem = function(key, value) {
                    if (this === localStorage && key === 'jellyfin_credentials') {
                        const entries = JSON.parse(value).Servers || [];
                        if (entries.some(entry => entry.AccessToken)) window.__quickStoredToken = true;
                    }
                    return originalSet.call(this, key, value);
                };""")
        # No credentials or real user data are preloaded on the receiving device.
        calls = []
        p.on('request', lambda req: calls.append(req.url.split('?')[0]) if any(part in req.url for part in ('/QuickConnect/Initiate', '/QuickConnect/Connect', '/Users/AuthenticateWithQuickConnect')) else None)
        p.goto(entry + '/web/index.html', wait_until='domcontentloaded')
        p.get_by_text(re.compile(r'^(Conexão rápida|Quick Connect)$', re.I)).first.click(timeout=20000)
        code = p.locator('[data-ui="quick-connect-code"]')
        code.wait_for(timeout=20000)
        short = code.inner_text().strip()
        assert re.fullmatch(r'\d{6}', short)
        # The approving device is a real signed-in UI, not a privileged route.
        approver = sender.new_page()
        credentials = {'Servers': [{
            'Id': auth.get('ServerId', ''), 'ManualAddress': account,
            'AccessToken': auth['AccessToken'], 'UserId': auth['User']['Id'],
            'DateLastAccessed': 0, 'LastConnectionMode': 2,
        }]}
        approver.add_init_script(
            "if (!sessionStorage.getItem('quick-ready')) {"
            "sessionStorage.setItem('quick-ready','yes');"
            "localStorage.setItem('jellyfin_credentials', " + json.dumps(json.dumps(credentials)) + "); }"
        )
        approver.goto(account + '/web/#/settings?tab=account', wait_until='domcontentloaded')
        approver.get_by_role('button', name=re.compile(r'^(Inserir.*código|Digite.*código|Digitar.*código|Enter a code)$', re.I)).click(timeout=20000)
        dialog = approver.get_by_role('dialog')
        dialog.locator('input[inputmode="numeric"]').fill(short)
        with approver.expect_response(lambda response: response.url.startswith(account + '/QuickConnect/Authorize?')) as authorized:
            dialog.get_by_role('button', name=re.compile(r'^(Autorizar|Approve)$', re.I)).click()
        assert authorized.value.status == 200 and authorized.value.json() is True
        dialog.wait_for(state='hidden')
        if redirect:
            for _ in range(100):
                if redirect_sent and redirect_failed:
                    break
                p.wait_for_timeout(100)
            assert redirect_sent == [True] and redirect_failed
            assert not redirected_requests, 'browser forwarded a one-time secret across origins'
            assert p.evaluate("""() => !(JSON.parse(localStorage.getItem('jellyfin_credentials') || '{}').Servers || []).some(s => s.AccessToken)""")
            assert calls.count(root + '/Users/AuthenticateWithQuickConnect') == 1
            print('PASS browser linked 307: redeem rejects redirect before cross-origin request')
            return
        if cancel:
            # Pump Playwright events until the real server's response is held.
            # This deadline is not a simulated network delay, only a bound.
            for _ in range(100):
                if held:
                    break
                p.wait_for_timeout(100)
            assert len(held) == 1, 'the cancellation must happen after a genuine token is minted'
            route, response, token = held[0]
            assert token
            assert receiver.request.get(root + '/Users/Me', headers={'X-Emby-Token': token}).status == 200
            p.get_by_role('button', name=re.compile(r'^(Voltar|Back)$', re.I)).click()
            code.wait_for(state='hidden', timeout=20000)
            # A different successful login may overtake this cancelled one.
            # Create a new distinct session for the same user and DeviceId
            # while the old token's response is still withheld from the UI.
            device_authorization = route.request.header_value('authorization')
            assert device_authorization and 'DeviceId="' in device_authorization
            assert 'Token="' not in device_authorization
            replacement = receiver.request.post(account + '/Users/AuthenticateByName', headers={
                'Authorization':device_authorization,
            }, data={'Username':'quick-viewer','Pw':linked['password']})
            assert replacement.status == 200
            fresh_token = replacement.json()['AccessToken']
            assert fresh_token and fresh_token != token
            fresh_headers = {'X-Emby-Token':fresh_token}
            assert receiver.request.get(root + '/Users/Me', headers=fresh_headers).json()['Id'] == auth['User']['Id']
            with p.expect_response(lambda event: event.url == root + '/QuickConnect/Abandon' and event.request.method == 'POST', timeout=12000) as abandoned:
                route.fulfill(response=response)
            assert abandoned.value.status == 204
            # No adoption, persistence or authenticated request except token-only abandonment.
            p.wait_for_timeout(300)
            assert token_requests == [root + '/QuickConnect/Abandon']
            assert p.evaluate("window.__quickStoredToken") is False
            assert p.evaluate("""() => !(JSON.parse(localStorage.getItem('jellyfin_credentials') || '{}').Servers || []).some(s => s.AccessToken)""")
            assert receiver.request.get(root + '/Users/Me', headers={'X-Emby-Token': token}).status == 401
            assert receiver.request.get(root + '/Users/Me', headers=fresh_headers).json()['Id'] == auth['User']['Id']
            assert sender.request.get(account + '/Users/Me', headers=member_headers).json()['Id'] == auth['User']['Id']
            assert calls.count(root + '/Users/AuthenticateWithQuickConnect') == 1
            # Return to the source picker without an automatic sign-in.
            p.get_by_text(re.compile(r'^(Conexão rápida|Quick Connect)$', re.I)).first.wait_for(timeout=20000)
            print(f'PASS browser {viewport["width"]}x{viewport["height"]}: Back after redeem minted token, no adoption/storage, exact token abandonment, same-device replacement and approver retained')
            return
        p.wait_for_function("""base => JSON.parse(localStorage.getItem('jellyfin_credentials') || '{}').Servers?.some(s => s.ManualAddress === base && s.AccessToken && s.UserId)""", arg=root, timeout=20000)
        saved = p.evaluate("JSON.parse(localStorage.getItem('jellyfin_credentials')).Servers")
        session = next(s for s in saved if s['ManualAddress'] == root)
        assert session['UserId'] == auth['User']['Id'] and session['EntryBase'] == entry
        assert not any(s['ManualAddress'] == entry and s.get('AccessToken') for s in saved)
        assert all(url.startswith(root + '/QuickConnect/') or url == root + '/Users/AuthenticateWithQuickConnect' for url in calls), 'pairing used a scoped or foreign URL'
        assert {root + '/QuickConnect/Initiate', root + '/QuickConnect/Connect', root + '/Users/AuthenticateWithQuickConnect'}.issubset(set(calls))
        assert calls.count(root + '/Users/AuthenticateWithQuickConnect') == 1, 'one-time code was redeemed more than once'
        new_headers = {'X-Emby-Token': session['AccessToken']}
        assert receiver.request.get(root + '/Users/Me', headers=new_headers).json()['Id'] == auth['User']['Id']
        assert receiver.request.get(entry + '/Users/Me', headers=new_headers).status == 401
        # Reload at the source picker resumes the exact shared session.
        with p.expect_response(lambda response: response.url == root + '/Users/Me' and response.status == 200, timeout=20000):
            p.reload(wait_until='domcontentloaded')
        p.wait_for_function("""base => JSON.parse(localStorage.getItem('jellyfin_credentials') || '{}').Servers?.some(s => s.ManualAddress === base && s.AccessToken)""", arg=root)
        print(f'PASS browser {viewport["width"]}x{viewport["height"]}: linked approval, same-origin root, scope isolation and resume')
    finally:
        receiver.close()
        sender.close()


def main():
    process = subprocess.Popen(['node', '-e', BRIDGE], cwd=Path(__file__).resolve().parents[1], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    try:
        payload = json.loads(process.stdout.readline())
        fixture, linked = payload['fixture'], payload['linked']
        assert linked['type'] == 'linked-created'
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH'), headless=True, args=['--no-sandbox', '--disable-dev-shm-usage'])
            try:
                ctx = browser.new_context()
                login = ctx.request.post(fixture['origin'] + '/api/v1/auth/login', data={'username':'admin','password':'quick-connect-fixture-password'})
                assert login.status == 200
                inheritance = ctx.request.put(fixture['origin'] + '/api/v1/dashboard/mail/inheritance', data={'uuid':fixture['uuid'],'password':fixture['password']})
                assert inheritance.status == 200
                ctx.close()
                if os.environ.get('VENARYO_QC_REDIRECT_ONLY') == '1':
                    run(browser, fixture, linked, {'width': 1280, 'height': 720}, redirect=True)
                elif os.environ.get('VENARYO_QC_CANCEL_ONLY') == '1':
                    run(browser, fixture, linked, {'width': 1280, 'height': 720}, cancel=True)
                else:
                    run(browser, fixture, linked, {'width': 1280, 'height': 720})
                    run(browser, fixture, linked, {'width': 390, 'height': 844})
                    run(browser, fixture, linked, {'width': 1280, 'height': 720}, cancel=True)
                    run(browser, fixture, linked, {'width': 1280, 'height': 720}, redirect=True)
            finally:
                browser.close()
    finally:
        if process.poll() is None:
            process.stdin.write('stop\n')
            process.stdin.flush()
        process.wait(timeout=15)


if __name__ == '__main__':
    main()

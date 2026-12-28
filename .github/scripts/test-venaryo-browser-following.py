"""Exercise Following against the built SPA in Chromium using only loopback
metadata and interest fixtures. No provider URLs, media or Discord calls."""

import asyncio
import json
import os
import re
from pathlib import Path

from aiohttp import web
from playwright.async_api import async_playwright, expect

DIST = Path("packages/web/dist").resolve()
USER_A, USER_B = "aa" * 16, "bb" * 16
SHOW, ANIME, MISSING, ORPHAN = ("01" * 16, "02" * 16, "03" * 16, "04" * 16)


def reply(items):
    return {"Items": items, "TotalRecordCount": len(items), "StartIndex": 0}


def series(id_, name):
    return {
        "Id": id_,
        "Type": "Series",
        "Name": name,
        "ProductionYear": 2026,
        "MediaType": "Video",
        "UserData": {},
    }


async def verify(browser, locale, viewport):
    user = USER_A if locale == "en-GB" else USER_B
    follows = {USER_A: {SHOW, ANIME, MISSING, ORPHAN}, USER_B: set()}
    metadata = {
        SHOW: series(SHOW, "Harbor Pilot"),
        ANIME: series(ANIME, "Cloud Cartographer"),
        MISSING: series(MISSING, "Restored Title"),
    }
    unavailable = {MISSING}
    changes = []
    rejected = []
    errors = []

    async def http(req):
        path = req.path.removeprefix("/jellyfin")
        if req.path.startswith("/jellyfin-web/"):
            asset = (DIST / req.path.removeprefix("/jellyfin-web/")).resolve()
            if not asset.is_relative_to(DIST) or not asset.is_file():
                raise web.HTTPNotFound()
            return web.FileResponse(asset)
        if path == "/web/":
            return web.FileResponse(DIST / "index.html")
        if path == "/System/Info/Public":
            return web.json_response({
                "Id": "server",
                "ServerName": "Fixture",
                "Version": "10.10.0",
                "aiostreams": {"features": {"discovery": 1, "notices": 1}},
            })
        if path == "/Users/Me":
            return web.json_response({"Id": user, "Name": "Fixture", "Configuration": {}, "Policy": {}})
        if path == "/System/Info":
            return web.json_response({})
        if path.startswith("/DisplayPreferences/"):
            return web.json_response({"CustomPrefs": {"saved": "1"}})
        if path == "/Venaryo/Notices/Discovery":
            if req.method == "POST":
                body = await req.json()
                assert body["action"] == "follow" and body["value"] is False
                if not rejected:
                    rejected.append((user, body["item"]))
                    return web.Response(status=503)
                follows[user].discard(body["item"])
                changes.append((user, body["item"]))
                return web.json_response({"ok": True})
            return web.json_response({
                "language": "", "resolution": "", "discord": False,
                "items": [{"item": id_, "reaction": None, "followed": 1790000000000}
                          for id_ in sorted(follows[user])],
            })
        if path == "/Venaryo/Notices":
            return web.json_response({"items": [], "unread": 0, "episodes": []})
        if path == "/Items" and req.query.get("Ids"):
            assert req.query["userId"] == user
            ids = req.query["Ids"].split(",")
            # Following must only request the logged-in profile's IDs,
            # never the other viewer's subscriptions.
            assert set(ids) <= follows[user]
            assert len(ids) <= 24
            return web.json_response(reply([
                metadata[id_] for id_ in ids if id_ in metadata and id_ not in unavailable
            ]))
        return web.json_response(reply([]))

    app = web.Application()
    app.router.add_route("*", "/{path:.*}", http)
    runner = web.AppRunner(app, access_log=None, shutdown_timeout=0.1)
    await runner.setup()
    await web.TCPSite(runner, "127.0.0.1", 0).start()
    origin = "http://127.0.0.1:" + str(runner.addresses[0][1])
    context = await browser.new_context(viewport=viewport, locale=locale)
    try:
        await context.route("**/*", lambda route: route.continue_()
                            if route.request.url.startswith(origin + "/")
                            else route.abort())
        await context.add_init_script(f"""
            localStorage.setItem('jellyfin_credentials', JSON.stringify({{Servers:[{{
              Id:'server', ManualAddress:location.origin+'/jellyfin', AccessToken:'fixture',
              UserId:{json.dumps(user)}, DateLastAccessed:Date.now(), LastConnectionMode:2
            }}]}}));
        """)
        page = await context.new_page()
        page.set_default_timeout(10000)
        page.on("pageerror", lambda e: errors.append(str(e)))
        await page.goto(origin + "/jellyfin/web/#/discover?section=following")
        heading = page.locator('[data-ui="page-title"]')
        await expect(heading).to_have_text("Following" if user == USER_A else "Seguindo")
        if user == USER_B:
            await expect(page.locator('[data-ui="following-empty"]')).to_be_visible()
            await expect(page.get_by_text("Siga uma série ou anime", exact=False)).to_be_visible()
            await expect(page.locator('[data-ui="followed-card"]')).to_have_count(0)
            assert not changes
        else:
            cards = page.locator('[data-ui="followed-card"]')
            await expect(cards).to_have_count(4)
            await expect(page.locator('[data-ui="poster-card-title"]').filter(has_text=re.compile("^Harbor Pilot$"))).to_be_visible()
            await expect(page.locator('[data-ui="poster-card-title"]').filter(has_text=re.compile("^Cloud Cartographer$"))).to_be_visible()
            await expect(page.locator('[data-ui="poster-card-title"]').filter(has_text=re.compile("^Title unavailable$"))).to_have_count(2)
            await expect(page.get_by_text("Some followed titles could not be loaded.")).to_be_visible()
            unavailable.clear()
            await page.get_by_role("button", name="Try again", exact=True).click()
            await expect(page.locator('[data-ui="poster-card-title"]').filter(has_text=re.compile("^Restored Title$"))).to_be_visible()
            # Use the keyboard rather than relying on hover or a pointer.
            target = cards.filter(has_text="Harbor Pilot").get_by_role("button", name="Unfollow series: Harbor Pilot")
            await target.focus()
            await page.keyboard.press("Enter")
            await expect(page.get_by_text("Could not save preferences. Try again.")).to_be_visible()
            await expect(cards).to_have_count(4)
            assert rejected == [(USER_A, SHOW)]
            assert changes == []
            await target.focus()
            await page.keyboard.press("Enter")
            await expect(cards).to_have_count(3)
            await expect(page.locator('[data-ui="poster-card-title"]').filter(has_text=re.compile("^Harbor Pilot$"))).to_have_count(0)
            assert changes == [(USER_A, SHOW)]
            # Permanently unavailable metadata is not a reason to strand
            # an obsolete follow: remove the exact orphan from its card.
            await page.locator(f'[data-followed-id="{ORPHAN}"]').get_by_role(
                "button", name="Unfollow series: Title unavailable"
            ).click()
            await expect(cards).to_have_count(2)
            await expect(page.locator(f'[data-followed-id="{ORPHAN}"]')).to_have_count(0)
            assert changes == [(USER_A, SHOW), (USER_A, ORPHAN)]
            await page.reload()
            await expect(cards).to_have_count(2)
            await expect(page.locator('[data-ui="poster-card-title"]').filter(has_text=re.compile("^Cloud Cartographer$"))).to_be_visible()
            await page.get_by_role("button", name="Episode alerts", exact=True).click()
            await expect(page).to_have_url(re.compile(r"/#/notices$"))
        assert await page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        assert not errors, errors
        print("PASS", locale, viewport, "following, isolate, keyboard, retry, responsive")
    finally:
        await context.close()
        await runner.cleanup()


async def main():
    async with async_playwright() as manager:
        browser = await manager.chromium.launch(executable_path=os.environ.get("CHROME"))
        try:
            await verify(browser, "en-GB", {"width": 1366, "height": 800})
            await verify(browser, "pt-BR", {"width": 390, "height": 844})
        finally:
            await browser.close()


if __name__ == "__main__":
    asyncio.run(main())

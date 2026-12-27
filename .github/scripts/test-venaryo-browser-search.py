"""Run against the built SPA with Chromium, aiohttp and Playwright.

Use only a loopback Jellyfin fixture. Exercise IndexedDB, input debounce,
progressive search, out-of-order responses and alternate title navigation.
"""

import asyncio
import json
import os
from pathlib import Path

from aiohttp import web
from playwright.async_api import async_playwright, expect

DIST = Path("packages/web/dist").resolve()
USER = "aa" * 16


def movie(idx, name, year=2012):
    return {
        "Id": f"{idx:032x}",
        "Type": "Movie",
        "Name": name,
        "ProductionYear": year,
        "MediaType": "Video",
        "UserData": {},
    }


def reply(items):
    return {"Items": items, "TotalRecordCount": len(items), "StartIndex": 0}


async def verify(browser, combined):
    slow_started, slow_release = asyncio.Event(), asyncio.Event()
    refresh_started, refresh_release = asyncio.Event(), asyncio.Event()
    requests = []
    favourites = set()
    generation = 0
    mode = "Movie,Series" if combined else "Movie"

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
            return web.json_response(
                {
                    "Id": "server",
                    "ServerName": "Test",
                    "Version": "10.10.0",
                    "aiostreams": {"features": {"searchProgress": 1}},
                }
            )
        if path == "/Users/Me":
            return web.json_response(
                {"Id": USER, "Name": "Test", "Configuration": {}, "Policy": {}}
            )
        if path == "/System/Info":
            return web.json_response({})
        if path.startswith("/DisplayPreferences/"):
            return web.json_response(
                {"CustomPrefs": {"saved": "1", "combineSearch": str(int(combined))}}
            )
        if path.startswith("/UserFavoriteItems/"):
            item_id = path.split("/")[-1]
            assert req.query["userId"] == USER
            if req.method == "POST":
                favourites.add(item_id)
            elif req.method == "DELETE":
                favourites.remove(item_id)
            return web.json_response({"IsFavorite": item_id in favourites})
        term = req.query.get("SearchTerm")
        if path == "/Search/Hints" and term:
            return web.json_response(
                {"SearchHints": [{"Id": "hint", "Name": term + " hint"}]}
            )
        if path == "/Items" and term == "Ranger":
            kinds = req.query["IncludeItemTypes"].split(",")
            entries = []
            for n in range(9):
                item = movie(30 + n, f"Ranger {n}", 2000 + n)
                if n >= 2:
                    item["Type"] = "Series"
                if item["Type"] in kinds:
                    item["Overview"] = f"Overview {n}"
                    item["UserData"]["IsFavorite"] = item["Id"] in favourites
                    entries.append(item)
            return web.json_response(reply(entries))
        if path == "/Items" and term == "Localized":
            if req.query.get("IncludeItemTypes") != ("Movie,Series" if combined else "Series"):
                return web.json_response(reply([]))
            aliases = [
                {**movie(10, "暂停！智序重组", 2024), "Type": "Series", "ProviderIds": {"Tmdb": "276365"}},
                {**movie(11, "Pause: A War Between Humans and AI", 2024), "Type": "Series", "ProviderIds": {"Tvdb": "454920", "Tmdb": "276365"}},
            ]
            return web.json_response(reply(aliases))
        if path != "/Items" or not term or req.query.get("IncludeItemTypes") != mode:
            return web.json_response(reply([]))
        requests.append(term)
        if term == "Slow":
            slow_started.set()
            await slow_release.wait()
            return web.json_response(reply([movie(6, "Late answer")]))
        if term == "Reload":
            if generation == 0:
                return web.json_response(reply([movie(7, "Saved snapshot")]))
            if generation == 2:
                return web.Response(status=503)
            if generation == 3:
                return web.Response(status=502)
            refresh_started.set()
            await refresh_release.wait()
            return web.json_response(reply([movie(8, "Current snapshot")]))
        if term == "Now":
            assert req.query.get("VenaryoSearchProgress") == "true"
            stream = web.StreamResponse(
                headers={"Content-Type": "application/x-ndjson"}
            )
            await stream.prepare(req)
            for kind, rows in [
                ("progress", [movie(5, "Warm candidate")]),
                ("progress", [movie(2, "The Avengers")]),
                (
                    "result",
                    [
                        movie(1, "Os Vingadores: The Avengers [L]"),
                        movie(2, "The Avengers"),
                        movie(3, "The Avengers", 1998),
                    ],
                ),
            ]:
                data = json.dumps({"type": kind, "data": reply(rows)}) + "\n"
                await stream.write(data.encode())
                await asyncio.sleep(0.08)
            await stream.write_eof()
            return stream
        return web.json_response(reply([movie(4, "First result")]))

    app = web.Application()
    app.router.add_route("*", "/{path:.*}", http)
    runner = web.AppRunner(app, access_log=None, shutdown_timeout=0.1)
    await runner.setup()
    await web.TCPSite(runner, "127.0.0.1", 0).start()
    origin = "http://127.0.0.1:" + str(runner.addresses[0][1])
    context = await browser.new_context(
        viewport={"width": 420 if combined else 1366, "height": 800}
    )
    try:
        await context.add_init_script(
            """
            localStorage.setItem('jellyfin_credentials', JSON.stringify({Servers:[{
              Id:'server', ManualAddress:location.origin+'/jellyfin', AccessToken:'fixture',
              UserId:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', DateLastAccessed:Date.now(), LastConnectionMode:2
            }]}));
            localStorage.setItem('aiostreams-web-prefs:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
              JSON.stringify({combineSearch:'COMBINE'}));
        """.replace("COMBINE", str(int(combined)))
        )
        page = await context.new_page()
        page.set_default_timeout(6500)
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        field = page.locator('[data-ui="search-input"]')
        cards = page.locator('[data-ui="poster-card"]')
        hints = page.locator('[data-ui="search-suggestion"]')
        url = origin + "/jellyfin/web/#/search?q="
        await page.goto(url + "Ranger")
        await expect(page.locator('[data-kind="all"] [data-ui="search-count"]')).to_have_text("9")
        assert await page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        await page.locator('[data-kind="Movie"]').click()
        await expect(cards).to_have_count(2)
        await page.locator('[data-kind="Series"]').click()
        await page.locator('[data-ui="search-sort"]').click()
        await page.locator('[data-order="newest"]').click()
        await expect(cards.first).to_contain_text("Ranger 8")
        if combined:
            await expect(cards).to_have_count(4)
            await page.locator('[data-ui="search-pages"] button').last.click()
            await expect(cards.first).to_contain_text("Ranger 4")
        else:
            await expect(cards).to_have_count(7)
        await cards.filter(has_text="Ranger 4").click()
        preview = page.locator('[data-ui="search-preview"]')
        await expect(preview).to_contain_text("Ranger 4")
        await expect(preview).to_contain_text("Overview 4")
        rows = page.locator('[data-ui="search-list-item"]')
        await rows.filter(has_text="Ranger 3").click()
        await expect(preview).to_contain_text("Ranger 3")
        favourite = preview.locator('[data-ui="search-favourite"]')
        await favourite.click()
        await expect(favourite).to_have_attribute("aria-pressed", "true")
        assert favourites == {f"{33:032x}"}
        await favourite.click()
        await expect(favourite).to_have_attribute("aria-pressed", "false")
        assert not favourites
        await page.keyboard.press("Escape")
        await expect(preview).to_have_count(0)
        await expect(cards.nth(-2)).to_be_focused()
        await page.locator('[data-ui="search-view"][data-view="list"]').click()
        await expect(preview).to_contain_text("Ranger 3")
        await preview.locator('[data-ui="search-details"]').click()
        await page.wait_for_url("**/#/item/" + f"{33:032x}*")
        await page.go_back()
        await expect(preview).to_contain_text("Ranger 3")
        await page.locator('[data-ui="search-preview-close"]').click()
        await page.locator('[data-ui="search-clear"]').click()
        await expect(field).to_be_focused()
        await page.locator('[data-ui="search-history-item"] button').first.click()
        await expect(field).to_have_value("Ranger")
        await page.wait_for_url("**/#/search?q=Ranger")
        await field.fill("Localized")
        await expect(cards).to_have_count(1)
        await expect(page.locator('[data-kind="all"] [data-ui="search-count"]')).to_have_text("1")
        await expect(cards.first).to_contain_text("Pause: A War")
        await page.locator('[data-ui="title-alternatives"]').click()
        await expect(page.locator('[data-name="open-variant"]')).to_have_count(2)
        await page.locator('[data-name="open-variant"]').last.click()
        await page.wait_for_url("**/#/item/" + f"{10:032x}*")
        await page.goto(url + "First")
        await expect(cards).to_have_count(1)
        await field.fill("Slow")
        await expect(cards).to_have_count(0, timeout=180)
        await asyncio.wait_for(slow_started.wait(), 5)
        await expect(hints).to_contain_text("Slow hint")
        await field.fill("Now")
        await expect(hints).to_have_count(0, timeout=180)
        await expect(cards).to_have_count(2)
        slow_release.set()
        await expect(hints).to_contain_text("Now hint")
        await expect(cards).to_have_count(2)
        assert "Late answer" not in await page.locator("body").inner_text()
        assert "Warm candidate" not in await page.locator("body").inner_text()
        await page.locator('[data-ui="title-alternatives"]').click()
        variants = page.locator('[data-name="open-variant"]')
        await expect(variants).to_have_count(2)
        await variants.last.click()
        await page.wait_for_url("**/#/item/" + f"{1:032x}*")
        await page.goto(url + "Reload")
        await expect(cards.first).to_contain_text("Saved snapshot")

        async def saved(name):
            # Wait for a committed write of this exact search response.
            async with asyncio.timeout(6):
                while not await page.evaluate(
                    """async ([name, mode]) => {
                  const db = await new Promise((ok, fail) => {
                    const r = indexedDB.open('aiostreams-web-cache');
                    r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error);
                  });
                  const rows = await new Promise(ok => {
                    db.transaction('bodies').objectStore('bodies').getAll().onsuccess = e => ok(e.target.result);
                  });
                  db.close();
                  return rows.some(row => row.id.endsWith(JSON.stringify([mode, 'Reload']).slice(1))
                    && row.json?.includes(name));
                }""",
                    [name, mode],
                ):
                    await asyncio.sleep(0.075)

        await saved("Saved snapshot")
        generation = 1
        await page.reload()
        await asyncio.wait_for(refresh_started.wait(), 5)
        await expect(field).to_have_value("Reload")
        await page.wait_for_timeout(350)
        await expect(cards).to_have_count(0)
        refresh_release.set()
        await expect(cards.first).to_contain_text("Current snapshot")
        await saved("Current snapshot")
        # Expire the in-memory result without waiting through its freshness interval.
        await field.fill("Other")
        await expect(cards.first).to_contain_text("First result")
        await page.evaluate("""() => {
          const now = Date.now;
          Date.now = () => now() + 60000;
        }""")
        generation = 2
        await field.fill("Reload")
        await expect(page.locator('[role="alert"]')).to_contain_text(
            "Could not load this catalog"
        )
        await expect(cards).to_have_count(0)
        # A real application error must not resurrect the old disk result either.
        await page.reload()
        await expect(page.locator('[role="alert"]')).to_contain_text(
            "Could not load this catalog"
        )
        await expect(cards).to_have_count(0)
        # A gateway outage may use only the newest matching, complete result.
        generation = 3
        await page.reload()
        await expect(cards.first).to_contain_text("Current snapshot")
        assert requests.count("Reload") == 5, requests
        assert not errors, errors
        print(
            "PASS",
            mode,
            "debounce, hints, cancellation, grouping, navigation, live and offline cache",
        )
    except Exception:
        print(
            "DIAGNOSTIC",
            mode,
            requests,
            errors,
            page.url,
            (await page.locator("body").inner_text())[:400],
        )
        raise
    finally:
        slow_release.set()
        refresh_release.set()
        await context.close()
        await runner.cleanup()


async def main():
    async with async_playwright() as manager:
        browser = await manager.chromium.launch(
            executable_path=os.environ.get("CHROME")
        )
        try:
            await asyncio.gather(verify(browser, False), verify(browser, True))
        finally:
            await browser.close()


if __name__ == "__main__":
    asyncio.run(main())

"""Check the actual administrator history UI against an isolated local app."""
import os
import runpy
import time
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

BASE = runpy.run_path(str(Path(__file__).with_name("test-venaryo-announcements-e2e.py")))
HISTORY = "/api/v1/dashboard/notification-history"


def main():
    with BASE["isolated_app"]() as (_, fixture, password), sync_playwright() as pw:
        origin = fixture["origin"]
        admin = pw.request.new_context(base_url=origin)
        BASE["operator"](admin, password)
        try:
            # Enough synthetic publications to test actual cursor pagination.
            for i in range(27):
                notice = BASE["create"](admin, BASE["content"](f"private synthetic history fixture {i}"))
                BASE["transition"](admin, notice, "publish")
            deadline=time.monotonic()+5
            while True:
                data=BASE["req"](admin,"GET",HISTORY+"?kind=notice&limit=25")["data"]
                if data["counts"].get("published")==27 and data["observer"]["pending"]==0:
                    break
                assert time.monotonic()<deadline,"The private observer did not finish its fixture writes"
                time.sleep(.05)
            assert data["observer"]["dropped"]==0 and data["observer"]["failed"]==0
            assert len(data["items"]) == 25 and data["next"]
            assert "private synthetic history fixture" not in str(data)
            browser = pw.chromium.launch(
                executable_path=os.environ.get("CHROMIUM_PATH"),
                args=["--no-sandbox", "--disable-dev-shm-usage", "--disable-background-networking"],
            )
            try:
                cases = [
                    ("en-US", 1366, 768, "History", "Notification history", "Evidence", "Publication recorded", "Next", "Previous", "Page", "No recorded notifications for these filters.", "Back to notices"),
                    ("pt-BR", 390, 844, "Histórico", "Histórico de notificações", "Evidência", "Publicação registrada", "Próxima", "Anterior", "Página", "Nenhuma notificação registrada para esses filtros.", "Voltar aos avisos"),
                    ("pt-BR", 320, 640, "Histórico", "Histórico de notificações", "Evidência", "Publicação registrada", "Próxima", "Anterior", "Página", "Nenhuma notificação registrada para esses filtros.", "Voltar aos avisos"),
                ]
                for locale,w,h,history,title,evidence,published,next_page,prev,page_label,empty,back in cases:
                    with browser.new_context(base_url=origin, locale=locale, viewport={"width":w,"height":h}, service_workers="block") as ctx:
                        ctx.route("**/*", lambda route: route.continue_() if urlsplit(route.request.url).netloc == urlsplit(origin).netloc else route.abort())
                        BASE["operator"](ctx.request,password)
                        page=ctx.new_page()
                        errors=[]
                        page.on("pageerror", lambda error: errors.append(str(error)))
                        page.goto(origin+"/dashboard/notices",wait_until="domcontentloaded")
                        page.get_by_role("button",name=history,exact=True).click()
                        expect(page.get_by_role("heading",name=title,exact=True)).to_be_visible()
                        expect(page.get_by_role("region",name=title).get_by_role("list").get_by_text(published,exact=True).first).to_be_visible()
                        expect(page.get_by_text(f"{page_label} 1",exact=True)).to_be_visible()
                        BASE["fits_width"](page,f"notification history {locale} {w}")
                        page.get_by_role("button",name=next_page,exact=True).click()
                        expect(page.get_by_text(f"{page_label} 2",exact=True)).to_be_visible()
                        expect(page.get_by_role("region",name=title).get_by_role("list").get_by_text(published,exact=True).first).to_be_visible()
                        page.get_by_role("button",name=prev,exact=True).click()
                        expect(page.get_by_text(f"{page_label} 1",exact=True)).to_be_visible()
                        page.get_by_label(evidence,exact=True).select_option("rate_limited")
                        expect(page.get_by_text(empty,exact=True)).to_be_visible()
                        assert not errors, errors
                        page.get_by_label(evidence,exact=True).select_option("published")
                        expect(page.get_by_role("region",name=title).get_by_role("list").get_by_text(published,exact=True).first).to_be_visible()
                        assert "private synthetic history fixture" not in page.get_by_role("region", name=title).get_by_role("list").inner_text()
                        BASE["fits_width"](page,f"notification history filtered {locale} {w}")
                        page.get_by_role("button",name=back,exact=True).click()
                        expect(page.get_by_role("button",name="New notice",exact=True)).to_be_visible()
                        print(f"PASS: admin notification history {locale} {w}x{h}",flush=True)
            finally:
                browser.close()
        finally:
            admin.dispose()


if __name__ == "__main__":
    main()

"""Production inline editors, including real WAAPI finish order. All API calls are local fixtures."""
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import expect, sync_playwright

from fixtures import ADMIN_USER, FixtureProxy, GalleryFixtures, create_context
from runtime import launch_browser, parse_runner_args


def exercise(browser, base, upstream, width, motion):
    proxy = FixtureProxy(base, upstream)
    tags = [dict(id=i, en=f"tag-{i}", cn="云宝黛西", category="general", revision=1,
                 aliases=["云宝"] if i % 3 else [], description="", restricted=False, search_count=10)
            for i in range(1, 105)]
    writes, errors = [], []

    def route(r):
        url = urlparse(r.request.url)
        if url.path == "/api/v1/dictionary/tags":
            page = int(parse_qs(url.query).get("page", [1])[0])
            start = (page - 1) * 100
            return GalleryFixtures.json(r, dict(tags=tags[start:start + 100], total_matches=len(tags)))
        if url.path == "/api/v1/editor/dictionary/tags/1" and r.request.method == "PUT":
            body = r.request.post_data_json
            writes.append(body)
            tags[0].update(cn=body["cn"], revision=2)
            return GalleryFixtures.json(r, dict(id=1, revision=2))
        return proxy(r)

    context = create_context(browser, base, width=width, height=870, motion=motion,
                             scheme="light" if width > 600 else "dark", route_handler=route,
                             user={**ADMIN_USER, "csrfToken": "fixture"})
    page = context.new_page()
    page.on("pageerror", lambda err: errors.append(str(err)))
    page.set_default_timeout(10000)
    table = page.locator("[data-tab-pane=glossary] .m3-table-container")
    panel = table.get_by_role("region")
    first = page.get_by_role("button", name="编辑标签 tag-1", exact=True)
    discard = page.get_by_role("alertdialog", name="确认放弃修改")

    def assert_landed(count=100):
        # A visually closed panel is not enough: a finished fill can still cover the toolbar.
        expect(table.locator("section.m3-row")).to_have_count(0)
        result = table.evaluate("""async table => {
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const rows = [...table.querySelectorAll("[data-presence-key]")];
          const positions = rows.map(row => row.getBoundingClientRect());
          const broken = rows.flatMap((row,i) => {
            const gap = i ? positions[i].top - positions[i - 1].bottom : 2;
            return (Math.abs(gap - 2) > 1 || getComputedStyle(row).transform !== "none") ? [i] : [];
          });
          return {count: rows.length, broken, overflow: table.scrollWidth - table.clientWidth};
        }""")
        assert result == {"count": count, "broken": [], "overflow": 0}, result

    try:
        page.goto(base + "/admin?tab=glossary", wait_until="networkidle")
        expect(first).to_be_visible()
        assert_landed()
        first.click()
        field = page.locator("#glossary-1-cn")
        expect(field).to_be_visible()
        panel.locator("[contenteditable=true]").wait_for()
        first.click()
        assert_landed()
        first.click()
        field.press("Escape")
        assert_landed()
        expect(first).to_be_focused()

        # Reverse a closing editor in flight, then replace it directly with another row.
        if motion == "standard":
            first.click()
            expect(field).to_be_visible()
            first.evaluate("""async button => {
              button.click();
              await new Promise(requestAnimationFrame);
              button.click();
            }""")
            expect(first).to_have_attribute("aria-expanded", "true")
            second = page.get_by_role("button", name="编辑标签 tag-2", exact=True)
            second.click()
            expect(page.locator("#glossary-2-cn")).to_be_visible()
            second.click()
            assert_landed()

        first.click()
        field.fill("未提交的译名")
        panel.get_by_role("button", name="取消", exact=True).click()
        discard.get_by_role("button", name="取消", exact=True).click()
        expect(field).to_have_value("未提交的译名")
        page.get_by_role("button", name="第 2 页", exact=True).click()
        discard.get_by_role("button", name="取消", exact=True).click()
        expect(field).to_have_value("未提交的译名")
        page.get_by_role("button", name="查重模式", exact=True).click()
        discard.get_by_role("button", name="取消", exact=True).click()
        expect(field).to_have_value("未提交的译名")
        assert not writes
        field.fill("新译名")
        panel.get_by_role("button", name="保存", exact=True).click()
        expect(page.get_by_text("新译名", exact=True)).to_be_visible()
        assert_landed()
        assert len(writes) == 1 and writes[0]["expected_revision"] == 1, writes

        # A user can interrupt a long scroll-to-top. The short pane should own its natural
        # height once the outgoing rows leave, not retain an artificial scroll range.
        page.evaluate("""() => {
          const root = document.querySelector("main.app-scroller");
          root.scrollTop = root.scrollHeight - 1200;
          document.querySelector("[data-tab=messages]").click();
        }""")
        page.locator("[data-tab-pane=messages][data-tab-pane-active]").wait_for()
        page.locator("main.app-scroller").dispatch_event("wheel", {"deltaY": 5})
        page.locator("[data-tab-pane=messages] header").wait_for()
        page.wait_for_function("""() => !document.querySelector("[data-tab-pane-leaving]") &&
          !document.querySelector("main.app-scroller").style.overflowAnchor""")
        layout = page.evaluate("""() => {
          const main = document.querySelector("main.app-scroller");
          const panel = main.querySelector("[data-tab-window] > [data-tab-panel]");
          const active = panel.querySelector(":scope > [data-tab-pane-active]");
          return [panel.style.minHeight, panel.offsetHeight - active.offsetHeight,
                  main.scrollTop, main.scrollHeight - main.clientHeight];
        }""")
        assert layout == ["", 0, 0, 0], layout
        page.locator("[data-tab=glossary]").click()
        expect(first).to_be_visible()
        page.wait_for_function("() => !document.querySelector('[data-tab-pane-leaving]')")

        # Refresh a changed row in the background: never post the old draft with its new revision.
        first.click()
        field.fill("刷新前的草稿")
        tags[0].update(revision=3, cn="他人已修改")
        page.get_by_role("button", name="刷新列表", exact=True).click()
        expect(panel.get_by_text("标签已更新", exact=False)).to_be_visible()
        expect(field).to_have_value("刷新前的草稿")
        expect(panel.get_by_role("button", name="保存", exact=True)).to_be_disabled()
        field.press("Escape")
        discard.get_by_role("button", name="放弃修改", exact=True).click()
        assert_landed()
        expect(first).to_be_focused()

        middle = page.get_by_role("button", name="编辑标签 tag-50", exact=True)
        middle.click()
        page.locator("#glossary-50-cn").fill("放弃的译名")
        panel.get_by_role("button", name="取消", exact=True).click()
        discard.get_by_role("button", name="放弃修改", exact=True).click()
        assert_landed()
        expect(middle).to_be_focused()
        expect(middle).to_be_in_viewport()

        last = page.get_by_role("button", name="编辑标签 tag-100", exact=True)
        last.click()
        panel.get_by_role("button", name="取消", exact=True).click()
        assert_landed()
        expect(last).to_be_focused()
        last.click()
        page.locator("#glossary-100-cn").fill("本页修改")
        page.get_by_role("button", name="第 2 页", exact=True).click()
        discard.get_by_role("button", name="放弃修改", exact=True).click()
        expect(page.get_by_role("button", name="编辑标签 tag-101", exact=True)).to_be_visible()
        assert_landed(4)
        assert len(writes) == 1
        assert not errors, errors
        print(f"PASS {width} {motion}: edits, focus, interrupted tab, refresh, paging and save", flush=True)
    finally:
        context.close()


with sync_playwright() as engine, launch_browser(engine) as browser:
    base, upstream, _ = parse_runner_args()
    exercise(browser, base, upstream, 1440, "standard")
    exercise(browser, base, upstream, 390, "standard")
    exercise(browser, base, upstream, 390, "reduced")
    exercise(browser, base, upstream, 320, "off")

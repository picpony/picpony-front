"""Production inline editors, including real WAAPI finish order. All API calls are local fixtures."""
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import expect, sync_playwright

from fixtures import ADMIN_USER, FixtureProxy, GalleryFixtures, create_context
from runtime import launch_browser, parse_runner_args


def check_section_scroll(page, *, wide):
    main = page.locator("main.app-scroller")
    tabs = page.get_by_role("tablist", name="管理面板分区")
    workspace = main.locator("[data-tab-window]")
    expect(tabs).to_have_attribute("aria-orientation", "vertical" if wide else "horizontal")
    if wide:
        # The rail scrolls first. At either boundary the next wheel must reach the page.
        rail = main.locator(".popover-scrollbar").filter(has=tabs)
        height, end = rail.evaluate("el => [el.clientHeight, el.scrollHeight - el.clientHeight]")
        tabs.locator("[data-tab=glossary]").hover()
        page.mouse.wheel(0, end)
        expect(rail).to_have_js_property("scrollTop", end)
        start = main.evaluate("el => el.scrollTop")
        page.mouse.wheel(0, 300)
        page.wait_for_function("y => document.querySelector('main').scrollTop > y", arg=start)
        page.mouse.wheel(0, -end)
        expect(rail).to_have_js_property("scrollTop", 0)
        page.mouse.wheel(0, -300)
        expect(main).to_have_js_property("scrollTop", start)

    # Interrupt a deep return while the outgoing rows still hold the page open.
    box = workspace.bounding_box()
    page.mouse.move(box["x"] + box["width"] / 2, page.viewport_size["height"] / 2)
    page.mouse.wheel(0, 3600)
    page.wait_for_function("() => document.querySelector('main').scrollTop > 3000")
    tabs.locator("[data-tab=messages]").evaluate("el => el.click()")
    page.locator("[data-tab-pane=messages][data-tab-pane-active]").wait_for()
    page.mouse.wheel(0, -120)
    page.locator("[data-tab-pane=messages] header").wait_for()
    page.wait_for_function("() => !document.querySelector('[data-tab-pane-leaving]')")
    expect(main).to_have_js_property("scrollTop", 0)

    # The footer may be below the fold, but the rail never loses height to it.
    pane = workspace.locator(":scope > [data-tab-panel]")
    content = pane.locator(":scope > [data-tab-pane-active]").evaluate("el => el.offsetHeight")
    expect(pane).to_have_js_property("offsetHeight", content)
    if wide:
        expect(rail).to_have_js_property("clientHeight", height)
        expect(rail).to_be_in_viewport(ratio=1)
        expect(workspace).to_have_js_property("clientHeight", max(height, content))
    else:
        assert main.evaluate("el => el.scrollHeight === el.clientHeight")
    tabs.locator("[data-tab=glossary]").click()
    page.wait_for_function("() => !document.querySelector('[data-tab-pane-leaving]')")


def exercise(browser, base, upstream, width, motion):
    proxy = FixtureProxy(base, upstream)
    tags = [dict(id=i, en=f"tag-{i}", cn="云宝黛西", category="general", revision=1,
                 aliases=["云宝"] if i % 3 else [], description="", restricted=False, search_count=10)
            for i in range(1, 105)]
    writes, errors = [], []

    def route(r):
        url = urlparse(r.request.url)
        if url.path == "/api/v1/editor/dictionary/tags":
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
    panel = table.get_by_role("region", name="编辑标签")
    first = page.get_by_role("button", name="编辑标签 tag-1", exact=True)
    discard = page.get_by_role("alertdialog", name="确认放弃修改")

    def assert_joined(*, last=False):
        result = panel.evaluate("""async clip => {
          const row = clip.previousElementSibling, body = clip.firstElementChild, next = clip.nextElementSibling;
          await Promise.all([...row.getAnimations(), ...clip.getAnimations()].map(a => a.finished));
          const head = getComputedStyle(row), surface = getComputedStyle(body);
          const box = body.getBoundingClientRect();
          return {
            gap: box.top - row.getBoundingClientRect().bottom,
            joint: [head.borderBottomLeftRadius, head.borderBottomRightRadius,
                    surface.borderTopLeftRadius, surface.borderTopRightRadius],
            bottom: [surface.borderBottomLeftRadius, surface.borderBottomRightRadius],
            nextGap: next && next.getBoundingClientRect().top - box.bottom,
            inset: [surface.paddingLeft, surface.paddingRight],
            stripe: surface.borderLeftWidth,
            distinct: head.backgroundColor !== surface.backgroundColor &&
                      surface.backgroundColor !== "rgba(0, 0, 0, 0)",
          };
        }""")
        assert result == {"gap": 0, "joint": ["0px"] * 4, "bottom": ["16px" if last else "4px"] * 2,
                          "nextGap": None if last else 2, "inset": ["16px"] * 2,
                          "stripe": "0px", "distinct": True}, result

    def assert_landed(count=100):
        # A visually closed panel is not enough: a finished fill can still cover the toolbar.
        expect(table.locator("section.m3-row")).to_have_count(0)
        result = table.evaluate("""async table => {
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const rows = [...table.querySelectorAll("[data-presence-key]")];
          const positions = rows.map(row => row.getBoundingClientRect());
          const broken = rows.flatMap((row,i) => {
            const gap = i ? positions[i].top - positions[i - 1].bottom : 2;
            const style = getComputedStyle(row), radius = i === rows.length - 1 ? "16px" : "4px";
            return (Math.abs(gap - 2) > 1 || style.transform !== "none" ||
                    style.borderBottomLeftRadius !== radius || style.borderBottomRightRadius !== radius) ? [i] : [];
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
        assert_joined()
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

        check_section_scroll(page, wide=width == 1440)
        expect(first).to_be_visible()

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
        assert_joined(last=True)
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

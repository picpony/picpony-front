"""Cross-route layout and state contracts, exercised against the emitted CSS and local fixtures."""

import json

from playwright.sync_api import expect, sync_playwright

from fixtures import ADMIN_USER, FixtureProxy, create_context
from runtime import launch_browser, parse_runner_args


def verify(browser, base, upstream, width, scheme, motion):
    history = ["pony", "rainbow dash"]
    context = create_context(
        browser, base, route_handler=FixtureProxy(base, upstream), width=width, height=864,
        scheme=scheme, motion=motion, entrance_motion="off", user=ADMIN_USER,
        storage={"trixie_search_history": json.dumps(history)},
    )
    try:
        errors = []

        def visit(path, notice=None):
            # Separate documents keep a pending lazy fixture read from being cancelled
            # by a cross-document navigation in WebKit.
            page = context.new_page()
            page.set_default_timeout(12000)
            page.on("pageerror", lambda error: errors.append(str(error)))
            if notice:
                page.route("**/api/v1/banner-announcements*", lambda route: route.fulfill(json={"banners": [notice]}))
            page.goto(base + path, wait_until="networkidle")
            page.evaluate("document.fonts.ready")
            main = page.locator("main")
            assert main.evaluate("el => el.scrollWidth <= el.clientWidth + 1"), path
            return page, main

        # The banner leaves on its own layout transition, not a child’s hover or opacity track.
        notice = dict(id=1, title="系统公告", content="x" * 46, tone="info", link_url=None, link_text="", revision=1)
        page, main = visit("/settings", notice)
        banner = page.get_by_role("region", name="横幅公告")
        expect(banner).to_be_visible()
        # WebKit gives the clipping wrapper 4px of focus-ring bleed. Measure the content,
        # including the dismissal target, not the invisible gutter.
        assert banner.evaluate("""el => {
            const text = el.querySelector("p"), action = el.querySelector("button");
            return text.scrollWidth <= text.clientWidth + 1 &&
                   text.getBoundingClientRect().right + 8 <= action.getBoundingClientRect().left &&
                   action.getBoundingClientRect().right + 8 <= innerWidth;
        }""")
        banner.get_by_role("button", name="关闭公告「系统公告」").click()
        expect(page.locator('[aria-label="横幅公告"]')).to_have_count(0)
        head = main.get_by_role("heading", level=1, name="设置")
        expect(head).to_be_visible()
        compact = main.locator(".page-column").evaluate("el => el.firstElementChild.clientWidth < 520")
        assert compact == (width != 1440), (width, compact)
        spacing = head.evaluate("""el => {
            const row = el.parentElement;
            const tab = el.closest("main").querySelector("[role=tablist]");
            return [row.offsetHeight, parseFloat(getComputedStyle(row.parentElement).marginBottom),
                    tab.offsetHeight, parseFloat(getComputedStyle(tab.parentElement).marginBottom)];
        }""")
        gap = 16 if compact else 24
        assert spacing == [40, gap, 48, gap], spacing
        # Outer gutters are viewport-based even when the docked drawer narrows the page.
        insets = page.locator("[data-app-bar]").evaluate("""bar => {
            const menu = bar.querySelector('[aria-controls="app-sidebar"]');
            const bell = bar.querySelector('a[href="/messages"]');
            const rect = bar.getBoundingClientRect();
            return [menu.getBoundingClientRect().left - rect.left, rect.right - bell.getBoundingClientRect().right];
        }""")
        assert insets == [16 if width < 640 else 104] * 2, insets
        dev_banner = page.get_by_role("note", name="开发提示")
        expect(dev_banner).to_be_visible()
        assert dev_banner.evaluate("""el => {
            const style = getComputedStyle(el);
            const emphasis = el.querySelector("strong");
            return el.classList.contains("bg-error-fill") && el.classList.contains("text-on-fill") &&
                   emphasis?.textContent === "不会保留" && getComputedStyle(emphasis).fontWeight === "700" &&
                   getComputedStyle(emphasis).color === style.color &&
                   getComputedStyle(el.querySelector("svg")).color === style.color;
        }""")
        # Arrowing through an inactive page does not select it, even before a lazy read.
        prefs = main.get_by_role("tab", name="偏好", exact=True)
        account = main.get_by_role("tab", name="账户", exact=True)
        prefs.press("ArrowRight")
        expect(account).to_be_focused()
        expect(prefs).to_have_attribute("aria-selected", "true")
        # Moving past the selected tab must not cause a second stop on the way out.
        tabs = main.get_by_role("tablist", name="设置分区")
        page.keyboard.press("Shift+Tab")
        assert not tabs.evaluate("el => el.contains(document.activeElement)")
        page.keyboard.press("Tab")
        expect(prefs).to_be_focused()
        page.keyboard.press("ArrowRight")
        expect(account).to_be_focused()
        account.press("Enter")
        expect(account).to_have_attribute("aria-selected", "true")
        expect(main.locator("[data-tab-pane=preferences]")).to_have_attribute("inert", "")
        page.keyboard.press("ArrowLeft")
        expect(prefs).to_be_focused()
        expect(account).to_have_attribute("aria-selected", "true")
        page.keyboard.press("Tab")
        assert main.locator("[data-tab-pane=account]").evaluate("el => el.contains(document.activeElement)")
        page.keyboard.press("Shift+Tab")
        expect(account).to_be_focused()

        # The current mode and stored policy are different values.
        main.get_by_role("tab", name="个性化", exact=True).click()
        preference = main.get_by_role("combobox", name="动画效果", exact=True)
        preference.click()
        page.get_by_role("option", name="跟随系统", exact=True).click()

        def closed_drawer_is_still():
            if width >= 768:
                return
            assert page.locator("#app-sidebar").evaluate("""el => {
                const style = getComputedStyle(el);
                return el.inert && style.visibility === "hidden" && !el.getAnimations().length;
            }""")

        page.emulate_media(reduced_motion="reduce")
        expect(page.locator("html")).to_have_attribute("data-motion", "reduced")
        expect(preference).to_contain_text("跟随系统")
        closed_drawer_is_still()
        page.emulate_media(reduced_motion="no-preference")
        expect(page.locator("html")).to_have_attribute("data-motion", "standard")
        closed_drawer_is_still()

        page, main = visit("/search")
        field = main.locator("input[data-search-field]")
        field.click()
        field.press("ArrowUp")
        expect(page.get_by_role("option", name="清空搜索历史")).to_have_attribute("aria-selected", "true")
        field.press("Tab")
        assert json.loads(page.evaluate("localStorage.getItem('trixie_search_history')")) == history
        submit = main.locator("button[type=submit]").first
        expect(submit).to_have_accessible_name("搜索")
        if compact:
            expect(submit).to_have_attribute("data-tooltip-anchor", "")
            assert submit.evaluate("el => el.offsetWidth === 40 && el.offsetHeight === 40")
        else:
            assert submit.evaluate("el => el.offsetWidth > el.offsetHeight && !el.hasAttribute('data-tooltip-anchor')")

        page, main = visit("/?tab=forum")
        row = main.locator("[data-forum-row]").first
        expect(row).to_be_visible()
        byline = row.get_by_text("fixture", exact=True)
        expect(byline).to_be_visible()
        assert byline.evaluate("el => el.scrollWidth <= el.clientWidth + 1"), width
        pager = main.locator("[data-tab-pane=forum] [data-pagination]")
        expect(pager).to_have_css("margin-top", "24px" if compact else "32px")
        assert not errors, errors
        print(f"PASS: {width}px {scheme}/{motion} shared geometry and keyboard transitions", flush=True)
    finally:
        context.close()


if __name__ == "__main__":
    origin, fixtures, _ = parse_runner_args()
    with sync_playwright() as pw, launch_browser(pw) as browser:
        verify(browser, origin, fixtures, 320, "light", "off")
        verify(browser, origin, fixtures, 768, "dark", "reduced")
        verify(browser, origin, fixtures, 1440, "light", "standard")

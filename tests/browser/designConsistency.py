"""Cross-route layout and state contracts, exercised against the emitted CSS and local fixtures."""

import json

from playwright.sync_api import expect, sync_playwright

from fixtures import ADMIN_USER, FixtureProxy, create_context
from runtime import launch_browser, parse_runner_args


def verify_shortcut_account_handoff(browser, base, upstream):
    """A token without a settings snapshot must not make empty lists editable."""
    user = dict(ADMIN_USER, csrfToken="fixture-csrf", settings_revision=1,
                settings={"searchQuickTags": ["moon"], "searchGroupIds": [1]})
    context = create_context(browser, base, route_handler=FixtureProxy(base, upstream), width=390, height=844,
                             user={"token": user["token"], "csrfToken": user["csrfToken"]}, entrance_motion="off")
    try:
        for path in ["/search", "/tag-groups"]:
            page = context.new_page()
            page.set_default_timeout(10000)
            held = []
            page.route("**/api/v1/me", lambda route: held.append(route))
            page.route("**/api/v1/me/tag-groups*", lambda route: route.fulfill(json={"groups": [
                dict(id=1, name="星空", tags=["night"], revision=1),
                dict(id=2, name="湖畔", tags=["lake"], revision=1)]}))
            with page.expect_request(lambda req: req.url.endswith("/api/v1/me")):
                page.goto(base + path, wait_until="domcontentloaded")
            if path == "/search":
                shelf = page.get_by_role("region", name="快捷搜索")
                expect(shelf.get_by_role("button", name="添加", exact=True)).to_be_disabled()
                expect(shelf.get_by_role("button", name="快捷标签选项")).to_have_count(0)
            else:
                expect(page.get_by_role("button", name="添加到搜索页：湖畔")).to_be_disabled()
                expect(page.get_by_role("button", name="调整「星空」的顺序")).to_have_count(0)
            assert held
            for route in held:
                route.fulfill(json={"user": user})
            if path == "/search":
                expect(shelf.get_by_role("button", name="编辑", exact=True)).to_be_enabled()
                expect(shelf.get_by_role("button", name="moon", exact=True)).to_be_visible()
            else:
                expect(page.get_by_role("button", name="从搜索页移除：星空")).to_be_enabled()
                expect(page.get_by_role("button", name="调整「星空」的顺序")).to_be_visible()
            page.close()
        print("PASS: first account read precedes tag, pin and ordering edits", flush=True)
    finally:
        context.close()


def verify_shortcuts(browser, base, upstream):
    """Use an isolated account and a real preferences round trip across documents."""
    user = dict(ADMIN_USER, csrfToken="fixture-csrf", settings={}, settings_revision=1)
    groups = [dict(id=1, name="星空", tags=["night", "moon"], revision=1),
              dict(id=2, name="湖畔", tags=["lake", "night"], revision=1)]
    context = create_context(browser, base, route_handler=FixtureProxy(base, upstream), user=user,
                             width=390, height=844, entrance_motion="off")
    try:
        page = context.new_page()
        page.set_default_timeout(10000)

        def save(route):
            user["settings"] = route.request.post_data_json["settings"]
            user["settings_revision"] += 1
            route.fulfill(json=dict(settings=user["settings"], revision=user["settings_revision"], adjustments=[]))

        page.route("**/api/v1/me", lambda route: route.fulfill(json={"user": user}))
        page.route("**/api/v1/me/preferences", save)
        page.route("**/api/v1/me/tag-groups*", lambda route: route.fulfill(json={"groups": groups}))

        def button(label):
            return page.get_by_role("button", name=label, exact=True)

        def centre(locator):
            rect = locator.bounding_box()
            return rect["x"] + rect["width"] / 2, rect["y"] + rect["height"] / 2

        page.goto(base + "/tag-groups", wait_until="networkidle")
        pin = button("添加到搜索页：星空")
        assert pin.evaluate("""el => {
            const style = getComputedStyle(el);
            const accent = style.getPropertyValue("--md-sys-color-tertiary").trim();
            return accent && style.getPropertyValue("--ripple-color").trim() === accent;
        }""")
        pin.click()
        button("添加到搜索页：湖畔").click()
        assert button("从搜索页移除：星空").evaluate("""async el => {
            await Promise.allSettled(el.getAnimations().map(a => a.finished));
            const style = getComputedStyle(el);
            const token = role => {
                const sample = document.createElement("span").style;
                sample.color = style.getPropertyValue(`--md-sys-color-${role}`).trim();
                return sample.color;
            };
            return style.backgroundColor === token("tertiary-container") &&
                getComputedStyle(el.querySelector("svg")).color === token("on-tertiary-container") &&
                style.getPropertyValue("--ripple-color").trim() === style.getPropertyValue("--md-sys-color-tertiary").trim();
        }""")

        # The other row takes the open slot before release. Escape must not persist the preview.
        first = button("调整「星空」的顺序")
        second = button("调整「湖畔」的顺序")
        saved = page.locator("main ul").filter(has=first)
        page.mouse.move(*centre(first))
        page.mouse.down()
        try:
            page.mouse.move(*centre(second), steps=4)
            expect(saved.locator("[data-dragging]")).to_have_css("order", "1")
            assert saved.evaluate("""list => {
                const [held, next] = list.children;
                return held.dataset.presenceKey === "1" && next.offsetTop === 0 &&
                    held.offsetTop === next.offsetHeight + 2 &&
                    getComputedStyle(next).borderTopLeftRadius === "16px" &&
                    getComputedStyle(next).borderBottomLeftRadius === "4px";
            }""")
            page.keyboard.press("Escape")
        finally:
            page.mouse.up()
        expect(saved.locator("[data-dragging], [data-order-edge], [data-returning]")).to_have_count(0)
        expect(saved.locator("li[data-presence-key]").first).to_have_attribute("data-presence-key", "1")
        assert not user["settings"].get("tagGroupOrder")
        with page.expect_response(lambda res: res.url.endswith("/me/preferences") and
                                  res.request.post_data_json["settings"].get("tagGroupOrder") == [2, 1]):
            first.drag_to(second)
        assert user["settings"]["searchGroupIds"] == [1, 2]
        page.goto(base + "/search", wait_until="networkidle")
        shelf = page.get_by_role("region", name="快捷搜索")
        expect(shelf.get_by_role("button", name="添加快捷标签", exact=True)).to_have_count(0)
        button("编辑").click()
        handle = button("调整「湖畔」的顺序")
        assert handle.evaluate("""el => {
            const size = matchMedia('(pointer: coarse)').matches ? [28, 16] : [32, 20];
            return el.offsetWidth === size[0] && parseFloat(getComputedStyle(el.querySelector('svg')).width) === size[1];
        }""")
        for control in (handle, button("标签组：湖畔")):
            assert control.evaluate("""el => {
                const style = getComputedStyle(el);
                const secondary = style.getPropertyValue('--md-sys-color-secondary-ink').trim();
                return secondary && style.getPropertyValue('--ripple-color').trim() === secondary;
            }""")
        handle.drag_to(button("调整「星空」的顺序"))
        expect(shelf.locator("li[data-presence-key]").first).to_have_attribute("data-presence-key", "group:2")
        button("完成").click()
        field = page.locator("input[data-search-field]")
        expect(field).to_have_value("")

        def pick_with_caret(control):
            # A completed click misses the blur/refocus between mouse down and up.
            field.focus()
            control.hover()
            page.mouse.down()
            try:
                expect(field).to_be_focused()
                expect(control.locator(".ripple")).to_have_count(1)
            finally:
                page.mouse.up()
            expect(field).to_be_focused()

        pick_with_caret(button("填入标签组：湖畔，2 个标签"))
        button("填入标签组：星空，2 个标签").click()
        expect(field).to_have_value("lake, night, moon")
        expect(button("填入标签组：湖畔，2 个标签")).to_have_attribute("aria-pressed", "true")
        button("填入标签组：星空，2 个标签").click()
        expect(field).to_have_value("lake, night")
        button("填入标签组：星空，2 个标签").click()
        button("编辑").click()
        add = shelf.get_by_role("combobox", name="添加快捷标签")
        expect(add).to_be_visible()
        expect(button("添加快捷标签 lake")).to_be_visible()
        add.fill("safe, solo, SAFE, rain, sky")
        add.press("Enter")
        button("solo").click()
        button("移除 1 个快捷标签").click()
        expect(button("solo")).to_have_count(0)
        button("撤销").click()
        expect(button("solo")).to_be_visible()
        button("solo").click()
        button("移除 1 个快捷标签").click()
        button("调整「rain」的顺序").drag_to(button("调整「safe」的顺序"))
        expect(shelf.locator('li[data-presence-key^="tag:"]').first).to_have_attribute("data-presence-key", "tag:rain")
        # Crossing a saved group previews immediately without changing the persisted order.
        items = shelf.locator("[data-shortcut-list] li[data-presence-key]")
        def keys():
            return items.evaluate_all("items => items.map(item => item.dataset.presenceKey)")

        grip = button("调整「rain」的顺序")
        before = keys()
        assert before[:3] == ["group:2", "group:1", "tag:rain"]
        grip.scroll_into_view_if_needed()
        page.mouse.move(*centre(grip))
        page.mouse.down()
        try:
            page.mouse.move(*centre(button("调整「星空」的顺序")))
            expect(items.nth(2)).to_have_css("order", "1")
            assert keys() == before
            page.mouse.move(1, 1)
            expect(items.nth(2)).to_have_css("order", "2")
            assert items.nth(2).evaluate("""el => {
                const box = el.getBoundingClientRect(), bounds = el.parentElement.getBoundingClientRect();
                return box.left >= bounds.left - 1 && box.right <= bounds.right + 1 &&
                    box.top >= bounds.top - 1 && box.bottom <= bounds.bottom + 1;
            }""")
        finally:
            page.mouse.up()
        assert keys() == before
        grip.drag_to(button("调整「星空」的顺序"))
        expect(items.nth(1)).to_have_attribute("data-presence-key", "tag:rain")
        assert keys()[:3] == ["group:2", "tag:rain", "group:1"]
        button("完成").click()
        # Standard unselected M3 chip: 32 dp high, 16 dp each side, no extra check slot.
        expect(button("safe")).to_have_css("padding-left", "16px")
        assert button("safe").evaluate("el => el.offsetHeight === 32 && el.offsetWidth - el.lastElementChild.offsetWidth === 32")
        pick_with_caret(button("safe"))
        expect(field).to_have_value("lake, night, moon, safe")
        expect(button("safe")).to_have_attribute("aria-pressed", "true")
        button("safe").click()
        expect(field).to_have_value("lake, night, moon")
        field.fill("safe, -moon")
        expect(button("safe")).to_have_attribute("aria-pressed", "true")
        expect(button("填入标签组：星空，2 个标签")).to_have_attribute("aria-pressed", "false")
        field.fill("")
        expect(button("safe")).to_have_attribute("aria-pressed", "false")
        field.blur()

        button("编辑").click()
        button("sky").click()
        expect(button("移动 1 项")).to_be_visible()
        # Look inside the inert exit copy too: an old delete button used to wrap below the new one.
        assert button("sky").evaluate("""async el => {
            el.click();
            await new Promise(requestAnimationFrame);
            return !el.closest('section').querySelector('button[aria-label="移除 1 个快捷标签"]');
        }""")
        button("sky").click()
        button("rain").click()
        button("移动 2 项").click()
        page.get_by_role("menuitem", name="新建分组").click()
        page.get_by_role("textbox", name="分组名称").fill("天气")
        button("创建").click()
        expect(button("天气")).to_have_attribute("aria-pressed", "true")
        expect(button("safe")).to_have_count(0)
        expect(field).to_have_value("")
        # Adding flex rows in place must grow the list from the old edge, even without a mode switch.
        expect(shelf.locator("[data-layout-owned]")).to_have_count(0)
        add.fill(", ".join(f"weather tag {index}" for index in range(11)))
        heights = button("添加标签").evaluate("""async button => {
            const list = button.closest('section').querySelector('[data-shortcut-list]');
            const measure = () => list.getBoundingClientRect().height;
            const before = measure();
            button.click();
            const frame = () => new Promise(requestAnimationFrame);
            await frame();
            await frame();
            const run = list.querySelector('[data-layout-owned]')?.getAnimations().find(a =>
                a.effect.getKeyframes().some(k => k.height));
            if (!run) return [before, measure()];
            run.pause();
            run.currentTime = run.effect.getComputedTiming().endTime * 0.25;
            const during = measure();
            run.finish();
            await frame();
            return [before, during, measure()];
        }""")
        assert len(heights) == 3 and heights[0] < heights[1] < heights[2], heights
        add.fill("weather tag 11")
        button("完成").click()
        expect(shelf.locator("[data-layout-owned]")).to_have_count(0)
        visible = shelf.locator("li[data-presence-key]:visible")
        rows = "items => new Set(items.map(item => item.offsetTop)).size"
        assert visible.evaluate_all(rows) == 3
        last = visible.last.get_by_role("button")
        label = last.inner_text()
        last.click()
        expect(button(label)).to_have_attribute("aria-pressed", "true")
        button(label).click()
        expect(field).to_have_value("")
        assert visible.evaluate_all(rows) == 3
        # Freeze the real layout animations, not a timeout measured from the click.
        # A collapsing focus gutter used to add 4 px only while the height was explicit.
        def sample_layout(control, selector="[data-shortcut-list] li"):
            return control.evaluate("""async (button, selector) => {
                const panel = button.closest('section');
                const target = panel.querySelector(selector);
                const frame = () => new Promise(requestAnimationFrame);
                const measure = () => {
                    const rect = target.getBoundingClientRect();
                    const outer = panel.getBoundingClientRect();
                    return [outer.height, rect.top - outer.top, rect.width];
                };
                const before = measure();
                button.click();
                await frame();
                const runs = panel.getAnimations({subtree: true}).filter(a =>
                    Number.isFinite(a.effect.getComputedTiming().endTime));
                const seek = ratio => {
                    for (const a of runs) { a.pause(); a.currentTime = a.effect.getComputedTiming().endTime * ratio; }
                    return measure();
                };
                const start = seek(0), during = seek(0.25), end = seek(0.9999);
                runs.forEach(a => a.finish());
                await frame();
                return [before, start, during, end, measure()];
            }""", selector)

        expect(shelf.locator("[data-layout-owned]")).to_have_count(0)
        for label in ["展开余下", "收起", "编辑", "完成", "未分组", "天气"]:
            frames = sample_layout(shelf.get_by_role("button", name=label))
            before, start, during, end, after = frames
            for axis in ([0, 1, 2] if label in ("编辑", "完成") else [0]):
                assert abs(start[axis] - before[axis]) < 1, (label, frames)
                assert abs(end[axis] - after[axis]) < 1, (label, frames)
                assert min(before[axis], after[axis]) < during[axis] < max(before[axis], after[axis]), (label, frames)
            if label == "展开余下":
                expect(visible).to_have_count(14)
        assert visible.evaluate_all(rows) == 3
        button("快捷标签选项").click()
        with page.expect_response(lambda res: res.url.endswith("/me/preferences") and
                                  res.request.post_data_json["settings"].get("searchQuickLayout", {}).get("placement") == "above"):
            page.get_by_role("menuitem", name="移到搜索框上方").click()
        assert user["settings"]["searchQuickTags"][:3] == ["rain", "safe", "sky"]
        page.reload(wait_until="networkidle")
        expect(items.first).to_have_attribute("data-presence-key", "group:2")
        assert keys()[:3] == ["group:2", "tag:rain", "group:1"]
        button("天气").click()
        expect(button("rain")).to_be_visible()
        assert shelf.bounding_box()["y"] < field.bounding_box()["y"]
        assert page.url == base + "/search"
        assert shelf.evaluate("node => node.scrollWidth <= node.clientWidth + 1")
        # The grip is itself the menu toggle. The second press must also be able to
        # turn into a drag without a menu appearing again on release.
        button("编辑").click()
        expect(shelf.locator("[data-layout-owned]")).to_have_count(0)
        grip.click()
        expect(grip).to_have_attribute("aria-expanded", "true")
        grip.click()
        expect(grip).to_have_attribute("aria-expanded", "false")
        grip.click()
        expect(grip).to_have_attribute("aria-expanded", "true")
        target = button("未分组")
        # Spring-loaded folder: the same captured tag must survive the view change.
        original = keys()
        revision = user["settings_revision"]
        rows = shelf.locator("[data-shortcut-list]")
        held = rows.locator("[data-dragging]")
        page.mouse.move(*centre(grip))
        page.mouse.down()
        try:
            page.mouse.move(*centre(target), steps=4)
            expect(grip).to_have_attribute("aria-expanded", "false")
            expect(target).to_have_attribute("data-drop-target", "")
            expect(held).to_have_attribute("data-presence-key", "tag:rain")
            assert all(abs(a - b) <= 1 for a, b in zip(centre(grip), centre(target)))
            expect(rows).to_have_attribute("data-folder-preview", "未分组")
            assert all(abs(a - b) <= 1 for a, b in zip(centre(grip), centre(target)))
            expect(target).to_have_attribute("aria-pressed", "true")
            expect(button("safe")).to_be_visible()
            assert keys() == ["group:2", "tag:rain", "group:1", "tag:safe"]
            expect(rows.locator("ul[data-placing]")).to_have_count(1)
            page.mouse.move(*centre(button("天气")))
            expect(button("天气")).to_have_attribute("aria-pressed", "true")
            assert keys() == original
            page.mouse.move(*centre(target))
            expect(rows).to_have_attribute("data-folder-preview", "未分组")
            assert user["settings_revision"] == revision
            page.keyboard.press("Escape")
        finally:
            page.mouse.up()
        expect(shelf.locator("[data-drop-target]")).to_have_count(0)
        expect(grip).to_be_visible()
        assert keys() == original
        expect(button("天气")).to_have_attribute("aria-pressed", "true")
        expect(rows.locator("ul[data-placing]")).to_have_count(0)
        # Move into the preview before releasing; a quick drop on the tab itself still
        # files the tag without switching view.
        grip.scroll_into_view_if_needed()
        page.mouse.move(*centre(grip))
        page.mouse.down()
        try:
            page.mouse.move(*centre(target), steps=4)
            expect(rows).to_have_attribute("data-folder-preview", "未分组")
            page.mouse.move(*centre(button("调整「safe」的顺序")))
            expect(held).to_have_css("order", "3")
            assert user["settings_revision"] == revision
        finally:
            page.mouse.up()
        expect(shelf.locator("[data-folder-preview], [data-dragging], [data-drop-target]")).to_have_count(0)
        expect(target).to_have_attribute("aria-pressed", "true")
        assert keys() == ["group:2", "group:1", "tag:safe", "tag:rain"]
        grip.drag_to(button("天气"))
        expect(button("rain")).to_have_count(0)
        # A saved group has the same grip and check, not a dedicated dismiss control.
        group = button("调整「星空」的顺序")
        expect(shelf.get_by_role("button", name="从搜索页移除：星空")).to_have_count(0)
        group.scroll_into_view_if_needed()
        page.mouse.move(*centre(group))
        page.mouse.down()
        try:
            page.mouse.move(*centre(button("天气")), steps=5)
            expect(rows).to_have_attribute("data-folder-preview", "天气")
            expect(held).to_have_attribute("data-presence-key", "group:1")
        finally:
            page.mouse.up()
        expect(button("天气")).to_have_attribute("aria-pressed", "true")
        expect(button("标签组：星空")).to_be_visible()
        target.click()
        expect(button("标签组：星空")).to_have_count(0)
        expect(button("标签组：湖畔")).to_be_visible()
        # A mixed deletion empties this filter. Undo must also restore its saved group.
        button("标签组：湖畔").click()
        expect(button("标签组：湖畔")).to_have_attribute("aria-pressed", "true")
        button("safe").click()
        expect(button("移动 2 项")).to_be_visible()
        button("移除 2 个快捷标签").click()
        strip = shelf.get_by_role("group", name="快捷标签分组")
        expect(strip.get_by_role("button", name="未分组")).to_have_count(0)
        expect(button("全部")).to_have_attribute("aria-pressed", "true")
        # Check both ends of a long strip with actual focus and overflow controls.
        with page.expect_response(lambda res: res.url.endswith("/me/preferences") and
                                  2 in res.request.post_data_json["settings"].get("searchGroupIds", []) and
                                  "safe" in res.request.post_data_json["settings"].get("searchQuickTags", [])):
            button("撤销").click()
        expect(button("标签组：湖畔")).to_be_visible()
        assert user["settings"]["searchQuickLayout"]["folders"][0]["groupIds"] == [1]
        user["settings"]["searchQuickLayout"]["folders"].extend(
            dict(name=f"分类 {i}", tags=[]) for i in range(1, 12))
        page.reload(wait_until="networkidle")
        for arrow in (button("向左滚动分组"), button("向右滚动分组")):
            assert arrow.evaluate("""el => {
                const hit = getComputedStyle(el, '::after');
                const size = matchMedia('(pointer: coarse)').matches ? 48 : 32;
                return el.offsetWidth === 32 && el.offsetHeight === 32 && getComputedStyle(el).borderRadius === '50%' &&
                    el.offsetWidth - parseFloat(hit.left) - parseFloat(hit.right) === size &&
                    el.offsetHeight - parseFloat(hit.top) - parseFloat(hit.bottom) === size;
            }""")
        # A wheel over an overflowing strip belongs to the strip even at its stops.
        assert strip.evaluate("""host => {
            const rail = host.querySelector('[data-folder-strip]');
            function wheel(target, deltaY) {
                return !target.dispatchEvent(new WheelEvent("wheel", {deltaY, bubbles:true, cancelable:true}));
            }
            const start = wheel(rail, -120);
            rail.scrollLeft = rail.scrollWidth;
            const end = wheel(rail, 120) && wheel(host.lastElementChild, 120);
            rail.scrollLeft = 0;
            return start && end;
        }""")
        # An offscreen source must not pull the rail back to the left after Escape.
        button("编辑").click()
        expect(shelf.locator("[data-layout-owned]")).to_have_count(0)
        source = button("调整「湖畔」的顺序")
        source.scroll_into_view_if_needed()
        rail = strip.locator("[data-folder-strip]")
        start_left = rail.evaluate("el => { el.scrollLeft = el.scrollWidth; return el.scrollLeft; }")
        assert start_left > 0
        page.mouse.move(*centre(source))
        page.mouse.down()
        try:
            page.mouse.move(*centre(button("分类 11")), steps=4)
            expect(rows).to_have_attribute("data-folder-preview", "分类 11")
            page.keyboard.press("Escape")
        finally:
            page.mouse.up()
        expect(button("全部")).to_have_attribute("aria-pressed", "true")
        expect(shelf.locator("[data-dragging], [data-returning]")).to_have_count(0)
        assert abs(rail.evaluate("el => el.scrollLeft") - start_left) < 1
        button("完成").click()
        expect(shelf.locator("[data-layout-owned]")).to_have_count(0)
        rail.evaluate("el => el.scrollLeft = 0")
        button("向右滚动分组").click()
        expect(button("向左滚动分组")).to_be_enabled()
        button("全部").focus()
        page.keyboard.press("End")
        expect(button("未分组")).to_be_focused()
        expect(button("未分组")).to_be_in_viewport()
        page.keyboard.press("Enter")
        expect(button("safe")).to_be_visible()
        expect(button("填入标签组：湖畔，2 个标签")).to_be_visible()
        expect(button("填入标签组：星空，2 个标签")).to_have_count(0)
        # In edit mode an empty hint occupies one row. The lower heading must follow the list
        # without jumping on the first frame or detaching from the bottom on the way back.
        button("编辑").click()
        expect(shelf.locator("[data-layout-owned]")).to_have_count(0)
        for label, resize in [("分类 1", False), ("天气", True), ("分类 1", True), ("未分组", False)]:
            frames = sample_layout(button(label), 'a[href="/tag-groups"]')
            before, start, during, end, after = frames
            inset = before[0] - before[1]
            assert all(abs(h - y - inset) < 1 for h, y, _ in frames), (label, frames)
            assert abs(start[1] - before[1]) < 1 and abs(end[1] - after[1]) < 1, (label, frames)
            if resize:
                assert min(before[1], after[1]) < during[1] < max(before[1], after[1]), (label, frames)
            else:
                assert all(abs(y - before[1]) < 1 for _, y, _ in frames), (label, frames)
        button("完成").click()
        # The committed view, not the editable draft, owns the shelf.
        field.fill("sky, solo")
        expect(shelf).to_be_visible()
        field.press("Enter")
        expect(button("高级筛选")).to_be_visible()
        expect(shelf).to_have_count(0)
        disclosure = button("快捷标签")
        expect(disclosure).to_have_attribute("aria-expanded", "false")
        assert disclosure.evaluate("el => document.getElementById(el.getAttribute('aria-controls')).offsetHeight === 0")
        result_url = page.url
        disclosure.press("Enter")
        expect(shelf).to_be_visible()
        expect(disclosure).to_have_attribute("aria-expanded", "true")
        button("天气").click()
        expect(button("sky")).to_have_attribute("aria-pressed", "true")
        button("sky").click()
        expect(field).to_have_value("solo")
        disclosure.click()
        expect(shelf).to_have_count(0)
        disclosure.click()
        expect(button("天气")).to_have_attribute("aria-pressed", "true")
        expect(button("sky")).to_have_attribute("aria-pressed", "false")
        assert page.url == result_url
        disclosure.click()
        field.fill("")
        expect(shelf).to_have_count(0)
        field.blur()
        page.go_back()
        expect(shelf).to_be_visible()
        expect(button("safe")).to_be_visible()
        assert shelf.bounding_box()["y"] < field.bounding_box()["y"]
        page.goto(base + "/search?image=abcd1234", wait_until="networkidle")
        expect(page.get_by_text("以图搜图结果已失效", exact=True)).to_be_visible()
        expect(shelf).to_have_count(0)
        expect(disclosure).to_have_attribute("aria-expanded", "false")
        disclosure.click()
        expect(shelf).to_be_visible()
        button("未分组").click()
        button("safe").click()
        expect(field).to_have_value("safe")
        assert "image=abcd1234" in page.url
        field.press("Enter")
        expect(button("高级筛选")).to_be_visible()
        expect(disclosure).to_have_attribute("aria-expanded", "false")
        expect(shelf).to_have_count(0)
        print("PASS: shortcut motion, grip dismissal, bounded reorder, folder previews, drops and reversible tags", flush=True)
    finally:
        context.close()


def verify_shortcut_reflow(browser, base, upstream):
    """Preserve category and position through a chip check, uncheck and reload."""
    storage = {"picpony_guest_quick_tags": json.dumps(["star", "pony", "sky", "rain"]),
               "picpony_show_chinese_tags": "false"}
    context = create_context(browser, base, route_handler=FixtureProxy(base, upstream), width=390, height=844,
                             entrance_motion="off", storage=storage, preserve_existing_storage=True)
    try:
        page = context.new_page()
        page.set_default_timeout(10000)
        picked = dict(en="trixie", cn="特丽克西", category="character", id=1, aliases=[], description="",
                      restricted=False, sensitive=False, search_count=12)
        page.route("**/api/v1/dictionary/tags*", lambda route: route.fulfill(json={"tags": [picked]}))
        page.route("**/api/v1/dictionary/translations*", lambda route: route.fulfill(
            json={"translations": {}, "categories": {"pony": "species"}}))
        page.goto(base + "/search", wait_until="networkidle")
        panel = page.get_by_role("region", name="快捷搜索")
        rows = panel.locator("[data-shortcut-list] ul")

        def button(label):
            return panel.get_by_role("button", name=label, exact=True)

        expect(rows.locator("li.bg-accent-lime")).to_have_text("pony")
        # Place the third chip just inside the first line regardless of font metrics.
        rows.evaluate("""el => {
            const end = el.children[2];
            el.style.width = (end.offsetLeft + end.offsetWidth + 4) + 'px';
        }""")
        expect(panel.locator("[data-layout-owned]")).to_have_count(0)
        for _ in range(2):
            heights = button("star").evaluate("""async button => {
                const list = button.closest('ul'), end = list.children[2], neighbour = list.children[3];
                const y = () => end.getBoundingClientRect().top - list.getBoundingClientRect().top;
                const before = y();
                button.click();
                for (let i = 0; i < 30; i++) {
                    await new Promise(requestAnimationFrame);
                    const move = end.getAnimations().find(a => a.effect.getKeyframes()[0].transform);
                    if (!move) continue;
                    if (getComputedStyle(end).zIndex !== "1") return [before, y(), y(), 0];
                    move.pause();
                    move.currentTime = move.effect.getComputedTiming().endTime * 0.25;
                    const during = y(), adjacent = neighbour.getAnimations().length;
                    move.finish();
                    return [before, during, y(), adjacent];
                }
                return [before, y(), y(), 0];
            }""")
            before, during, after, adjacent = heights
            assert min(before, after) < during < max(before, after) and adjacent, heights
            rows.evaluate("el => Promise.all(el.getAnimations({subtree:true}).map(a => a.finished.catch(() => {})))")
        rows.evaluate("el => el.style.width = ''")
        expect(rows.locator("[data-crossing]")).to_have_count(0)
        button("编辑").click()
        panel.get_by_role("combobox", name="添加快捷标签").fill("tri")
        page.get_by_role("option").filter(has_text="trixie").first.click()
        character = rows.locator("li.bg-accent-slate")
        expect(character).to_have_text("trixie")
        button("完成").click()
        page.reload(wait_until="networkidle")
        expect(character).to_have_text("trixie")
        button("trixie").click()
        expect(rows.locator("li.bg-chip-selected")).to_have_text("trixie")
        button("trixie").click()
        expect(character).to_have_text("trixie")
        print("PASS: reversible shortcut wrap and persisted dictionary categories", flush=True)
    finally:
        context.close()


def verify_shortcut_boundaries(browser, base, upstream):
    """A long folder, linked checks on the last visible line and a full-width drag."""
    tags = ["a" * 70, "b" * 70, "night"] + [f"long shortcut example {n}" for n in range(16)]
    layout = dict(folders=[dict(name="非常长的分组名称" * 2, tags=tags, groupIds=[1])], groupOffsets={"1": 3})
    settings = dict(searchQuickTags=tags, searchGroupIds=[1], searchQuickLayout=layout)
    user = dict(ADMIN_USER, csrfToken="fixture-csrf", settings=settings, settings_revision=1)
    context = create_context(browser, base, route_handler=FixtureProxy(base, upstream), user=user,
                             width=320, height=700, entrance_motion="off")
    try:
        page = context.new_page()
        page.set_default_timeout(10000)
        page.route("**/api/v1/me", lambda route: route.fulfill(json={"user": user}))
        page.route("**/api/v1/me/tag-groups*", lambda route: route.fulfill(
            json={"groups": [dict(id=1, name="星空", tags=["night", "moon"], revision=1)]}))
        page.goto(base + "/search", wait_until="networkidle")
        shelf = page.get_by_role("region", name="快捷搜索")
        strip = shelf.locator("[data-folder-strip]")
        rows = shelf.locator("[data-shortcut-list] ul")
        target = shelf.get_by_role("button", name="填入标签组：星空，2 个标签")
        expect(target).to_be_visible()
        assert strip.evaluate("""async el => {
            const widths = new Set();
            for (let i = 0; i < 8; i++) {
                await new Promise(requestAnimationFrame);
                widths.add(el.clientWidth);
            }
            return widths.size === 1 && el.scrollWidth <= el.clientWidth + 1;
        }""")
        # Leave no room for either the group check or its newly checked member.
        rows.evaluate("""list => {
            const last = list.children[3];
            list.style.width = Math.ceil(last.getBoundingClientRect().right - list.getBoundingClientRect().left) + 'px';
        }""")
        target.focus()
        for selected in ("true", "false"):
            target.press("Space")
            expect(target).to_have_attribute("aria-pressed", selected)
            expect(shelf.get_by_role("button", name="night", exact=True)).to_have_attribute("aria-pressed", selected)
            rows.evaluate("el => Promise.all(el.getAnimations({subtree:true}).map(a => a.finished.catch(() => {})))")
            expect(target).to_be_focused()
            assert rows.evaluate("el => el.children[2].offsetTop === el.children[3].offsetTop")
        rows.evaluate("el => el.style.width = ''")
        shelf.get_by_role("button", name="展开余下").click()
        expect(shelf.locator("[data-layout-owned]")).to_have_count(0)
        shelf.get_by_role("button", name="收起").click()
        page.wait_for_function("""el => el.getBoundingClientRect().top >=
            el.closest('main').getBoundingClientRect().top""", arg=shelf.element_handle())
        shelf.get_by_role("button", name="编辑", exact=True).click()
        expect(shelf.locator("[data-layout-owned]")).to_have_count(0)
        grip = shelf.get_by_role("button", name=f"调整「{tags[0]}」的顺序")
        grip.hover()
        page.mouse.down()
        try:
            box = strip.bounding_box()
            page.mouse.move(box["x"] + box["width"] - 3, box["y"] + 20, steps=5)
            held = rows.locator("[data-dragging]")
            expect(held).to_have_attribute("data-over-rail", "")
            assert held.evaluate("""el => {
                const rect = el.getBoundingClientRect(), area = el.parentElement.getBoundingClientRect();
                return rect.left >= area.left - 1 && rect.right <= area.right + 1;
            }""")
            page.keyboard.press("Escape")
        finally:
            page.mouse.up()
        expect(rows.locator("[data-dragging], [data-over-rail], [data-returning]")).to_have_count(0)
        print("PASS: stable folder bounds, linked checks, collapse and wide drag", flush=True)
    finally:
        context.close()


def verify_settings(browser, base, upstream, width, motion):
    """Check direct controls, prerequisite links and the single-level disclosures with a mock account."""
    user = dict(ADMIN_USER, csrfToken="fixture-csrf", settings={"showPosts": False}, settings_revision=1,
                birthday=None, email="", email_verified=False)
    context = create_context(browser, base, route_handler=FixtureProxy(base, upstream), user=user,
                             width=width, height=844, motion=motion, entrance_motion="off")
    try:
        page = context.new_page()
        page.set_default_timeout(10000)
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))

        def save(route):
            user["settings"] = route.request.post_data_json["settings"]
            user["settings_revision"] += 1
            route.fulfill(json=dict(settings=user["settings"], revision=user["settings_revision"], adjustments=[]))

        page.route("**/api/v1/me", lambda route: route.fulfill(json={"user": user}))
        page.route("**/api/v1/me/preferences", save)
        page.goto(base + "/settings", wait_until="networkidle")
        main = page.locator("main")

        def control(role, name):
            return main.get_by_role(role, name=name, exact=True)

        def activate(locator):
            if width < 500:
                locator.tap()
            else:
                locator.press("Enter")

        def expand(name, first):
            trigger = control("button", name)
            expect(trigger).to_have_attribute("aria-expanded", "false")
            expect(first).to_have_count(0)
            assert trigger.evaluate("el => document.getElementById(el.getAttribute('aria-controls')).inert")
            activate(trigger)
            expect(trigger).to_have_attribute("aria-expanded", "true")
            expect(first).to_be_visible()
            # Distinguish the panel from its heading without separating individual controls.
            assert trigger.evaluate("""button => {
                const panel = document.getElementById(button.getAttribute("aria-controls"));
                const rows = [...panel.querySelectorAll(".m3-row")];
                const heading = getComputedStyle(button), body = getComputedStyle(button.parentElement);
                return rows.length > 0 && heading.backgroundColor !== body.backgroundColor &&
                    body.backgroundColor !== "rgba(0, 0, 0, 0)" && heading.backgroundColor !== "rgba(0, 0, 0, 0)" &&
                    getComputedStyle(panel).backgroundColor === "rgba(0, 0, 0, 0)" &&
                    rows.every(row => {
                        const style = getComputedStyle(row);
                        return style.marginTop === "0px" && style.borderTopWidth === "0px" &&
                            style.backgroundColor === "rgba(0, 0, 0, 0)" &&
                            (!row.matches(".settings-pair") || style.columnGap === "0px");
                    });
            }""")
            if width >= 500:
                page.keyboard.press("Tab")
                expect(first).to_be_focused()
            assert main.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
            return trigger

        # Desktop pairs must stack in the same order on a touch-width page.
        home = control("combobox", "首页默认排序").bounding_box()
        search = control("combobox", "搜索默认排序").bounding_box()
        if width < 500:
            assert search["y"] >= home["y"] + 48
        else:
            assert home["y"] == search["y"] and home["x"] + home["width"] < search["x"]
        # One transparent seam, not a rule on a shared fill, in both orientations.
        seam = control("combobox", "首页默认排序").evaluate("""el => {
            const first = el.closest(".m3-row"), second = first.nextElementSibling;
            const a = first.getBoundingClientRect(), b = second.getBoundingClientRect();
            const left = getComputedStyle(first), right = getComputedStyle(second);
            const inside = b.left > a.left ? [left.borderTopRightRadius, right.borderTopLeftRadius]
                                           : [left.borderBottomLeftRadius, right.borderTopLeftRadius];
            return [Math.max(b.left - a.right, b.top - a.bottom), left.borderTopLeftRadius, ...inside];
        }""")
        assert seam == [2, "16px", "4px", "4px"], seam
        expect(control("button", "选择默认收藏夹")).to_be_visible()
        expect(control("switch", "有人回复我")).to_be_disabled()
        expect(control("switch", "并行加载")).to_be_enabled()
        # At the page end, reversing the panel must not leave the footer chasing each resize.
        if motion != "off":
            samples = control("button", "图片与视频画质").evaluate("""async button => {
                const panel = document.getElementById(button.getAttribute("aria-controls"));
                const main = button.closest("main"), footer = main.querySelector(".page-end");
                const frame = () => new Promise(requestAnimationFrame);
                const rows = panel.firstElementChild;
                const sample = () => ({
                    height: panel.offsetHeight, rowsClipped: rows.clientHeight < rows.scrollHeight,
                    held: main.hasAttribute("data-follow-height-running"),
                    chasing: footer.getAnimations().some(a => a.id === "page-end"),
                });
                main.scrollTop = main.scrollHeight;
                await frame();
                const poses = [];
                for (let i = 0; i < 2; i++) {
                    button.click();
                    await frame();
                    await frame();
                    const run = panel.getAnimations().find(a => a.transitionProperty === "grid-template-rows");
                    run.pause();
                    run.currentTime = run.effect.getComputedTiming().endTime * 0.15;
                    await frame();
                    poses.push(sample());
                }
                const runs = panel.getAnimations();
                for (const run of runs) run.finish();
                await Promise.allSettled(runs.map(run => run.finished));
                await frame();
                await frame();
                return [...poses, sample()];
            }""")
            opening, closing, settled = samples
            # The padded rows keep their natural height; only the outer edge clips them.
            assert opening["height"] > closing["height"] > 0 and settled["height"] == 0, samples
            assert opening["held"] and closing["held"] and not settled["held"], samples
            assert not any(s["rowsClipped"] or s["chasing"] for s in samples), samples

        quality = expand("图片与视频画质", control("combobox", "瀑布流图片大小"))
        expect(quality).to_have_css("border-bottom-left-radius", "0px")
        control("combobox", "详情页图片大小").click()
        page.get_by_role("option", name="标准（800px）", exact=True).click()
        expect(control("group", "图片与视频画质")).to_contain_text("跟随图片：800px")
        activate(quality)
        expect(quality).to_have_css("border-bottom-left-radius", "16px")
        expect(quality).to_contain_text("详情 800px")
        assert page.evaluate("localStorage.getItem('picpony_detail_image_size')") == "medium"

        for link, action in [("前往个人资料", "编辑个人资料"), ("前往绑定邮箱", "绑定邮箱")]:
            activate(control("button", link))
            expect(page).to_have_url(base + "/settings?tab=account")
            expect(control("button", action)).to_be_focused()
            expect(control("button", action)).to_be_in_viewport()
            if action == "编辑个人资料":
                activate(control("tab", "偏好"))
        uploads = control("switch", "公开我的上传")
        profile = expand("个人主页公开内容", uploads)
        expect(control("switch", "公开我的帖子")).not_to_be_checked()
        with page.expect_response(lambda res: res.url.endswith("/me/preferences") and
                                  res.request.post_data_json["settings"].get("showUploads") is False):
            uploads.click()
        activate(profile)
        expect(profile).to_have_accessible_description("公开收藏夹、评论")
        assert user["settings"]["showPosts"] is False and "detailImageSize" not in user["settings"]

        activate(control("tab", "个性化"))
        expect(page).to_have_url(base + "/settings?tab=personalise")
        expect(control("combobox", "动画效果")).to_be_enabled()
        expect(control("radiogroup", "图片详情页样式")).to_be_visible()
        gestures = expand("触控手势与切换按钮", control("switch", "下拉关闭"))
        control("switch", "左右切换按钮").click()
        expect(page.locator("html")).to_have_attribute("data-detail-mobile-step", "off")
        activate(gestures)
        expect(gestures).to_have_accessible_description("已开启：下拉关闭、滑动切换")
        assert not errors, errors
        print(f"PASS: {width}px {motion} settings, device/account state and focus", flush=True)
    finally:
        context.close()


def verify_app_bar_wait(browser, base, upstream):
    """Hold the foreground response, not a fabricated percentage or a timed screenshot."""
    for width, motion in [(1366, "standard"), (390, "standard"), (390, "reduced"), (320, "off")]:
        proxy = FixtureProxy(base, upstream)
        context = create_context(browser, base, route_handler=proxy, width=width, height=844,
                                 motion=motion, entrance_motion="off")
        try:
            page = context.new_page()
            page.set_default_timeout(10000)
            page.goto(base + "/policy", wait_until="networkidle")
            progress = page.locator("[data-app-bar] .app-bar-progress")
            wash = progress.locator(".app-bar-wash")
            expect(wash).to_have_css("opacity", "0")
            held = []
            announcements = "**/api/v1/announcements*"
            page.route(announcements, lambda route: held.append(route))
            # The route fallback can already show the wash before the messages pane starts its read.
            with page.expect_request(announcements):
                page.locator('[data-app-bar] a[href="/messages"]').click()
            page.wait_for_url("**/messages*")
            expect(progress).to_have_attribute("data-phase", "pending")
            expect(wash).to_have_css("opacity", "1")
            assert held, (width, motion, "announcement request not intercepted")
            assert wash.evaluate("""(el, move) => {
                const fill = el.firstElementChild;
                const front = getComputedStyle(fill, "::before"), echo = getComputedStyle(fill, "::after");
                const root = getComputedStyle(el), colour = document.createElement("span").style;
                colour.color = root.getPropertyValue("--md-sys-color-app-bar-loading").trim();
                const x = fill.getBoundingClientRect().left - el.getBoundingClientRect().left;
                return el.offsetHeight === 64 && root.pointerEvents === "none" &&
                    fill.offsetHeight === el.offsetHeight && getComputedStyle(fill).backgroundColor === colour.color &&
                    colour.color !== getComputedStyle(el.closest("header")).backgroundColor &&
                    (move ? x < 0 && x > -fill.offsetWidth && front.animationName !== "none" &&
                        front.width === "48px" && echo.width === "60px" &&
                        echo.animationDirection !== front.animationDirection :
                        x === 0 && echo.animationName === "none" && front.animationName === "none");
            }""", motion == "standard"), (width, motion)
            for route in held:
                proxy(route)
            if motion != "off":
                fading = progress.locator('[data-phase="finishing"]')
                expect(fading).to_have_count(1)
                # Check the real colour release. A short control fade used to flash the entire bar.
                assert fading.evaluate("""el => {
                    const fade = el.getAnimations().find(a => a.transitionProperty === "opacity");
                    if (!fade) return false;
                    const {delay, duration} = fade.effect.getTiming();
                    fade.pause();
                    const at = t => {
                        fade.currentTime = delay + duration * t;
                        return parseFloat(getComputedStyle(el).opacity);
                    };
                    const start = at(0), early = at(0.1), middle = at(0.25), late = at(0.6);
                    fade.play();
                    return duration >= 1000 && start > early && early > 0.7 && early > middle &&
                        middle > late && late > 0 && late < 0.1;
                }"""), motion
            expect(page.locator(".app-bar-progress[data-phase]")).to_have_count(0)
            expect(wash).to_have_count(1)
            expect(wash).to_have_css("opacity", "0")
        finally:
            context.close()
    print("PASS: foreground header wait, motion tiers and settled dismissal", flush=True)


def verify_mascot_dock(browser, base, upstream):
    """The transparent peek only shares the home row while the full target fits."""
    context = create_context(browser, base, route_handler=FixtureProxy(base, upstream), width=390, height=844,
                             motion="standard", entrance_motion="off", storage={"picpony_mascot_collapsed": "true"})
    try:
        page = context.new_page()
        page.set_default_timeout(10000)
        mascot = dict(id=1, name="fixture", image_url="/api/v1/mascots/images/test.png", tips="")
        page.route("**/api/v1/mascots", lambda route: route.fulfill(json=dict(enabled=True, mascots=[mascot])))
        page.goto(base + "/search?q=pony", wait_until="networkidle")
        peek = page.get_by_role("button", name="展开吉祥物")
        tabs = page.get_by_role("tablist", name="首页分区")
        expect(tabs).to_have_count(0)
        expect(peek).to_be_visible()
        assert peek.evaluate("""el => {
            const box = el.getBoundingClientRect();
            return box.width === 56 && box.height === 56 && [el, ...el.querySelectorAll("span")].every(node => {
                const style = getComputedStyle(node);
                return style.backgroundColor === "rgba(0, 0, 0, 0)" && style.boxShadow === "none";
            });
        }""")

        # Both routes have long grids: no visible footer should affect the dock.
        rest = peek.bounding_box()["y"]
        page.get_by_role("link", name="PicPony 首页", exact=True).tap()
        expect(tabs).to_be_visible()
        page.wait_for_function("""() => !document.querySelector('[data-route-transit]') &&
            document.querySelector('main [data-tab-pane=gallery] [data-masonry-id]')""")
        assert abs(peek.bounding_box()["y"] - rest) < 1, "showing the home tabs moved the mascot"

        def placement(beside):
            page.wait_for_function("""([beside, rest]) => {
                const tab = document.querySelector("[data-home-tabs] [role=tablist]").getBoundingClientRect();
                const art = document.querySelector("[data-mascot] img");
                const hit = art.closest("button").getBoundingClientRect(), rect = art.getBoundingClientRect();
                if (!beside) return hit.bottom < tab.top && rect.bottom < tab.top;
                return hit.left >= tab.right + 4 && Math.abs(hit.y - rest) < 1 &&
                    Math.abs(rect.y + rect.height / 2 - hit.y - hit.height / 2) < 1;
            }""", arg=[beside, rest])

        placement(True)
        # Simulate a wider unread badge without changing the screen width.
        tabs.evaluate('el => el.style.minWidth = "280px"')
        placement(False)
        tabs.evaluate('el => el.style.removeProperty("min-width")')
        placement(True)

        # A quick reversal must cancel the greeting, including its timeout fallback.
        collapse = page.get_by_role("button", name="收起吉祥物")
        status = page.locator("[data-mascot]").get_by_role("status")
        peek.press("Enter")
        collapse.press("Enter")
        expect(peek).to_be_focused()
        expect(page.locator("[data-mascot-dock] [data-expanding]")).to_have_count(0)
        expect(status).to_be_empty()
        placement(True)

        peek.tap()
        placement(False)
        expect(status).to_have_text("我回来啦")
        page.get_by_role("button", name="关闭吉祥物对话").click()
        collapse.press("Enter")
        expect(peek).to_be_focused()
        placement(True)
        page.go_back(wait_until="commit")
        expect(tabs).to_have_count(0)
        page.wait_for_function("""() => !document.querySelector('[data-route-transit]') &&
            document.querySelector('main [data-search-field]')""")
        assert abs(peek.bounding_box()["y"] - rest) < 1, "hiding the home tabs moved the mascot"
        page.set_viewport_size({"width": 320, "height": 844})
        page.go_forward(wait_until="commit")
        expect(tabs).to_be_visible()
        placement(False)
        print("PASS: stable mascot across routes, live home tab clearance and focus restoration", flush=True)
    finally:
        context.close()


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
        expect(page.get_by_role("note", name="开发提示")).to_have_count(0)
        assert page.locator("[data-app-bar]").evaluate("el => el.getBoundingClientRect().top") == 0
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

        page, main = visit("/block-groups")
        main.get_by_role("button", name="新建屏蔽组").click()
        dialog = page.get_by_role("dialog", name="新建屏蔽组")
        for label in ("暂无隐藏标签", "暂无遮挡标签"):
            hint = dialog.get_by_text(label, exact=True)
            expect(hint).to_be_visible()
            dx, dy = hint.evaluate("""el => {
                const well = el.closest("[data-tag-well]").getBoundingClientRect();
                const range = document.createRange();
                range.selectNodeContents(el);
                const text = range.getBoundingClientRect();
                const line = el.getBoundingClientRect();
                return [text.x + text.width / 2 - (well.x + well.width / 2),
                        line.y + line.height / 2 - (well.y + well.height / 2)];
            }""")
            assert abs(dx) <= 1 and abs(dy) <= 1, (width, label, dx, dy)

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
        verify_app_bar_wait(browser, origin, fixtures)
        verify_mascot_dock(browser, origin, fixtures)
        verify_shortcut_account_handoff(browser, origin, fixtures)
        verify_shortcuts(browser, origin, fixtures)
        verify_shortcut_reflow(browser, origin, fixtures)
        verify_shortcut_boundaries(browser, origin, fixtures)
        verify_settings(browser, origin, fixtures, 390, "reduced")
        verify_settings(browser, origin, fixtures, 1440, "standard")

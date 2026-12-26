"""Independent list surfaces, grouped comparisons and focus on the production search page."""
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright

from fixtures import GalleryFixtures, create_context
from runtime import launch_browser, output_dir, parse_runner_args


def check_menu(page, field, *, above=None):
    # A previous menu can still be finishing its inert exit.
    panel = page.locator('[role="listbox"]:not([inert])')
    expect(panel).to_be_visible()
    if above:
        page.wait_for_function("""el => {
            const menu = document.getElementById(el.getAttribute("aria-controls"));
            return menu && menu.getBoundingClientRect().bottom <= el.getBoundingClientRect().top;
        }""", arg=field.element_handle())
    page.evaluate("""async () => {
      await document.fonts.ready;
      await new Promise(requestAnimationFrame);
      const active = document.getAnimations().filter(a => a.playState === "running" &&
        a.effect.getComputedTiming().endTime < 1500);
      await Promise.allSettled(active.map(a => a.finished));
    }""")
    geometry = field.evaluate("""el => {
        const anchor = el.closest(".m3-field") || el;
        const list = document.getElementById(el.getAttribute("aria-controls"));
        const a = anchor.getBoundingClientRect(), b = list.getBoundingClientRect();
        const surface = list.querySelector("[data-list-surface]");
        const shadow = list.querySelector("[data-list-shadow]");
        const feather = getComputedStyle(shadow.parentElement);
        const ink = getComputedStyle(shadow, "::before");
        const frame = getComputedStyle(surface);
        const control = getComputedStyle(anchor.querySelector("fieldset") || anchor);
        const up = b.bottom <= a.top + 1;
        const near = up ? "Top" : "Bottom", far = up ? "Bottom" : "Top";
        const pill = anchor.dataset.shape === "pill";
        const cap = pill ? a.height / 2 : 8;
        const radius = (style, side, edge) => parseFloat(style[`border${side}${edge}Radius`]);
        const rounded = ["Left", "Right"].every(edge => {
            const free = edge === "Right" && anchor.closest(".m3-field-pair") ? 4 : cap;
            return radius(control, near, edge) === 4 && radius(control, far, edge) === free &&
                radius(frame, far, edge) === 4 && radius(frame, near, edge) === (pill ? cap : 12);
        });
        const options = [...list.querySelectorAll('[role="option"]')];
        const top = getComputedStyle(options[0]), bottom = getComputedStyle(options.at(-1));
        const compact = list.classList.contains("m3-compact-options");
        const inset = list.classList.contains("m3-select-options") ? 6 : 8;
        const outside = pill ? cap - inset : 8;
        const view = list.querySelector("[data-popover-scroller]").getBoundingClientRect();
        const gutters = [view.left-b.left, b.right-view.right, view.top-b.top, b.bottom-view.bottom];
        const even = gutters.every(gap => Math.abs(gap-inset) < 0.75);
        const step = 40;
        const dense = !compact || options.every(row => {
            const label = row.firstElementChild, check = row.querySelector("[data-option-check]");
            return row.offsetHeight === step && label.scrollWidth <= label.clientWidth + 1 &&
                label.getBoundingClientRect().right <= check.getBoundingClientRect().left;
        });
        const corners = options.every((row, i) => {
            const style = getComputedStyle(row);
            const head = up && i === 0, tail = !up && i === options.length - 1;
            return [style, getComputedStyle(row, "::before")].every(layer =>
                ["Left", "Right"].every(edge =>
                    radius(layer, "Top", edge) === (head ? outside : 4) &&
                    radius(layer, "Bottom", edge) === (tail ? outside : 4)));
        });
        const pageTop = anchor.closest("main")?.getBoundingClientRect().top ?? 0;
        const chrome = document.querySelector("[data-app-bar]").closest(".z-app-bar");
        const belowChrome = Number(getComputedStyle(list).zIndex) < Number(getComputedStyle(chrome).zIndex);
        const castOutward = new DOMMatrixReadOnly(ink.transform === "none" ? undefined : ink.transform).d === (up ? -1 : 1);
        return {dx:b.left-a.left, dw:b.width-a.width, above:up, gap:up ? a.top-b.bottom : b.top-a.bottom,
                belowChrome, castOutward,
                separate:frame.backgroundColor !== control.backgroundColor && frame.boxShadow === "none" &&
                    ink.boxShadow !== "none" && (feather.maskImage || feather.webkitMaskImage) !== "none",
                visible:b.top >= pageTop + 11 && b.bottom <= innerHeight-11,
                even, gutters, dense, step, heights:options.map(row => row.offsetHeight),
                corners, first:top.borderRadius, last:bottom.borderRadius,
                rounded,cap,frame:frame.borderRadius,control:control.borderRadius};
    }""")
    assert all(geometry[k] for k in ("belowChrome", "castOutward", "corners", "even", "dense", "separate", "rounded", "visible")), geometry
    assert above is None or above == geometry["above"], geometry
    assert all(abs(geometry[k]) < 1 for k in ("gap", "dx", "dw")), geometry


def check_reversal(field, motion):
    # Reopen during the exit, without allowing either animation to settle first.
    result = field.evaluate("""async el => {
        const frame = () => new Promise(requestAnimationFrame);
        const panel = () => document.getElementById(el.getAttribute("aria-controls"));
        el.click(); await frame();
        const list = panel();
        const rows = list?.querySelector("[role=option]");
        const surface = list.querySelector("[data-list-surface]");
        const spring = surface.getAnimations().find(a => a.effect.getKeyframes().some(k => k.transform));
        const mask = list.querySelector("[data-list-window]");
        const run = el => el.getAnimations().find(a => a.effect.getKeyframes().some(k => k.transform));
        const reveal = run(mask), counter = run(mask.querySelector(".os-slot-popover"));
        const shadow = list.querySelector("[data-list-shadow]"), shade = run(shadow);
        const rect = list.getBoundingClientRect();
        const up = list.dataset.listPosition === "above";
        let crest = 0, flat = true, contact = true, aligned = true;
        if (spring && reveal && counter && shade) {
            spring.pause(); reveal.pause(); counter.pause(); shade.pause();
            const inset = (rect.height-mask.offsetHeight)/2;
            const duration = spring.effect.getComputedTiming().duration;
            for (const t of [0.12, 0.25, 0.35, 0.4, 0.5, 0.64, 0.75, 1, 0.2]) {
                spring.currentTime = shade.currentTime = reveal.currentTime = counter.currentTime = duration * t;
                const face = surface.getBoundingClientRect();
                const cut = mask.getBoundingClientRect();
                const shadeRect = shadow.getBoundingClientRect();
                aligned &&= getComputedStyle(surface).opacity === "1" && Math.abs(shadeRect.top-face.top)<0.5;
                flat &&= Math.abs(shadeRect.height-rect.height)<0.5 && Math.abs(face.height-rect.height)<0.5;
                aligned &&= Math.abs((up ? cut.top-face.top : face.bottom-cut.bottom)-inset) < 0.5;
                aligned &&= Math.abs(rows.getBoundingClientRect().top - rect.top - inset) < 0.5;
                crest = Math.max(crest, up ? rect.top-face.top : face.bottom-rect.bottom);
                const owner = el.getBoundingClientRect();
                const target = document.elementFromPoint(owner.left + owner.width/2, owner.top + owner.height/2);
                contact &&= el.contains(target);
                contact &&= Math.abs(up ? owner.top - rect.bottom : owner.bottom - rect.top) < 0.5;
                flat &&= Math.abs(rows.getBoundingClientRect().height - rows.offsetHeight) < 0.5;
            }
        }
        el.click(); await frame();
        const held = list.inert && list.isConnected;
        el.click(); await frame();
        return {flat,contact,aligned,crest,reveal:!!(reveal && counter && shade),held,resumed: !panel().inert && panel()===list};
    }""")
    assert result["flat"] and result["reveal"] == (motion == "standard"), result
    if motion == "standard":
        assert result["contact"] and result["aligned"] and 0.5 < result["crest"] < 3, result
        assert result["held"] and result["resumed"], result
    expect(field).to_have_attribute("aria-expanded", "true")


def check_sort(page, width, out):
    sort = page.get_by_role("combobox", name="排序方式", exact=True)
    advanced = page.get_by_role("button", name="高级筛选", exact=True)
    assert abs(sort.bounding_box()["y"] - advanced.bounding_box()["y"]) < 1
    if width < 500:
        sort.tap()
    else:
        sort.click()
    check_menu(page, sort, above=False)
    menu = page.locator('[role="listbox"]:not([inert])')
    thumb = menu.locator(".os-scrollbar-vertical .os-scrollbar-handle")
    expect(thumb).to_be_visible()
    expect(menu.locator(".os-scrollbar-vertical")).to_have_css("opacity", "1")
    page.screenshot(path=out / f"sort-{width}.png")
    # Read the first layout for each scroll. CSS anchor offsets resolve after rAF;
    # waiting a second frame would hide a real lag in the measured fallback.
    if width >= 640:
        gaps = sort.evaluate("""async el => {
            const list = document.getElementById(el.getAttribute("aria-controls"));
            const host = el.closest("main"), start = host.scrollTop;
            const deltas = [];
            const native = CSS.supports("position-anchor", "--test") && CSS.supports("top", "anchor(bottom)");
            for (const dy of [6,12,19,27,32,22,12,3,0]) {
                host.scrollTop = start + dy;
                const [a,b] = await new Promise(resolve => {
                    const observer = new IntersectionObserver(entries => {
                        observer.disconnect();
                        resolve(entries.map(entry => entry.boundingClientRect));
                    });
                    observer.observe(el);
                    observer.observe(list);
                });
                if (native && list.style.top !== "anchor(bottom)") throw new Error("lost native anchor");
                deltas.push([host.scrollTop-start, b.top-a.bottom]);
            }
            return deltas;
        }""")
        assert max(v for v,_ in gaps) >= 24 and all(abs(g)<0.75 for _,g in gaps), gaps
    assert menu.get_by_role("option").evaluate_all("""rows => rows.every(row => {
        const range = document.createRange();
        range.selectNodeContents(row.firstElementChild);
        const text = range.getBoundingClientRect();
        const box = row.getBoundingClientRect();
        return row.offsetHeight === 40 &&
               text.left >= box.left && text.right <= box.right && text.height <= 24;
    })""")
    assert menu.evaluate("""el => {
        const list = el.querySelector("[data-popover-scroller]").getBoundingClientRect();
        return [...el.querySelectorAll("[role=option]")].every(row => {
            const box = row.getBoundingClientRect();
            return box.top >= list.bottom - 0.5 || box.bottom <= list.bottom + 0.5;
        });
    }""")
    sort.press("End")
    active = sort.get_attribute("aria-activedescendant")
    assert active
    # The keyboard can resize and pan the visual viewport without a window resize.
    sort.evaluate("""el => {
        const viewport = visualViewport;
        const top = 16;
        Object.defineProperties(viewport, {
            height: {value: el.getBoundingClientRect().bottom + 52 - top, configurable: true},
            offsetTop: {value: top, configurable: true}
        });
        viewport.dispatchEvent(new Event("resize"));
    }""")
    check_menu(page, sort, above=True)
    expect(sort).to_be_focused()
    expect(sort).to_have_attribute("aria-activedescendant", active)
    assert menu.evaluate("""el => {
        const list = el.querySelector("[data-popover-scroller]");
        const row = el.querySelector("[role=option]:last-child");
        const box = list.getBoundingClientRect(), selected = row.getBoundingClientRect();
        return el.getBoundingClientRect().top >= 27 && Math.abs(selected.bottom - box.bottom) < 1 &&
               selected.top >= box.top - 1 && list.scrollHeight > list.clientHeight;
    }""")
    page.screenshot(path=out / f"sort-keyboard-{width}.png")
    # A deliberate scroll must not snap back to the keyboard cursor.
    assert menu.evaluate("""async el => {
        const list = el.querySelector("[data-popover-scroller]");
        list.scrollTop = 0;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return list.scrollTop === 0;
    }""")
    expect(sort).to_have_attribute("aria-activedescendant", active)
    page.evaluate("""() => {
        delete visualViewport.height; delete visualViewport.offsetTop;
        visualViewport.dispatchEvent(new Event("resize"));
    }""")
    expect(menu).to_have_attribute("data-list-position", "below")
    sort.press("Escape")
    expect(page.locator("[data-list-side]")).to_have_count(0)
    page.wait_for_function("""el => ["Top", "Bottom"].every(side =>
        parseFloat(getComputedStyle(el)[`border${side}LeftRadius`]) === el.offsetHeight / 2)""", arg=sort.element_handle())


def check_touch_follow(page, field):
    # A drag outside a list is not a tap. The OS cancels its touch pointer.
    page.evaluate("""() => {
        const host = document.querySelector("main");
        window.followStart = host.scrollTop;
    }""")
    session = page.context.new_cdp_session(page)
    try:
        for i in range(13):
            session.send("Input.dispatchTouchEvent", {
                "type": "touchStart" if i == 0 else "touchMove",
                "touchPoints": [{"x": 44, "y": 615 - min(i, 9) * 5}],
            })
            page.evaluate("new Promise(requestAnimationFrame)")
        session.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
    finally:
        session.detach()
    expect(field).to_have_attribute("aria-expanded", "true")
    assert field.evaluate("""el => {
        const menu = document.getElementById(el.getAttribute("aria-controls"));
        return el.closest("main").scrollTop > window.followStart + 12 &&
               Math.abs(menu.getBoundingClientRect().top - el.getBoundingClientRect().bottom) < 1;
    }""")
    page.touchscreen.tap(44, 615)
    expect(field).to_have_attribute("aria-expanded", "false")
    page.evaluate("document.querySelector('main').scrollTop = window.followStart")
    field.tap()
    check_menu(page, field)


def exercise(browser, base, upstream, width, scheme, motion):
    gallery = GalleryFixtures(base, upstream)
    out = output_dir("fields")
    def handle(route):
        if urlparse(route.request.url).path == "/api/v1/dictionary/tags":
            tags = [dict(id=i, en=en, cn=cn, aliases=[], category="species", description="",
                         sensitive=False, restricted=False, search_count=1500-i)
                    for i, (en, cn) in enumerate([("pony", "小马"), ("pony tail", "马尾"), ("pony ears", "马耳")], 1)]
            # The sole suggestion gets the free arc only, never two rounded ends.
            return GalleryFixtures.json(route, {"tags": tags[:1] if width == 390 else tags})
        return gallery.proxy(route)
    height = {320: 568, 360: 640, 390: 844, 640: 780}.get(width, 940)
    ctx = create_context(browser, base, width=width, height=height, scheme=scheme, motion=motion, route_handler=handle)
    page = ctx.new_page()
    if width == 640:
        # Exercise the measured fallback on the same production CSS and JS.
        page.add_init_script("""const supports=CSS.supports.bind(CSS);
            CSS.supports=(...args) => args[0] !== "position-anchor" && supports(...args);""")
    page.set_default_timeout(9000)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    try:
        page.goto(base + "/search?q=pony", wait_until="networkidle")
        search = page.get_by_role("combobox", name="搜索图片", exact=True)
        search.fill("pon")
        check_menu(page, search)
        expect(page.get_by_role("listbox", name="搜索建议").get_by_role("option")).to_have_count(1 if width == 390 else 3)
        page.screenshot(path=out / f"suggestions-{width}.png")
        page.locator('[role="listbox"]:not([inert])').click(position={"x": 4, "y": 10})
        expect(search).to_be_focused()
        expect(search).to_have_attribute("aria-expanded", "true")
        assert search.evaluate("el => getComputedStyle(el.closest('.m3-field').querySelector('fieldset'),'::after').boxShadow.includes('inset')")
        search.press("Escape")
        assert search.evaluate("el => getComputedStyle(el.closest('.m3-field').querySelector('fieldset'),'::after').boxShadow.includes('inset')")
        expect(search).to_have_value("pon")
        expect(page.get_by_role("listbox")).to_have_count(0)
        check_sort(page, width, out)
        page.get_by_role("button", name="高级筛选", exact=True).click()
        form = page.get_by_role("region", name="高级筛选条件")
        expect(form).to_be_visible()
        votes = form.get_by_role("textbox", name="点赞数数值")
        score = form.get_by_role("textbox", name="净得分数值")
        op = form.get_by_role("combobox", name="净得分比较方式")
        form.screenshot(path=out / f"search-empty-{width}.png", animations="disabled")
        bounds = form.bounding_box()
        assert bounds["height"] <= (268 if bounds["width"] < 560 else 224), bounds
        choices = form.locator(".m3-field[data-choice]")
        expect(choices).to_have_count(3)
        assert choices.evaluate_all("""nodes => nodes.every(n => {
            const a = n.getBoundingClientRect(), b = nodes[0].getBoundingClientRect();
            return Math.abs(a.y-b.y)<1 && a.height===48 && n.scrollWidth <= n.clientWidth+1 &&
                n.querySelector("label > span").scrollWidth <= n.clientWidth;
        })""")
        for title in ("点赞数", "净得分"):
            group = form.get_by_role("group", name=title, exact=True)
            expect(group).to_have_count(1)
            assert group.evaluate("""group => {
                const select = group.querySelector("[role=combobox]");
                const input = group.querySelector(".m3-field > fieldset");
                const a = select.getBoundingClientRect(), b = input.getBoundingClientRect();
                const left = getComputedStyle(select), right = getComputedStyle(input);
                const label = group.querySelector("label").getBoundingClientRect();
                const hit = group.querySelector("input").getBoundingClientRect();
                return a.height === 40 && b.height === 40 && Math.abs(a.top-b.top) < 1 &&
                    left.backgroundColor === right.backgroundColor &&
                    left.backgroundColor !== getComputedStyle(group.closest(".m3-search-filters")).backgroundColor &&
                    Math.abs(label.top + label.height/2 - a.top - 20) < 1 &&
                    hit.height >= (matchMedia("(pointer:coarse)").matches ? 48 : 40) &&
                    Math.abs(b.left-a.right-2) < 0.5 && left.borderTopLeftRadius === "8px" &&
                    left.borderTopRightRadius === "4px" && right.borderTopLeftRadius === "4px" &&
                    right.borderTopRightRadius === "8px";
            }""")
        assert votes.evaluate("el => getComputedStyle(el, '::placeholder').opacity") == "1"
        clear = form.get_by_role("button", name="清除筛选")
        apply = form.get_by_role("button", name="应用并搜索")
        expect(clear).to_be_disabled()
        op.click()
        page.get_by_role("option", name="低于", exact=True).click()
        expect(clear).to_be_enabled()
        expect(apply).to_be_disabled()
        clear.click()
        expect(op).to_have_text("至少", use_inner_text=True)
        votes.fill("９００")
        expect(votes).to_have_value("900")
        score.fill("−７")
        expect(score).to_have_value("-7")
        score.fill("1234567890")
        expect(score).to_have_accessible_description("最多输入 9 位数字")
        expect(apply).to_be_disabled()
        score.press("Enter")
        assert "upvotes" not in page.url
        score.fill("-")
        score.blur()
        expect(score).to_have_accessible_description("请补全负数")
        clear.click()
        expect(score).to_have_value("")
        score.fill("-123456789")
        assert score.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
        score.fill("-7")
        op.click()
        check_menu(page, op)
        page.get_by_role("option", name="低于", exact=True).click()
        expect(op).to_have_text("低于", use_inner_text=True)
        expect(score).to_have_value("-7")
        votes.fill("100")
        rule = form.get_by_role("combobox", name="点赞数比较方式")
        expect(page.locator("[data-list-side]")).to_have_count(0)
        rule.focus()
        check_reversal(rule, motion)
        check_menu(page, rule)
        rule.press("Escape")
        expect(page.locator("[data-list-side]")).to_have_count(0)
        rule.press("ArrowDown")
        check_menu(page, rule)
        # The comparison menu belongs to the left segment only.
        assert page.locator('[role=listbox]:not([inert])').evaluate("""list => {
            const op = document.querySelector('[aria-label="点赞数比较方式"]');
            return list.getBoundingClientRect().right <= op.parentElement.querySelector("input").getBoundingClientRect().left;
        }""")
        page.screenshot(path=out / f"comparison-{width}.png")
        panel = page.locator('[role="listbox"]:not([inert])')
        panel.click(position={"x": 2, "y": 10})
        expect(rule).to_be_focused()
        expect(rule).to_have_attribute("aria-expanded", "true")
        if width > 1000:
            page.screenshot(path=out / "comparison-panel.png", clip=form.bounding_box())
        rule.press("Escape")
        rule.press("Tab")
        expect(votes).to_be_focused()
        expect(votes).to_have_value("100")
        page.wait_for_function("""el => {
            const focus = getComputedStyle(el.closest('.m3-field').querySelector('fieldset'), '::after');
            return focus.opacity === "1" && focus.boxShadow !== "none";
        }""", arg=votes.element_handle())
        # Moving into the numeric part closes the list, without submitting.
        rule.click()
        expect(rule).to_have_attribute("aria-expanded", "true")
        check_menu(page, rule)
        if width > 1000:
            page.screenshot(path=out / "comparison-pointer.png", clip=form.bounding_box())
        if width < 500:
            page.screenshot(path=out / f"comparison-pointer-{width}.png")
        votes.click()
        expect(rule).to_have_attribute("aria-expanded", "false")
        expect(votes).to_be_focused()
        media = form.get_by_role("combobox", name="媒体类型")
        caption = form.locator(".m3-field[data-choice] > label").filter(has_text="媒体类型")
        neutral = caption.evaluate("el => getComputedStyle(el).color")
        media.click()
        check_menu(page, media)
        if width == 390 and page.context.browser.browser_type.name == "chromium":
            check_touch_follow(page, media)
        accent = caption.evaluate("el => getComputedStyle(el).color")
        assert accent != neutral
        expect(page.get_by_role("listbox", name="媒体类型").get_by_role("option")).to_have_text(["全部", "动态", "静态", "视频"])
        still = page.get_by_role("option", name="静态", exact=True)
        expect(still).to_be_visible()
        assert still.evaluate("""row => {
            const style = getComputedStyle(row);
            return parseFloat(style.paddingInlineStart) >= 6 && parseFloat(style.paddingInlineEnd) >= 6;
        }""")
        assert still.bounding_box()["height"] == 40
        if width > 1000:
            clip = form.bounding_box()
            panel = page.get_by_role("listbox").bounding_box()
            clip["height"] = max(clip["height"], panel["y"] + panel["height"] - clip["y"] + 16)
            page.screenshot(path=out / "media-menu.png", clip=clip)
        if width < 500:
            page.screenshot(path=out / f"media-menu-{width}.png")
            still.tap()
        else:
            still.click()
        expect(media).to_have_text("静态")
        expect(caption).to_have_css("color", neutral)
        expect(form.get_by_role("button", name="应用并搜索")).to_be_enabled()
        expect(form.locator(".m3-field")).to_have_count(5)
        assert form.locator(".m3-field-pair [data-field-value], .m3-field[data-choice] [data-field-value]").evaluate_all(
            "els => els.every(el => el.lastElementChild.scrollWidth <= el.clientWidth + 1)")
        assert form.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
        expect(page.get_by_role("listbox")).to_have_count(0)
        media.press("Tab")
        page.keyboard.press("Shift+Tab")
        expect(media).to_be_focused()
        expect(caption).to_have_css("color", accent)
        media.blur()
        expect(caption).to_have_css("color", neutral)
        form.screenshot(path=out / f"search-group-{width}.png", animations="disabled")
        page.screenshot(path=out / f"search-{width}.png")
        if width > 1000:
            media.click()
            check_menu(page, media)
            page.set_viewport_size({"width": width, "height": 460})
            check_menu(page, media, above=True)
            page.screenshot(path=out / f"search-up-{width}.png")
            media.press("Escape")
            expect(page.get_by_role("listbox")).to_have_count(0)
            page.set_viewport_size({"width": width, "height": height})
        # Verify the narrow labels write the same complete search as the desktop menu.
        for label, option, value in [("上传时间", "过去 24 小时", "近1天"), ("宽高比", "超宽屏壁纸", "超宽")]:
            choice = form.get_by_role("combobox", name=label, exact=True)
            choice.click()
            check_menu(page, choice)
            menu = page.get_by_role("listbox", name=label, exact=True)
            # Full single-line menus fit here; no inline correction may change the end inset.
            assert menu.locator("[role=option]").count() == 5
            assert menu.evaluate("""el => {
                const view = el.querySelector("[data-popover-scroller]").getBoundingClientRect();
                return [...el.querySelectorAll("[role=option]")].every(row => {
                    const r = row.getBoundingClientRect();
                    return r.top > view.bottom-1 || r.bottom <= view.bottom+1;
                });
            }""")
            if menu.locator("[data-popover-scroller]").evaluate("el => el.scrollHeight > el.clientHeight"):
                expect(menu.locator(".os-scrollbar-vertical")).to_have_css("opacity", "1")
            assert menu.locator("[data-option-short]:visible, [data-option-detail]:visible").evaluate_all(
                """nodes => nodes.every(n => n.getBoundingClientRect().height < 23 && n.scrollWidth <= n.clientWidth + 1)""")
            menu.get_by_role("option", name=option, exact=True).click()
            expect(choice).to_have_text(value)
        form.get_by_role("button", name="应用并搜索").click()
        page.wait_for_function("""() => {
            const q = new URL(location.href).searchParams.get("q") || "";
            return ["pon", "upvotes.gte:100", "score.lt:-7", "aspect_ratio.gt:1.5",
                    "animated:false", "created_at.gte:1 days ago"].every(term => q.includes(term));
        }""")
        chips = page.get_by_role("list", name="已应用的筛选条件")
        expect(chips.get_by_role("listitem")).to_have_count(5)
        assert chips.evaluate("""async list => {
            await Promise.allSettled(list.closest(".m3-collapse").getAnimations().map(a => a.finished));
            return list.scrollWidth >= list.clientWidth && list.getBoundingClientRect().height <= 56;
        }""")
        page.screenshot(path=out / f"active-filters-{width}.png")
        if width < 500:
            expect(page.get_by_text("共 5 项", exact=True)).to_be_visible()
            assert chips.evaluate("""async el => {
                el.scrollLeft = el.scrollWidth;
                await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
                const last = el.lastElementChild.getBoundingClientRect();
                const box = el.getBoundingClientRect();
                return !el.hasAttribute("data-overflow-end") && last.left >= box.left && last.right <= box.right+1;
            }""")
            page.screenshot(path=out / f"last-filter-{width}.png")
            assert chips.evaluate("""el => {
                const box = el.getBoundingClientRect();
                return [...el.children].every(chip => {
                    const rect = chip.getBoundingClientRect();
                    const remove = getComputedStyle(chip.querySelector("button"));
                    if (rect.right <= box.left) return true;
                    if (rect.left < box.left-8) return remove.opacity === "0" && remove.pointerEvents === "none";
                    return getComputedStyle(chip).maskImage === "none" && remove.opacity === "1";
                });
            }""")
            first_remove = chips.get_by_role("button").first
            first_remove.focus()
            expect(first_remove).to_be_focused()
            expect(first_remove).to_have_css("opacity", "1")
            assert chips.evaluate("el => el.scrollLeft < 1")
        query = search.input_value()
        assert "upvotes.gte:100" in query
        expect(search).to_have_css("text-overflow", "ellipsis")
        search.focus()
        expect(search).to_have_css("text-overflow", "clip")
        expect(search).to_have_value(query)
        search.blur()
        form.get_by_role("button", name="清除筛选").click()
        page.wait_for_function("new URL(location.href).searchParams.get('q') === 'pon'")
        expect(votes).to_have_value("")
        expect(score).to_have_value("")
        if width == 360 and page.context.browser.browser_type.name == "chromium":
            # Fling a native anchor under the bar while the inert exit is still mounted.
            choice = form.get_by_role("combobox", name="上传时间", exact=True)
            choice.tap()
            check_menu(page, choice)
            result = choice.evaluate("""async el => {
                const list = document.getElementById(el.getAttribute("aria-controls"));
                const main = el.closest("main"), bar = document.querySelector("[data-app-bar]");
                const before = el.getBoundingClientRect(), edge = bar.getBoundingClientRect().bottom;
                main.scrollTop += before.bottom - edge + 36;
                await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
                const x = before.left + before.width/2;
                const under = document.elementFromPoint(x, edge - 16);
                return {bar:bar.contains(under), moved:el.getBoundingClientRect().bottom < edge,
                        kept: !list.isConnected || Number(getComputedStyle(list).zIndex) <
                            Number(getComputedStyle(bar.closest(".z-app-bar")).zIndex)};
            }""")
            assert all(result.values()), result
            expect(choice).to_have_attribute("aria-expanded", "false")
        assert not errors, errors
        print(f"PASS {width} {scheme}/{motion}: cap, spring, keyboard, compact groups, apply and reset")
    except Exception:
        page.screenshot(path=out / f"search-fail-{width}.png")
        print(errors)
        raise
    finally:
        ctx.close()


if __name__ == "__main__":
    origin, fixtures, _ = parse_runner_args()
    with sync_playwright() as pw, launch_browser(pw) as browser:
        exercise(browser, origin, fixtures, 1366, "light", "standard")
        exercise(browser, origin, fixtures, 640, "dark", "standard")
        exercise(browser, origin, fixtures, 360, "light", "standard")
        exercise(browser, origin, fixtures, 390, "dark", "reduced")
        exercise(browser, origin, fixtures, 320, "light", "off")

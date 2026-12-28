"""Compare control geometry, including the code slots, in the real production CSS."""
import sys

from playwright.sync_api import expect, sync_playwright

from runtime import launch_browser, output_dir


def check_code_input(page, slots, touch):
    mail = page.get_by_label("邮箱地址", exact=True)
    password = page.get_by_label("新密码", exact=True)
    press = page.keyboard.press

    def check(value, cursor):
        expect(slots.nth(cursor)).to_be_focused()
        actual = slots.evaluate_all("nodes => nodes.map(el => [el.value, el.tabIndex])")
        assert actual == [[value[i:i + 1], 0 if i == cursor else -1] for i in range(6)], actual

    def click_digit(index):
        slot = slots.nth(index)
        (slot.tap if touch else slot.click)(position={"x": 3, "y": 20})

    def paste(text):
        page.evaluate("""text => {
            const clipboardData = new DataTransfer();
            clipboardData.setData("text/plain", text);
            document.activeElement.dispatchEvent(new ClipboardEvent("paste", {clipboardData, bubbles: true, cancelable: true}));
        }""", text)

    # Start at the first empty digit of 258, like the reset-password form.
    press("Tab")
    expect(password).to_be_focused()
    press("Shift+Tab")
    check("258", 3)
    press("Shift+Tab")
    expect(mail).to_be_focused()
    press("Tab")
    press("ArrowRight")
    check("258", 3)
    press("ArrowLeft")
    check("258", 2)
    press("ArrowRight")
    check("258", 3)
    press("ArrowLeft")
    press("Tab")
    expect(password).to_be_focused()
    press("Shift+Tab")
    press("Backspace")
    check("25", 2)
    click_digit(5)
    check("25", 2)
    paste("3-4")
    check("2534", 4)
    for _ in range(4):
        press("Backspace")
    check("", 0)
    press("Tab")
    expect(password).to_be_focused()
    press("Shift+Tab")
    page.keyboard.type("123456")
    check("123456", 5)
    press("Shift+Tab")
    expect(mail).to_be_focused()
    press("Tab")
    check("123456", 5)
    # Retyping the selected digit still advances but should not submit the same code.
    press("ArrowLeft")
    press("5")
    check("123456", 5)

    # Correct one digit from the left edge of a filled slot, then delete and paste.
    click_digit(1)
    check("123456", 1)
    press("9")
    check("193456", 2)
    page.keyboard.type("ab")
    check("193456", 2)
    press("Delete")
    check("19456", 2)
    paste("789 012")
    check("789012", 5)
    page.keyboard.insert_text("246810")
    check("246810", 5)
    assert page.evaluate("window.completedCodes") == ["123456", "193456", "789012", "246810"]


def check_colour_picker(page, touch):
    outer = page.get_by_role("textbox", name="主题颜色", exact=True)
    initial = outer.input_value().lower()
    outer.fill("#12")
    expect(outer).to_have_attribute("aria-invalid", "true")
    expect(outer).to_have_accessible_description("请修正主题颜色")
    swatch = page.get_by_role("button", name="主题颜色（取色）")
    if touch:
        # A 48px touch target extends 4px above the painted 40px button.
        x, y, hit = swatch.evaluate("""button => {
            button.scrollIntoView({block: 'center', behavior: 'instant'});
            const box = button.getBoundingClientRect();
            const x = box.left + box.width / 2, y = box.top - 2;
            return [x, y, document.elementFromPoint(x, y)?.closest('button') === button];
        }""")
        assert hit, "The swatch clips its expanded touch target"
        page.touchscreen.tap(x, y)
    else:
        swatch.click()
    dialog = page.get_by_role("dialog", name="主题颜色")
    draft = dialog.get_by_role("textbox", name="十六进制颜色值")
    expect(draft).to_have_value(initial)
    assert not draft.get_attribute("aria-invalid")
    assert not draft.get_attribute("aria-describedby")
    draft.fill("#12")
    draft.press("Enter")
    expect(draft).to_have_attribute("aria-invalid", "true")
    expect(draft).to_have_accessible_description(dialog.get_by_role("alert").inner_text())
    draft.fill("#123456")
    draft.press("Enter")
    assert not draft.get_attribute("aria-invalid")
    dialog.get_by_role("button", name="使用此颜色").click()
    expect(outer).to_have_value("#123456")
    assert not outer.get_attribute("aria-invalid")


def check_switch_hold(page):
    control = page.get_by_role("switch", name="公开作品动态", exact=True)
    control.scroll_into_view_if_needed()
    # Hold the same physical button through the whole press; the controlled value
    # cannot change until release. The check stays full size as the disc grows.
    for checked in (True, False):
        rest = 24 if checked else 16
        assert control.is_checked() == checked
        control.hover()
        page.mouse.down()
        try:
            result = control.evaluate("""async el => {
                const track = el.nextElementSibling;
                const disc = track.querySelector("[data-switch-handle]");
                const check = track.querySelector(".switch-check");
                const sizes = [];
                let drift = 0, checkError = 0;
                const start = performance.now();
                do {
                    await new Promise(requestAnimationFrame);
                    const a = track.getBoundingClientRect(), b = disc.getBoundingClientRect();
                    const c = check.getBoundingClientRect();
                    const x = a.left + (el.checked ? 36 : 16), y = a.top + 16;
                    const offset = r => Math.max(Math.abs(r.left+r.width/2-x), Math.abs(r.top+r.height/2-y));
                    drift = Math.max(drift, offset(b), offset(c));
                    checkError = Math.max(checkError, Math.abs(c.width-16), Math.abs(c.height-16));
                    sizes.push(b.width);
                } while (performance.now() - start < 460);
                return {sizes, drift, checkError, checked: el.checked};
            }""")
            sizes = result["sizes"]
            assert result["checked"] == checked and result["drift"] < .05 and result["checkError"] < .05, result
            assert min(sizes) >= rest - .05 and max(sizes) <= 28.05 and abs(sizes[-1] - 28) < .05, result
            assert all(b >= a - .05 for a, b in zip(sizes, sizes[1:])), result
            # At fractional zoom, CSS borders are snapped to device pixels, not
            # necessarily 2 CSS pixels. Check the painted end, not the ideal centre.
            if page.context.browser.browser_type.name == "chromium":
                ends = control.evaluate("""el => {
                    const track = el.nextElementSibling, disc = track.querySelector("[data-switch-handle]");
                    const original = track.style.zoom;
                    try {
                        return [1.1, 1.25].map(zoom => {
                            track.style.zoom = zoom;
                            const a = track.getBoundingClientRect(), b = disc.getBoundingClientRect();
                            const border = parseFloat(getComputedStyle(track).borderLeftWidth) * zoom;
                            const gap = el.checked ? a.right - b.right : b.left - a.left;
                            return {error: Math.abs(gap - border), diameter: b.width / zoom};
                        });
                    } finally { track.style.zoom = original; }
                }""")
                assert all(x["error"] < .05 and abs(x["diameter"]-28) < .05 for x in ends), ends
        finally:
            page.mouse.up()
        control.evaluate("""async el => {
            const track = el.nextElementSibling;
            await new Promise(requestAnimationFrame);
            await Promise.allSettled(track.getAnimations({subtree:true}).map(a => a.finished));
        }""")
        assert control.is_checked() != checked
        width = page.locator("[data-switch-handle]").bounding_box()["width"]
        assert abs(width - (16 if checked else 24)) < .05, width


def check_interaction_contrast(page, name):
    # Check the composed background: the resting token pair alone misses a pale
    # focus state on semantic fills and a dark overlay beneath choice captions.
    name.focus()
    page.keyboard.press("Tab")
    choice = page.get_by_role("combobox", name="创作分类")
    expect(choice).to_be_focused()
    assert choice.evaluate("""button => {
        const ring = getComputedStyle(button.parentElement.querySelector("fieldset"), "::after");
        return ring.opacity === "1" && getComputedStyle(button, "::before").opacity === "0";
    }""")
    actions = page.locator("[data-contrast-check] button")
    expect(actions).to_have_count(3)
    for button in actions.all():
        button.focus()
        assert button.evaluate("""b => {
            const css = getComputedStyle(b), layer = getComputedStyle(b, "::before");
            const rgb = s => s.match(/[0-9.]+/g).slice(0, 3).map(Number);
            const luminance = channels => channels.map(c => c / 255)
                .map(c => c <= .04045 ? c/12.92 : ((c+.055)/1.055)**2.4)
                .reduce((sum, c, i) => sum + c * [.2126, .7152, .0722][i], 0);
            const alpha = Number(layer.opacity), tint = rgb(layer.backgroundColor);
            const fill = rgb(css.backgroundColor).map((v, i) => v + (tint[i] - v) * alpha);
            return alpha > 0 && (luminance(rgb(css.color)) + .05) / (luminance(fill) + .05) >= 4.5;
        }"""), button.inner_text()


def exercise(browser, origin, width, scheme):
    height = {320: 568, 360: 640, 390: 844}.get(width, 940)
    page = browser.new_page(viewport={"width": width, "height": height}, color_scheme=scheme, has_touch=width < 500)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    try:
        page.goto(origin, wait_until="networkidle")
        if scheme == "dark":
            page.evaluate("document.documentElement.classList.add('dark')")
        assert not errors, errors
        name = page.get_by_role("textbox", name="昵称", exact=True)
        expect(name).to_be_visible()
        page.evaluate("document.fonts.ready")
        assert not errors, errors
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        assert page.locator("section").evaluate_all("""sections => sections.every(s => {
            const right = s.getBoundingClientRect().right - parseFloat(getComputedStyle(s).paddingRight);
            return [...s.querySelectorAll(".m3-field, .m3-field-surface")].every(n => n.getBoundingClientRect().right <= right + 1);
        })""")
        surfaces = page.locator(".m3-field[data-labelled] > fieldset, .m3-field-surface")
        styles = surfaces.evaluate_all("""nodes => nodes.map(n => {
            const css = getComputedStyle(n);
            const ring = getComputedStyle(n, "::after");
            return [css.backgroundColor,css.borderRadius,css.borderWidth,css.boxShadow,
                    ring.borderWidth,ring.opacity];
        })""")
        assert len(styles) >= 12 and all(s == styles[0] for s in styles), styles
        assert styles[0][1:] == ["8px", "0px", "none", "0px", "0"], styles[0]
        field_height = 48 if width < 640 else 56
        assert page.locator(".m3-field[data-labelled]:not([data-multiline]), .m3-field-surface").evaluate_all(
            "(nodes, height) => nodes.every(n => n.offsetHeight === height)", field_height
        )
        assert page.locator("[data-field-support]").evaluate_all("""nodes => nodes.every(n => {
            const rect = n.getBoundingClientRect(), field = n.previousElementSibling.getBoundingClientRect();
            const inset = innerWidth < 640 ? "12px" : "16px";
            return Math.abs(rect.top-field.bottom-4) < 1 && getComputedStyle(n).paddingLeft === inset;
        })""")
        search = page.get_by_role("searchbox", name="搜索作品")
        assert search.bounding_box()["height"] == field_height
        assert page.locator(".m3-field > input:not([data-size=sm])").evaluate_all("""nodes =>
            nodes.filter(n => !n.closest('[data-size=sm]')).every(n => parseFloat(getComputedStyle(n).fontSize) >= 16)""")
        assert page.get_by_role("searchbox", name="筛选作者").bounding_box()["height"] == 40
        sort = page.get_by_role("combobox", name="排序")
        assert sort.bounding_box()["height"] == 40
        assert sort.locator("[data-field-value] > span:not([aria-hidden])").evaluate("el => el.scrollWidth <= el.clientWidth + 1")
        check_interaction_contrast(page, name)
        code = page.get_by_role("group", name="验证码")
        expect(code).to_have_accessible_description("请输入收到的六位数字")
        slots = code.locator("input")
        slots.nth(3).focus()
        active = page.locator(".m3-field-surface").evaluate_all(
            "nodes => nodes.map(n => getComputedStyle(n, '::after').opacity)"
        )
        assert active == ["0", "0", "0", "1", "0", "0"], active
        assert slots.nth(3).evaluate("el => getComputedStyle(el.parentElement, '::after').boxShadow !== 'none'")
        page.locator("main").screenshot(path=output_dir("fields") / f"{scheme}-{width}.png", caret="hide")
        check_code_input(page, slots, width < 500)
        mail = page.get_by_label("邮箱地址", exact=True)
        expect(mail).to_have_accessible_description("请填写完整的邮箱地址")
        expect(mail).to_have_attribute("aria-invalid", "true")
        mail.fill("cloud@example.test")
        expect(mail).to_have_accessible_description("用于接收验证码")
        assert not mail.get_attribute("aria-invalid")
        search.fill("云朵")
        search.press("Escape")
        expect(search).to_have_value("")
        expect(search).to_be_focused()
        sort.click()
        menu = page.get_by_role("listbox", name="排序")
        expect(menu).to_be_visible()
        assert sort.evaluate("""el => {
            const panel = document.getElementById(el.getAttribute("aria-controls"));
            const a = el.getBoundingClientRect(), b = panel.getBoundingClientRect();
            const gap = Math.max(b.top - a.bottom, a.top - b.bottom);
            return Math.abs(gap) < 1 && Math.abs(a.width - b.width) < 1 &&
                   getComputedStyle(panel.querySelector("[data-list-surface]")).backgroundColor !== getComputedStyle(el).backgroundColor;
        }""")
        sort.press("Escape")
        expect(menu).to_have_count(0)
        expect(sort).to_be_focused()
        check_colour_picker(page, width < 500)
        if width >= 500:
            for tier in (["standard", "off"] if scheme == "light" else ["reduced"]):
                page.evaluate("tier => document.documentElement.dataset.motion = tier", tier)
                check_switch_hold(page)
            page.evaluate("document.documentElement.dataset.motion = 'off'")
        page.emulate_media(forced_colors="active")
        name.focus()
        assert name.evaluate("el => getComputedStyle(el.parentElement.querySelector('fieldset')).outlineWidth") == "2px"
        slots.nth(1).focus()
        assert slots.nth(1).evaluate("el => getComputedStyle(el.parentElement).outlineWidth") == "2px"
        assert not errors, errors
        print(f"PASS {scheme} {width}: {len(styles)} field surfaces, labels, validation, code, search, colour picker, forced focus")
    finally:
        page.close()


if __name__ == "__main__":
    with sync_playwright() as pw, launch_browser(pw) as browser:
        for width, scheme in [(960, "light"), (960, "dark"), (390, "light"), (320, "dark")]:
            exercise(browser, sys.argv[1], width, scheme)

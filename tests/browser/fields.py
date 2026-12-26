"""Compare control geometry, including the code slots, in the real production CSS."""
import sys

from playwright.sync_api import expect, sync_playwright

from runtime import launch_browser, output_dir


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


def exercise(browser, origin, width, scheme):
    height = {320: 568, 360: 640, 390: 844}.get(width, 940)
    page = browser.new_page(viewport={"width": width, "height": height}, color_scheme=scheme, has_touch=width < 500)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    try:
        page.goto(origin)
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
        slots = page.get_by_role("group", name="验证码").locator("input")
        slots.nth(3).focus()
        active = page.locator(".m3-field-surface").evaluate_all(
            "nodes => nodes.map(n => getComputedStyle(n, '::after').opacity)"
        )
        assert active == ["0", "0", "0", "1", "0", "0"], active
        assert slots.nth(3).evaluate("el => getComputedStyle(el.parentElement, '::after').boxShadow !== 'none'")
        page.locator("main").screenshot(path=output_dir("fields") / f"{scheme}-{width}.png", caret="hide")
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
        page.emulate_media(forced_colors="active")
        name.focus()
        assert name.evaluate("el => getComputedStyle(el.parentElement.querySelector('fieldset')).outlineWidth") == "2px"
        assert not errors, errors
        print(f"PASS {scheme} {width}: {len(styles)} field surfaces, labels, validation, code, search, colour picker, forced focus")
    finally:
        page.close()


if __name__ == "__main__":
    with sync_playwright() as pw, launch_browser(pw) as browser:
        for width, scheme in [(960, "light"), (960, "dark"), (390, "light"), (320, "dark")]:
            exercise(browser, sys.argv[1], width, scheme)

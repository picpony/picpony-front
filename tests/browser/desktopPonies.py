"""Exercise the production sandbox and the chooser with static local sprite fixtures."""

import json
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from fixtures import ADMIN_USER, DEFAULT_STORAGE, FixtureProxy
from runtime import launch_browser, output_dir, parse_runner_args


CATALOG = [
    ("暮光闪闪", "twilight_sparkle"), ("云宝黛西", "rainbow_dash"),
    ("小蝶", "fluttershy"), ("萍琪派", "pinkie_pie"),
    ("瑞瑞", "rarity"), ("苹果杰克", "applejack"),
    ("露娜公主", "princess_luna"), ("塞拉斯蒂娅公主", "princess_celestia"),
]
SPRITE = Path(__file__).resolve().parents[2] / "public/companions/previews/841ecd7a6a9026fa.png"
LINE = "你好，今天想一起去哪里？"


def config(name):
    # A stationary behaviour makes the distance travelled depend only on the pointer.
    ini = f"Name,{name}\nBehavior,stand,1,60,60,0,stand.png,stand.png,None\nSpeak,{LINE}"
    return dict(name=name, ini=ini, baseurl="/api/v1/ponies/assets/test/")


def verify_pointer(page, layer, target, capture):
    frame = page.frame_locator("[data-desktop-ponies] iframe")
    sprite = frame.locator("#browser-ponies > img").first
    sprite.evaluate("""() => {
      BrowserPonies.setSpeakProbability(0);
      const pony = BrowserPonies.ponies()['暮光闪闪'].instances[0];
      pony.setPosition({x: 320, y: 240});
    }""")
    # Wait for the frame’s rect message before moving the pointer to the fixture.
    target.focus()
    expect(target).to_have_css("transform", sprite.evaluate("el => `matrix(1, 0, 0, 1, ${el.offsetLeft}, ${el.offsetTop})`"))
    target.press("Escape")
    box = sprite.bounding_box()
    x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    page.mouse.move(x, y)
    expect(target).to_have_attribute("data-active", "")
    page.mouse.down()
    expect(sprite).to_have_attribute("data-pose", "pressed")
    page.mouse.move(x + 3, y + 1)
    page.mouse.up()
    expect(layer.get_by_role("status")).to_contain_text(LINE)
    expect(target).not_to_be_focused()
    bubble = frame.locator("[data-pony-speech]")
    page.mouse.click(x, y)
    expect(bubble).to_have_count(1)
    if capture:
        bubble.evaluate("el => Promise.all(el.getAnimations().map(a => a.finished))")
        page.screenshot(path=output_dir("ponies") / "speech.png")
    for offset, distance in [(0, 100), (18, -56)]:
        start = sprite.evaluate("el => el.offsetLeft")
        page.mouse.move(x + offset, y)
        page.mouse.down()
        page.mouse.move(x + offset + distance, y)
        expect(sprite).to_have_attribute("data-pose", "dragging")
        page.mouse.up()
        expect(sprite).not_to_have_attribute("data-pose", "dragging")
        assert sprite.evaluate("el => el.offsetLeft") == start + distance
        x += distance
    page.mouse.move(x, y)
    expect(target).to_have_attribute("data-active", "")
    page.mouse.down()
    page.mouse.move(x + 24, y)
    expect(sprite).to_have_attribute("data-pose", "dragging")
    page.evaluate("window.dispatchEvent(new Event('blur'))")
    page.mouse.up()
    expect(sprite).to_have_attribute("data-pose", "")
    page.mouse.move(0, 0)
    expect(target).to_have_css("pointer-events", "none")
    target.focus()
    start = sprite.evaluate("el => el.offsetLeft")
    target.press("ArrowRight")
    expect(sprite).to_have_css("left", f"{start + 16}px")
    target.press("Enter")
    sprite.evaluate("() => BrowserPonies.ponies()['暮光闪闪'].random_speeches.length = 0")
    target.press("Space")
    expect(bubble).to_have_text("暮光闪闪")
    expect(bubble).to_have_count(1)
    target.press("Escape")
    expect(target).not_to_be_focused()


def verify(browser, base, upstream, motion, width, capture):
    user = dict(ADMIN_USER, csrfToken="fixture-csrf", settings={}, settings_revision=1)
    # Playwright injects its worker blocker and create_context injects localStorage into every
    # frame. Neither API exists in the opaque-origin sandbox. Seed the top document only.
    mobile = width < 500
    context = browser.new_context(viewport={"width": width, "height": 900}, has_touch=mobile,
                                  is_mobile=mobile and browser.browser_type.name != "firefox",
                                  color_scheme="dark" if mobile else "light")
    context.route("**/*", FixtureProxy(base, upstream))
    storage = dict(DEFAULT_STORAGE, user_info=json.dumps(user), picpony_motion=motion, picpony_entrance_motion="off")
    context.add_init_script(f"if (top === self) Object.assign(localStorage, {json.dumps(storage)})")
    try:
        page = context.new_page()
        page.set_default_timeout(10000)
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        chosen = [CATALOG[0][0]]
        writes = []

        def lineup(route):
            if route.request.method == "PUT":
                chosen[:] = route.request.post_data_json["ponies"]
                writes.append(list(chosen))
            route.fulfill(json={"ponies": chosen})

        page.route("**/api/v1/me", lambda route: route.fulfill(json={"user": user}))
        page.route("**/api/v1/me/ponies*", lineup)
        page.route("**/api/v1/ponies*", lambda route: route.fulfill(json={
            "enabled": True, "ponies": [dict(name=name, path=path) for name, path in CATALOG]}))
        page.route("**/api/v1/ponies/configs*", lambda route: route.fulfill(json={
            "configs": [config(name) for name in route.request.post_data_json["names"]]}))
        page.route("**/api/v1/ponies/assets/**", lambda route: route.fulfill(path=SPRITE, content_type="image/png"))
        page.goto(base + "/settings?tab=personalise", wait_until="networkidle")
        section = page.get_by_role("region", name="桌面小马", exact=True)
        cards = section.get_by_role("group", name="桌面小马角色")
        expect(cards.locator("button")).to_have_count(8)
        section.evaluate("el => el.scrollIntoView({block: 'center', behavior: 'instant'})")
        assert page.locator("main").evaluate("el => el.scrollWidth <= el.clientWidth + 1")
        assert cards.evaluate("""el => Array.from(el.querySelectorAll('button')).every(button => {
            const mark = button.querySelector('svg').getBoundingClientRect();
            const image = button.querySelector('img').getBoundingClientRect();
            return image.top >= mark.bottom || image.right <= mark.left;
        })""")
        layer = page.locator("[data-desktop-ponies]")
        hide = section.get_by_role("button", name="暂时隐藏桌面小马")
        if motion == "standard":
            target = layer.locator("button[data-placed]")
            expect(target).to_have_count(1)
            if mobile:
                target.focus()
                expect(target).to_have_css("pointer-events", "none")
                target.press("Escape")
            else:
                verify_pointer(page, layer, target, capture)
            hide.click()
            expect(layer).to_be_hidden()
            expect(layer).to_have_attribute("inert", "")
        else:
            expect(layer).to_have_count(0)
            expect(hide).to_have_count(0)
            expect(section).to_contain_text("桌面小马暂停显示")

        card = cards.get_by_role("button", name="小蝶", exact=True)
        if mobile:
            card.tap()
        else:
            card.click()
        expect(card).to_have_attribute("aria-pressed", "true")
        expect(section.get_by_text("已保存", exact=True)).to_be_visible()
        mark = card.locator("svg").first
        expect(mark).to_have_css("opacity", "1")
        expect(mark).to_have_css("transform", "none")
        assert writes == [["暮光闪闪", "小蝶"]]
        if motion != "standard":
            expect(section).to_contain_text("桌面小马暂停显示")
        if capture:
            section.evaluate("el => el.scrollIntoView({block: 'start', behavior: 'instant'})")
            page.screenshot(path=output_dir("ponies") / f"chooser-{width}-{motion}.png")
        slot = section.get_by_role("button", name="移除 小蝶")
        if mobile:
            box = slot.bounding_box()
            assert min(box["width"], box["height"]) >= 48
        section.get_by_role("button", name="只看已选").click()
        expect(cards.locator("button")).to_have_count(2)
        card.press("Enter")
        expect(cards.get_by_role("button", name="暮光闪闪", exact=True)).to_be_focused()
        expect(slot).to_have_count(0)
        page.keyboard.press("Enter")
        expect(section.get_by_label("搜索桌面小马")).to_be_focused()
        if motion == "standard":
            expect(section.get_by_text("已保存", exact=True)).to_be_visible()
            expect(layer.locator("button")).to_have_count(0)
            # The stationary sprite never left the paused engine, but its host button was removed.
            section.get_by_role("button", name="查看全部角色").click()
            cards.get_by_role("button", name="暮光闪闪", exact=True).click()
            expect(section.get_by_text("已保存", exact=True)).to_be_visible()
            section.get_by_role("button", name="显示桌面小马").click()
            expect(layer).to_be_visible()
            expect(layer.locator("button[data-placed]")).to_have_count(1)
            hide.click()
            expect(layer).to_be_hidden()
            card.click()
            expect(section.get_by_text("已保存", exact=True)).to_be_visible()
            page.get_by_role("tab", name="偏好", exact=True).click()
            expect(layer).to_be_visible()
            expect(layer.locator("button[data-placed]")).to_have_count(2)
            assert writes == [["暮光闪闪", "小蝶"], [], ["暮光闪闪"], ["暮光闪闪", "小蝶"]]
        assert not errors, errors
        print(f"PASS: desktop ponies {width}px {motion}", flush=True)
    finally:
        context.close()


if __name__ == "__main__":
    origin, fixtures, args = parse_runner_args()
    with sync_playwright() as pw, launch_browser(pw) as browser:
        for mode, viewport in [("standard", 1440), ("standard", 375), ("reduced", 1440), ("off", 320)]:
            verify(browser, origin, fixtures, mode, viewport, "--capture" in args)

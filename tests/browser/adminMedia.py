"""Production UI against isolated admin fixtures. No account or external media needed."""
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright

from fixtures import ADMIN_USER, FixtureProxy, GalleryFixtures, create_context
from runtime import launch_browser, output_dir, parse_runner_args


def exercise(browser, base, upstream, width, scheme, motion):
    proxy = FixtureProxy(base, upstream)
    control = dict(method=None, usedBytes=12_000_000_000, limitBytes=100_000_000_000,
                   untilMs=1811779200000, version=0)
    stored = dict(global_api_route_policy="auto", global_api_third_party_urls=[],
                  global_api_third_party_url="", global_api_third_party_pass_api_key=False,
                  global_api_third_party_history=[], relay_origin_previous_policy=None,
                  global_force_media_acceleration=False, media_control=control, revision=27)
    writes, errors, reads = [], [], []

    def route(intercept):
        req = intercept.request
        if urlparse(req.url).path != "/api/v1/admin/api-route-policy":
            return proxy(intercept)
        if req.method == "GET":
            reads.append(req.url)
            return GalleryFixtures.json(intercept, stored)
        assert req.method == "PUT"
        headers = req.all_headers()
        assert headers.get("idempotency-key") and headers.get("x-csrf-token")
        payload = req.post_data_json
        writes.append(payload)
        patch = payload["media_control"]
        assert patch["untilMs"] == control["untilMs"] and patch["version"] == control["version"]
        control.update(version=control["version"] + 1, method=patch["method"])
        if "limitBytes" in patch:
            control["limitBytes"] = patch["limitBytes"]
        if "usage" in patch:
            control["usedBytes"] += patch["usage"]["to"] - patch["usage"]["from"]
        stored.update(global_force_media_acceleration=payload["force_media_acceleration"],
                      global_forced_media_method=control["method"], revision=stored["revision"] + 1)
        GalleryFixtures.json(intercept, {**stored, "success": True})

    context = create_context(browser, base, width=width, height=900, scheme=scheme, motion=motion,
                             user={**ADMIN_USER, "csrfToken": "fixture"}, route_handler=route)
    page = context.new_page()
    page.set_default_timeout(10000)
    page.on("pageerror", lambda err: errors.append(str(err)))
    out = output_dir("admin-media")
    button = lambda name: page.get_by_role("button", name=name, exact=True)
    radio = lambda name: page.get_by_role("radio", name=name, exact=True)
    settings = page.get_by_role("region", name="香港中转流量")
    force = page.get_by_role("switch", name="强制使用媒体加速线路", exact=True)
    def save(expected):
        before = len(reads)
        button("保存线路设置").click()
        dialog = page.get_by_role("dialog").or_(page.get_by_role("alertdialog"))
        expect(dialog).to_contain_text(expected)
        with page.expect_response(lambda r: r.request.method == "GET" and r.url.endswith("/admin/api-route-policy")):
            dialog.get_by_role("button", name="确认", exact=True).click()
        expect(dialog).to_be_hidden()
        assert len(reads) == before + 1
        print("PASS confirmation:", expected, flush=True)

    try:
        page.goto(base + "/admin?tab=routes", wait_until="networkidle")
        expect(settings).to_contain_text("剩余 88 GB")
        control["usedBytes"] += 340_000_000
        button("刷新用量").click()
        expect(settings).to_contain_text("12.34 GB")
        expect(settings).to_contain_text("剩余 87.66 GB")
        expect(settings.get_by_role("progressbar")).to_have_attribute("aria-valuenow", "12")
        expect(force).not_to_be_checked()
        expect(radio("香港中转")).to_have_count(0)
        assert len(reads) == 2 and not writes
        candidates = page.get_by_role("textbox", name="第三方候选地址")
        expect(candidates).to_have_count(0)
        button("第三方备用线路").click()
        expect(candidates).to_be_visible()
        button("第三方备用线路").click()
        expect(candidates).to_have_count(0)
        force.click()
        expect(radio("Cloudflare")).to_be_checked()
        page.locator("label").filter(has=radio("香港中转")).click()
        expect(radio("香港中转")).to_be_checked()
        button("调整流量").click()
        limit = page.get_by_role("textbox", name="每月额度（GB）")
        used = page.get_by_role("textbox", name="校准本月已用（GB）")
        expect(limit).to_have_value("100")
        limit.fill("30")
        button("取消调整").click()
        expect(limit).to_have_count(0)
        button("调整流量").click()
        expect(limit).to_have_value("100")
        limit.fill("-12")
        button("保存线路设置").click()
        expect(settings).to_contain_text("请输入 0 至 1000")
        assert not writes
        limit.fill("80.25")
        used.fill("12.5")
        button("保存线路设置").scroll_into_view_if_needed()
        page.evaluate("document.fonts.ready")
        page.get_by_role("form", name="线路设置").screenshot(path=out / f"admin-{width}.png", animations="disabled")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        save("全站使用香港中转")
        expect(settings).to_contain_text("12.5 GB")
        expect(settings).to_contain_text("剩余 67.75 GB")
        expect(radio("香港中转")).to_be_checked()
        assert writes[0]["media_control"]["usage"] == {"from": 12_340_000_000, "to": 12_500_000_000}
        page.locator("label").filter(has=radio("Cloudflare")).click()
        button("调整流量").click()
        limit.fill("0")
        save("暂停香港中转")
        expect(settings).to_contain_text("已暂停")
        assert writes[1]["media_control"]["method"] == "worker" and "usage" not in writes[1]["media_control"]
        force.click()
        expect(radio("香港中转")).to_have_count(0)
        save("按个人设置")
        assert writes[2]["media_control"]["method"] is None and not writes[2]["force_media_acceleration"]
        expect(force).not_to_be_checked()
        page.goto(base + "/settings", wait_until="networkidle")
        toggle = page.get_by_role("switch", name="媒体加速", exact=True)
        toggle.click()
        expect(page.get_by_role("combobox", name="媒体加速方式")).to_be_visible()
        row = page.locator(".m3-row").filter(has_text="媒体线路测速")
        expect(row).to_contain_text("当前：Cloudflare")
        expect(row).not_to_contain_text("Worker A")
        expect(row).not_to_contain_text("本月额度")
        page.get_by_role("button", name="重新检测", exact=True).scroll_into_view_if_needed()
        page.wait_for_function("""() => {
          const method = document.querySelector('[role="combobox"][aria-label="媒体加速方式"]');
          return method && !method.closest('.m3-collapse').getAnimations().some(a => a.playState === 'running');
        }""")
        section = page.get_by_role("button", name="重新检测", exact=True).locator("xpath=ancestor::section[1]")
        section.screenshot(path=out / f"settings-{width}.png", animations="disabled")
        assert not errors, errors
        print(f"PASS {width} {motion} · quota, correction, pin, zero, release, settings", flush=True)
    except Exception:
        page.screenshot(path=out / f"failure-{width}.png")
        print("Page errors:", errors, flush=True)
        raise
    finally:
        context.close()


with sync_playwright() as engine, launch_browser(engine) as browser:
    base, upstream, _ = parse_runner_args()
    exercise(browser, base, upstream, 1280, "light", "standard")
    exercise(browser, base, upstream, 390, "dark", "off")

"""Production UI against isolated admin fixtures. No account or external media needed."""
import os
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright

from fixtures import ADMIN_USER, FixtureProxy, GalleryFixtures, create_context
from runtime import launch_browser, output_dir, parse_runner_args


def apply_traffic(meter, change):
    assert change["untilMs"] == meter["untilMs"] and change["version"] == meter["version"]
    meter["version"] += 1
    if "limitBytes" in change:
        meter["limitBytes"] = change["limitBytes"]
    if "usage" in change:
        meter["usedBytes"] += change["usage"]["to"] - change["usage"]["from"]


def exercise(browser, base, upstream, width, scheme, motion):
    proxy = FixtureProxy(base, upstream)
    control = dict(method=None, usedBytes=12_000_000_000, limitBytes=100_000_000_000,
                   untilMs=1811779200000, version=0,
                   taiwan=dict(usedBytes=5_000_000_000, limitBytes=20_000_000_000,
                               untilMs=1814371200000, version=9))
    stored = dict(global_api_route_policy="auto", global_api_third_party_urls=[],
                  global_api_third_party_url="",
                  global_api_third_party_history=[], relay_origin_previous_policy=None,
                  global_force_media_acceleration=False, media_control=control, revision=27)
    writes, errors, reads = [], [], []
    partial = False
    policy_reads = []

    def route(intercept):
        req = intercept.request
        if partial and urlparse(req.url).path == "/api/v1/routing-policy":
            policy_reads.append(req.url)
            return GalleryFixtures.json(intercept, {"policy": {"api_policy": "auto",
                "force_media_acceleration": True, "forced_media_method": control["method"]}})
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
        apply_traffic(control, patch)
        control["method"] = patch["method"]
        if "taiwan" in patch and not partial:
            apply_traffic(control["taiwan"], patch["taiwan"])
        stored.update(global_force_media_acceleration=payload["force_media_acceleration"],
                      global_forced_media_method=control["method"], revision=stored["revision"] + 1)
        if partial:
            return GalleryFixtures.json(intercept, {"error": {"code": "MEDIA_UNCONFIRMED",
                "message": "全站线路已保存，台湾中转流量未确认。请刷新后核对，勿重复提交"}}, status=409)
        GalleryFixtures.json(intercept, {**stored, "success": True})

    context = create_context(browser, base, width=width, height=900, scheme=scheme, motion=motion,
                             user={**ADMIN_USER, "csrfToken": "fixture"}, route_handler=route)
    page = context.new_page()
    page.set_default_timeout(10000)
    page.on("pageerror", lambda err: errors.append(str(err)))
    out = output_dir("admin-media")
    button = lambda name: page.get_by_role("button", name=name, exact=True)
    radio = lambda name: page.get_by_role("radio", name=name, exact=True)
    local_meter = page.get_by_role("region", name="香港中转流量")
    remote_meter = page.get_by_role("region", name="台湾中转流量")
    force = page.get_by_role("switch", name="强制使用媒体加速线路", exact=True)

    def save(*expected):
        before, sent = len(reads), len(writes)
        button("保存线路设置").click()
        dialog = page.get_by_role("dialog").or_(page.get_by_role("alertdialog"))
        for detail in expected:
            expect(dialog).to_contain_text(detail)
        with page.expect_response(lambda r: r.request.method == "GET" and r.url.endswith("/admin/api-route-policy")):
            dialog.get_by_role("button", name="确认", exact=True).click()
        expect(dialog).to_be_hidden()
        assert len(reads) == before + 1 and len(writes) == sent + 1
        print("PASS confirmation:", expected, flush=True)
        return writes[-1]["media_control"]

    try:
        page.goto(base + "/admin?tab=routes", wait_until="networkidle")
        expect(local_meter).to_contain_text("剩余 88 GB")
        if os.environ.get("NEXT_PUBLIC_PICPONY_MEDIA_RELAY_ORIGIN"):
            expect(remote_meter).to_be_visible()
        configured = remote_meter.count() == 1
        if configured:
            expect(remote_meter).to_contain_text("剩余 15 GB")
            expect(remote_meter.get_by_role("progressbar")).to_have_attribute("aria-valuenow", "25")
            expect(remote_meter).to_contain_text("07/01")
            expect(local_meter).to_contain_text("06/01")
        control["usedBytes"] += 340_000_000
        button("刷新用量").click()
        expect(local_meter).to_contain_text("12.34 GB")
        expect(local_meter).to_contain_text("剩余 87.66 GB")
        expect(local_meter.get_by_role("progressbar")).to_have_attribute("aria-valuenow", "12")
        expect(force).not_to_be_checked()
        expect(radio("香港中转")).to_have_count(0)
        assert len(reads) == 2 and not writes
        candidates = page.get_by_role("textbox", name="第三方候选地址")
        expect(candidates).to_have_count(0)
        button("第三方备用线路").click()
        expect(candidates).to_be_visible()
        previous = candidates.input_value()
        health_calls = []

        def health_route(route):
            req = route.request
            health_calls.append(req.url)
            assert req.method == "GET" and req.url.endswith("/api/v1/json/search/images?q=pony&per_page=1")
            assert not {"authorization", "cookie", "x-csrf-token", "referer"}.intersection(req.all_headers())
            headers = {"access-control-allow-origin": "*"}
            host = urlparse(req.url).hostname
            if host == "healthy.example":
                return route.fulfill(status=200, headers=headers, json={"images": [{"id": 7}], "total": 1})
            if host == "html.example":
                return route.fulfill(status=200, headers=headers, content_type="text/html", body="Not an API")
            if host == "broken.example":
                return route.fulfill(status=200, headers=headers, json={"images": [False], "total": 1})
            if host == "pause.example":
                return route.fulfill(status=501, headers=headers, json={})
            return route.fulfill(status=503, headers=headers, json={})

        hosts = ["healthy.example:40443", "unhealthy.example:9443", "html.example", "broken.example", "pause.example"]
        for host in hosts:
            page.route(f"https://{host}/**", health_route)
        results = page.get_by_role("list", name="线路测试结果")
        candidates.fill("http://healthy.example")
        button("测试链接").click()
        expect(results).to_contain_text("请填写有效的 HTTPS")
        assert not health_calls
        candidates.fill("\n".join(f"https://{h}" for h in hosts) + "\nhttps://healthy.example:40443/")
        expect(results).to_have_count(0)
        button("测试链接").click()
        expect(results).to_contain_text("https://healthy.example:40443：健康 · HTTP 200")
        expect(results).to_contain_text("https://unhealthy.example:9443：HTTP 503")
        expect(results).to_contain_text("响应不是 JSON")
        expect(results).to_contain_text("JSON 格式不符合图片搜索接口")
        expect(results).to_contain_text("已暂停测试")
        expect(results.get_by_role("listitem")).to_have_count(len(hosts))
        page.screenshot(path=out / f"links-{width}.png")
        candidates.fill("https://healthy.example:40443")
        button("测试链接").click()
        expect(results).to_contain_text("测试冷却中")
        assert len(health_calls) == len(hosts) and not writes
        candidates.fill(previous)
        expect(results).to_have_count(0)
        for host in hosts:
            page.unroute(f"https://{host}/**", health_route)
        print("PASS draft links", width, flush=True)
        button("第三方备用线路").click()
        expect(candidates).to_have_count(0)
        force.click()
        expect(radio("Cloudflare")).to_be_checked()
        expect(radio("台湾中转")).to_have_count(int(configured))
        page.locator("label").filter(has=radio("香港中转")).click()
        expect(radio("香港中转")).to_be_checked()
        adjust_local = local_meter.get_by_role("button", name="调整流量")
        adjust_local.click()
        local_limit = local_meter.get_by_role("textbox", name="每月额度（GB）")
        local_used = local_meter.get_by_role("textbox", name="校准本月已用（GB）")
        expect(local_limit).to_have_value("100")
        local_limit.fill("30")
        local_meter.get_by_role("button", name="取消调整").click()
        expect(local_limit).to_have_count(0)
        adjust_local.click()
        expect(local_limit).to_have_value("100")
        local_limit.fill("-12")
        button("保存线路设置").click()
        expect(local_meter).to_contain_text("请输入 0 至 1000")
        assert not writes
        local_limit.fill("80.25")
        local_used.fill("12.5")
        if configured:
            adjust_remote = remote_meter.get_by_role("button", name="调整流量")
            adjust_remote.click()
            remote_limit = remote_meter.get_by_role("textbox", name="每月额度（GB）")
            remote_used = remote_meter.get_by_role("textbox", name="校准本月已用（GB）")
            expect(remote_limit).to_have_value("20")
            expect(remote_used).to_have_value("")
            expect(local_limit).to_have_value("80.25")
        button("保存线路设置").scroll_into_view_if_needed()
        page.evaluate("document.fonts.ready")
        page.get_by_role("form", name="线路设置").screenshot(path=out / f"admin-{width}.png", animations="disabled")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        patch = save("全站使用香港中转", "香港中转每月额度改为 80.25 GB", "将香港中转本月已用从 12.34 GB 校准为 12.5 GB")
        expect(local_meter).to_contain_text("12.5 GB")
        expect(local_meter).to_contain_text("剩余 67.75 GB")
        expect(radio("香港中转")).to_be_checked()
        assert patch["usage"] == {"from": 12_340_000_000, "to": 12_500_000_000} and "taiwan" not in patch
        if configured:
            page.locator("label").filter(has=radio("台湾中转")).click()
            adjust_remote.click()
            remote_limit.fill("6.25")
            remote_used.fill("-1")
            button("保存线路设置").click()
            expect(remote_meter).to_contain_text("请输入 0 至 1000")
            expect(local_meter).not_to_contain_text("请输入 0 至 1000")
            assert len(writes) == 1
            remote_used.fill("6.5")
            patch = save("全站使用台湾中转", "台湾中转每月额度改为 6.25 GB", "将台湾中转本月已用从 5 GB 校准为 6.5 GB",
                         "台湾中转额度已用完，将直连 Derpibooru")
            assert patch["method"] == "taiwan" and "usage" not in patch and "limitBytes" not in patch
            assert patch["taiwan"] == {"untilMs": 1814371200000, "version": 9, "limitBytes": 6_250_000_000,
                                       "usage": {"from": 5_000_000_000, "to": 6_500_000_000}}
            expect(remote_meter).to_contain_text("额度已用完")
            expect(remote_meter.get_by_role("progressbar")).to_have_attribute("aria-valuenow", "100")
            expect(radio("台湾中转")).to_be_checked()
            expect(local_meter).to_contain_text("剩余 67.75 GB")

            # A committed pin and unconfirmed remote write require two reads, never a second PUT.
            page.locator("label").filter(has=radio("香港中转")).click()
            adjust_remote.click()
            remote_limit.fill("8")
            partial = True
            with page.expect_response("**/api/v1/routing-policy"):
                patch = save("全站使用香港中转", "台湾中转每月额度改为 8 GB")
            partial = False
            assert len(policy_reads) == 1 and patch["taiwan"]["limitBytes"] == 8_000_000_000
            expect(radio("香港中转")).to_be_checked()
            expect(remote_meter).to_contain_text("额度已用完")
            page.locator("label").filter(has=radio("台湾中转")).click()

            # A missing remote snapshot must not reset an unrelated edit or block the pin.
            adjust_local.click()
            local_limit.fill("90")
            control["taiwan"] = None
            button("刷新用量").click()
            expect(remote_meter).to_contain_text("暂时无法读取台湾中转流量")
            expect(remote_meter.get_by_role("progressbar")).to_have_count(0)
            expect(adjust_remote).to_have_count(0)
            expect(local_limit).to_have_value("90")
            patch = save("全站使用台湾中转", "香港中转每月额度改为 90 GB", "暂时无法读取台湾中转流量")
            assert patch["method"] == "taiwan" and patch["limitBytes"] == 90_000_000_000 and "taiwan" not in patch
            expect(local_meter).to_contain_text("剩余 77.5 GB")
        page.locator("label").filter(has=radio("Cloudflare")).click()
        adjust_local.click()
        local_limit.fill("0")
        patch = save("暂停香港中转")
        expect(local_meter).to_contain_text("已暂停")
        assert patch["method"] == "worker" and "usage" not in patch and "taiwan" not in patch
        force.click()
        expect(radio("香港中转")).to_have_count(0)
        patch = save("按个人设置")
        assert patch["method"] is None and not writes[-1]["force_media_acceleration"]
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
        print(f"PASS {width} {motion} · remote relay={configured}, quota, correction, pin, zero, release, settings", flush=True)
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

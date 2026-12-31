"""Check global glossary invalidation across two isolated browser profiles, without live writes."""

import time
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright

from fixtures import ADMIN_USER, FixtureProxy, GalleryFixtures, create_context
from runtime import launch_browser, output_dir, parse_runner_args


def exercise(browser, base, upstream, width):
    policy = dict(hit_seconds=2592000, miss_seconds=86400, revision=0)
    writes, reads, errors = [], [], []
    proxy = FixtureProxy(base, upstream)
    out = output_dir("glossary-cache")
    admin_path = "/api/v1/admin/dictionary/cache-policy"
    public_path = "/api/v1/dictionary/cache-policy"
    admin_reads = []

    def route(r):
        req = r.request
        path = urlparse(req.url).path
        if path in (admin_path, public_path):
            if req.method == "PUT":
                assert path == admin_path
                assert req.headers.get("x-csrf-token") and req.headers.get("idempotency-key")
                body = req.post_data_json
                writes.append(body)
                if body["expected_revision"] != policy["revision"]:
                    error = dict(code="GLOSSARY_CACHE_CONFLICT", message="缓存设置已变更，请刷新后重试")
                    return GalleryFixtures.json(r, dict(error=error), status=409)
                policy.update(
                    hit_seconds=body["hit_seconds"], miss_seconds=body["miss_seconds"], revision=policy["revision"] + 1
                )
                if policy["revision"] == 4:
                    # The write took effect, but the response cannot be used as a receipt.
                    return GalleryFixtures.json(r, {})
            elif path == admin_path:
                admin_reads.append(policy["revision"])
            return GalleryFixtures.json(r, policy)
        if path == "/api/v1/editor/dictionary/tags":
            return GalleryFixtures.json(r, dict(tags=[], total_matches=0, stats=None))
        if path == "/api/v1/dictionary/translations":
            keys = req.post_data_json["tags"]
            revision = policy["revision"]
            reads.append(revision)
            if revision == 1:
                time.sleep(0.9)  # Simulate a response slower than the old 300 ms chip layout window.
            return GalleryFixtures.json(r, {
                "cache_policy": policy.copy(),
                "translations": {k: "新译名" if revision > 1 else "小马" for k in keys},
                "categories": {k: "species" for k in keys} if revision == 1 else {},
            })
        return proxy(r)

    options = dict(width=width, height=940, scheme="light" if width > 600 else "dark", motion="off", route_handler=route)
    admin = create_context(browser, base, user={**ADMIN_USER, "csrfToken": "fixture"}, **options)
    visitor = create_context(browser, base, **options)
    page = admin.new_page()
    pic = visitor.new_page()
    for target in (page, pic):
        target.set_default_timeout(10000)
        target.on("pageerror", lambda error: errors.append(str(error)))

    def button(name):
        return page.get_by_role("button", name=name, exact=True)

    def confirm():
        page.get_by_role("alertdialog").get_by_role("button", name="确认", exact=True).click()

    try:
        page.goto(base + "/admin?tab=glossary", wait_until="networkidle")
        toggle = button("查译缓存设置")
        expect(toggle).to_be_visible()
        assert not admin_reads, "a closed panel should not fetch"
        toggle.click()
        hit = page.get_by_label("已翻译缓存（秒）", exact=True)
        miss = page.get_by_label("未翻译缓存（秒）", exact=True)
        expect(hit).to_have_value("2592000")
        hit.fill("3600")
        miss.fill("604801")
        button("保存标签查译缓存").click()
        expect(page.get_by_text("未翻译缓存（秒）须为 0～604800 的整数", exact=True)).to_be_visible()
        miss.fill("120")
        button("保存标签查译缓存").click()
        expect(page.get_by_role("alertdialog")).to_be_visible()
        assert not writes
        confirm()
        expect(page.get_by_text("当前版本为 1。", exact=False)).to_be_visible()
        expect(hit).to_have_value("3600")
        expect(miss).to_have_value("120")
        assert writes == [dict(hit_seconds=3600, miss_seconds=120, expected_revision=0)]

        # This page shares neither localStorage nor a session with the administrator.
        pic.bring_to_front()
        pic.goto(base + "/pic/2000000003", wait_until="networkidle")
        expect(pic.get_by_role("button", name="小马", exact=True).first).to_be_visible()
        assert reads == [1], f"cold lookup repeated: {reads}"
        page.bring_to_front()
        button("立即刷新").click()
        expect(page.get_by_role("alertdialog")).to_be_visible()
        assert len(writes) == 1
        confirm()
        expect(page.get_by_text("当前版本为 2。", exact=False)).to_be_visible()
        assert len(writes) == 2 and writes[-1] == dict(hit_seconds=3600, miss_seconds=120, expected_revision=1)
        pic.bring_to_front()
        pic.evaluate("window.dispatchEvent(new Event('focus'))")
        expect(pic.get_by_role("button", name="新译名", exact=True).first).to_be_visible(timeout=10000)
        assert 2 in reads
        page.bring_to_front()
        page.screenshot(path=out / f"admin-{width}.png")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")

        # Another administrator saved while this draft was open. Preserve it and require explicit review.
        hit.fill("0")
        policy.update(hit_seconds=30, revision=3)
        button("保存标签查译缓存").click()
        confirm()
        expect(button("载入最新配置")).to_be_visible()
        expect(hit).to_have_value("0")
        expect(button("保存标签查译缓存")).to_be_disabled()
        button("载入最新配置").click()
        expect(hit).to_have_value("30")
        assert len(writes) == 3 and policy["revision"] == 3

        button("立即刷新").click()
        confirm()
        expect(page.get_by_text("操作结果待确认", exact=True)).to_be_visible()
        expect(page.get_by_text("当前版本为 4。", exact=False)).to_be_visible()
        expect(button("立即刷新")).to_be_disabled()
        button("我已核对记录").click()
        expect(button("立即刷新")).to_be_enabled()
        assert len(writes) == 4 and policy["revision"] == 4, "never replay an uncertain PUT"
        assert not errors, errors
        print("PASS", width, "validation, confirmed save, live refresh, stale draft, uncertain receipt and layout")
    except Exception:
        print("Failed at width", width, "translation revisions:", reads, "errors:", errors)
        for name, target in (("admin", page), ("detail", pic)):
            target.screenshot(path=out / f"failed-{name}-{width}.png")
        raise
    finally:
        visitor.close()
        admin.close()


with sync_playwright() as engine, launch_browser(engine) as browser:
    base, upstream, _ = parse_runner_args()
    for width in (1440, 390):
        exercise(browser, base, upstream, width)

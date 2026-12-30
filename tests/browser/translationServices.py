"""Admin diagnostics and Lens image lifecycle. Isolated API fixtures, no billable calls."""

from urllib.parse import urlparse
from playwright.sync_api import expect, sync_playwright
from fixtures import ADMIN_USER, FixtureProxy, GalleryFixtures, create_context
from runtime import launch_browser, output_dir, parse_runner_args


def exercise(browser, base, upstream, width):
    proxy = FixtureProxy(base, upstream)
    out = output_dir("translation-services")
    calls, writes, errors = [], [], []
    settings = dict(
        translate_enabled=False,
        endpoint="http://127.0.0.1:4130",
        timeout_ms=40000,
        cache_mib=256,
        cache_bytes=0,
        cache_entries=0,
        has_key=False,
        key_readable=True,
        api_key_masked="",
        revision=0,
    )
    jpeg = "/api/v1/translation/files/" + "a" * 64 + ".jpg"

    def route(r):
        req = r.request
        path = urlparse(req.url).path
        reply = lambda d: GalleryFixtures.json(r, d)
        if path == "/api/v1/admin/text-translation":
            return reply(
                dict(
                    enabled=True,
                    endpoint="https://api.cognitive.microsofttranslator.com",
                    region="eastasia",
                    target_language="zh-Hans",
                    timeout_ms=15000,
                    has_key=True,
                    api_key_masked="test********only",
                )
            )
        if path == "/api/v1/admin/translation":
            if req.method == "PUT":
                body = req.post_data_json
                assert req.headers.get("x-csrf-token") and req.headers.get("idempotency-key")
                assert "endpoint" not in body and "provider" not in body and body["expected_revision"] == 0
                assert body["api_key"] == "sample-credential-only" and body["translate_enabled"]
                writes.append(body)
                settings.update(
                    translate_enabled=True, has_key=True, revision=1, api_key_masked="samp********only"
                )
                return reply(dict(success=True, revision=1))
            return reply(settings)
        if path == "/api/v1/admin/translation/health":
            calls.append("health")
            return reply(dict(ok=True, elapsed_ms=8))
        if path == "/api/v1/admin/translation/test":
            assert req.method == "POST" and not req.post_data
            calls.append("lens")
            return reply(dict(ok=True, elapsed_ms=1250, bytes=8200))
        if path == "/api/v1/translations":
            calls.append("azure")
            return reply(dict(translation="你好，小马！"))
        if path == "/api/v1/translations/settings":
            return reply(dict(translate_enabled=True, image_translation_provider="lens"))
        if path == "/api/v1/translation/requests":
            calls.append(req.method)
            return reply(
                dict(status="translating")
                if req.method == "POST"
                else dict(status="completed", translated_url=jpeg)
            )
        if path == jpeg:
            import base64

            return r.fulfill(
                status=200,
                content_type="image/png",
                body=base64.b64decode(
                    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
                ),
            )
        return proxy(r)

    ctx = create_context(
        browser,
        base,
        width=width,
        height=930,
        scheme="dark" if width < 600 else "light",
        user={**ADMIN_USER, "csrfToken": "fixture"},
        motion="off",
        route_handler=route,
    )
    page = ctx.new_page()
    page.set_default_timeout(8000)
    page.on("pageerror", lambda err: errors.append(str(err)))
    btn = lambda title: page.get_by_role("button", name=title, exact=True)
    try:
        page.goto(base + "/admin?tab=text-translation", wait_until="networkidle")
        expect(page.get_by_text("Google Lens 图片翻译", exact=True).first).to_be_visible()
        expect(btn("测试图片翻译")).to_be_disabled()
        btn("检查连接").click()
        expect(page.get_by_text("服务在线", exact=False)).to_be_visible()
        btn("测试文本翻译").click()
        assert calls == ["health"]
        btn("开始测试").click()
        expect(page.get_by_text("你好，小马！", exact=False)).to_be_visible()
        field = page.get_by_label("Lens 服务密钥", exact=True)
        field.fill("sample-credential-only")
        page.get_by_role("switch", name="启用图片翻译").click()
        btn("保存 Google Lens 图片翻译").click()
        assert not writes
        page.get_by_role("alertdialog").get_by_role("button").last.click()
        expect(btn("测试图片翻译")).to_be_enabled()
        expect(field).to_have_value("")
        assert len(writes) == 1
        btn("测试图片翻译").click()
        btn("开始测试").click()
        expect(page.get_by_text("测试图已翻译", exact=False)).to_be_visible()
        assert calls == ["health", "azure", "lens"]
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1")
        page.screenshot(path=out / f"admin-{width}.png")
        page.goto(base + "/pic/2000000003", wait_until="networkidle")
        btn("图片翻译").first.click()
        expect(btn("显示原图").first).to_be_visible()
        btn("显示原图").first.click()
        btn("图片翻译").first.click()
        expect(btn("显示原图").first).to_be_visible()
        assert calls[3:] == ["POST", "GET"], calls
        assert not errors, errors
        print(
            "PASS", width, "admin save, masked credential, separate diagnostics, Lens, original toggle, cache"
        )
    except Exception:
        print(page.locator("body").inner_text()[-720:], calls, errors)
        page.screenshot(path=out / f"failure-{width}.png")
        raise
    finally:
        ctx.close()


with sync_playwright() as engine, launch_browser(engine) as browser:
    base, upstream, _ = parse_runner_args()
    for width in (1440, 390):
        exercise(browser, base, upstream, width)

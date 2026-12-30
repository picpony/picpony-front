"""JSON translation update: local-only review and versioned writes."""

import json
from urllib.parse import urlparse
from playwright.sync_api import expect, sync_playwright
from fixtures import ADMIN_USER, FixtureProxy, GalleryFixtures, create_context
from runtime import launch_browser, parse_runner_args, output_dir


def exercise(browser, base, upstream, width):
    proxy = FixtureProxy(base, upstream)
    calls, reads, errors = [], [], []

    def route(r):
        req = r.request
        path = urlparse(req.url).path

        def reply(data, code=200):
            return GalleryFixtures.json(r, data, status=code)

        if path == "/api/v1/editor/dictionary/tags":
            assert req.method == "GET"
            return reply(dict(tags=[], total_matches=0, stats=None))
        if path == "/api/v1/editor/dictionary/import-preview":
            names = req.post_data_json["names"]
            reads.append(names)
            rows = []
            for i, name in enumerate(names):
                matches = 0 if name == "missing" else 2 if name == "dupe" else 1
                tag = dict(
                    id=i + 1,
                    en=name,
                    cn="未翻译" if i == 0 else "原名",
                    aliases=["保留"],
                    description="" if name == "later" else "原简介",
                    category="character",
                    search_count=45,
                    revision=len(reads),
                )
                rows.append(dict(name=name, matches=matches, tag=tag if matches == 1 else None))
            return reply(dict(rows=rows))
        if path.startswith("/api/v1/editor/dictionary/tags/") and req.method == "PUT":
            assert req.headers.get("idempotency-key") and req.headers.get("x-csrf-token")
            body = req.post_data_json
            calls.append(body)
            assert body["category"] == "character" and body["search_count"] == 45
            assert body["aliases"] == ["保留"] and body["description"] == "原简介"
            assert "sensitive" not in body
            if body["en"] == "old" and body["expected_revision"] == 1:
                return reply(dict(error=dict(code="TAG_VERSION_CONFLICT", message="版本冲突")), 409)
            if body["en"] == "lost":
                return reply(dict(error=dict(code="BUSY", message="未知")), 503)
            return reply(dict(id=int(path.split("/")[-1]), revision=body["expected_revision"] + 1))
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
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.set_default_timeout(8000)
    btn = lambda label: page.get_by_role("button", name=label, exact=True)

    def choose(name):
        page.get_by_role("checkbox", name="选择更新 " + name, exact=True).locator(
            "xpath=ancestor::label[1]"
        ).click()

    try:
        page.goto(base + "/admin?tab=glossary", wait_until="networkidle")
        btn("工具").click()
        page.get_by_role("menuitem", name="更新已有翻译", exact=True).click()
        rows = [
            dict(en=n, cn="新名", aliases=[], search_count=0, sensitive=False)
            for n in ("new", "old", "missing", "dupe", "lost", "later")
        ]
        rows[1]["description"] = "不要写入"
        rows[-1]["description"] = "仅补简介"
        page.get_by_label("翻译更新数据").fill("// export\n\n" + "\n".join(map(json.dumps, rows)) + "\n{bad}")
        expect(page.get_by_text("无效行（1）：9", exact=False)).to_be_visible()
        btn("预览差异（6）").click()
        dlg = page.get_by_role("dialog", name="核对翻译差异")
        expect(dlg.get_by_text("词库重名", exact=True)).to_be_visible()
        expect(dlg.get_by_text("未找到", exact=True)).to_be_visible()
        assert dlg.evaluate("el=>el.scrollWidth<=el.clientWidth+1")
        choose("later")
        later = dlg.get_by_role("listitem").filter(has_text="8 · later")
        expect(later.get_by_text("需确认覆盖", exact=True)).to_be_visible()
        later.get_by_role("checkbox", name="主译名", exact=True).locator("xpath=ancestor::label[1]").click()
        expect(later.get_by_text("可补全", exact=True)).to_be_visible()
        btn("更新本页（1）").click()
        expect(page.get_by_text("其中 0 个会覆盖已有内容", exact=False)).to_be_visible()
        page.keyboard.press("Escape")
        choose("later")
        btn("只选本页可补全项").click()
        expect(btn("更新本页（1）")).to_be_enabled()
        choose("old")
        dlg.get_by_role("checkbox", name="简介", exact=True).locator("xpath=ancestor::label[1]").click()
        page.screenshot(path=output_dir("dictionary-update") / f"review-{width}.png")
        btn("更新本页（2）").click()
        assert not calls
        btn("确认更新").click()
        expect(btn("重新核对本页冲突")).to_be_visible()
        assert [c["en"] for c in calls] == ["new", "old"]
        btn("重新核对本页冲突").click()
        choose("old")
        dlg.get_by_role("checkbox", name="简介", exact=True).locator("xpath=ancestor::label[1]").click()
        btn("更新本页（1）").click()
        btn("确认更新").click()
        expect(dlg.get_by_text("已更新 2", exact=True)).to_be_visible()
        assert calls[2]["expected_revision"] == 2
        choose("lost")
        choose("later")
        btn("更新本页（2）").click()
        btn("确认更新").click()
        expect(dlg.get_by_text("结果未确认 1", exact=True)).to_be_visible()
        assert [c["en"] for c in calls] == ["new", "old", "old", "lost"]
        assert not errors, errors
        print("PASS", width, "preview, safe fill, overwrite, CAS conflict, manual refresh, unknown stop")
    finally:
        ctx.close()


with sync_playwright() as engine, launch_browser(engine) as browser:
    base, upstream, _ = parse_runner_args()
    for width in (1440, 390):
        exercise(browser, base, upstream, width)

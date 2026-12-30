"""D5 JSON imports and existing dictionary export workers in a local Edge production build."""

from urllib.parse import urlparse, parse_qs
import json
from playwright.sync_api import expect, sync_playwright
from fixtures import ADMIN_USER, FixtureProxy, GalleryFixtures, create_context
from runtime import launch_browser, output_dir, parse_runner_args


def exercise(browser, base, upstream, width):
    exported = b'{"en":"pony"}\n'
    proxy = FixtureProxy(base, upstream)
    out = output_dir("dictionary-d5")
    rows = []
    writes = []
    created = []
    polls = {}
    cancelled = set()
    translated = []
    errors = []

    def route(r):
        req = r.request
        url = urlparse(req.url)
        path = url.path
        reply = lambda data: GalleryFixtures.json(r, data)
        if path == "/api/v1/wiki/match":
            assert parse_qs(url.query)["en"] == ["pony"]
            return reply(
                dict(
                    entry=dict(
                        en="PONY",
                        alternate="",
                        original_dub="新主名",
                        mandarin_dub="新别名",
                        fan_citation="参考",
                        official_citation="",
                        description="百科简介",
                    )
                )
            )
        if path == "/api/v1/editor/dictionary/tags" and req.method == "GET":
            return reply(
                dict(
                    tags=[
                        dict(
                            id=7,
                            en="pony",
                            cn="小马",
                            aliases=["小马驹"],
                            category="species",
                            search_count=42,
                            description="词条简介",
                            restricted=False,
                            sensitive=False,
                            original_translation=True,
                            revision=2,
                        )
                    ],
                    total_matches=1,
                    stats=None,
                )
            )
        if path == "/api/v1/editor/dictionary/tags" and req.method == "POST":
            data = req.post_data_json
            writes.append(data)
            if data["en"] == "existing":
                return GalleryFixtures.json(
                    r, dict(error=dict(code="ALREADY_EXISTS", message="已存在")), status=409
                )
            if data["en"] == "uncertain":
                return GalleryFixtures.json(
                    r, dict(error=dict(code="TEMPORARY", message="检查后重试")), status=503
                )
            row = dict(
                data,
                id=len(rows) + 1,
                revision=0,
                original_translation=bool(data.get("original_translation")),
                restricted=bool(data.get("restricted")),
                sensitive=bool(data.get("sensitive")),
            )
            rows.append(row)
            return reply(dict(id=row["id"], revision=0))
        if path == "/api/v1/editor/dictionary/exports" and req.method == "POST":
            assert req.headers.get("idempotency-key") and req.headers.get("x-csrf-token")
            data = req.post_data_json
            created.append(data)
            jid = f"job-{len(created)}"
            polls[jid] = 0
            if len(created) == 1:
                assert data["filters"].get("keyword") == "(en:oc:* OR en:artist:*) AND 未翻译", data
                assert data["filters"]["advanced"] is True, data
                assert all(
                    data["filters"][key] is True for key in ("wiki_overlap", "exclude_artist", "exclude_oc")
                ), data
            return GalleryFixtures.json(r, dict(id=jid, state="queued"), status=202)
        if path.startswith("/api/v1/editor/dictionary/exports/job-") and path.endswith("/cancellation"):
            jid = path.split("/")[-2]
            cancelled.add(jid)
            return reply(dict(state="running", cancel_requested=True))
        if path.startswith("/api/v1/editor/dictionary/exports/job-") and path.endswith("/download"):
            return r.fulfill(
                status=200,
                content_type="application/x-ndjson",
                headers={"content-disposition": "attachment; filename=tags.jsonl"},
                body=exported,
            )
        if path == "/api/v1/editor/dictionary/exports/translated":
            translated.append(True)
            return r.fulfill(
                status=200,
                content_type="application/x-ndjson",
                headers={"content-disposition": "attachment; filename=dictionary-translated.jsonl"},
                body='{"en":"translated"}\n',
            )
        if path.startswith("/api/v1/editor/dictionary/exports/job-"):
            jid = path.rsplit("/", 1)[-1]
            polls[jid] += 1
            state = (
                "cancelled"
                if jid in cancelled
                else ("completed" if jid == "job-1" and polls[jid] >= 2 else "running")
            )
            return reply(
                dict(
                    job=dict(
                        id=jid,
                        state=state,
                        total=80,
                        processed=80 if state == "completed" else 24,
                        size_bytes=len(exported) if state == "completed" else None,
                        sha256="abc123" if state == "completed" else None,
                        error_code=None,
                        cancel_requested=jid in cancelled,
                        created_at="2026-12-01T00:00:00Z",
                        finished_at="2026-12-01T00:00:10Z" if state == "completed" else None,
                        expires_at="2026-12-02T00:00:00Z" if state == "completed" else None,
                    )
                )
            )
        return proxy(r)

    ctx = create_context(
        browser,
        base,
        width=width,
        height=950,
        scheme="light" if width > 600 else "dark",
        user={**ADMIN_USER, "role": "super_admin", "csrfToken": "fixture"},
        motion="off",
        route_handler=route,
    )
    page = ctx.new_page()
    page.set_default_timeout(8000)
    page.on("pageerror", lambda e: errors.append(str(e)))
    btn = lambda name: page.get_by_role("button", name=name, exact=True)

    def menu(name):
        btn("工具").click()
        page.get_by_role("menuitem", name=name, exact=True).click()

    try:
        page.goto(base + "/admin?tab=glossary", wait_until="networkidle")
        btn("工具").click()
        with page.expect_download() as current:
            page.get_by_role("menuitem", name="导出当前页 JSON", exact=True).click()
        current_file = current.value
        payload = json.loads(open(current_file.path(), "r", encoding="utf-8").read())
        assert payload[0]["en"] == "pony" and "last_editor" not in payload[0] and "revision" not in payload[0]
        menu("批量导入")
        imp = page.get_by_role("dialog", name="导入标签")
        page.screenshot(path=out / f"import-open-{width}.png")
        picker = imp.locator('input[type="file"]')
        page.evaluate("""() => {
    const original=File.prototype.arrayBuffer;
    File.prototype.arrayBuffer=function(){
      if(this.name!=='slow.txt')return original.call(this);
      return new Promise(resolve=>{window.releaseRead=async()=>{resolve(await original.call(this));await new Promise(requestAnimationFrame)}});
    }
  }""")

        def pick(name, value):
            picker.set_input_files(dict(name=name, mimeType="text/plain", buffer=value))

        draft = imp.get_by_role("textbox", name="要导入的标签", exact=True)
        submit = imp.locator('button[type="submit"]')
        pick("slow.txt", b"first = old")
        expect(submit).to_be_disabled()
        pick("new.txt", b"second = latest")
        expect(draft).to_have_value("second = latest")
        page.evaluate("window.releaseRead()")
        expect(draft).to_have_value("second = latest")
        pick("slow.txt", b"first = old")
        draft.fill("manual = draft")
        page.evaluate("window.releaseRead()")
        expect(draft).to_have_value("manual = draft")
        expect(submit).to_be_enabled()
        for name, value in [
            ("too-big.txt", b"a" * 921601),
            ("broken.txt", bytes([255])),
            ("empty.txt", b""),
            ("bad.csv", b"bad = format"),
        ]:
            pick(name, value)
            expect(draft).to_have_value("")
            expect(submit).to_be_disabled()
            draft.fill("manual = draft")
        imp.get_by_role("button", name="JSON / JSONL", exact=True).click()
        imp.get_by_role("textbox", name="JSON / JSONL 数据", exact=True).fill(
            '[{"en":"new-json","cn":"新词","aliases":["别名"],"category":"oc","search_count":12,"original_translation":true},'
            '{"en":"existing","cn":"已有"},{"en":"uncertain","cn":"待确认"},null]'
        )
        expect(imp.get_by_text("无效行：4", exact=False)).to_be_visible()
        page.screenshot(path=out / f"json-preview-{width}.png")
        btn("导入 3 个").click()
        btn("确认").click()
        expect(imp.get_by_text("最近一次导入结果", exact=True)).to_be_visible()
        expect(imp.get_by_text("请求结果未确认", exact=False)).to_be_visible()
        assert [x["en"] for x in writes] == ["new-json", "existing", "uncertain"]
        assert writes[0]["original_translation"] is True
        assert not errors, errors
        page.get_by_role("button", name="关闭", exact=True).last.click()
        btn("排除画师").click()
        btn("排除 OC").click()
        with page.expect_response(
            lambda r: all(k + "=true" in r.url for k in ("wiki_overlap", "exclude_artist", "exclude_oc"))
        ):
            btn("百科校对").click()
        btn("编辑标签 pony").click()
        panel = page.get_by_role("region", name="编辑标签 pony")
        expect(panel.get_by_text("百科简介", exact=True)).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
        panel.get_by_role("button", name="全部填入草稿").click()
        btn("替换草稿").click()
        expect(page.locator("#glossary-7-cn")).to_have_value("新主名, 新别名")
        expect(panel.get_by_role("region", name="百科参考")).to_have_count(1)
        expect(panel.get_by_role("button", name="查看分级建议")).to_have_count(1)
        panel.get_by_role("button", name="收起百科").click()
        expect(panel.get_by_text("百科简介", exact=True)).to_have_count(0)
        panel.get_by_role("button", name="对照百科").click()
        expect(panel.get_by_text("百科简介", exact=True)).to_have_count(1)
        assert len(writes) == 3
        page.screenshot(path=out / f"wiki-{width}.png")
        page.reload(wait_until="networkidle")
        btn("排除画师").click()
        btn("排除 OC").click()
        btn("百科校对").click()
        btn("高级搜索").click()
        page.get_by_label("搜索标签", exact=True).fill("(en:oc:* OR en:artist:*) AND 未翻译")
        expect(btn("高级搜索")).to_have_attribute("aria-expanded", "true")
        page.get_by_role("button", name="工具", exact=True).click()
        page.get_by_role("menuitem", name="后台导出完整筛选", exact=True).click()
        export = page.get_by_role("dialog", name="导出完整筛选结果")
        btn("创建后台导出").click()
        expect(export.get_by_text("已完成", exact=True)).to_be_visible(timeout=12000)
        page.screenshot(path=out / f"export-complete-{width}.png")
        with page.expect_download() as file:
            export.get_by_role("button", name="下载 JSONL", exact=True).click()
        assert (
            "job-1" in (file.value.suggested_filename or "")
            or file.value.suggested_filename == "tags_filtered_job-1.jsonl"
        )
        assert len(created) == 1
        page.get_by_role("button", name="关闭", exact=True).last.click()
        menu("后台导出完整筛选")
        expect(btn("创建后台导出")).to_be_visible()
        page.get_by_role("button", name="关闭", exact=True).last.click()
        menu("导出全部已翻译")
        translated_dialog = page.get_by_role("dialog", name="导出全部已翻译")
        with page.expect_download() as translated_file:
            translated_dialog.get_by_role("button", name="下载 JSONL", exact=True).click()
        assert translated and translated_file.value.suggested_filename == "dictionary-translated.jsonl"
        translated_dialog.get_by_role("button", name="关闭", exact=True).last.click()
        btn("工具").click()
        page.get_by_role("menuitem", name="后台导出完整筛选", exact=True).click()
        btn("创建后台导出").click()
        active = page.get_by_role("dialog", name="导出完整筛选结果")
        btn("安全取消").click()
        expect(active.get_by_text("已取消", exact=True)).to_be_visible(timeout=8000)
        assert (
            len(created) == 2
            and created[1]["filters"].get("keyword", "(en:oc:* OR en:artist:*) AND 未翻译")
            == "(en:oc:* OR en:artist:*) AND 未翻译"
        )
        assert not errors, errors
        print(
            "PASS",
            width,
            "JSON preview, invalid line, create-only conflicts, uncertain write, filtered export, translated stream and cancellation",
            flush=True,
        )
    finally:
        ctx.close()


with sync_playwright() as engine, launch_browser(engine) as browser:
    base, upstream, _ = parse_runner_args()
    for width in (1440, 390):
        exercise(browser, base, upstream, width)

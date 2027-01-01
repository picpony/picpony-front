"""Test the wiki workbench with isolated local API fixtures in Edge."""

import json
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import expect, sync_playwright
from fixtures import ADMIN_USER, FixtureProxy, GalleryFixtures, create_context
from runtime import launch_browser, output_dir, parse_runner_args


def exercise(browser, base, upstream, width, role):
    proxy = FixtureProxy(base, upstream)
    out = output_dir("dictionary-d4")
    rows = [
        dict(
            id=31,
            en="twilight sparkle",
            alternate="twilight",
            original_dub="Tara Strong",
            mandarin_dub="配音甲",
            fan_citation="粉丝引用",
            official_citation="官方引用",
            description="紫悦的简介。",
            locked=False,
            last_editor_id=1,
            revision=7,
            updated_at="2026-12-01T12:00:00Z",
        ),
        dict(
            id=32,
            en="pinkie pie",
            alternate="",
            original_dub="Andrea Libman",
            mandarin_dub="配音乙",
            fan_citation="",
            official_citation="",
            description="萍琪派。",
            locked=True,
            last_editor_id=1,
            revision=3,
            updated_at="2026-12-02T12:00:00Z",
        ),
    ]
    user = {**ADMIN_USER, "role": role, "csrfToken": "fixture"}
    writes = []
    maint = []
    imports = []
    errors = []
    conflict = False

    def route(r):
        req = r.request
        url = urlparse(req.url)
        query = parse_qs(url.query)
        path = url.path
        reply = lambda data: GalleryFixtures.json(r, data)
        if path == "/api/v1/me":
            return reply(dict(user=user))
        if path == "/api/v1/wiki/entries" and req.method == "GET":
            word = query.get("keyword", [""])[0]
            found = [
                row
                for row in rows
                if word.lower() in row["en"].lower() + row["alternate"].lower() + row["description"].lower()
            ]
            return reply(dict(entries=found, total_matches=len(found)))
        if path == "/api/v1/editor/wiki/duplicates":
            return reply(
                dict(
                    entries=[rows[0]],
                    total_matches=1,
                    page=int(query.get("page", [1])[0]),
                    limit=int(query.get("limit", [50])[0]),
                )
            )
        if path == "/api/v1/admin/wiki/batches":
            assert req.headers.get("idempotency-key") and req.headers.get("x-csrf-token")
            data = req.post_data_json
            assert data["operation"] == "unlock" and len(data["items"]) == 2
            assert data["items"][1] == dict(id=32, expected_revision=3)
            for item in rows:
                if item["locked"]:
                    item.update(locked=False, revision=item["revision"] + 1)
            return reply(dict(changed=1, unchanged=1))
        if path.startswith("/api/v1/admin/wiki/entries") and req.method in ("POST", "PUT"):
            assert req.headers.get("x-csrf-token") and req.headers.get("idempotency-key")
            data = req.post_data_json
            if req.method == "POST":
                row = dict(id=40, revision=0, last_editor_id=1, updated_at="2026-12-03T12:00:00Z", **data)
                rows.append(row)
                writes.append((req.method, data))
                return reply(dict(id=40, revision=0))
            target = next(row for row in rows if row["id"] == int(path.rsplit("/", 1)[1]))
            writes.append((req.method, data))
            if conflict:
                return GalleryFixtures.json(
                    r,
                    dict(error=dict(code="WIKI_VERSION_CONFLICT", message="百科词条已更新，请刷新")),
                    status=409,
                )
            assert data["expected_revision"] == target["revision"]
            target.update(**data, revision=target["revision"] + 1)
            return reply(dict(id=target["id"], revision=target["revision"]))
        if path.startswith("/api/v1/admin/wiki/entries/") and req.method == "DELETE":
            target = next(row for row in rows if row["id"] == int(path.rsplit("/", 1)[1]))
            rows.remove(target)
            return None
        if path.startswith("/api/v1/editor/wiki/maintenance/") or path == "/api/v1/admin/wiki/clearing":
            if path.endswith("/trim-quotes"):
                if req.post_data_json == dict(confirm=False):
                    return reply(
                        dict(
                            revision=12,
                            affected_count=1,
                            protected_count=2,
                            examples=[dict(before="“pony”", after="pony")],
                        )
                    )
                assert req.post_data_json == dict(confirm=True, expected_revision=12)
            else:
                assert req.post_data_json == dict(confirm=True)
            maint.append(path)
            if path.endswith("/clearing"):
                rows.clear()
            return reply(dict(merged_count=1, deleted_count=1, updated_count=1))
        if path in ("/api/v1/admin/wiki/imports", "/api/v1/admin/wiki/text-imports"):
            imports.append((path, req.post_data_json))
            if req.post_data_json.get("lines", []) == ["example,配音甲,配音乙,备注", "", " ,无效"]:
                return reply(
                    dict(insert_count=1, update_count=0, skip_count=0, fail_count=1, invalid_indices=[2])
                )
            return reply(dict(insert_count=1, update_count=0, skip_count=0, fail_count=0, invalid_indices=[]))
        return proxy(r)

    ctx = create_context(
        browser,
        base,
        width=width,
        height=950,
        scheme="light" if width > 600 else "dark",
        user=user,
        motion="off",
        route_handler=route,
    )
    page = ctx.new_page()
    page.set_default_timeout(6500)
    page.on("pageerror", lambda e: errors.append(str(e)))
    btn = lambda name: page.get_by_role("button", name=name, exact=True)

    def menu(label):
        btn("工具").click()
        page.get_by_role("menuitem", name=label, exact=True).click()

    try:
        page.goto(base + "/admin?tab=wiki", wait_until="networkidle")
        expect(page.get_by_role("heading", name="百科管理")).to_be_visible()
        expect(page.get_by_text("twilight sparkle", exact=True)).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
        page.screenshot(path=out / f"list-{width}-{role}.png")
        if role == "editor":
            expect(btn("添加词条")).to_have_count(0)
            expect(btn("导入")).to_have_count(0)
            expect(btn("删除")).to_have_count(0)
            btn("工具").click()
            expect(page.get_by_role("menuitem", name="导出当前页 TXT")).to_have_count(0)
            page.get_by_role("menuitem", name="合并备用英文名", exact=True).click()
            expect(page.get_by_role("alertdialog")).to_be_visible()
            page.get_by_role("button", name="取消", exact=True).click()
            assert not maint and not writes and not errors
            print("PASS", width, "editor read and maintenance permission")
            return
        for kind in ("TXT", "JSON"):
            with page.expect_download() as download:
                menu("导出当前页 " + kind)
            file = download.value
            assert file.suggested_filename == "wiki_page_1." + kind.lower()
            content = file.path().read_text(encoding="utf-8")
            if kind == "JSON":
                entries = json.loads(content)
                assert (
                    entries[1]["locked"] and entries[0]["alternate"] == "twilight" and "id" not in entries[0]
                )
            else:
                assert content.splitlines()[0] == "twilight sparkle,Tara Strong,配音甲,紫悦的简介。"
        page.get_by_role("checkbox", name="全选本页").locator("xpath=ancestor::label[1]").click()
        expect(btn("批量删除")).to_be_disabled()
        btn("批量解锁").click()
        page.get_by_role("alertdialog").get_by_role("button", name="确认解锁").click()
        expect(page.get_by_text("已解锁 1 条", exact=False).first).to_be_visible()
        expect(btn("批量解锁")).to_have_count(0)
        btn("添加词条").click()
        dialog = page.get_by_role("dialog", name="添加百科词条")
        expect(dialog).to_be_visible()
        page.screenshot(path=out / f"add-{width}-{role}.png")
        dialog.get_by_role("textbox", name="英文名", exact=True).fill("applejack")
        dialog.get_by_role("textbox", name="备用英文名", exact=True).fill("AJ")
        dialog.get_by_role("textbox", name="原配声优", exact=True).fill("Ashleigh Ball")
        dialog.get_by_role("textbox", name="国语配音", exact=True).fill("配音丙")
        dialog.get_by_role("textbox", name="简介", exact=True).fill("苹果嘉儿的简介。")
        dialog.get_by_role("checkbox", name="锁定此词条，避免导入覆盖").locator(
            "xpath=ancestor::label[1]"
        ).click()
        dialog.get_by_role("button", name="保存", exact=True).click()
        expect(dialog).to_have_count(0)
        assert writes[-1][0] == "POST" and writes[-1][1]["locked"]
        page.get_by_label("搜索百科", exact=True).fill("twilight")
        expect(page.get_by_text("twilight sparkle", exact=True)).to_be_visible()
        expect(btn("编辑")).to_have_count(1)
        btn("编辑").first.click()
        edit = page.get_by_role("dialog", name="编辑百科词条")
        edit.get_by_role("textbox", name="国语配音", exact=True).fill("修订配音")
        conflict = True
        edit.get_by_role("button", name="保存", exact=True).click()
        expect(page.get_by_text("百科词条已更新，请刷新", exact=False).first).to_be_visible()
        expect(edit).to_be_visible()
        conflict = False
        edit.get_by_role("button", name="保存", exact=True).click()
        expect(edit).to_have_count(0)
        assert writes[-1][1]["expected_revision"] == 7, writes
        menu("清理英文名引号")
        expect(page.get_by_text("仅修改 1 条英文名", exact=False)).to_be_visible()
        expect(page.get_by_text("“pony” → pony", exact=True)).to_be_visible()
        assert not any(p.endswith("/trim-quotes") for p in maint)
        page.screenshot(path=out / f"maintain-{width}.png")
        page.get_by_role("button", name="执行维护", exact=True).click()
        expect(page.get_by_text("清理英文名引号完成", exact=False).first).to_be_visible()
        assert maint[-1].endswith("/trim-quotes")
        btn("导入").click()
        imp = page.get_by_role("dialog", name="导入百科")
        page.screenshot(path=out / f"import-{width}.png")
        imp.get_by_role("button", name="文本", exact=True).click()
        imp.get_by_label("文本数据").fill("example,配音甲,配音乙,备注\n\n ,无效")
        expect(imp.get_by_text("英文名无效")).to_be_visible()
        imp.get_by_role("button", name="预览并导入（2）").click()
        page.get_by_role("button", name="开始导入", exact=True).click()
        expect(imp.get_by_text("失败行号：3", exact=False)).to_be_visible()
        expect(imp.get_by_label("文本数据")).to_have_value(" ,无效")
        assert imports[-1][1]["lines"] == ["example,配音甲,配音乙,备注", "", " ,无效"]
        assert imp.evaluate("(e)=>e.scrollWidth<=e.clientWidth+1")
        page.screenshot(path=out / f"partial-{width}.png")
        imp.get_by_label("文本数据").fill("corrected,,,简介,补充")
        imp.get_by_role("button", name="预览并导入（1）").click()
        page.get_by_role("button", name="开始导入", exact=True).click()
        expect(imp).to_have_count(0)
        assert imports[-1][1]["lines"] == ["corrected,,,简介,补充"]
        btn("导入").click()
        imp.get_by_role("button", name="JSON", exact=True).click()
        field = imp.get_by_label("JSON 数据")
        expect(field).to_have_value("")
        field.fill(json.dumps([{"en": "a"}] * 8000))
        expect(imp.get_by_text("补齐字段并编码后", exact=False)).to_be_visible()
        expect(imp.get_by_role("button", name="预览并导入（0）")).to_be_disabled()
        field.fill(
            json.dumps(
                {
                    "entries": [
                        dict(
                            en="pony",
                            original_dub="原配甲",
                            mandarin_dub="国语乙",
                            alternate="alt",
                            fan_citation="fan",
                            official_citation="official",
                        )
                    ]
                }
            )
        )
        expect(imp.get_by_text("原配甲 / 国语乙", exact=True)).to_be_visible()
        page.screenshot(path=out / f"entries-{width}.png")
        imp.get_by_role("button", name="预览并导入（1）").click()
        page.get_by_role("button", name="开始导入", exact=True).click()
        expect(imp).to_have_count(0)
        assert len(imports) == 3 and all(data["fill_only"] for _, data in imports)
        assert imports[-1][1]["entries"] == [
            dict(
                en="pony",
                original_dub="原配甲",
                mandarin_dub="国语乙",
                alternate="alt",
                fan_citation="fan",
                official_citation="official",
                description="",
                locked=False,
            )
        ]
        btn("导入").click()
        imp.get_by_role("button", name="文本", exact=True).click()
        raw = 'bird,"voice, one",国语,"第一行\n第二行, ""引号"""'
        imp.get_by_label("文本数据").fill(raw[:-1])
        expect(imp.get_by_text("双引号未闭合", exact=False)).to_be_visible()
        imp.get_by_label("文本数据").fill(raw)
        sample = imp.get_by_role("region", name="导入预览").get_by_text("第二行,", exact=False)
        expect(sample).to_be_visible()
        assert sample.text_content() == '第一行\n第二行, "引号"'
        expect(
            imp.get_by_role("region", name="导入预览").get_by_text("voice, one / 国语", exact=True)
        ).to_be_visible()
        page.screenshot(path=out / f"multiline-{width}.png")
        imp.get_by_role("button", name="预览并导入（1）").click()
        page.get_by_role("button", name="开始导入", exact=True).click()
        expect(imp).to_have_count(0)
        assert imports[-1][1]["lines"] == [raw, ""]
        page.get_by_label("搜索百科", exact=True).fill("applejack")
        expect(page.get_by_text("applejack", exact=True)).to_be_visible()
        btn("编辑").first.click()
        expect(edit.get_by_role("textbox", name="英文名", exact=True)).not_to_be_editable()
        expect(btn("确认解锁")).to_be_disabled()
        edit.get_by_role("checkbox").locator("xpath=ancestor::label[1]").click()
        btn("确认解锁").click()
        expect(edit).to_have_count(0)
        assert writes[-1][1]["locked"] is False and writes[-1][1]["description"] == "苹果嘉儿的简介。"
        assert not errors, errors
        print("PASS", width, "CRUD, CAS conflict, maintain confirmation, import result and responsive layout")
    finally:
        ctx.close()


with sync_playwright() as engine, launch_browser(engine) as browser:
    base, upstream, _ = parse_runner_args()
    for width in (1440, 390):
        exercise(browser, base, upstream, width, "super_admin")
    exercise(browser, base, upstream, 1440, "editor")

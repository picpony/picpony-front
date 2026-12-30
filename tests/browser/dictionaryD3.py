"""Glossary selection, frozen plans and review on a production build with local API fixtures."""

from urllib.parse import urlparse, parse_qs
from playwright.sync_api import expect, sync_playwright
from fixtures import ADMIN_USER, FixtureProxy, GalleryFixtures, create_context
from runtime import launch_browser, output_dir, parse_runner_args


def exercise(browser, base, upstream, width, role):
    proxy = FixtureProxy(base, upstream)
    out = output_dir("dictionary-d3")
    user = {**ADMIN_USER, "role": role, "csrfToken": "fixture"}
    names = [
        ("oc:littlepip", "小皮"),
        ("twilight sparkle", "紫悦"),
        ("artist:night sky", "夜空"),
        ("oc:blackjack", "黑杰克"),
    ]
    tags = [
        dict(
            id=i,
            en=en,
            cn=cn,
            aliases=[],
            category=["oc", "character", "artist", "oc"][i - 1],
            search_count=i * 102,
            description="",
            original_translation=i == 2,
            restricted=False,
            sensitive=i == 2,
            revision=i,
        )
        for i, (en, cn) in enumerate(names, 1)
    ]
    plans, commits, errors, events = [], [], [], []
    conflict = False
    audit = []
    corrections = []
    before = dict(id=4, en="oc:blackjack", cn="黑杰克", aliases=["小杰", "杰克"], revision=2, sensitive=False)
    after = dict(before, aliases=["杰克"], revision=3)
    history_row = dict(id=4, before=before, after=after, primary=False)

    def route(r):
        req = r.request
        url = urlparse(req.url)
        params = parse_qs(url.query)
        path = url.path
        reply = lambda data: GalleryFixtures.json(r, data)
        if path == "/api/v1/me":
            return reply(dict(user=user))
        if path == "/api/v1/editor/dictionary/tags":
            part = tags[:3] if params.get("page", ["1"]) == ["1"] else tags[3:]
            return reply(dict(tags=part, total_matches=101 if len(tags) == 4 else len(tags), stats=None))
        if path == "/api/v1/editor/dictionary/duplicates":
            assert params["limit"] == ["20"]
            row = tags[0]
            if params["group_by"] == ["cn"]:
                return reply(
                    dict(
                        tags=[
                            dict(row, id=i, en=en, cn="小马", duplicate_key="小马", duplicate_size=2)
                            for i, en in enumerate(["pony", "oc:pony"], 31)
                        ],
                        total_groups=1,
                        total_matches=2,
                    )
                )
            if params["page"] == ["2"]:
                return reply(
                    dict(
                        tags=[
                            dict(
                                row, id=i, en="oc:nyx", cn="未翻译", duplicate_key="oc:nyx", duplicate_size=2
                            )
                            for i in (45, 46)
                        ],
                        total_groups=21,
                        total_matches=204,
                    )
                )
            return reply(
                dict(
                    tags=[
                        dict(
                            row,
                            id=i,
                            en="pony",
                            cn="小马" if i == 11 else "未翻译",
                            aliases=["小马驹"] if i == 12 else [],
                            duplicate_key="pony",
                            duplicate_size=3,
                        )
                        for i in (11, 12, 13)
                    ],
                    total_groups=21,
                    total_matches=204,
                )
            )
        if path == "/api/v1/editor/dictionary/corrections/preview":
            data = req.post_data_json
            assert req.headers.get("x-csrf-token") and req.headers.get("idempotency-key")
            assert data["method"] == "alias" and data["terms"] == ["小杰", "无匹配"]
            corrections.append(data)
            rows = [history_row]
            if not data["exclude"]:
                rows.append(dict(history_row, id=6, before=dict(history_row["before"], id=6, en="oc:jack")))
            return reply(dict(rows=rows, missing=["无匹配"], batch_id="fix"))
        if path == "/api/v1/editor/dictionary/batches" and req.method == "GET":
            return reply(
                dict(
                    batches=[
                        dict(
                            id="fix",
                            actor="星光",
                            operation="correction",
                            at="2026-12-01T12:30:00Z",
                            changed=1,
                            note="修正旧别名",
                            undone="undo" in audit,
                        )
                    ],
                    total=1,
                )
            )
        if path == "/api/v1/editor/dictionary/batches/fix":
            return reply(dict(rows=[history_row]))
        if path == "/api/v1/editor/dictionary/batches/fix/undo":
            assert req.method == "POST" and req.headers.get("x-csrf-token")
            return reply(
                dict(
                    batch_id="undo",
                    rows=[dict(id=4, before=history_row["after"], after=history_row["before"])],
                )
            )
        if path.startswith("/api/v1/editor/dictionary/batches"):
            assert (
                req.method == "POST"
                and req.headers.get("x-csrf-token")
                and req.headers.get("idempotency-key")
            )
            data = req.post_data_json
            if path.endswith("/preview"):
                plans.append(data)
                rows = []
                for item in data["items"]:
                    before = next(t for t in tags if t["id"] == item["id"])
                    after = {**before, **item["patch"]} if data["operation"] == "attributes" else None
                    status = (
                        "conflict"
                        if before["revision"] != item["expected_revision"]
                        else ("unchanged" if before == after else "changed")
                    )
                    rows.append(dict(id=before["id"], before=before, after=after, status=status))
                stats = {s: sum(x["status"] == s for x in rows) for s in ("changed", "unchanged", "conflict")}
                stats.update(conflicts=stats.pop("conflict"), denied=0)
                valid = not stats["conflicts"] and stats["changed"]
                return reply(
                    dict(batch_id=f"batch-{len(plans)}" if valid else None, rows=rows, summary=stats)
                )
            if data.get("batch_id") in ("fix", "undo"):
                audit.append(data["batch_id"])
                return reply(dict(batch_id=data["batch_id"], changed=1, unchanged=0))
            assert data == dict(batch_id=f"batch-{len(plans)}")
            commits.append(data)
            if conflict:
                return GalleryFixtures.json(
                    r,
                    dict(
                        error=dict(
                            code="BATCH_CONFLICT", message="有词条已更新或删除，本批次未执行，请重新预览"
                        )
                    ),
                    status=409,
                )
            for item in plans[-1]["items"]:
                target = next(t for t in tags if t["id"] == item["id"])
                if plans[-1]["operation"] == "delete":
                    tags.remove(target)
                else:
                    target.update(**item["patch"], revision=target["revision"] + 1)
            return reply(dict(**data, changed=len(plans[-1]["items"]), unchanged=0))
        if path.startswith("/api/v1/editor/dictionary/tags/") and req.method != "GET":
            events.append(path)
        return proxy(r)

    ctx = create_context(
        browser,
        base,
        width=width,
        height=940,
        scheme="light" if width > 600 else "dark",
        user=user,
        motion="off",
        route_handler=route,
    )
    page = ctx.new_page()
    page.set_default_timeout(6500)
    page.on("pageerror", lambda e: errors.append(str(e)))
    btn = lambda name: page.get_by_role("button", name=name, exact=True)
    dialog = lambda title: page.get_by_role("dialog", name=title, exact=True)
    check = lambda name: page.get_by_role("checkbox", name=name, exact=True).locator(
        "xpath=ancestor::label[1]"
    )
    group = lambda name: page.get_by_role("group", name=name, exact=True)

    def snap(name):
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
        assert page.get_by_role("dialog").evaluate_all("els=>els.every(el=>el.scrollWidth<=el.clientWidth+1)")
        page.screenshot(path=out / f"{name}-{width}.png")

    def more(name):
        btn("更多批量操作").click()
        page.get_by_role("menuitem", name=name, exact=True).click()

    try:
        page.goto(base + "/admin?tab=glossary", wait_until="networkidle")
        expect(btn("批量编辑")).to_have_count(0)
        if role == "editor":
            btn("编辑标签 twilight sparkle").click()
            expect(page.get_by_role("switch", name="敏感标签")).to_be_disabled()
            expect(btn("查看编辑历史")).to_be_disabled()
            btn("取消").click()
            expect(btn("删除标签 twilight sparkle")).to_be_disabled()
            check("全选本页标签").click()
            btn("批量编辑").click()
            expect(dialog("批量编辑标签")).to_be_visible()
            expect(group("敏感标签")).to_have_count(0)
            print("PASS staff role restrictions", flush=True)
            return
        btn("查重模式").click()
        btn("智能勾选（1）").click()
        expect(btn("批量编辑")).to_be_visible()
        snap("duplicates")
        btn("查看已选").click()
        expect(dialog("已选词条").get_by_text("#13", exact=False)).to_be_visible()
        btn("完成").click()
        btn("取消选择").click()
        btn("第 2 页").click()
        expect(page.get_by_text("oc:nyx", exact=True).first).to_be_visible()
        btn("按中文查重").click()
        expect(page.get_by_text("oc:pony", exact=True).first).to_be_visible()
        expect(btn("智能勾选（1）")).to_have_count(0)
        btn("查重模式").click()
        check("全选本页标签").click()
        expect(btn("批量编辑")).to_be_visible()
        snap("toolbar")
        btn("第 2 页").click()
        check("选择 oc:blackjack").click()
        btn("查看已选").click()
        expect(dialog("已选词条").get_by_text("3 个不在当前页", exact=False)).to_be_visible()
        btn("移除 artist:night sky").click()
        expect(btn("移除 artist:night sky")).to_have_count(0)
        btn("完成").click()
        btn("批量编辑").click()
        group("原创翻译").get_by_role("button", name="标记", exact=True).click()
        group("限制级").get_by_role("button", name="取消标记", exact=True).click()
        page.get_by_label("操作备注（选填）").fill("核对角色译名")
        snap("edit")
        tags[-1]["revision"] += 1
        btn("预览修改").click()
        expect(btn("排除异常项")).to_be_visible()
        expect(btn("确认保存")).to_have_count(0)
        assert not commits
        assert [r["id"] for r in plans[-1]["items"]] == [1, 2, 4]
        assert plans[-1]["items"][0]["patch"] == dict(original_translation=True, restricted=False)
        snap("conflict")
        btn("排除异常项").click()
        btn("预览修改").click()
        expect(btn("确认保存")).to_be_enabled()
        snap("preview")
        btn("确认保存").click()
        expect(dialog("预览修改")).to_have_count(0)
        assert len(commits) == 1 and tags[0]["original_translation"] and tags[1]["sensitive"]
        btn("第 1 页").click()
        check("全选本页标签").click()
        more("快速标记")
        switch = page.get_by_role("switch", name="标记 oc:littlepip", exact=True)
        switch.click()
        switch.click()
        expect(btn("预览修改")).to_be_disabled()
        btn("限制级").click()
        switch.click()
        expect(page.get_by_text("已修改 2 个标签", exact=True)).to_have_count(0)
        snap("quick")
        btn("预览修改").click()
        expect(btn("确认保存")).to_be_enabled()
        assert plans[-1]["items"] == [dict(id=1, expected_revision=2, patch=dict(restricted=True))]
        conflict = True
        btn("确认保存").click()
        expect(dialog("快速标记").get_by_text("有词条已更新或删除", exact=False)).to_be_visible()
        assert len(commits) == 2 and not tags[0]["restricted"]
        btn("取消").click()
        btn("放弃修改").click()
        conflict = False
        more("批量删除")
        btn("预览删除").click()
        expect(btn("确认删除")).to_be_disabled()
        snap("delete")
        dialog("预览删除").get_by_role("checkbox").locator("xpath=ancestor::label[1]").click()
        btn("确认删除").click()
        expect(btn("批量编辑")).to_have_count(0)
        assert len(commits) == 3 and len(tags) == 1 and not events and not errors, (events, errors)

        def tool(name):
            btn("工具").click()
            page.get_by_role("menuitem", name=name, exact=True).click()

        tool("批量纠错")
        page.get_by_label("错误译名", exact=True).fill("小杰\n未翻译\n小杰\n无匹配")
        page.get_by_label("操作备注（选填）").fill("修正旧别名")
        btn("预览纠错").click()
        check("纠正 oc:jack").click()
        btn("重新预览").click()
        expect(btn("确认纠正")).to_be_visible()
        assert corrections[-1]["exclude"] == [6]
        expect(dialog("预览纠错").get_by_text("未匹配：无匹配")).to_be_visible()
        expect(page.get_by_text("有词条已更新或删除，本批次未执行，请重新预览", exact=True)).to_have_count(
            0, timeout=15000
        )
        expect(page.get_by_text("已删除 3 个标签", exact=True)).to_have_count(0)
        snap("correction")
        btn("确认纠正").click()
        expect(dialog("预览纠错")).to_have_count(0)
        tool("批量操作记录")
        btn("查看详情").click()
        expect(btn("预览撤销")).to_be_enabled()
        btn("预览撤销").click()
        expect(btn("确认撤销")).to_be_visible()
        expect(page.get_by_text("已纠正 1 个词条", exact=True)).to_have_count(0)
        snap("undo")
        btn("确认撤销").click()
        expect(dialog("预览撤销")).to_have_count(0)
        assert audit == ["fix", "undo"] and not errors
        print("PASS", width, "grouped EN/CN duplicates, correction exclusions, audit and undo", flush=True)
        print(
            "PASS",
            width,
            "selection, explicit flags, conflict exclusion, frozen commit, reversible drafts, no per-row deletes",
            flush=True,
        )
    except Exception:
        print("errors", errors, "plans", plans[-1:], "commits", commits, flush=True)
        page.screenshot(path=out / f"failed-{width}-{role}.png")
        raise
    finally:
        ctx.close()


with sync_playwright() as engine, launch_browser(engine) as browser:
    base, upstream, _ = parse_runner_args()
    for width in (1440, 390, 320):
        exercise(browser, base, upstream, width, "super_admin")
    exercise(browser, base, upstream, 1440, "editor")

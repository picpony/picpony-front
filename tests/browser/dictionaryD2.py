"""Exercise the production UI with an isolated, stateful feedback queue."""

import re
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import expect, sync_playwright
from fixtures import ADMIN_USER, FixtureProxy, GalleryFixtures, create_context
from runtime import launch_browser, output_dir, parse_runner_args


def exercise(browser, base, upstream, width):
    proxy = FixtureProxy(base, upstream)
    out = output_dir("dictionary-d2")
    tag = dict(
        id=4,
        en="pony",
        cn="小马",
        aliases=[],
        category="species",
        description="",
        search_count=24311,
        original_translation=False,
        sensitive=False,
        restricted=False,
        revision=3,
    )

    def report(i, user, reason, suggestion, name="pony"):
        return dict(
            id=i,
            user_id=i if user else None,
            username=user,
            tag=name,
            content=reason,
            suggestion=suggestion,
            revision=0,
            status="pending",
            review_note="",
            handler_username=None,
            handled_at=None,
            created_at="2026-10-10T12:30:00Z",
        )

    rows = [
        report(9, "薄荷星", "建议补上常见的中文别称，方便搜索。", "小马驹"),
        report(8, None, "请核对这个词条的简介。", None),
        report(7, "游客", "缺少译名\n建议的正确翻译：夜空", None, "artist:night sky"),
    ]
    writes, errors, reviews = [], [], []
    conflict = False

    def route(r):
        req = r.request
        url = urlparse(req.url)
        query = parse_qs(url.query)
        path = url.path
        reply = lambda data: GalleryFixtures.json(r, data)
        if path.startswith("/api/v1/editor/dictionary/") and req.method != "GET":
            assert req.headers.get("x-csrf-token") and req.headers.get("idempotency-key")
        if path == "/api/v1/editor/dictionary/tags" and req.method == "GET":
            return reply(dict(tags=[tag], total_matches=1, stats=None))
        if path == "/api/v1/editor/dictionary/tags/exact":
            return reply(dict(tag=tag if query["name"] == ["pony"] else None))
        if path == "/api/v1/dictionary/tags/exact":
            return reply(dict(tag=tag))
        if path == "/api/v1/dictionary/feedback":
            data = req.post_data_json
            assert data == dict(tag="pony", content="术语表新增了一个别名", suggestion="马驹")
            rows.insert(0, report(10, "星光", data["content"], data["suggestion"]))
            return reply(dict(id=10))
        if path == "/api/v1/editor/dictionary/feedback":
            status = query.get("status", ["all"])[0]
            word = query.get("keyword", [""])[0]
            counts = {s: sum(t["status"] == s for t in rows) for s in ("pending", "processed", "rejected")}
            counts.update(
                all=len(rows), guests=sum(t["user_id"] is None and t["status"] == "pending" for t in rows)
            )
            page = [
                dict(
                    t,
                    current_translation=tag["cn"] if t["tag"] == "pony" else None,
                    pending_count=sum(u["tag"] == t["tag"] and u["status"] == "pending" for u in rows),
                )
                for t in rows
                if status in ("all", t["status"])
                and word in (t["tag"] + t["content"] + (t["username"] or ""))
            ]
            return reply(dict(feedback=page, counts=counts, next_cursor=None))
        if path.startswith("/api/v1/editor/dictionary/feedback/"):
            target = next(t for t in rows if t["id"] == int(path.rsplit("/", 1)[1]))
            data = req.post_data_json
            assert data["expected_revision"] == target["revision"]
            reviews.append(data)
            target.update(
                revision=target["revision"] + 1,
                status=data["status"],
                review_note=data["note"],
                handler_username="小编",
                handled_at="2026-10-11T11:23:00Z",
            )
            return reply({})
        if path == "/api/v1/admin/guest-feedback/deletions":
            assert req.headers.get("idempotency-key") and req.headers.get("x-csrf-token")
            rows[:] = [t for t in rows if t["user_id"] is not None or t["status"] != "pending"]
            return reply(dict(deleted_count=1))
        if path == "/api/v1/editor/dictionary/tags/4" and req.method == "PUT":
            data = req.post_data_json
            writes.append(data)
            if conflict:
                return GalleryFixtures.json(
                    r,
                    dict(error=dict(code="FEEDBACK_CONFLICT", message="反馈已更新，请刷新后重试")),
                    status=409,
                )
            if "feedback" in data:
                rows[0].update(revision=1, status="processed", review_note=data["feedback"]["note"])
            tag.update(aliases=data["aliases"], revision=tag["revision"] + 1)
            return reply(dict(id=4, revision=tag["revision"]))
        return proxy(r)

    ctx = create_context(
        browser,
        base,
        width=width,
        height=940,
        scheme="light" if width > 600 else "dark",
        user={**ADMIN_USER, "csrfToken": "fixture"},
        motion="off",
        route_handler=route,
    )
    page = ctx.new_page()
    page.set_default_timeout(6500)
    page.on("pageerror", lambda e: errors.append(str(e)))
    btn = lambda text: page.get_by_role("button", name=text, exact=True)
    queue = page.get_by_role("dialog", name="用户反馈与翻译申请")

    def open_queue():
        btn("用户反馈").click()
        expect(queue).to_be_visible()

    def chip(text):
        return queue.get_by_role("button", name=re.compile(text))

    try:
        # The server-rendered tag can be visible before its click handler is attached.
        page.goto(base + "/pic/1000", wait_until="networkidle")
        btn("pony").first.click()
        btn("反馈错误").click()
        page.get_by_label("反馈原因或说明").fill("术语表新增了一个别名")
        page.get_by_label("建议译名（选填）").fill("马驹")
        btn("提交反馈").click()
        expect(btn("反馈错误")).to_be_visible()
        assert rows[0]["id"] == 10
        page.goto(base + "/admin?tab=glossary", wait_until="networkidle")
        open_queue()
        expect(queue.get_by_text("马驹", exact=True)).to_be_visible()
        expect(chip("待处理\\s*4")).to_be_visible()
        assert queue.evaluate(
            "el=>[el,...el.querySelectorAll('li')].every(n=>n.scrollWidth<=n.clientWidth+2)"
        )
        assert chip("待处理").evaluate(
            "el=>el.querySelector('.truncate').scrollWidth<=el.querySelector('.truncate').clientWidth+1"
        )
        page.screenshot(path=out / f"queue-{width}.png")
        search = queue.get_by_placeholder("搜索标签、用户或内容…")
        search.fill("星光")
        expect(queue.get_by_role("listitem")).to_have_count(1)
        expect(chip("待处理\\s*4")).to_be_visible()
        search.fill("")
        expect(queue.get_by_role("listitem")).to_have_count(4)
        btn("忽略").nth(1).click()
        page.get_by_label("审核备注（选填）").fill("与已有别名重复")
        btn("确认忽略").click()
        expect(chip("已忽略\\s*1")).to_be_visible()
        chip("已忽略").click()
        expect(queue.get_by_text("审核备注：与已有别名重复")).to_be_visible()
        btn("标记为待处理").click()
        expect(chip("已忽略\\s*0")).to_be_visible()
        chip("待处理").click()
        expect(btn("忽略")).to_have_count(4)
        btn("处理并编辑标签").first.click()
        editor = page.get_by_role("region", name="编辑标签 pony")
        expect(editor.get_by_text("填入中文翻译")).to_be_visible()
        editor.get_by_role("button", name="取消", exact=True).click()
        expect(editor).to_have_count(0)
        btn("编辑标签 pony").click()
        expect(editor).to_be_visible()
        expect(editor.get_by_text("填入中文翻译")).to_have_count(0)
        editor.get_by_role("button", name="保存", exact=True).click()
        expect(editor).to_have_count(0)
        assert "feedback" not in writes[-1]
        open_queue()
        btn("处理并编辑标签").first.click()
        btn("填入中文翻译").click()
        expect(page.locator("#glossary-4-cn")).to_have_value("小马, 马驹")
        page.get_by_label("审核备注（选填）").fill("核对过术语表")
        expect(page.get_by_text("已标记为待处理", exact=True)).to_have_count(0)
        expect(page.get_by_text("已保存标签「pony」", exact=True)).to_have_count(0)
        editor.evaluate("el=>el.scrollIntoView({block:'start'})")
        page.screenshot(path=out / f"review-{width}.png")
        editor.get_by_role("button", name="保存", exact=True).click()
        expect(editor).to_have_count(0)
        assert writes[-1]["feedback"] == dict(id=10, expected_revision=0, note="核对过术语表")
        assert len(writes) == 2 and len(reviews) == 2
        open_queue()
        expect(chip("已采纳\\s*1")).to_be_visible()
        btn("清理游客反馈（1）").click()
        btn("清理").click()
        expect(chip("待处理\\s*2")).to_be_visible()
        expect(queue.get_by_text("artist:night sky", exact=True)).to_be_visible()
        btn("处理并编辑标签").last.click()
        create = page.get_by_role("dialog", name="添加新标签")
        create.get_by_role("button", name="填入中文翻译").click()
        expect(page.locator("#glossary-new-cn")).to_have_value("夜空")
        create.get_by_role("button", name="取消", exact=True).click()
        open_queue()
        btn("处理并编辑标签").first.click()
        conflict = True
        editor.get_by_role("button", name="保存", exact=True).click()
        expect(page.get_by_text("反馈已更新，请刷新后重试", exact=False).first).to_be_visible()
        expect(editor).to_be_visible()
        assert len(writes) == 3 and len(reviews) == 2 and not errors, errors
        print(
            "PASS",
            width,
            "submit, global counts, search, notes, reopen, detach, atomic accept, guest cleanup, legacy create, conflict",
            flush=True,
        )
    except Exception:
        print("errors", errors, "writes", writes, "reviews", reviews, flush=True)
        page.screenshot(path=out / f"failed-{width}.png")
        raise
    finally:
        ctx.close()


with sync_playwright() as engine, launch_browser(engine) as browser:
    base, upstream, _ = parse_runner_args()
    for width in (1440, 390, 320):
        exercise(browser, base, upstream, width)

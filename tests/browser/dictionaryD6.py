"""D6 production UI, isolated network fixtures."""

import hashlib
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import expect, sync_playwright
from fixtures import ADMIN_USER, FixtureProxy, GalleryFixtures, create_context
from runtime import launch_browser, output_dir, parse_runner_args


def exercise(browser, base, upstream, width):
    out = output_dir("dictionary-d6")
    proxy = FixtureProxy(base, upstream)
    jobs, writes, errors = [], [], []
    job_id = "b5ae8c32-25a8-4fe0-919d-db9e2f68d97c"

    def route(r):
        req = r.request
        path = urlparse(req.url).path
        if path == "/api/v1/editor/dictionary/tags":
            return GalleryFixtures.json(
                r,
                dict(
                    tags=[
                        dict(
                            id=1,
                            en="pony",
                            cn="小马",
                            description="",
                            search_count=400,
                            category="species",
                            aliases=[],
                            original_translation=False,
                            sensitive=False,
                            restricted=False,
                            revision=1,
                        )
                    ],
                    total_matches=1,
                    stats=dict(total=1, translated=1, leaderboard=[]),
                ),
            )
        if path.endswith("/restriction-stats"):
            return GalleryFixtures.json(
                r,
                dict(
                    available=True,
                    found=True,
                    sample_size=2000,
                    safe_count=100,
                    ratio=0.05,
                    total=6100,
                    restricted=True,
                ),
            )
        if path.startswith("/api/v1/admin/dictionary/imports"):
            if req.method == "GET":
                if path.endswith("/chunks"):
                    assert parse_qs(urlparse(req.url).query) == {"from_part": ["0"]}
                    return GalleryFixtures.json(
                        r,
                        dict(
                            kind="tags",
                            size=524291,
                            received=524288,
                            chunks=[dict(part=0, sha256=hashlib.sha256(b"x" * 524288).hexdigest())],
                        ),
                    )
                return GalleryFixtures.json(r, dict(jobs=jobs, active=None, previous=None, ready=False))
            assert req.headers.get("x-csrf-token")
            body = req.post_data_json
            writes.append(body)
            if path.endswith("/chunks"):
                if jobs[0]["size"] == 524291:
                    assert body == dict(part=1, data="YWJj")
                    jobs[0].update(state="preview", received=524291)
                    return GalleryFixtures.json(r, dict(received=524291))
                assert body["part"] == 0 and body["data"] == "YWJj"
                jobs[0].update(
                    state="preview",
                    received=3,
                    processed=778115,
                    total=778115,
                    source_dump="derpibooru_public_dump_2026_06_29.pgdump",
                    digest="a" * 64,
                    report=dict(created=1536, updated=32000, skipped=744497, long=80, conflicts=2),
                )
                return GalleryFixtures.json(r, dict(received=3))
            if path.endswith("/decision"):
                jobs[0].update(state="completed" if body["action"] == "publish" else "cancelled")
            else:
                jobs.append(
                    dict(
                        id=job_id,
                        kind=body["kind"],
                        state="uploading",
                        mine=True,
                        size=3,
                        received=0,
                        created_at="2026-06-29T09:00:00Z",
                        source_dump="",
                        report=None,
                    )
                )
            return GalleryFixtures.json(r, dict(id=job_id))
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
    btn = lambda title: page.get_by_role("button", name=title, exact=True)
    try:
        page.goto(base + "/admin?tab=glossary", wait_until="networkidle")
        btn("工具").click()
        page.get_by_role("menuitem", name="Derpibooru 数据更新").click()
        dlg = page.get_by_role("dialog", name="Derpibooru 数据更新")
        expect(dlg.get_by_text("选择或拖入数据包")).to_be_visible()
        page.screenshot(path=out / f"upload-{width}.png")
        dlg.locator("input[type=file]").set_input_files(
            dict(name="sample.ppsync", mimeType="application/octet-stream", buffer=b"abc")
        )
        btn("上传并校验").click()
        expect(btn("确认发布")).to_be_visible()
        assert len(writes) == 2
        assert dlg.evaluate("(el)=>el.scrollWidth<=el.clientWidth+1")
        page.screenshot(path=out / f"preview-{width}.png")
        btn("确认发布").click()
        page.get_by_role("alertdialog").or_(page.get_by_role("dialog", name="确认发布数据")).last.get_by_role(
            "button"
        ).last.click()
        expect(dlg.get_by_text("已发布", exact=True)).to_be_visible()
        assert writes[-1]["action"] == "publish"
        dlg.get_by_text("查看校验统计").click()
        expect(dlg.get_by_text("过长", exact=True)).to_be_visible()
        expect(dlg.get_by_text("80", exact=True)).to_be_visible()
        assert dlg.evaluate("(el)=>el.scrollWidth<=el.clientWidth+1")
        dlg.get_by_role("button", name="关闭", exact=True).last.click()
        jobs[0].update(state="uploading", size=524291, received=524288, report=None)
        btn("工具").click()
        page.get_by_role("menuitem", name="Derpibooru 数据更新").click()
        picker = dlg.locator("input[type=file]")
        before = len(writes)
        picker.set_input_files(
            dict(name="wrong.ppsync", mimeType="application/octet-stream", buffer=b"z" * 524288 + b"abc")
        )
        btn("核对并续传").click()
        expect(page.get_by_text("文件与已上传分片不一致", exact=False).first).to_be_visible()
        assert len(writes) == before
        picker.set_input_files(
            dict(name="sample.ppsync", mimeType="application/octet-stream", buffer=b"x" * 524288 + b"abc")
        )
        btn("核对并续传").click()
        expect(btn("确认发布")).to_be_visible()
        assert writes[before:] == [dict(part=1, data="YWJj")]
        dlg.get_by_role("button", name="关闭", exact=True).last.click()
        btn("编辑标签 pony").click()
        btn("查看分级建议").click()
        expect(page.get_by_text("建议标记为限制级", exact=False)).to_be_visible()
        expect(page.get_by_role("switch", name="限制级标签")).not_to_be_checked()
        assert not errors, errors
        print("PASS", width, "preview, explicit publish, manual rating")
    except Exception:
        print(page.locator("body").inner_text()[-690:], writes, errors)
        page.screenshot(path=out / f"failure-{width}.png")
        raise
    finally:
        ctx.close()


with sync_playwright() as engine, launch_browser(engine) as browser:
    base, upstream, _ = parse_runner_args()
    for width in (1440, 390):
        exercise(browser, base, upstream, width)

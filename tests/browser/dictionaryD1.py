"""Exercise exact tag lookup, glossary search and attribute isolation on a production build."""

from urllib.parse import parse_qs, urlparse, urlencode
from playwright.sync_api import expect, sync_playwright
from fixtures import ADMIN_USER, FixtureProxy, GalleryFixtures, create_context, unwrap
from runtime import launch_browser, output_dir, parse_runner_args


def open_entry(page, name, *, section="regular"):
    # Server-rendered chips are visible before hydration. Wait for the detail, not its media.
    expect(page.locator("html")).to_have_attribute("data-image-hero-state", "detail-idle")
    group = page.locator(f'[data-image-detail-tag-section="{section}"]')
    label = name
    if section != "regular":
        label = name.split(":", 1)[1]
        expect(group.get_by_role("button")).to_have_count(1)

    def matches(response):
        url = urlparse(response.url)
        return url.path == "/api/v1/dictionary/tags/exact" and parse_qs(url.query).get("name") == [name]

    with page.expect_response(matches) as result:
        group.get_by_role("button", name=label, exact=True).click()
    assert result.value.ok, result.value.status
    dialog = page.get_by_role("dialog", name=name, exact=True)
    expect(dialog.get_by_text("中文名", exact=True)).to_be_visible()
    return dialog


def exercise(browser, base, upstream, width):
    proxy = FixtureProxy(base, upstream)
    out = output_dir("dictionary-d1")
    words = [
        ("oc:littlepip", "小皮", "oc", 157, True, False, False),
        ("twilight sparkle", "紫悦", "character", 68020, False, False, False),
        ("artist:night sky", "夜空", "artist", 321, True, True, True),
        ("pony", "小马", "species", 62408, False, False, False),
        ("starlight glimmer", "未翻译", "character", 18241, False, False, False),
    ]
    tags = [
        dict(
            id=i + 1,
            en=en,
            cn=cn,
            aliases=["暮光闪闪"] if i == 1 else [],
            category=category,
            description="《小马国辐射》中的原创角色。" if not i else "",
            search_count=count,
            original_translation=original,
            sensitive=sensitive,
            restricted=restricted,
            revision=1,
        )
        for i, (en, cn, category, count, original, sensitive, restricted) in enumerate(words)
    ]
    reads, writes, errors, exact = [], [], [], []

    def route(r):
        if urlparse(r.request.url).path == "/api/v1/dictionary/translations":
            return GalleryFixtures.json(r, dict(translations=dict(littlepip="皮皮"), categories={}))
        if urlparse(r.request.url).path == "/api/v1/dictionary/contributors":
            return GalleryFixtures.json(
                r,
                dict(
                    leaderboard=[
                        dict(user_id=1, username="Fixture Translator", count=7),
                        dict(user_id=2, username="Second Contributor", count=4),
                    ]
                ),
            )
        if urlparse(r.request.url).path == "/api/v1/translations":
            return GalleryFixtures.json(r, dict(translation="说明译文"))
        if unwrap(r.request.url, base).path == "/api/v1/json/search/tags":
            return GalleryFixtures.json(
                r,
                dict(
                    tags=[
                        dict(name="other", description="不要采用"),
                        dict(
                            name="oc:littlepip",
                            images=7,
                            aliases=["pip"],
                            short_description="Short reference",
                            description="Long reference",
                        ),
                    ],
                    total=2,
                ),
            )
        req = r.request
        url = urlparse(req.url)
        params = parse_qs(url.query)
        if url.path == "/api/v1/editor/dictionary/tags":
            reads.append(params)
            subset = tags
            if params.get("keyword") == ["原创"]:
                subset = [t for t in tags if t["original_translation"]]
            if params.get("keyword") == ["en:oc:* AND 原创"]:
                subset = [tags[0]]
            return GalleryFixtures.json(
                r,
                dict(
                    tags=subset,
                    total_matches=len(subset),
                    stats=dict(
                        total=5,
                        translated=4,
                        ten_plus=dict(total=4, translated=3),
                        leaderboard=[dict(user_id=1, username="Fixture Translator", count=7)],
                    ),
                ),
            )
        if url.path.endswith("/dictionary/tags/exact"):
            name = params["name"][0]
            exact.append((url.path, name))
            if name == "offline":
                return GalleryFixtures.json(r, {"error": {"code": "DOWN", "message": "读取失败"}}, status=503)
            row = next((t for t in tags if t["en"] == name), None)
            if row and row["sensitive"] and url.path == "/api/v1/dictionary/tags/exact":
                row = None
            return GalleryFixtures.json(r, dict(tag=row))
        if url.path == "/api/v1/editor/dictionary/tags/1" and req.method == "PUT":
            data = req.post_data_json
            assert req.headers.get("x-csrf-token") and req.headers.get("idempotency-key")
            writes.append(data)
            tags[0].update(**data, revision=2)
            return GalleryFixtures.json(r, dict(id=1, revision=2))
        return proxy(r)

    ctx = create_context(
        browser,
        base,
        width=width,
        height=980,
        scheme="light" if width > 600 else "dark",
        user={**ADMIN_USER, "csrfToken": "fixture"},
        motion="off",
        route_handler=route,
    )
    page = ctx.new_page()
    page.set_default_timeout(9000)
    page.on("pageerror", lambda e: errors.append(str(e)))
    btn = lambda text: page.get_by_role("button", name=text, exact=True)
    go = lambda name: page.goto(
        base + "/admin?" + urlencode(dict(tab="glossary", editTag=name)), wait_until="networkidle"
    )
    try:
        page.goto(base + "/admin?tab=glossary", wait_until="networkidle")
        expect(btn("编辑标签 oc:littlepip")).to_be_visible()
        page.screenshot(path=out / f"overview-{width}.png")
        expect(page.get_by_text("10 图及以上标签", exact=True)).to_be_visible()
        expect(page.get_by_text("Fixture Translator", exact=True)).to_be_visible()
        btn("展开排行").click()
        expect(page.get_by_text("Second Contributor", exact=True)).to_be_visible()
        with page.expect_response(
            lambda r: parse_qs(urlparse(r.url).query).get("keyword") == ["译者:Second Contributor"]
        ):
            btn("查看译者 Second Contributor").click()
        expect(page.get_by_label("搜索标签", exact=True)).to_have_value("译者:Second Contributor")
        page.screenshot(path=out / f"ranking-{width}.png")
        btn("收起排行").click()
        btn("工具").click()
        page.get_by_role("menuitem", name="敏感标签管理", exact=True).click()
        expect(btn("退出敏感管理")).to_be_visible()
        assert reads[-1]["keyword"] == ["敏感"]
        btn("退出敏感管理").click()
        btn("高级搜索").click()
        btn("名称异常").click()
        expect(page.get_by_label("搜索标签", exact=True)).to_have_value("名称异常")
        page.get_by_label("搜索标签", exact=True).fill("")
        btn("原创翻译").click()
        expect(btn("编辑标签 pony")).to_have_count(0)
        assert reads[-1]["advanced"] == ["true"] and reads[-1]["keyword"] == ["原创"]
        btn("完整匹配").click()
        with page.expect_response(
            lambda r: parse_qs(urlparse(r.url).query).get("keyword") == ["en:oc:* AND 原创"]
            and "advanced=true" in r.url
            and "exact=true" in r.url
        ):
            page.get_by_label("搜索标签", exact=True).fill("en:oc:* AND 原创")
        expect(btn("编辑标签 artist:night sky")).to_have_count(0)
        expect(btn("语法与示例")).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.screenshot(path=out / f"filters-{width}.png")
        btn("语法与示例").click()
        page.screenshot(path=out / f"help-{width}.png")
        page.get_by_text("热门未译标签", exact=True).click()
        expect(page.get_by_label("搜索标签", exact=True)).to_have_value("count.gte:1000 AND 未翻译")
        go("oc:littlepip")
        field = page.locator("#glossary-1-cn")
        expect(field).to_have_value("小皮")
        btn("翻译辅助").click()
        btn("littlepip · 皮皮").click()
        expect(field).to_have_value("小皮, 皮皮")
        btn("设为主译名 皮皮").click()
        expect(field).to_have_value("皮皮, 小皮")
        btn("移除译名 皮皮").click()
        expect(field).to_have_value("小皮")
        btn("查看 Derpibooru 参考").click()
        expect(page.get_by_text("Short reference", exact=True)).to_be_visible()
        expect(page.get_by_text("不要采用", exact=True)).to_have_count(0)
        btn("翻译说明").first.click()
        expect(page.get_by_text("说明译文", exact=True)).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
        page.screenshot(path=out / f"assist-{width}.png")
        btn("收起翻译辅助").click()
        assert not writes
        panel = page.get_by_role("region", name="编辑标签 oc:littlepip")
        original = panel.get_by_role("switch", name="原创翻译")
        sensitive = panel.get_by_role("switch", name="敏感标签")
        restricted = panel.get_by_role("switch", name="限制级标签")
        expect(original).to_be_checked()
        sensitive.click()
        expect(original).to_be_checked()
        expect(restricted).not_to_be_checked()
        expect(panel.get_by_text("未保存", exact=True)).to_be_visible()
        panel.get_by_role("button", name="保存", exact=True).scroll_into_view_if_needed()
        page.screenshot(path=out / f"edit-{width}.png")
        panel.get_by_role("button", name="保存", exact=True).click()
        expect(field).to_have_count(0)
        assert len(writes) == 1 and writes[0]["original_translation"] and writes[0]["sensitive"]
        assert not writes[0]["restricted"] and writes[0]["expected_revision"] == 1
        assert exact[0] == ("/api/v1/editor/dictionary/tags/exact", "oc:littlepip")
        go("offline")
        expect(page.get_by_text("词库加载失败", exact=False).first).to_be_visible()
        expect(page.get_by_role("dialog")).to_have_count(0)
        print(
            "PASS",
            width,
            "search, deep link, independent flags, stale-safe write and failed read",
            flush=True,
        )
        detail = base + "/pic/2000000003"
        for index, (prefix, section) in enumerate((("oc", "ocs"), ("artist", "artists")), start=6):
            name = prefix + ":pony"
            tags.append(dict(tags[3], id=index, en=name, category=prefix))
            page.goto(detail, wait_until="domcontentloaded")
            dialog = open_entry(page, name, section=section)
            expect(page).to_have_url(detail)
            link = dialog.get_by_role("link", name="编辑词条", exact=True)
            expect(link).to_be_visible()
            assert exact[-1] == ("/api/v1/dictionary/tags/exact", name)
            assert parse_qs(urlparse(link.get_attribute("href")).query)["editTag"] == [name]
            if prefix == "oc":
                page.screenshot(path=out / f"tag-{width}.png")
            dialog.get_by_role("button", name="搜索此标签", exact=True).click()
            expect(page).to_have_url(base + "/search?" + urlencode({"q": name}))
        print("PASS", width, "OC and artist chips open entries before explicit namespaced search", flush=True)
        if width > 600:
            page.goto(base + "/pic/1000", wait_until="domcontentloaded")
            dialog = open_entry(page, "pony")
            edit = dialog.get_by_role("link", name="编辑词条", exact=True)
            expect(edit).to_be_visible()
            assert exact[-1] == ("/api/v1/dictionary/tags/exact", "pony")
            with ctx.expect_page() as opened:
                edit.click()
            other = opened.value
            expect(other.locator("#glossary-4-cn")).to_have_value("小马")
            other.close()
            print("PASS image tag to editor", flush=True)
            for role in ("user", "editor", None):
                user = {**ADMIN_USER, "role": role} if role else None

                def scoped(r):
                    if urlparse(r.request.url).path == "/api/v1/me":
                        return GalleryFixtures.json(r, dict(user=user), status=200 if user else 401)
                    return route(r)

                alt = create_context(
                    browser, base, width=width, height=980, user=user, motion="off", route_handler=scoped
                )
                try:
                    pic = alt.new_page()
                    pic.goto(base + "/pic/1000", wait_until="domcontentloaded")
                    dialog = open_entry(pic, "pony")
                    expect(dialog.get_by_role("link", name="编辑词条", exact=True)).to_have_count(
                        int(role == "editor")
                    )
                finally:
                    alt.close()
            print("PASS editor, user and anonymous visibility", flush=True)
        assert not errors, errors
    except Exception:
        print("errors:", errors, "reads:", reads[-2:], "exact:", exact[-3:], flush=True)
        page.screenshot(path=out / f"failed-{width}.png")
        raise
    finally:
        ctx.close()


with sync_playwright() as engine, launch_browser(engine) as browser:
    base, upstream, _ = parse_runner_args()
    for width in (1440, 390):
        exercise(browser, base, upstream, width)

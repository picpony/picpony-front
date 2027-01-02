"""Publishing and independent model bindings against local fixtures, never real credentials."""
from hashlib import sha256
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright

from fixtures import ADMIN_USER, GalleryFixtures, create_context
from runtime import launch_browser, output_dir, parse_runner_args


def config():
    providers, models = [], []
    for i, title in enumerate(["星云工作室", "天马云"]):
        provider = dict(id=f"provider-{i}", revision=1, name=title, provider_type="openai_compatible",
                        base_url=f"https://example.test/api/{i}", enabled=True, key_available=True,
                        has_key=True, key_hint="•••• 6789", model_count=2,
                        model_catalog=["vision-small", "vision-long-model-name-for-narrow-displays-2026"])
        providers.append(provider)
        for j, name in enumerate([["日常对话", "图像识别"], ["快速回复", "备用对话"]][i]):
            index = len(models)
            models.append(dict(id=f"model-{index}", name=name, provider_id=provider["id"], revision=1,
                               provider_name=title, provider_type=provider["provider_type"], provider_enabled=True,
                               model=f"test-model-{i}-{j}", timeout_ms=30000, max_tokens=4096, thinking="off",
                               enabled=True, chat_enabled=index != 1, is_primary=index == 0,
                               fallback_rank=max(index - 1, 0), ready=True, status="ready"))
    harness = dict(revision=1, system_prompt="", model_rounds_per_run=8, max_cumulative_rounds=24,
                   context_max_turns=12, context_max_tokens=32000, compaction_model_id=None,
                   compaction_ready=False, compaction_status="not_configured", auto_tag_model_id=None,
                   auto_tag_ready=False, auto_tag_status="not_configured", semantic_search_model_id=None,
                   semantic_search_ready=False, semantic_search_status="not_configured")
    harness["auto_tag_prompt"] = harness["auto_tag_default_prompt"] = "图像识别\n只标注可见内容。"
    harness["semantic_search_prompt"] = harness["semantic_search_default_prompt"] = "检索标签\n搜索词：{query}"
    return dict(revision=1, providers=providers, models=models, harness=harness)


def exercise(browser, base, upstream, width, scheme, motion="standard"):
    gallery = GalleryFixtures(base, upstream)
    snapshot = config()
    pending, writes, errors = [], [], []
    batches, submissions = [], []
    image = gallery.png(2)
    digest = sha256(image).hexdigest()
    reply = GalleryFixtures.json

    def handle(route):
        req = route.request
        path = urlparse(req.url).path
        assert not path.startswith("/api/v1/admin/semantic-cloud"), path
        if path == "/api/v1/admin/relay-config":
            return reply(route, dict(concurrency=5, switchback_enabled=False, switchback_attempts=0,
                                     whitelisted_ips=[], allowed_origins=[]))
        if path == "/api/v1/admin/relay/stats":
            return reply(route, dict(stats=[], pagination=dict(page=1, total=0), available=True))
        if path == "/api/v1/admin/assistant/providers":
            return reply(route, snapshot)
        if path in ("/api/v1/admin/assistant/auto-tag-config", "/api/v1/admin/assistant/semantic-search-config"):
            feature = "auto_tag" if path.endswith("/auto-tag-config") else "semantic_search"
            data = req.post_data_json
            assert req.method == "PUT" and data["revision"] == snapshot["revision"], data
            writes.append(data)
            model_id = data[f"{feature}_model_id"]
            snapshot["revision"] += 1
            harness = snapshot["harness"]
            harness["revision"] = snapshot["revision"]
            harness[f"{feature}_model_id"] = model_id
            harness[f"{feature}_ready"] = bool(model_id)
            harness[f"{feature}_status"] = "ready" if model_id else "not_configured"
            key = f"{feature}_prompt"
            if key in data:
                harness[key] = data[key].strip() or harness[f"{feature}_default_prompt"]
            return reply(route, harness)
        if path == "/api/v1/admin/semantic-search":
            assert req.method == "GET"
            return reply(route, dict(semantic_search_mode="qwen", semantic_search_enabled=True))
        if path == "/api/v1/admin/search/feedback":
            return reply(route, dict(feedback=[], next_cursor=None, counts=dict(new=0, archived=0, all=0)))
        if path == "/api/v1/admin/assistant/chat-routing-config":
            writes.append(req.post_data_json)
            snapshot["revision"] += 1
            snapshot["harness"]["revision"] = snapshot["revision"]
            for rank, key in enumerate(req.post_data_json["fallback_model_ids"], 1):
                next(m for m in snapshot["models"] if m["id"] == key)["fallback_rank"] = rank
            return reply(route, snapshot)
        if path == "/api/v1/me/auto-tags/status":
            return reply(route, {"available": snapshot["harness"]["auto_tag_ready"]})
        if path == "/api/v1/me/auto-tags":
            pending.append(route)
            return
        if path == "/api/v1/me/uploads/works":
            return reply(route, {"asset": digest, "url": f"https://example.test/{digest}"}, 201)
        if path == "/api/v1/me/derpi/images":
            submissions.append(req.post_data_json["tag_input"])
            return reply(route, {"image": {"id": 2345}})
        if path == "/api/v1/dictionary/translations":
            batches.append(req.post_data_json["tags"])
            return reply(route, {"translations": {}, "categories": {"pony": "species", "fluttershy": "character",
                                                                   "g4": "origin", "sunprint": "artist",
                                                                   "studio": "artist"}})
        if path == "/api/v1/dictionary/tags":
            choices = [("pony", "species"), ("pony tail", "content_fanmade"), ("pony ears", "general"),
                       ("artist:star", "artist"), ("sketch", "artist")]
            tags = [dict(id=i, en=name, cn="", aliases=[], category=category, description="",
                         sensitive=False, restricted=False, search_count=100-i)
                    for i, (name, category) in enumerate(choices, 1)]
            return reply(route, {"tags": tags})
        return gallery.proxy(route)

    height = {320: 568, 360: 640, 390: 844}.get(width, 940)
    field_height, caption_y = (48, 12) if width < 640 else (56, 16)
    context = create_context(browser, base, width=width, height=height, scheme=scheme, motion=motion,
                             device_scale_factor=1, route_handler=handle,
                             user={**ADMIN_USER, "csrfToken": "fixture", "upstream_credential_status": "key_verified",
                                   "upstream_credential_revision": 1, "upstream_binding_revision": 1})
    page = context.new_page()
    page.set_default_timeout(9000)
    page.on("pageerror", lambda error: errors.append(str(error)))
    out = output_dir("auto-tags")

    def capture(name):
        page.wait_for_function("() => !document.querySelector('[data-tab-pane-leaving]')")
        page.evaluate("""async () => {
            await document.fonts.ready;
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const finite = document.getAnimations().filter(a => a.playState === "running" &&
                a.effect.getComputedTiming().endTime < 1500);
            await Promise.allSettled(finite.map(a => a.finished));
        }""")
        page.screenshot(path=out / f"{name}-{width}.png")
        assert page.locator("main").evaluate("e => e.scrollWidth <= e.clientWidth + 1"), name

    def button(label):
        return page.get_by_role("button", name=label, exact=True)

    def tab(label):
        page.get_by_role("tab", name=label, exact=True).click()

    def edit_prompt(feature, title, save_label, model_id, custom):
        prompt = page.get_by_role("textbox", name=f"{title}提示词", exact=True)
        restore = button("恢复默认")
        save = button(save_label)
        original = snapshot["harness"][f"{feature}_default_prompt"]
        revision, before = snapshot["revision"], len(writes)
        expect(prompt).to_have_value(original)
        expect(restore).to_be_disabled()
        if feature == "semantic_search":
            prompt.fill("缺少搜索词占位符")
            expect(prompt).to_have_attribute("aria-invalid", "true")
            expect(save).to_be_disabled()
        prompt.fill(f"  {custom}  ")
        capture(f"{feature}-prompt")
        save.click()
        expect(page.get_by_role("alertdialog", name=f"确认保存{title}提示词")).to_be_visible()
        assert len(writes) == before
        button("确认").click()
        expect(prompt).to_have_value(custom)
        expect(save).to_be_disabled()
        assert writes[-1] == {"revision": revision, f"{feature}_model_id": model_id, f"{feature}_prompt": custom}, writes

        restore.click()
        expect(prompt).to_have_value(original)
        button("放弃修改").click()
        expect(prompt).to_have_value(custom)
        restore.click()
        save.click()
        expect(page.get_by_role("alertdialog", name=f"确认恢复{title}默认提示词")).to_be_visible()
        assert len(writes) == before + 1 and snapshot["harness"][f"{feature}_prompt"] == custom
        button("确认").click()
        expect(page.get_by_text(f"已恢复{title}默认提示词", exact=True).first).to_be_visible()
        expect(prompt).to_have_value(original)
        expect(save).to_be_disabled()
        assert writes[-1] == {"revision": revision + 1, f"{feature}_model_id": model_id, f"{feature}_prompt": ""}, writes

    try:
        page.goto(base + "/admin?tab=ai-assistant", wait_until="networkidle")
        provider = page.get_by_role("region", name="星云工作室", exact=True)
        expect(provider.get_by_role("listitem")).to_have_count(2)
        expect(provider).not_to_contain_text("快速回复")
        capture("providers")
        provider.get_by_role("button", name="为 星云工作室 添加模型", exact=True).click()
        dialog = page.get_by_role("dialog", name="添加模型配置")
        expect(dialog).to_be_visible()
        expect(dialog.get_by_role("combobox", name="所属供应商")).to_contain_text("星云工作室")
        expect(dialog).not_to_contain_text("参与对话路由")
        name = dialog.get_by_role("textbox", name="配置名称")
        choice = dialog.get_by_role("combobox", name="所属供应商")
        expect(choice).to_have_text("星云工作室")
        # The button keeps only the selected value. Every caption uses the
        # same native label, even an explicit option with an empty-string id.
        name.blur()
        capture("model-rest")
        metrics = """el => {
            const field = el.closest(".m3-field");
            const box = field.getBoundingClientRect();
            const label = el.labels[0].firstElementChild.getBoundingClientRect();
            const surface = field.querySelector("fieldset");
            const style = getComputedStyle(surface);
            const value = el.querySelector("[data-field-value]")?.getBoundingClientRect();
            const firstLine = value?.top ?? el.getBoundingClientRect().top + parseFloat(getComputedStyle(el).paddingTop);
            return {top:box.top, height:box.height, width:box.width, x:label.left - box.left,
                    y:(label.top + label.bottom) / 2 - box.top, gap:firstLine - label.bottom,
                    ink:getComputedStyle(surface, "::after").opacity, bg:style.backgroundColor,
                    frame:[style.borderTopWidth, style.borderLeftWidth, style.borderRightWidth, style.borderBottomWidth]};
        }"""
        empty = name.evaluate(metrics)
        assert abs(empty["y"] - field_height / 2) < 1 and empty["frame"] == ["0px"] * 4, empty
        assert empty["bg"] != "rgba(0, 0, 0, 0)"
        # Check the actual transition, not just its docked end state. Sampling in
        # the same frame as focus avoids a timing race on lower-end machines.
        moved = name.evaluate("""el => {
            const label = el.labels[0].firstElementChild;
            el.focus();
            return label.getAnimations().some(a => a.transitionProperty === "transform" &&
                a.effect.getComputedTiming().duration > 0);
        }""")
        assert moved == (motion == "standard"), (motion, moved)
        capture("model-form")
        focus = name.evaluate(metrics)
        assert focus["height"] == field_height and abs(focus["y"] - caption_y) < 1 and focus["ink"] == "1", focus
        assert focus["gap"] >= -0.25 and empty["top"] == focus["top"] and focus["frame"] == empty["frame"], focus
        selected = choice.evaluate(metrics)
        assert abs(selected["y"] - focus["y"]) < 1 and selected["gap"] >= -0.25, selected
        assert selected["bg"] == focus["bg"] and selected["height"] == field_height, selected
        assert choice.evaluate("el => el.labels.length === 1 && !el.contains(el.labels[0])")
        if width > 1000:
            level = dialog.get_by_role("combobox", name="思考等级").bounding_box()
            limit = dialog.get_by_role("textbox", name="最大输出长度（K）").bounding_box()
            assert abs(level["y"] - limit["y"]) < 1 and level["width"] < 240, level
        name.fill("测试模型")
        name.blur()
        capture("model-filled")
        filled = name.evaluate(metrics)
        assert filled["ink"] == "0" and abs(filled["y"] - caption_y) < 1 and filled["gap"] >= -0.25, filled
        name.fill("")
        name.blur()
        capture("model-clear")
        cleared = name.evaluate(metrics)
        assert abs(cleared["y"] - field_height / 2) < 1, cleared
        choice.click()
        expect(page.get_by_role("option", name="星云工作室（OpenAI）")).to_be_visible()
        assert page.get_by_role("option", name="星云工作室（OpenAI）").evaluate("el => el.offsetHeight === 44")
        capture("model-choice")
        # A helper belongs to the field description, not the menu origin.
        expect(choice).to_have_accessible_description("切换后同步模型目录与思考等级")
        assert choice.evaluate("""el => {
            const list = document.getElementById(el.getAttribute("aria-controls"));
            const menu = list.getBoundingClientRect();
            const rect = el.getBoundingClientRect();
            const help = document.getElementById(el.getAttribute("aria-describedby")).getBoundingClientRect();
            const surface = list.querySelector("[data-list-surface]");
            const menuStyle = getComputedStyle(surface);
            const dialog = el.closest('[data-modal-overlay]');
            const fill = getComputedStyle(el.closest(".m3-field").querySelector("fieldset"));
            return Math.abs(rect.left - menu.left) < 1 && Math.abs(rect.width - menu.width) < 1 &&
                Number(getComputedStyle(list).zIndex) > Number(getComputedStyle(dialog).zIndex) &&
                menuStyle.backgroundColor !== fill.backgroundColor && getComputedStyle(surface, "::after").boxShadow !== "none" &&
                getComputedStyle(list, "::after").boxShadow === getComputedStyle(surface, "::after").boxShadow &&
                getComputedStyle(list).boxShadow === "none" &&
                help.top >= rect.bottom && Math.abs(help.top - rect.bottom - 4) < 1 &&
                ((Math.abs(menu.top - rect.bottom) < 1 && menuStyle.borderTopLeftRadius === "0px" &&
                  fill.borderBottomLeftRadius === "4px") ||
                 (Math.abs(menu.bottom - rect.top) < 1 && menuStyle.borderBottomLeftRadius === "0px" &&
                  fill.borderTopLeftRadius === "4px"));
        }""")
        page.keyboard.press("Escape")
        expect(page.get_by_role("listbox")).to_have_count(0)
        expect(dialog.get_by_text("切换后同步模型目录与思考等级")).to_be_visible()
        # An editable combobox with help anchors to its textbox, too.
        model = dialog.get_by_role("combobox", name="模型名称", exact=True)
        model.click()
        choices = page.get_by_role("listbox", name="供应商可用模型列表")
        expect(choices).to_be_visible()
        assert choices.get_by_role("option", name="vision-small", exact=True).evaluate("el => el.offsetHeight === 40")
        capture("model-suggestions")
        assert model.evaluate("""el => {
            const list = document.getElementById(el.getAttribute("aria-controls"));
            const menu = list.getBoundingClientRect(), field = el.closest(".m3-field").getBoundingClientRect();
            return Math.abs(menu.width-field.width) < 1 && Math.abs(menu.left-field.left) < 1 &&
                Math.min(Math.abs(menu.top-field.bottom), Math.abs(menu.bottom-field.top)) < 1;
        }""")
        choices.click(position={"x": 4, "y": 10})
        expect(model).to_be_focused()
        model.press("ArrowDown")
        model.press("Enter")
        expect(model).to_have_value("vision-small")
        expect(choices).to_have_count(0)
        dialog.get_by_role("button", name="取消").click()
        page.get_by_role("button", name="放弃修改", exact=True).click()
        expect(dialog).not_to_be_visible()

        tab("对话路由")
        button("上移 备用对话").click()
        expect(page.get_by_role("list", name="备选模型顺序").get_by_role("listitem").first).to_contain_text("备用对话")
        capture("routing")
        add = page.get_by_role("combobox", name="添加备选模型")
        assert abs(add.evaluate(metrics)["y"] - field_height / 2) < 1
        add.click()
        expect(page.get_by_role("listbox", name="添加备选模型")).to_be_visible()
        capture("choice-open")
        floated = add.evaluate(metrics)
        assert abs(floated["y"] - caption_y) < 1 and floated["gap"] >= -0.25, floated
        expect(add).to_have_attribute("aria-expanded", "true")
        page.keyboard.press("Escape")
        rows = page.get_by_role("list", name="备选模型顺序").get_by_role("listitem")
        assert rows.evaluate_all("([a,b]) => a.getBoundingClientRect().bottom <= b.getBoundingClientRect().top + 1")
        button("保存对话路由").click()
        button("确认").click()
        expect(button("保存对话路由")).to_be_disabled()
        expect(page.get_by_text("已保存对话路由", exact=True).first).to_be_visible()
        assert writes == [dict(revision=1, primary_model_id="model-0", fallback_model_ids=["model-3", "model-2"])], writes

        tab("自动打标")
        select = page.get_by_role("combobox", name="自动打标模型")
        assert abs(select.evaluate(metrics)["y"] - caption_y) < 1
        select.click()
        page.get_by_role("option", name="星云工作室 · 图像识别 · test-model-0-1").click()
        expect(select).to_have_text("图像识别")
        capture("binding")
        assert select.bounding_box()["width"] <= 320.5
        expect(select).to_have_accessible_description("仅列出已就绪的模型，请确认模型支持图片输入。")
        button("保存自动打标设置").click()
        button("确认").click()
        expect(page.locator("h3").filter(has_text="自动打标").get_by_text("已就绪", exact=True)).to_be_visible()
        assert writes[-1] == dict(revision=2, auto_tag_model_id="model-1"), writes

        tab("智能搜索模型")
        expect(page.get_by_text("启用智能解析后，搜索词可能会发送给所选供应商。", exact=False)).to_be_visible()
        search_model = page.get_by_role("combobox", name="智能搜索模型", exact=True)
        search_model.click()
        page.get_by_role("option", name="星云工作室 · 图像识别 · test-model-0-1").click()
        expect(search_model).to_have_text("图像识别")
        assert search_model.bounding_box()["width"] <= 320.5
        button("保存智能搜索模型").click()
        expect(page.get_by_role("alertdialog")).to_contain_text("设为智能搜索模型")
        button("确认").click()
        expect(page.locator("h3").filter(has_text="智能搜索").get_by_text("已就绪", exact=True)).to_be_visible()
        assert writes[-1] == dict(revision=3, semantic_search_model_id="model-1"), writes
        capture("semantic-binding")
        tab("供应商与模型")
        expect(provider).to_contain_text("自动打标 · 智能搜索")
        button("删除模型 图像识别").click()
        expect(page.get_by_role("alertdialog")).to_contain_text("解绑智能搜索模型")
        button("取消").click()
        tab("智能搜索模型")
        search_model.click()
        page.get_by_role("option", name="解绑模型", exact=True).click()
        button("保存智能搜索模型").click()
        expect(page.get_by_role("alertdialog", name="确认解绑模型")).to_contain_text("搜索解析方式不变")
        button("确认").click()
        expect(button("保存智能搜索模型")).to_be_disabled()
        assert writes[-1] == dict(revision=4, semantic_search_model_id=None), writes
        assert snapshot["harness"]["auto_tag_ready"]
        edit_prompt("semantic_search", "智能搜索", "保存智能搜索模型", None, "待解析：{query}\n保留组合条件。")
        tab("自动打标")
        edit_prompt("auto_tag", "自动打标", "保存自动打标设置", "model-1", "先识别主体。\n再检查背景。")
        expect(select).to_have_text("图像识别")

        page.goto(base + "/admin?tab=semantic", wait_until="networkidle")
        expect(page.get_by_role("combobox", name="解析模型")).to_have_text("智能解析")
        expect(page.get_by_role("heading", name="搜索反馈")).to_be_visible()
        expect(page.get_by_label("模型密钥", exact=True)).to_have_count(0)
        button("前往模型配置").click()
        tab("智能搜索模型")
        expect(search_model).to_be_visible()

        # Native date segments and the empty hint both require a docked label.
        page.goto(base + "/admin?tab=relay", wait_until="networkidle")
        tab("请求统计")
        date = page.get_by_label("指定日期", exact=True)
        expect(date).to_be_visible()
        capture("date-field")
        assert abs(date.evaluate(metrics)["y"] - caption_y) < 1
        if page.evaluate("CSS.supports('selector(input::-webkit-datetime-edit)')"):
            hint = "el => getComputedStyle(el.closest('.m3-field'), '::before').content"
            assert "年 / 月 / 日" in date.evaluate(hint)
            date.focus()
            assert "年 / 月 / 日" not in date.evaluate(hint)
            date.fill("2026-06-01")
            date.blur()
            assert "年 / 月 / 日" not in date.evaluate(hint)
        if width > 600:
            assert abs(date.bounding_box()["y"] - button("查看日期").bounding_box()["y"]) < 1

        page.goto(base + "/upload", wait_until="networkidle")
        expect(button("自动打标")).not_to_be_visible()
        page.locator('main input[type="file"]').set_input_files({"name":"test.png", "mimeType":"image/png", "buffer":image})
        expect(button("自动打标")).to_be_enabled()
        assert not pending
        capture("upload")
        field = page.get_by_placeholder("搜索或输入标签，回车添加")
        assert abs(field.evaluate(metrics)["x"] - 48) < 1
        if width > 600:
            # Picking the last fragment must not silently drop an earlier untranslated name.
            field.fill("小马, pon")
            expect(page.get_by_role("listbox", name="标签建议")).to_be_visible()
            field.press("ArrowDown")
            field.press("Enter")
            expect(field).to_have_value("小马, pon")
            expect(page.get_by_text("中文名称请从建议中选择对应的标签", exact=True)).to_be_visible()
            expect(button("移除 pony")).to_have_count(0)
            field.fill("")
            # Simulate engines without CSS anchor positioning. A growing sibling moves
            # the anchor without resizing it, even when the page does not scroll.
            page.evaluate("""() => {
                const supports = CSS.supports.bind(CSS);
                CSS.supports = (...args) => args[0] !== "position-anchor" && supports(...args);
            }""")
        button("自动打标").click()
        expect(button("停止等待")).to_be_visible()
        page.locator("label").filter(has=page.locator('input[value="suggestive"]')).click()
        field.fill("smiling")
        field.press("Enter")
        expect(button("移除 smiling")).to_be_visible()
        # A late dictionary match for a bare model tag must not restore a removed credit.
        field.fill("artist:studio")
        field.press("Enter")
        button("移除 artist:studio").click()
        capture("removed-credit")
        assert len(pending) == 1
        req = pending[0].request
        assert req.method == "POST" and req.headers["content-type"].startswith("multipart/form-data")
        assert req.headers["x-csrf-token"] == "fixture"
        # The pending answer will remove the first suggestion. Keep the second one
        # selected by name, not by its old position, even while the list is open.
        field.fill("pon")
        suggestions = page.get_by_role("listbox", name="标签建议")
        expect(suggestions.get_by_role("option")).to_have_count(5)
        field.press("ArrowDown")
        field.press("ArrowDown")
        cursor = suggestions.get_by_role("option", selected=True)
        expect(cursor).to_contain_text("pony tail")
        reply(pending[0], dict(tags=["safe", "pony", "smiling", "artist:ink", "studio"], image_sha256=digest, cached=False))
        expect(suggestions.get_by_role("option")).to_have_count(4)
        expect(cursor).to_contain_text("pony tail")
        # The newly filled credit row must not push the input and its open menu off a short screen.
        capture("auto-credit")
        expect(cursor).to_contain_text("pony tail")
        assert field.evaluate("""el => {
            const field = el.getBoundingClientRect();
            const panel = document.getElementById(el.getAttribute("aria-controls")).getBoundingClientRect();
            return field.bottom <= innerHeight + 1 &&
                Math.min(Math.abs(panel.bottom - field.top), Math.abs(panel.top - field.bottom)) < 1;
        }""")
        field.press("Enter" if width > 600 else "Tab")
        expect(button("移除 pony tail")).to_be_visible()
        expect(button("移除 pony ears")).to_have_count(0)
        expect(button("移除 pony")).to_be_visible()
        expect(button("移除 smiling")).to_have_count(1)
        chips = page.get_by_role("region", name="已添加的标签").get_by_role("listitem")
        credits = page.get_by_role("list", name="已添加的艺术家").get_by_role("listitem")
        expect(credits).to_have_text(["ink"])
        expect(chips).to_have_text(["pony", "pony tail", "smiling"])
        expect(page.get_by_text("已添加 2 个标签，发布前请核对分级和标签。", exact=True)).to_be_visible()
        expect(chips.first.locator(".bg-accent-lime")).to_be_visible()
        expect(page.locator('input[value="suggestive"]')).to_be_checked()
        expect(button("已分析")).to_be_disabled()
        field.focus()  # Tab moved focus; measure the same floated state as Enter.
        capture("result")
        floated = field.evaluate(metrics)
        assert abs(floated["x"] - 48) < 1 and floated["gap"] >= -0.25, floated
        button("撤销打标").click()
        expect(button("移除 artist:ink")).not_to_be_visible()
        expect(button("移除 pony")).not_to_be_visible()
        expect(button("移除 pony tail")).to_be_visible()
        expect(button("移除 smiling")).to_be_visible()
        expect(button("已分析")).to_be_disabled()

        # An artist pick, bare names and pasted credits share one tag identity.
        artist = page.get_by_role("combobox", name="艺术家", exact=True)
        assert not artist.evaluate("el => el.required")
        artist.evaluate("el => el.scrollIntoView({block: 'center', behavior: 'instant'})")
        artist.fill("star")
        artists = page.get_by_role("listbox", name="艺术家建议")
        expect(artists.get_by_role("option")).to_have_count(2)
        artist.press("ArrowDown")
        # Inspect the first frame, before a slow test runner can miss the arrival.
        tracks = artist.evaluate("""async input => {
            input.dispatchEvent(new KeyboardEvent("keydown", {key:"Enter", bubbles:true, cancelable:true}));
            await new Promise(requestAnimationFrame);
            const chip = document.querySelector('[data-presence-key="artist:star"]');
            const runs = [...chip.getAnimations(), ...chip.parentElement.parentElement.getAnimations()];
            window.creditRuns = runs;
            for (const a of runs) {
                a.pause();
                a.currentTime = a.effect.getComputedTiming().duration * 0.22;
            }
            return ["opacity", "transform", "height"].map(key =>
                runs.some(a => a.effect.getKeyframes().some(k => k[key] !== undefined)));
        }""")
        assert tracks == [motion != "off", motion == "standard", motion != "off"], (motion, tracks)
        expect(page.locator('[role="listbox"][aria-label="艺术家建议"]')).to_have_count(0)
        page.screenshot(path=out / f"artist-fill-{width}.png")
        page.evaluate("() => window.creditRuns.forEach(a => a.play())")
        expect(artist).to_be_focused()
        expect(credits).to_have_text(["star"])
        # Pointer dismissal must not trigger the keyboard fallback, even on a focused cross.
        button("移除 artist:star").focus()
        button("移除 artist:star").click()
        expect(artist).not_to_be_focused()
        capture("empty-credit")
        # The first existing tag stays in its cell as the artist field expands above it.
        field.fill("artist:star, solo")
        offset = field.evaluate("""async input => {
            const chip = document.querySelector('[data-presence-key="pony tail"]');
            const top = () => chip.getBoundingClientRect().top - chip.parentElement.getBoundingClientRect().top;
            const before = top();
            input.dispatchEvent(new KeyboardEvent("keydown", {key:"Enter", bubbles:true, cancelable:true}));
            await new Promise(requestAnimationFrame);
            return Math.abs(before - top());
        }""")
        assert offset < 1, offset
        button("移除 solo").click()
        artist.fill("Dawn Sky，Artist: STAR，Artist：dawn sky")
        button("添加艺术家").click()
        expect(credits).to_have_text(["star", "dawn sky"])
        field.fill("sketch")
        suggestions.get_by_role("option").filter(has_text="sketch").click()
        expect(field).to_be_focused()
        expect(credits).to_have_text(["star", "dawn sky", "sketch"])
        field.fill("cloud, g4, oc:mint, fluttershy, artist:star, artist：月光, sunprint, sketch")
        field.press("Enter")
        expect(credits).to_have_text(["star", "dawn sky", "sketch", "月光", "sunprint"])
        expect(chips).to_have_text(["oc:mint", "fluttershy", "g4", "pony tail", "smiling", "cloud"])
        assert ["cloud", "g4", "fluttershy", "sunprint"] in batches, batches
        assert all("pony tail" not in batch and "sketch" not in batch for batch in batches), batches
        field.blur()
        field.evaluate("el => el.scrollIntoView({block: 'center', behavior: 'instant'})")
        capture("tags")
        expect(credits.locator(".bg-accent-blue.text-on-accent-blue")).to_have_count(5)
        for index, hue in enumerate(["iris", "slate", "jade", "honey"]):
            expect(chips.nth(index).locator(f".bg-accent-{hue}.text-on-accent-{hue}")).to_be_visible()
        backgrounds = page.locator("form [data-presence-key]").evaluate_all(
            "els => els.map(el => getComputedStyle(el.firstChild).backgroundColor)")
        assert len(set(backgrounds)) == 6, backgrounds

        # The body must stay below the label after the initial padding would
        # have scrolled away. Use the real, resizable publication editor.
        description = page.get_by_role("textbox", name="作品描述", exact=True)
        description.evaluate("el => el.scrollIntoView({block: 'center', behavior: 'instant'})")
        caption = description.locator("..").locator("label")
        caption.click(position={"x": 12, "y": 10})
        expect(description).to_be_focused()
        lines = "\n".join(f"第 {i} 段：清晨的云层被阳光染成了淡粉色。" for i in range(1, 36))
        description.fill(lines)
        for position in [0, 0.5, 1]:
            scroll = description.evaluate("""(el, ratio) => {
                const end = el.scrollHeight - el.clientHeight;
                el.scrollTop = end * ratio;
                return [el.scrollTop, end];
            }""", position)
            assert scroll[1] > 0 and abs(scroll[0] - scroll[1] * position) <= 1, scroll
            if position == 0.5:
                capture("long-text")
            text = description.evaluate(metrics)
            assert abs(text["y"] - 16) < 1 and text["gap"] >= 3.75, text
            assert description.evaluate("""el => {
                const box = el.getBoundingClientRect();
                const bottom = el.closest(".m3-field").getBoundingClientRect().bottom;
                return box.top - el.labels[0].getBoundingClientRect().bottom >= 3.75 && bottom - box.bottom >= 7.75;
            }""")
        description.blur()
        assert description.evaluate(metrics)["gap"] >= 3.75
        description.fill("")
        description.blur()

        # No Enter needed before publishing; clearing the credits also permits submission.
        button("移除 artist:star").focus()
        for credit in ["star", "dawn sky", "sketch", "月光", "sunprint"]:
            expect(button(f"移除 artist:{credit}")).to_be_focused()
            page.keyboard.press("Enter")
        expect(artist).to_be_focused()
        expect(credits).to_have_count(0)
        if width > 600:
            artist.fill("Sunrise")
            field.fill("sunprint")
        button("发布图片").click()
        button("确认").click()
        expect(page.get_by_role("heading", name="发布成功")).to_be_visible()
        expected = "suggestive, smiling, pony tail, cloud, g4, oc:mint, fluttershy"
        assert submissions == [expected + (", artist:sunrise, artist:sunprint" if width > 600 else "")], submissions
        assert len(pending) == 1 and not errors, errors
        print(f"Auto-tagging, model forms and routing passed: {width}px {scheme}, {motion}")
    except Exception:
        page.screenshot(path=out / f"failure-{width}.png")
        print(page.locator("main").inner_text()[:1200], errors)
        raise
    finally:
        context.close()


if __name__ == "__main__":
    origin, fixtures, _ = parse_runner_args()
    with sync_playwright() as pw, launch_browser(pw) as browser:
        exercise(browser, origin, fixtures, 1366, "light")
        exercise(browser, origin, fixtures, 360, "dark")
        exercise(browser, origin, fixtures, 390, "light", "reduced")
        exercise(browser, origin, fixtures, 320, "dark", "off")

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
                   auto_tag_ready=False, auto_tag_status="not_configured")
    return dict(revision=1, providers=providers, models=models, harness=harness)


def exercise(browser, base, upstream, width, scheme, motion="standard"):
    gallery = GalleryFixtures(base, upstream)
    snapshot = config()
    pending, writes, errors = [], [], []
    image = gallery.png(2)
    digest = sha256(image).hexdigest()
    reply = GalleryFixtures.json

    def handle(route):
        req = route.request
        path = urlparse(req.url).path
        if path == "/api/v1/admin/assistant/providers":
            return reply(route, snapshot)
        if path == "/api/v1/admin/assistant/auto-tag-config":
            writes.append(req.post_data_json)
            snapshot["revision"] += 1
            snapshot["harness"].update(revision=snapshot["revision"], auto_tag_model_id="model-1",
                                       auto_tag_ready=True, auto_tag_status="ready")
            return reply(route, snapshot["harness"])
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
        return gallery.proxy(route)

    height = {320: 568, 360: 640, 390: 844}.get(width, 940)
    context = create_context(browser, base, width=width, height=height, scheme=scheme, motion=motion,
                             device_scale_factor=1, route_handler=handle,
                             user={**ADMIN_USER, "csrfToken": "fixture", "derpiApiKey": "fixture"})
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

    try:
        page.goto(base + "/admin?tab=ai-assistant", wait_until="networkidle")
        provider = page.get_by_role("region", name="星云工作室", exact=True)
        expect(provider.get_by_role("listitem")).to_have_count(2)
        expect(provider).not_to_contain_text("快速回复")
        capture("providers")
        provider.get_by_role("button", name="为 星云工作室 添加模型", exact=True).click()
        dialog = page.get_by_role("dialog", name="添加模型配置")
        expect(dialog).to_be_visible()
        expect(dialog).not_to_contain_text("参与对话路由")
        choice = dialog.get_by_role("combobox", name="所属供应商")
        choice.click()
        expect(page.get_by_role("option", name="星云工作室（OpenAI）")).to_have_attribute("aria-selected", "true")
        page.keyboard.press("Escape")
        model = dialog.get_by_role("combobox", name="模型名称", exact=True)
        model.click()
        choices = page.get_by_role("listbox", name="供应商可用模型列表")
        expect(choices).to_be_visible()
        capture("model-suggestions")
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
        add.click()
        expect(page.get_by_role("listbox", name="添加备选模型")).to_be_visible()
        capture("choice-open")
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
        select.click()
        page.get_by_role("option", name="星云工作室 · 图像识别 · test-model-0-1").click()
        select.click()
        expect(page.get_by_role("option", name="星云工作室 · 图像识别 · test-model-0-1")).to_have_attribute("aria-selected", "true")
        page.keyboard.press("Escape")
        capture("binding")
        button("保存自动打标设置").click()
        button("确认").click()
        expect(page.locator("h3").filter(has_text="自动打标").get_by_text("已就绪", exact=True)).to_be_visible()
        assert writes[-1] == dict(revision=2, auto_tag_model_id="model-1"), writes

        page.goto(base + "/upload", wait_until="networkidle")
        expect(button("自动打标")).not_to_be_visible()
        page.locator('main input[type="file"]').set_input_files({"name":"test.png", "mimeType":"image/png", "buffer":image})
        expect(button("自动打标")).to_be_enabled()
        assert not pending
        capture("upload")
        field = page.get_by_placeholder("搜索或输入标签，回车添加")
        button("自动打标").click()
        expect(button("停止等待")).to_be_visible()
        page.locator("label").filter(has=page.locator('input[value="suggestive"]')).click()
        field.fill("smiling")
        field.press("Enter")
        expect(button("移除 smiling")).to_be_visible()
        assert len(pending) == 1
        req = pending[0].request
        assert req.method == "POST" and req.headers["content-type"].startswith("multipart/form-data")
        assert req.headers["x-csrf-token"] == "fixture"
        reply(pending[0], dict(tags=["safe", "pony", "smiling"], image_sha256=digest, cached=False))
        expect(button("移除 pony")).to_be_visible()
        expect(button("移除 smiling")).to_have_count(1)
        expect(page.locator('input[value="suggestive"]')).to_be_checked()
        expect(button("已分析")).to_be_disabled()
        capture("result")
        button("撤销打标").click()
        expect(button("移除 pony")).not_to_be_visible()
        expect(button("移除 smiling")).to_be_visible()
        expect(button("已分析")).to_be_disabled()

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

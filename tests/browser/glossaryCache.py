"""Versioned glossary TTL and live refresh using isolated fixtures; no production mutations."""
import time
from urllib.parse import urlparse
from playwright.sync_api import expect,sync_playwright
from fixtures import ADMIN_USER,FixtureProxy,GalleryFixtures,create_context
from runtime import launch_browser,output_dir,parse_runner_args

def exercise(browser,base,upstream,width):
    policy=dict(hit_seconds=2592000,miss_seconds=86400,revision=0)
    writes=[];reads=[];errors=[]
    proxy=FixtureProxy(base,upstream)
    out=output_dir("glossary-cache")
    def route(r):
        req=r.request;p=urlparse(req.url).path
        if p in ("/api/v1/admin/dictionary/cache-policy","/api/v1/dictionary/cache-policy"):
            if req.method=="PUT":
                body=req.post_data_json
                assert req.headers.get("x-csrf-token") and req.headers.get("idempotency-key")
                assert body["expected_revision"]==policy["revision"]
                writes.append(body)
                policy.update(hit_seconds=body["hit_seconds"],miss_seconds=body["miss_seconds"],revision=policy["revision"]+1)
            return GalleryFixtures.json(r,policy)
        if p=="/api/v1/editor/dictionary/tags":
            return GalleryFixtures.json(r,dict(tags=[],total_matches=0,stats=None))
        if p=="/api/v1/dictionary/translations":
            keys=req.post_data_json["tags"];reads.append(policy["revision"])
            if policy["revision"]==1:time.sleep(0.9)
            # This result is a new translation after an admin-triggered refresh.
            return GalleryFixtures.json(r,dict(translations={k:("新译名" if policy["revision"]>1 else "小马") for k in keys},categories={k:"species" for k in keys}))
        return proxy(r)
    ctx=create_context(browser,base,width=width,height=940,scheme="light" if width>600 else "dark",
        user={**ADMIN_USER,"csrfToken":"fixture"},motion="off",route_handler=route)
    page=ctx.new_page();page.set_default_timeout(9000)
    page.on("pageerror",lambda e:errors.append(str(e)))
    button=lambda n:page.get_by_role("button",name=n,exact=True)
    try:
        page.goto(base+"/admin?tab=glossary",wait_until="networkidle")
        button("查译缓存设置").click()
        page.get_by_label("已翻译缓存（秒）",exact=True).fill("3600")
        page.get_by_label("未翻译缓存（秒）",exact=True).fill("120")
        button("保存标签查译缓存").click()
        assert not writes
        page.get_by_role("alertdialog").get_by_role("button").last.click()
        expect(page.get_by_label("已翻译缓存（秒）",exact=True)).to_have_value("3600")
        expect(page.get_by_label("未翻译缓存（秒）",exact=True)).to_have_value("120")
        assert len(writes)==1 and policy["revision"]==1
        # Open another same-account page to demonstrate the global invalidation.
        pic=ctx.new_page()
        pic.goto(base+"/pic/2000000003",wait_until="networkidle")
        expect(pic.get_by_role("button",name="小马",exact=True).first).to_be_visible()
        page.bring_to_front()
        button("立即刷新").click()
        assert len(writes)==1
        page.get_by_role("alertdialog").get_by_role("button",name="立即刷新",exact=True).click()
        expect(page.get_by_label("已翻译缓存（秒）",exact=True)).to_have_value("3600")
        page.wait_for_function("() => !document.querySelector('[role=alertdialog]')")
        assert len(writes)==2 and policy["revision"]==2
        pic.bring_to_front()
        # Focus prompts a fresh revision check; do not clear storage or reload the image.
        pic.evaluate("window.dispatchEvent(new Event('focus'))")
        expect(pic.get_by_role("button",name="新译名",exact=True).first).to_be_visible(timeout=20000)
        assert 2 in reads
        page.screenshot(path=out/f"admin-{width}.png")
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1")
        assert not errors,errors
        print("PASS",width,"TTL save, confirmation, revision refresh and already-open detail")
    finally:
        ctx.close()

with sync_playwright() as engine,launch_browser(engine) as browser:
    base,upstream,_=parse_runner_args()
    for width in (1440,390):exercise(browser,base,upstream,width)

"""Production fixture for a verified original: the viewer and Save must share one transfer."""
import os
from hashlib import sha512
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

from fixtures import GalleryFixtures, create_context, image_record, unwrap
from runtime import launch_browser, parse_runner_args

DIRECT = "https://derpicdn.net"
EDGE = "https://derpicdn.muyni.dpdns.org"
RELAY = "/api/media"
REMOTE_RELAY = os.environ.get("NEXT_PUBLIC_PICPONY_MEDIA_RELAY_ORIGIN", "").rstrip("/")
LINES = [DIRECT, EDGE, RELAY] + ([REMOTE_RELAY] if REMOTE_RELAY else [])
FULL = "/img/2024/1/1/3000/full.png"


def check(browser, base, fixtures_url, selected, parallel, *, scenario="normal"):
    fixtures = GalleryFixtures(base, fixtures_url)
    image = image_record(3000)
    data = fixtures.png(3000).ljust(2_233_183, bytes([79]))
    image.update(size=len(data), sha512_hash=sha512(data).hexdigest())
    if scenario == "alias":
        image["representations"].update(medium=DIRECT + FULL, large=DIRECT + FULL)
    transfers, detail_reads, held = [], [], []
    errors = []

    def route(intercept):
        req = intercept.request
        u = urlsplit(req.url)
        if u.path == "/api/v1/routing-policy":
            fixtures.json(intercept, {"policy": {"api_policy": "auto", "force_media_acceleration": False}})
            return
        if unwrap(req.url).path.endswith("/images/3000"):
            fixtures.json(intercept, {"image": image})
            return
        if unwrap(req.url).path.endswith("/search/images"):
            fixtures.json(intercept, {"total": 1, "images": [image]})
            return
        origin, path = f"{u.scheme}://{u.netloc}", u.path
        if origin == base and path.startswith(RELAY + "/"):
            origin, path = RELAY, path[len(RELAY):]
        if origin not in LINES:
            fixtures(intercept)
            return
        headers = {"Access-Control-Allow-Origin": "*", "Cache-Control": "no-store"}
        body, status = fixtures.png(3000), 200
        if path.endswith("/3000/large.png"):
            detail_reads.append(origin)
        if path == FULL:
            value = req.headers.get("range")
            transfers.append((origin, value, req.resource_type))
            if scenario == "quota" and origin == selected:
                intercept.fulfill(status=429, headers={**headers, "X-Media-Quota": "exhausted"})
                return
            body = data
            if value and scenario == "save-first" and len(transfers) <= 2:
                held.append((intercept, int(value[6:].split("-")[0]), int(value.split("-")[1])))
                return
            if value and scenario != "ignore-range":
                a, b = map(int, value[6:].split("-"))
                body, status = data[a:b + 1], 206
                headers["Content-Range"] = f"bytes {a}-{b}/{len(data)}"
                if origin in (EDGE, REMOTE_RELAY):
                    headers["Access-Control-Expose-Headers"] = "Content-Range"
        intercept.fulfill(status=status, content_type="image/png", headers=headers, body=body)

    storage = {} if parallel else {"picpony_parallel_media": "false"}
    cookies = {}
    if selected != DIRECT:
        storage["picpony_media_acceleration"] = cookies["mediaAcceleration"] = "true"
    if selected in (RELAY, REMOTE_RELAY):
        storage["picpony_media_method"] = cookies["mediaMethod"] = "relay" if selected == RELAY else "taiwan"
    context = create_context(browser, base, storage=storage, cookies=cookies, route_handler=route)
    try:
        page = context.new_page()
        page.on("pageerror", lambda err: errors.append(str(err)))
        page.goto(base + "/user/1", wait_until="networkidle")
        page.locator('[data-tab-pane-active] a[href="/pic/3000"]').click()
        expect(page.locator("html")).to_have_attribute("data-image-hero-state", "detail-idle")
        if selected in (RELAY, REMOTE_RELAY) and scenario != "alias":
            assert detail_reads == [selected], detail_reads
        zoom = page.get_by_role("button", name="放大查看原图")
        viewer = page.locator(".yarl__slide_image")
        if scenario == "alias":
            assert transfers and all(line == DIRECT and not value for line, value, _ in transfers), transfers
            zoom.click()
            expect(viewer).to_have_attribute("src", DIRECT + FULL)
            viewer.evaluate("img => img.decode()")
            assert all(line == DIRECT and not value for line, value, _ in transfers), transfers
            assert not errors, errors
            print("PASS alias: detail and viewer stay on the same direct file")
            return
        assert not transfers, transfers
        if scenario == "save-first":
            with page.expect_download(timeout=12000) as initial:
                page.get_by_role("button", name="下载原图", exact=True).click()
                zoom.click()
                expect(page.locator(".yarl__container")).to_be_visible()
                assert len(held) == len(transfers) == 2, transfers
                for req, start, end in held:
                    req.fulfill(status=206, content_type="image/png", body=data[start:end+1],
                                headers={"Access-Control-Allow-Origin":"*",
                                         "Content-Range":f"bytes {start}-{end}/{len(data)}"})
            assert initial.value.path().read_bytes() == data
        else:
            zoom.click()
        expect(viewer).to_be_visible(timeout=10000)
        viewer.evaluate("img => img.decode()")
        if scenario == "ignore-range":
            assert viewer.get_attribute("src").startswith("blob:"), transfers
            assert len(transfers) == 3 and all(r[1] for r in transfers[:2]), transfers
            assert transfers[2] == (DIRECT, None, "fetch"), transfers
        elif parallel:
            assert viewer.get_attribute("src").startswith("blob:"), transfers
            assert all(value and kind == "fetch" for _, value, kind in transfers), transfers
            assert set(t[0] for t in transfers) == {DIRECT, selected}, transfers
            assert (DIRECT, "bytes=0-524287", "fetch") in transfers, transfers
            assert (selected, f"bytes={len(data) - 524288}-{len(data) - 1}", "fetch") in transfers, transfers
            if scenario == "quota":
                assert sum(t[0] == selected for t in transfers) == 1, transfers
            ranges = sorted(tuple(map(int, value[6:].split("-"))) for line, value, _ in transfers
                            if scenario != "quota" or line != selected)
            cursor = 0
            for start, end in ranges:
                assert start == cursor, ranges
                cursor = end + 1
            assert cursor == len(data), ranges
        else:
            assert transfers == [(selected, None, "image")], transfers
        before = len(transfers)
        with page.expect_download(timeout=8000) as download:
            page.locator(".yarl__toolbar").get_by_role("button", name="下载原图").click()
        assert download.value.suggested_filename == "3000.png"
        assert download.value.path().read_bytes() == data
        if parallel:
            assert len(transfers) == before, transfers
        else:
            assert transfers[before:] == [(selected, None, "fetch")], transfers
        page.go_back()
        expect(page.locator(".yarl__container")).to_have_count(0)
        assert not errors, errors
        print("PASS", selected, "parallel", parallel, scenario, "requests", len(transfers))
    finally:
        # Edge can close a download target after context.close() and terminate the driver.
        # Leave download cleanup to launch_browser, as in the media-route fixture.
        context.unroute_all(behavior='wait')


with sync_playwright() as playwright, launch_browser(playwright) as browser:
    base, fixtures_url, _ = parse_runner_args()
    for line in LINES:
        for enabled in (False, True):
            check(browser, base, fixtures_url, line, enabled)
    if REMOTE_RELAY:
        check(browser, base, fixtures_url, REMOTE_RELAY, True, scenario="quota")
    for scenario in ("quota", "ignore-range", "save-first", "alias"):
        check(browser, base, fixtures_url, RELAY, True, scenario=scenario)

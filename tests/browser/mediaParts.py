"""Production fixture for a verified original: the viewer and Save must share one transfer."""
import os
from hashlib import sha512
from io import BytesIO
from urllib.parse import urlsplit

from PIL import Image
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
    if scenario == "stream":
        # The first two ranges contain the red top, not a complete PNG.
        picture = Image.new("RGB", (1200, 1200), (230, 32, 32))
        picture.paste((32, 32, 230), (0, 600, 1200, 1200))
        encoded = BytesIO()
        picture.save(encoded, format="PNG", compress_level=0)
        data = encoded.getvalue()
    image.update(size=len(data), sha512_hash=sha512(data).hexdigest())
    if scenario == "short-png":
        # Like #3268565, the direct PNG has been repacked without updating the API proof.
        picture = Image.new("RGB", (640, 640), (110, 180, 220))
        encoded = BytesIO()
        picture.save(encoded, format="PNG", compress_level=0)
        data = encoded.getvalue()
        image.update(size=1_901_082, width=640, height=640, aspect_ratio=1)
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
            if value and scenario != "ignore-range":
                a, b = map(int, value[6:].split("-"))
                if a >= len(data):
                    intercept.fulfill(status=416, headers={**headers, "Content-Range": f"bytes */{len(data)}"})
                    return
                b = min(b, len(data) - 1)
                if not released and ((scenario == "save-first" and len(transfers) <= 2) or
                                     (scenario == "stream" and a >= 1024 * 1024)):
                    held.append((intercept, a, b))
                    return
                body, status = data[a:b + 1], 206
                headers["Content-Range"] = f"bytes {a}-{b}/{len(data)}"
                if origin in (EDGE, REMOTE_RELAY):
                    headers["Access-Control-Expose-Headers"] = "Content-Range"
        intercept.fulfill(status=status, content_type="image/png", headers=headers, body=body)

    released = False

    def release():
        nonlocal released
        released = True
        for req, start, end in held:
            req.fulfill(status=206, content_type="image/png", body=data[start:end+1],
                        headers={"Access-Control-Allow-Origin": "*",
                                 "Content-Range": f"bytes {start}-{end}/{len(data)}"})

    storage = {} if parallel else {"picpony_parallel_media": "false"}
    cookies = {}
    if selected != DIRECT:
        storage["picpony_media_acceleration"] = cookies["mediaAcceleration"] = "true"
    if selected in (RELAY, REMOTE_RELAY):
        storage["picpony_media_method"] = cookies["mediaMethod"] = "relay" if selected == RELAY else "taiwan"
    context = create_context(browser, base, storage=storage, cookies=cookies, route_handler=route)
    try:
        page = context.new_page()
        if scenario == "no-decoder":
            page.add_init_script("Object.defineProperty(window, 'ImageDecoder', {value: undefined})")
        page.on("pageerror", lambda err: errors.append(str(err)))
        page.goto(base + "/user/1", wait_until="networkidle")
        can_decode = page.evaluate("typeof ImageDecoder === 'function'")
        # A Save already in flight is shared, even without streaming decode support.
        split = parallel and scenario != 'alias' and (can_decode or scenario == 'save-first')
        page.locator('[data-tab-pane-active] a[href="/pic/3000"]').click()
        expect(page.locator("html")).to_have_attribute("data-image-hero-state", "detail-idle")
        if selected in (RELAY, REMOTE_RELAY) and scenario != "alias":
            assert detail_reads == [selected], detail_reads
        zoom = page.get_by_role("button", name="放大查看原图")
        viewer = page.locator(".yarl__slide_image")
        if scenario == 'alias':
            assert transfers and all(t == (DIRECT, None, 'image') for t in transfers), transfers
        else:
            assert not transfers, transfers
        if scenario == "save-first":
            with page.expect_download(timeout=12000) as initial:
                page.get_by_role("button", name="下载原图", exact=True).click()
                zoom.click()
                expect(page.locator(".yarl__container")).to_be_visible()
                assert len(held) == len(transfers) == 2, transfers
                release()
            assert initial.value.path().read_bytes() == data
        else:
            zoom.click()
        if scenario == 'stream' and split:
            preview = page.locator(".yarl__slide_current canvas")
            expect(preview).to_be_visible(timeout=6000)
            # The first scan may not yet reach this row. Read the canvas on each
            # frame without waiting for the slide animation to settle for a screenshot.
            page.wait_for_function("""() => {
                const canvas = document.querySelector(".yarl__slide_current canvas");
                if (!canvas?.width || !canvas.height) return false;
                const [r, g, b, alpha] = canvas.getContext("2d")
                    .getImageData(canvas.width / 2, canvas.height / 8, 1, 1).data;
                return alpha === 255 && r > 160 && g + b < 160;
            }""", polling="raf", timeout=6000)
            assert not viewer.count() and held, transfers
            release()
        expect(viewer).to_be_visible(timeout=10000)
        viewer.evaluate("img => img.decode()")
        if scenario == 'no-decoder':
            # A storage update changes the detail route but must not restart the open original.
            page.evaluate("""() => {
                const key = 'picpony_media_method';
                localStorage.setItem(key, 'worker');
                dispatchEvent(new StorageEvent('storage', { key, newValue: 'worker' }));
            }""")
            expect(page.locator('img.image-detail-final')).to_have_attribute('src', EDGE + '/img/2024/1/1/3000/large.png')
            expect(viewer).to_have_attribute('src', selected + FULL)
        native_lines = [DIRECT] if scenario == 'alias' else [selected]
        if scenario == 'quota':
            native_lines.append(DIRECT)
        if split and scenario == 'ignore-range':
            assert viewer.get_attribute("src").startswith("blob:"), transfers
            assert len(transfers) == 2 and all(r[1] for r in transfers), transfers
        elif split and scenario == 'short-png':
            assert viewer.get_attribute("src").startswith("blob:"), transfers
            assert sorted(transfers) == [
                (DIRECT, "bytes=0-950540", "fetch"),
                (DIRECT, "bytes=950541-1901081", "fetch"),
            ], transfers
        elif split:
            assert viewer.get_attribute("src").startswith("blob:"), transfers
            assert all(value and kind == "fetch" for _, value, kind in transfers), transfers
            assert set(t[0] for t in transfers) == {DIRECT, selected}, transfers
            if scenario == "stream":
                assert 3 <= len(transfers) <= 4, transfers
                assert (DIRECT, "bytes=0-524287", "fetch") in transfers, transfers
                assert (selected, "bytes=524288-1048575", "fetch") in transfers, transfers
            else:
                assert (DIRECT, "bytes=0-1116591", "fetch") in transfers, transfers
                assert (selected, "bytes=1116592-2233182", "fetch") in transfers, transfers
                assert len(transfers) == (3 if scenario == "quota" else 2), transfers
            if scenario == "quota":
                assert sum(t[0] == selected for t in transfers) == 1, transfers
            ranges = sorted(tuple(map(int, value[6:].split("-"))) for line, value, _ in transfers
                            if scenario != "quota" or line != selected)
            cursor = 0
            for start, end in ranges:
                assert start == cursor, ranges
                cursor = end + 1
            assert cursor == len(data), ranges
        elif scenario == 'alias':
            expect(viewer).to_have_attribute('src', DIRECT + FULL)
            assert all(t == (DIRECT, None, 'image') for t in transfers), transfers
        else:
            assert transfers == [(line, None, 'image') for line in native_lines], transfers
        assert not page.locator(".yarl__slide_current canvas").count()
        before = len(transfers)
        with page.expect_download(timeout=8000) as download:
            page.locator(".yarl__toolbar").get_by_role("button", name="下载原图").click()
        assert download.value.suggested_filename == "3000.png"
        assert download.value.path().read_bytes() == data
        if split:
            assert len(transfers) == before, transfers
        else:
            assert transfers[before:] == [(line, None, 'fetch') for line in native_lines], transfers
        page.go_back()
        expect(page.locator(".yarl__container")).to_have_count(0)
        assert not errors, errors
        print('PASS', selected, 'split', split, scenario, 'requests', len(transfers), flush=True)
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
    check(browser, base, fixtures_url, DIRECT, True, scenario="short-png")
    for scenario in ("stream", "no-decoder", "quota", "ignore-range", "save-first", "alias"):
        check(browser, base, fixtures_url, RELAY, True, scenario=scenario)

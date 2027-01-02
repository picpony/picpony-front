"""Production fixture for a verified original: the viewer and Save must share one transfer."""
import os
from hashlib import sha512
from io import BytesIO
from random import Random
from urllib.parse import urlsplit

from PIL import Image
from playwright.sync_api import expect, sync_playwright

from fixtures import USER, GalleryFixtures, create_context, image_record, unwrap
from runtime import launch_browser, parse_runner_args

DIRECT = "https://derpicdn.net"
EDGE = "https://derpicdn.muyni.dpdns.org"
RELAY = "/api/media"
REMOTE_RELAY = os.environ.get("NEXT_PUBLIC_PICPONY_MEDIA_RELAY_ORIGIN", "").rstrip("/")
LINES = [DIRECT, EDGE, RELAY] + ([REMOTE_RELAY] if REMOTE_RELAY else [])


def stream_image(image, *, jpeg):
    # Both files exceed 4 MiB and have predictable row offsets in the red upper half.
    encoded = BytesIO()
    if jpeg:
        dim = 2200
        noise = Random(42).randbytes(dim * dim)
        green = Image.frombytes("L", (dim, dim), noise).point(lambda v: v // 4)
        picture = Image.merge("RGB", (Image.new("L", green.size, 225), green, Image.new("L", green.size, 45)))
        picture.save(encoded, format="JPEG", quality=94, subsampling=0)
        image["representations"]["full"] = image["representations"]["full"].replace(".png", ".jpg")
        image["format"] = "jpg"
    else:
        dim = 1200
        picture = Image.new("RGB", (dim, dim), (230, 32, 32))
        picture.paste((32, 32, 230), (0, dim // 2, dim, dim))
        picture.save(encoded, format="PNG", compress_level=0)
    image.update(width=dim, height=dim, aspect_ratio=1)
    return encoded.getvalue()


def gate_range_reads(page):
    # Playwright fulfills a response all at once. Release each wave together
    # so sending a large fixture to the browser cannot stall one lane.
    page.add_init_script("""{
        const fetch = window.fetch;
        window.rangeReads = [];
        window.fetch = async (...args) => {
            const res = await fetch(...args);
            if (res.status !== 206 || !res.url.includes("/3000/full.")) return res;
            const bytes = new Uint8Array(await res.arrayBuffer());
            let start = 0;
            return new Response(new ReadableStream({start(controller) {
                window.rangeReads.push(fraction => {
                    const end = Math.floor(bytes.length * fraction);
                    controller.enqueue(bytes.subarray(start, end));
                    start = end;
                    if (end === bytes.length) controller.close();
                });
            }}), res);
        };
    }""")


def advance_ranges(page, fraction, count=2):
    page.wait_for_function("n => window.rangeReads.length === n", arg=count, timeout=6000)
    page.evaluate("""fraction => {
        const reads = window.rangeReads;
        if (fraction === 1) window.rangeReads = [];
        reads.forEach(push => push(fraction));
    }""", fraction)


def check_scans(page, viewer):
    painted = """row => {
        const canvas = document.querySelector(".yarl__slide_current canvas");
        if (!canvas?.width || !canvas.height) return false;
        const [r, g, b, alpha] = canvas.getContext("2d")
            .getImageData(canvas.width / 2, canvas.height * row, 1, 1).data;
        return alpha === 255 && r > 160 && g + b < 160;
    }"""
    # Two partial openings, the joined prefix, then halfway through both tails.
    for fraction, row in [(0.25, 1 / 80), (0.75, 1 / 16), (1, 1 / 8), (0.5, 1 / 3)]:
        assert not page.evaluate(painted, row), f"row {row} painted across a gap"
        advance_ranges(page, fraction)
        page.wait_for_function(painted, arg=row, polling="raf", timeout=4000)
        assert not viewer.count(), "the verified image must not replace a partial scan"
    expect(page.locator(".yarl__slide_current canvas")).to_be_visible()
    advance_ranges(page, 1)


def check_cached_open(context, base, transfers, data, *, parallel, page=None):
    # A fresh document cannot see the in-memory Blob cache. Playwright routing also
    # disables the HTTP cache, so even one fallback request is observable.
    if page is None:
        page = context.new_page()
    before = len(transfers)
    page.goto(base + "/user/1", wait_until="networkidle")
    page.evaluate("""enabled => {
        if (enabled) localStorage.removeItem("picpony_parallel_media");
        else localStorage.setItem("picpony_parallel_media", "false");
    }""", parallel)
    page.locator('[data-tab-pane-active] a[href="/pic/3000"]').click()
    expect(page.locator("html")).to_have_attribute("data-image-hero-state", "detail-idle")
    page.get_by_role("button", name="放大查看原图").click()
    viewer = page.locator(".yarl__slide_image")
    expect(viewer).to_be_visible(timeout=5000)
    viewer.evaluate("img => img.decode()")
    assert viewer.get_attribute("src").startswith("blob:"), transfers
    with page.expect_download(timeout=8000) as download:
        page.locator(".yarl__toolbar").get_by_role("button", name="下载原图").click()
    assert download.value.path().read_bytes() == data
    assert len(transfers) == before, transfers
    page.go_back()
    expect(page.locator(".yarl__container")).to_have_count(0)


def check_session_cleanup(browser, base, fixtures_url):
    # A cold settings page must clear a previous page’s original cache without opening a viewer.
    context = create_context(browser, base, user=USER, route_handler=GalleryFixtures(base, fixtures_url))
    page = context.new_page()
    try:
        page.goto(base + "/settings", wait_until="networkidle")
        page.evaluate("""async () => {
            const cache = await caches.open("picpony-originals-v1");
            await cache.put("/sample", new Response("fixture"));
            const user = JSON.parse(localStorage.getItem("user_info"));
            localStorage.setItem("user_info", JSON.stringify({...user, bio: "profile edit"}));
            window.dispatchEvent(new Event("user_info_updated"));
        }""")
        assert page.evaluate('caches.has("picpony-originals-v1")')
        page.evaluate("""() => {
            localStorage.removeItem("user_info");
            window.dispatchEvent(new Event("user_info_updated"));
        }""")
        page.wait_for_function('async () => !(await caches.has("picpony-originals-v1"))', timeout=4000)
        print("PASS: profile update preserves originals and sign-out clears them on a cold route", flush=True)
    finally:
        context.close()


def check(browser, base, fixtures_url, selected, parallel, *, scenario="normal"):
    fixtures = GalleryFixtures(base, fixtures_url)
    image = image_record(3000)
    stream = scenario in ("stream", "stream-jpeg")
    animated = scenario in ("animated", "animated-no-decoder")
    if animated:
        # Seeded noise keeps the animation above the three-lane threshold after compression.
        noise = Random(42)
        w, h = image["width"], image["height"]
        frames = [Image.frombytes("L", (w, h), noise.randbytes(w * h)) for _ in range(4)]
        encoded = BytesIO()
        frames[0].save(encoded, "GIF", save_all=True, append_images=frames[1:], duration=160, loop=0)
        data = encoded.getvalue()
        assert len(data) >= 8 * 1024 * 1024
        image.update(format="gif", animated=True)
        image["representations"]["full"] = image["representations"]["full"].replace(".png", ".gif")
    elif stream:
        data = stream_image(image, jpeg=scenario == "stream-jpeg")
    else:
        data = fixtures.png(3000).ljust(2_233_183, bytes([79]))
    full = urlsplit(image["representations"]["full"]).path
    mime = "image/jpeg" if image["format"] == "jpg" else "image/" + image["format"]
    image.update(size=len(data), sha512_hash=sha512(data).hexdigest())
    if scenario == "short-png":
        # Like #3268565, the direct PNG has been repacked without updating the API proof.
        picture = Image.new("RGB", (640, 640), (110, 180, 220))
        encoded = BytesIO()
        picture.save(encoded, format="PNG", compress_level=0)
        data = encoded.getvalue()
        image.update(size=1_901_082, width=640, height=640, aspect_ratio=1)
    if scenario == "alias":
        image["representations"].update(medium=DIRECT + full, large=DIRECT + full)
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
        if path == full:
            if stream or scenario == "persistent":
                headers["Cache-Control"] = "private, max-age=3600, no-transform"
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
                if scenario == "save-first" and len(transfers) <= 2:
                    held.append((intercept, a, b))
                    return
                body, status = data[a:b + 1], 206
                headers["Content-Range"] = f"bytes {a}-{b}/{len(data)}"
                if origin in (EDGE, REMOTE_RELAY):
                    headers["Access-Control-Expose-Headers"] = "Content-Range"
        intercept.fulfill(status=status, content_type=mime if path == full else "image/png", headers=headers, body=body)

    def release():
        for req, start, end in held:
            req.fulfill(status=206, content_type=mime, body=data[start:end+1],
                        headers={"Access-Control-Allow-Origin": "*",
                                 "Content-Range": f"bytes {start}-{end}/{len(data)}"})

    storage = {} if parallel else {"picpony_parallel_media": "false"}
    cookies = {}
    if selected != DIRECT:
        storage["picpony_media_acceleration"] = cookies["mediaAcceleration"] = "true"
    if selected in (RELAY, REMOTE_RELAY):
        storage["picpony_media_method"] = cookies["mediaMethod"] = "relay" if selected == RELAY else "taiwan"
    context = create_context(browser, base, storage=storage, cookies=cookies, route_handler=route,
                             device_scale_factor=2 if stream else None)
    try:
        page = context.new_page()
        if stream or animated:
            gate_range_reads(page)
        if scenario in ("no-decoder", "animated-no-decoder"):
            page.add_init_script("Object.defineProperty(window, 'ImageDecoder', {value: undefined})")
        if scenario == "animated":
            page.add_init_script("Object.defineProperty(navigator, 'connection', {value: {effectiveType: 'slow-2g'}})")
        page.on("pageerror", lambda err: errors.append(str(err)))
        page.goto(base + "/user/1", wait_until="networkidle")
        can_decode = page.evaluate("typeof ImageDecoder === 'function'")
        # Animated originals and a Save already in flight do not need streaming decode.
        split = parallel and scenario != 'alias' and (can_decode or animated or scenario == 'save-first')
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
        if animated:
            expect(page.locator(".yarl__container")).to_be_visible()
            expect(page.locator(".yarl__slide_current canvas")).to_have_count(0)
            advance_ranges(page, 1)
            advance_ranges(page, 1, count=3)
        if stream and split:
            check_scans(page, viewer)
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
            expect(viewer).to_have_attribute('src', selected + full)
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
            if animated:
                assert len(transfers) == 5, transfers
                assert sorted(t[0] for t in transfers[2:]) == sorted([DIRECT, DIRECT, selected]), transfers
            elif stream:
                assert len(transfers) == 4, transfers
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
            expect(viewer).to_have_attribute('src', DIRECT + full)
            assert all(t == (DIRECT, None, 'image') for t in transfers), transfers
        else:
            assert transfers == [(line, None, 'image') for line in native_lines], transfers
        assert not page.locator(".yarl__slide_current canvas").count()
        before = len(transfers)
        with page.expect_download(timeout=8000) as download:
            page.locator(".yarl__toolbar").get_by_role("button", name="下载原图").click()
        assert download.value.suggested_filename == "3000." + image["format"]
        assert download.value.path().read_bytes() == data
        if split:
            assert len(transfers) == before, transfers
        else:
            assert transfers[before:] == [(line, None, 'fetch') for line in native_lines], transfers
        page.go_back()
        expect(page.locator(".yarl__container")).to_have_count(0)
        if stream and split:
            zoom.click()
            expect(viewer).to_be_visible(timeout=4000)
            viewer.evaluate("img => img.decode()")
            assert viewer.get_attribute("src").startswith("blob:"), transfers
            assert len(transfers) == before, "reopening the original must not fetch it again"
            page.go_back()
            expect(page.locator(".yarl__container")).to_have_count(0)
        if scenario == "persistent" and split:
            page.wait_for_function("""async () => {
                const cache = await caches.open("picpony-originals-v1");
                return (await cache.keys()).length === 1;
            }""", timeout=5000)
            check_cached_open(context, base, transfers, data, parallel=True, page=page)
            check_cached_open(context, base, transfers, data, parallel=False)
        assert not errors, errors
        print('PASS', selected, 'split', split, scenario, 'requests', len(transfers), flush=True)
    finally:
        # Edge can close a download target after context.close() and terminate the driver.
        # Leave download cleanup to launch_browser, as in the media-route fixture.
        context.unroute_all(behavior='wait')


with sync_playwright() as playwright, launch_browser(playwright) as browser:
    base, fixtures_url, _ = parse_runner_args()
    check_session_cleanup(browser, base, fixtures_url)
    for line in LINES:
        for enabled in (False, True):
            check(browser, base, fixtures_url, line, enabled)
    if REMOTE_RELAY:
        check(browser, base, fixtures_url, REMOTE_RELAY, True, scenario="quota")
    check(browser, base, fixtures_url, DIRECT, True, scenario="short-png")
    for line in LINES:
        check(browser, base, fixtures_url, line, True, scenario="persistent")
    for scenario in ("stream", "stream-jpeg", "no-decoder", "animated", "animated-no-decoder",
                     "quota", "ignore-range", "save-first", "alias"):
        check(browser, base, fixtures_url, RELAY, True, scenario=scenario)

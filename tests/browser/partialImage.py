"""Run with node tests/browser/run.mjs --script=tests/browser/partialImage.py after a production build."""
from collections import Counter
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from threading import Event, Thread
from time import monotonic

from PIL import Image
from playwright.sync_api import expect, sync_playwright

from fixtures import GalleryFixtures, create_context, unwrap
from runtime import launch_browser, parse_runner_args


# A different colour per rendition prevents an already-visible preview from passing the test.
channels = {'medium': 0, 'large': 1, 'full': 2}


def jpeg(channel):
    picture = Image.new('RGB', (960, 720))
    for y in range(picture.height):
        colour = [30 if y % 3 else 65] * 3
        colour[channel if y < 360 else (channel + 1) % 3] = 225
        picture.paste(tuple(colour), (0, y, 960, y + 1))
    buffer = BytesIO()
    picture.save(buffer, format='JPEG', quality=90)
    return buffer.getvalue()


gates = {size: Event() for size in channels}
reads = Counter()


class PartialImage(BaseHTTPRequestHandler):
    def do_GET(self):
        size = self.path.strip('/')
        reads[size] += 1
        data = jpeg(channels[size])
        self.send_response(200)
        self.send_header('Content-Type', 'image/jpeg')
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        split = len(data) // 2
        self.wfile.write(data[:split])
        self.wfile.flush()
        if gates[size].wait(15):
            self.wfile.write(data[split:])

    def log_message(self, *args):
        pass


def painted(page, locator, channel, *, bottom=False):
    # Use the compositor output: naturalWidth alone only indicates a parsed header.
    deadline = monotonic() + 6
    while monotonic() < deadline:
        frame = Image.open(BytesIO(page.screenshot())).convert('RGB')
        box = locator.bounding_box()
        if box:
            x, y = int(box['x']), int(box['y'])
            region = frame.crop((x, y, x + int(box['width']), y + int(box['height'])))
            # Sample only the intended half; the other half may still show the previous rendition.
            half = region.height // 2
            start = half if bottom else 0
            samples = region.crop((0, start, region.width, start + half)).resize((32, 16)).getdata()
            if sum(px[channel] > 165 and sum(px) - px[channel] < 165 for px in samples) >= 60:
                return
        page.wait_for_timeout(80)
    status = locator.evaluate('img => [img.complete, img.naturalWidth, getComputedStyle(img).opacity]')
    raise AssertionError((locator, channel, dict(reads), status))


def verify(page, size, selector):
    image = page.locator(selector).first
    expect(image).to_be_attached()
    expect(image).to_have_js_property('complete', False)
    painted(page, image, channels[size])
    assert not image.evaluate('img => img.complete'), 'expected a visible partial JPEG'
    if size == 'large':
        assert image.evaluate("img => img.parentElement.dataset.imageDetailFinalReady !== 'true'")
    gates[size].set()
    expect(image).to_have_js_property('complete', True)
    painted(page, image, (channels[size] + 1) % 3, bottom=True)
    assert reads[size] == 1, reads
    print(f'PASS: {size} painted before EOF and completed with one request', flush=True)


with ThreadingHTTPServer(('127.0.0.1', 0), PartialImage) as server, sync_playwright() as pw, launch_browser(pw) as browser:
    base, fixtures, _ = parse_runner_args()
    gallery = GalleryFixtures(base, fixtures)
    Thread(target=server.serve_forever, daemon=True).start()

    def respond(route):
        path = unwrap(route.request.url, base).path
        if route.request.resource_type == 'image' and '/3000/' in path:
            size = path.split('/')[-1].split('.')[0]
            if size in gates:
                route.fulfill(status=302, headers={'location': f'http://127.0.0.1:{server.server_port}/{size}'})
                return
        gallery(route)

    context = create_context(browser, base, route_handler=respond)
    page = context.new_page()
    try:
        page.goto(base + '/user/1', wait_until='domcontentloaded')
        thumb = '.image-card [data-image-hero-id="3000"]'
        verify(page, 'medium', thumb + ' img')
        page.wait_for_load_state('networkidle')
        page.locator(thumb).first.click()
        verify(page, 'large', 'img.image-detail-final')
        page.get_by_role('button', name='放大查看原图').click()
        verify(page, 'full', '.yarl__slide_current .yarl__slide_image')
        assert reads == Counter(channels.keys()), reads
    finally:
        for gate in gates.values():
            gate.set()
        context.unroute_all(behavior='wait')
        context.close()
        server.shutdown()

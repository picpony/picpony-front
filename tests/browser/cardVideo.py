"""Gallery video requests and detail loading: bun run build && bun run test:card-video.

The browser decodes real VP8 bytes. All API and media requests use local fixtures.
"""
import io
import json
import re
import sys
import time
import urllib.parse

from PIL import Image
from playwright.sync_api import expect, sync_playwright

from fixtures import THUMB, GalleryFixtures, image_record, unwrap, vp8_fixture_clip
from runtime import launch_browser, output_dir, parse_runner_args

VIDEO = THUMB + '[data-image-hero-id="3000"] video'
CARD = '.image-card:has([data-image-hero-id="3000"])'


class VideoFixtures(GalleryFixtures):
    def __init__(self, base, fixtures_url, clip, mode):
        super().__init__(base, fixtures_url, hold_uploads=False, hold_details=False)
        self.clip = clip
        self.mode = mode
        self.requests = []
        self.pending = []
        self.hold_video = False
        self.fail_video = False
        self.posters = []
        self.details = []

    def __call__(self, route):
        target = unwrap(route.request.url, self.base)
        if re.search(r'/(?:images|pic)/[0-9]+$', target.path):
            self.details.append(route.request.url)
        if self.mode.startswith('detail') and target.path.endswith('/images/3000'):
            self.json(route, {'image': self.video_record})
            return
        if target.path.replace('/api/v1/json', '') == '/search/images':
            count = 50 if self.mode == 'search' else 12
            records = [image_record(3000 + index) for index in range(count)]
            for record in records[:count if self.mode == 'search' else 2]:
                record['format'] = 'webm'
                record['width'], record['height'] = 320, 240
                record['representations'] = {
                    key: value.replace('.png', '.webm') for key, value in record['representations'].items()
                }
                record['view_url'] = record['view_url'].replace('.png', '.webm')
            # Small originals alias the full file but must still bypass the Worker in previews.
            records[0]['representations']['small'] = records[0]['representations']['full']
            self.video_record = records[0]
            if self.mode in ('missing', 'detail-no-poster'):
                reps = records[0]['representations']
                for key in ('thumb', 'thumb_small', 'thumb_tiny'):
                    reps[key] = reps['full']
            self.json(route, {'total': len(records), 'images': records})
            return
        if target.path.endswith('.gif'):
            self.posters.append(route.request.url)
            if self.mode == 'detail':
                # The card runs on to green. Detail must keep the first (red) frame.
                poster = io.BytesIO()
                first, last = [Image.new('RGB', (80, 60), color) for color in ('red', 'lime')]
                first.save(poster, format='GIF', save_all=True, append_images=[last], duration=50)
                route.fulfill(content_type='image/gif', body=poster.getvalue())
            elif self.mode == 'missing' and '/3001/' in target.path:
                route.fulfill(status=404, body='No poster')
            else:
                route.fulfill(content_type='image/png', body=self.png(3000))
            return
        if target.path.endswith(('.webm', '.mp4')):
            image_id = int(re.search(r'/2024/1/1/(\d+)/', target.path).group(1))
            count = sum(row['id'] == image_id for row in self.requests)
            self.requests.append({'id': image_id, 'url': route.request.url, 'at': time.monotonic()})
            if image_id == 3000 and (self.hold_video or (self.mode == 'hold' and count == 0)):
                self.pending.append(route)
                return
            if self.fail_video or self.mode in ('search', 'permanent'):
                route.fulfill(status=503, content_type='text/plain', body='Temporary media outage')
            else:
                headers = {'access-control-allow-origin': '*', 'accept-ranges': 'bytes'}
                byte_range = re.fullmatch(r'bytes=(\d+)-(\d*)', route.request.headers.get('range', ''))
                if byte_range:
                    start = int(byte_range.group(1))
                    end = min(int(byte_range.group(2) or len(self.clip) - 1), len(self.clip) - 1)
                    headers['content-range'] = f'bytes {start}-{end}/{len(self.clip)}'
                    route.fulfill(
                        status=206,
                        content_type='video/webm',
                        body=self.clip[start:end + 1],
                        headers=headers,
                    )
                else:
                    route.fulfill(status=200, content_type='video/webm', body=self.clip, headers=headers)
            return
        super().__call__(route)


def wait_playing(page, selector=VIDEO):
    page.wait_for_function(
        '''selector => {
          const video = document.querySelector(selector);
          return video && video.readyState >= 2 && !video.paused && video.muted && video.currentTime > .1;
        }''', arg=selector, timeout=7000,
    )


def detail_loading(page, context, fixtures, base, hover=False, blocked=False, retry=False):
    del context, base
    card = page.locator(CARD)
    if blocked:
        page.evaluate("""() => {
            const play = HTMLVideoElement.prototype.play;
            HTMLVideoElement.prototype.play = function () {
                if (this.dataset.imageDetailLayer !== 'final') return play.call(this);
                this.autoplay = false;
                return Promise.reject(new DOMException('Autoplay blocked', 'NotAllowedError'));
            };
        }""")
    if hover:
        card.hover()
        wait_playing(page)
    # Delay every video after the click, including any duplicate request for the hover source.
    fixtures.hold_video = not retry
    fixtures.fail_video = retry
    card.locator('a').first.click()
    expect(page.locator('html')).to_have_attribute('data-image-hero-state', 'detail-idle')
    detail = page.locator('[data-image-hero-role=detail]')
    loader = detail.locator('[data-loading-placeholder] .m3e-loading-indicator')
    if retry:
        expect(detail.get_by_text('视频加载失败')).to_be_visible()
        expect(loader).to_have_count(0)
        fixtures.fail_video = False
        fixtures.hold_video = True
        detail.get_by_role('button', name='重试').click()
    expect(loader).to_be_visible()
    expect(loader).to_have_css('opacity', '1')
    final = 'video[data-image-detail-layer=final]'
    expect(detail.locator(final)).to_have_js_property('readyState', 0)
    if blocked:
        expect(detail.locator(final)).to_have_css('pointer-events', 'auto')
        expect(detail.locator(final)).to_have_css('opacity', '1')
        expect(detail).not_to_have_attribute('data-image-detail-final-ready', 'true')
    assert fixtures.pending, fixtures.requests
    frame = Image.open(io.BytesIO(detail.screenshot())).convert('RGB')
    x, y = frame.width // 2, frame.height // 2
    r, g, b = frame.getpixel((x // 2, y))
    if fixtures.mode == 'detail-no-poster':
        assert r > 160 and 90 < g < 150, 'Lost the card frame while both videos were pending'
    else:
        assert all('/large.' in route.request.url for route in fixtures.pending), fixtures.requests
        assert r > 180 and g < 50 and b < 50, 'The preview advanced past its first frame'
    if not blocked:
        assert frame.getpixel((x, y)) != (r, g, b), 'The preview obscured the loading indicator'
    fixtures.hold_video = False
    for route in fixtures.pending:
        route.fulfill(content_type='video/webm', body=fixtures.clip)
    fixtures.pending.clear()
    expect(loader).to_have_count(0)
    expect(detail.locator(final)).to_have_css('opacity', '1')
    if blocked:
        detail.locator(final).evaluate('v => HTMLMediaElement.prototype.play.call(v)')
    wait_playing(page, final)


def detail_switch(page, context, fixtures, base):
    detail_loading(page, context, fixtures, base)
    fixtures.hold_video = True
    detail = page.locator('[data-image-hero-role=detail]')
    video = detail.locator('video[data-image-detail-layer=final]')
    loader = detail.locator('[data-loading-placeholder]')
    for size in ('medium', 'large'):
        page.evaluate("""size => {
            const key = 'picpony_detail_video_size';
            localStorage.setItem(key, size);
            window.dispatchEvent(new StorageEvent('storage', {key, newValue: size}));
        }""", size)
        expect(video).to_have_attribute('src', re.compile('/' + size + r'[.](webm|mp4)$'))
        # Firefox may reuse the decoded large clip without another request.
        if size == 'large' and video.evaluate('v => v.readyState >= v.HAVE_CURRENT_DATA'):
            wait_playing(page, 'video[data-image-detail-layer=final]')
            expect(loader).to_have_count(0)
            return
        expect(video).to_have_js_property('readyState', 0)
        expect(loader).to_have_css('opacity', '1')


def hover_only(page, context, fixtures, base):
    del context, base
    card = page.locator(CARD)
    card.locator('a').first.focus()
    page.wait_for_timeout(220)
    card.hover()
    page.wait_for_timeout(110)
    page.mouse.move(0, 0)
    page.wait_for_timeout(500)
    assert not fixtures.requests, 'A passing pointer started a video'
    card.hover()
    wait_playing(page)
    assert page.locator(VIDEO).evaluate('(v) => v.preload === "none"')
    assert len(fixtures.requests) == 1, fixtures.requests
    assert fixtures.requests[0]['url'].endswith('/3000/full.webm')
    page.mouse.move(0, 0)
    expect(page.locator(VIDEO)).to_have_count(0)
    expect(card.locator('img')).to_be_visible()
    assert not fixtures.details, fixtures.details


def failed_preview(page, context, fixtures, base):
    del context, base
    card = page.locator(CARD)
    card.hover()
    page.wait_for_timeout(1800)
    assert len(fixtures.requests) == 1, fixtures.requests
    assert 'retry=' not in fixtures.requests[0]['url']
    expect(page.locator(VIDEO)).to_have_count(0)
    expect(card.locator('img')).to_be_visible()
    assert '图片加载失败' not in card.inner_text()
    page.mouse.move(0, 0)
    fixtures.mode = 'healthy'
    card.hover()
    wait_playing(page)
    assert len(fixtures.requests) == 2, fixtures.requests


def cancelled(page, context, fixtures, base):
    del context, base
    page.locator(CARD).hover()
    page.wait_for_function('selector => !!document.querySelector(selector)?.currentSrc', arg=VIDEO)
    page.mouse.move(0, 0)
    expect(page.locator(VIDEO)).to_have_count(0)
    page.wait_for_timeout(600)
    assert len(fixtures.requests) == 1, fixtures.requests


def offline(page, context, fixtures, base):
    del base
    context.set_offline(True)
    page.locator(CARD).hover()
    page.wait_for_timeout(550)
    context.set_offline(False)
    page.wait_for_timeout(500)
    assert not fixtures.requests, fixtures.requests
    page.mouse.move(0, 0)
    page.locator(CARD).hover()
    wait_playing(page)


def no_preview(page, context, fixtures, base):
    del context, base
    page.locator(CARD).hover()
    page.wait_for_timeout(700)
    assert not fixtures.requests, fixtures.requests
    expect(page.locator(VIDEO)).to_have_count(0)


def missing_poster(page, context, fixtures, base):
    del context, base
    page.wait_for_timeout(800)
    assert not fixtures.requests, fixtures.requests
    assert all('/3000/' not in src for src in fixtures.posters), fixtures.posters
    assert sum('/3001/' in src for src in fixtures.posters) == 1, fixtures.posters
    expect(page.locator(CARD).locator('[data-card-badge=center]')).to_be_visible()


def main():
    base, fixtures_url, rest = parse_runner_args()
    output = output_dir('card-video')
    requested = {arg.split('=', 1)[1] for arg in rest if arg.startswith('--case=')}
    matched = set()
    clip = vp8_fixture_clip()

    def run_case(browser, name, mode, work):
        if requested and name not in requested:
            return
        matched.add(name)
        context = browser.new_context(viewport={'width': 1440, 'height': 1000}, service_workers='block')
        fixtures = VideoFixtures(base, fixtures_url, clip, mode)
        context.route('**/*', fixtures)
        if mode == 'saver':
            context.add_init_script("Object.defineProperty(navigator, 'connection', {value: {saveData: true}})")
        page = context.new_page()
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        try:
            page.goto(base + '/user/1', wait_until='networkidle')
            expect(page.locator(THUMB)).to_have_count(12)
            assert not fixtures.requests, 'Idle video card fetched media'
            work(page, context, fixtures, base)
            assert not errors, errors
            if not mode.startswith('detail'):
                assert not fixtures.details, fixtures.details
                assert all(urllib.parse.urlparse(row['url']).hostname == 'derpicdn.net' for row in fixtures.requests)
            print(json.dumps({'case': name, 'result': 'passed', 'mediaRequests': len(fixtures.requests)}), flush=True)
        except Exception:
            page.screenshot(path=str(output / (name + '.png')))
            media = page.locator('video').evaluate_all(
                """videos => videos.map(video => ({
                  src: video.currentSrc, time: video.currentTime, duration: video.duration,
                  ready: video.readyState, network: video.networkState, paused: video.paused, seeking: video.seeking,
                  seekable: [...Array(video.seekable.length)].map((_, i) => [video.seekable.start(i), video.seekable.end(i)]),
                  buffered: [...Array(video.buffered.length)].map((_, i) => [video.buffered.start(i), video.buffered.end(i)])
                }))"""
            )
            print(json.dumps({'case': name, 'requests': fixtures.requests, 'errors': errors, 'media': media}), flush=True)
            raise
        finally:
            for route in fixtures.pending:
                route.abort()
            context.unroute_all(behavior='wait')
            context.close()

    def search_page(browser):
        context = browser.new_context(viewport={'width': 1440, 'height': 1000}, service_workers='block')
        fixtures = VideoFixtures(base, fixtures_url, clip, 'search')
        context.route('**/*', fixtures)
        page = context.new_page()
        try:
            page.goto(base + '/search?q=video&raw=1', wait_until='networkidle')
            expect(page.locator(THUMB)).to_have_count(50)
            page.wait_for_timeout(17000)  # Exceed the old 15s metadata watchdog.
            ahead = page.locator(THUMB + ' img').evaluate_all("""imgs => imgs.filter(img => {
              const y = img.getBoundingClientRect().top;
              return y > innerHeight && y < 2 * innerHeight && img.complete && img.naturalWidth > 0;
            }).length""")
            print(json.dumps({'idle_videos': len(fixtures.requests), 'posters': len(fixtures.posters),
                              'next_screen_ready': ahead, 'detail_reads': len(fixtures.details)}), flush=True)
            assert not fixtures.requests and not fixtures.details, 'Idle gallery fetched video or detail'
            assert 0 < len(fixtures.posters) == len(set(fixtures.posters)) <= 50, fixtures.posters
            assert all(urllib.parse.urlparse(url).hostname == 'derpicdn.net' for url in fixtures.posters)
            assert ahead > 0, 'The next screen was not prepared'
            last = page.locator(THUMB).last
            last_id = last.get_attribute('data-image-hero-id')
            assert all(f'/{last_id}/' not in url for url in fixtures.posters), 'A distant poster loaded early'
            page.mouse.move(0, 0)
            last.scroll_into_view_if_needed()
            expect(last.locator('img')).to_have_js_property('complete', True)
            assert any(f'/{last_id}/' in url for url in fixtures.posters)
            page.wait_for_timeout(700)
            assert not fixtures.requests and not fixtures.details, 'Scrolling fetched video or detail'
        finally:
            context.unroute_all(behavior='wait')
            context.close()

    with sync_playwright() as playwright:
        with launch_browser(playwright) as browser:
            if not requested or 'idle-search' in requested:
                matched.add('idle-search')
                search_page(browser)
            run_case(browser, 'sweep-and-hover', 'healthy', hover_only)
            run_case(browser, 'detail-poster', 'detail', detail_loading)
            run_case(browser, 'detail-hover', 'detail', lambda *args: detail_loading(*args, hover=True))
            run_case(browser, 'detail-no-poster', 'detail-no-poster', lambda *args: detail_loading(*args, hover=True))
            run_case(browser, 'detail-retry', 'detail', lambda *args: detail_loading(*args, retry=True))
            run_case(browser, 'detail-blocked', 'detail', lambda *args: detail_loading(*args, blocked=True))
            run_case(browser, 'detail-switch', 'detail', detail_switch)
            run_case(browser, 'failure-and-reentry', 'permanent', failed_preview)
            run_case(browser, 'leave-cancels-loading', 'hold', cancelled)
            run_case(browser, 'offline', 'healthy', offline)
            run_case(browser, 'save-data', 'saver', no_preview)
            run_case(browser, 'missing-poster', 'missing', missing_poster)
            assert not requested - matched, f'Unknown cases: {requested - matched}'
    return 0


if __name__ == '__main__':
    sys.exit(main())

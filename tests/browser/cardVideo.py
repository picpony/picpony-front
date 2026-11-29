"""Gallery video recovery: bun run build && bun run test:card-video.

The browser decodes real VP8 bytes. All API and media requests use local fixtures.
"""
import json
import re
import sys
import time
import urllib.parse

from playwright.sync_api import expect, sync_playwright

from fixtures import THUMB, GalleryFixtures, image_record, unwrap, vp8_fixture_clip
from runtime import launch_browser, output_dir, parse_runner_args

VIDEO = THUMB + '[data-image-hero-id="3000"] video'
CONTROL = THUMB + '[data-image-hero-id="3001"] video'
CARD = '.image-card:has([data-image-hero-id="3000"])'


class VideoFixtures(GalleryFixtures):
    def __init__(self, base, fixtures_url, clip, mode):
        super().__init__(base, fixtures_url, hold_uploads=False, hold_details=False)
        self.clip = clip
        self.mode = mode
        self.requests = []
        self.pending = []

    def __call__(self, route):
        target = unwrap(route.request.url, self.base)
        if target.path.replace('/api/v1/json', '') == '/search/images':
            records = [image_record(3000 + index) for index in range(12)]
            for record in records[:2]:
                record['format'] = 'webm'
                record['width'], record['height'] = 320, 240
                record['representations'] = {
                    key: value.replace('.png', '.webm') for key, value in record['representations'].items()
                }
                record['view_url'] = record['view_url'].replace('.png', '.webm')
            self.json(route, {'total': len(records), 'images': records})
            return
        if target.path.endswith('.webm'):
            image_id = int(re.search(r'/2024/1/1/(\d+)/', target.path).group(1))
            count = sum(row['id'] == image_id for row in self.requests)
            self.requests.append({'id': image_id, 'url': route.request.url, 'at': time.monotonic()})
            if image_id == 3000 and self.mode == 'hold' and count == 0:
                self.pending.append(route)
                return
            failed = image_id == 3000 and (
                (self.mode == 'transient' and count == 0)
                or self.mode == 'permanent'
                or (self.mode == 'fallback' and urllib.parse.urlparse(route.request.url).hostname != 'derpicdn.net')
            )
            if failed:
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


def requests_for(fixtures, image_id=3000):
    return [row for row in fixtures.requests if row['id'] == image_id]


def ready(page, selector=VIDEO, timeout=8000):
    page.wait_for_function(
        """selector => {
          const video = document.querySelector(selector);
          return video && video.readyState >= 2 && !video.error && getComputedStyle(video).opacity === '1';
        }""",
        arg=selector,
        timeout=timeout,
    )
    assert not page.locator(selector).evaluate(
        '(video) => video.closest(".image-card").innerText.includes("图片加载失败")'
    )


def transient_and_hover(page, context, fixtures, base):
    del context, base
    ready(page)
    requests = requests_for(fixtures)
    assert len(requests) == 2, requests
    assert requests[1]['at'] - requests[0]['at'] >= 0.25, 'The media retry did not back off'
    assert 'retry=' in requests[1]['url'], 'The retry reused the failed cache entry'
    assert len(requests_for(fixtures, 3001)) == 1, 'A healthy video was requested again'
    video = page.locator(VIDEO)
    assert video.evaluate('(video) => video.paused && video.muted && video.preload === "metadata"')
    video.hover()
    page.wait_for_function(
        """selector => {
          const video = document.querySelector(selector);
          return !video.paused && video.readyState >= 2 && video.currentTime > .2;
        }""",
        arg=VIDEO,
        timeout=5000,
    )
    page.mouse.move(0, 0)
    page.wait_for_function(
        """selector => {
          const video = document.querySelector(selector);
          return video.paused && !video.seeking && Math.abs(video.currentTime - .1) < .05;
        }""",
        arg=VIDEO,
        timeout=5000,
    )


def fallback(page, context, fixtures, base):
    del context, base
    ready(page)
    requests = requests_for(fixtures)
    assert len(requests) >= 3, requests
    assert urllib.parse.urlparse(requests[-1]['url']).hostname == 'derpicdn.net', requests
    assert not any('/_next/image' in row['url'] for row in fixtures.requests)


def suppressed_events(page, context, fixtures, base):
    del context, base
    ready(page, timeout=18000)
    assert len(requests_for(fixtures)) == 1, 'An already decoded frame triggered a retry'


def timeout_and_stale_event(page, context, fixtures, base):
    del context, base
    old_video = page.locator(VIDEO).element_handle()
    ready(page, timeout=20000)
    assert len(requests_for(fixtures)) == 2, 'The stalled request was not retried'
    assert page.locator(VIDEO).evaluate('(video, old) => video !== old', old_video)
    old_video.evaluate('(video) => video.dispatchEvent(new Event("error"))')
    page.wait_for_timeout(600)
    ready(page)
    assert len(requests_for(fixtures)) == 2, 'A stale media error advanced the new attempt'


def offline(page, context, fixtures, base):
    del base
    page.wait_for_function('selector => !!document.querySelector(selector)?.currentSrc', arg=VIDEO)
    assert len(fixtures.pending) == 1
    context.set_offline(True)
    fixtures.pending.pop().abort('internetdisconnected')
    page.wait_for_function('selector => !!document.querySelector(selector).error', arg=VIDEO)
    page.wait_for_timeout(1000)
    assert len(requests_for(fixtures)) == 1, 'An offline failure consumed a retry'
    assert '图片加载失败' not in page.locator(CARD).inner_text()
    context.set_offline(False)
    ready(page)
    assert len(requests_for(fixtures)) == 2


def exhausted_and_manual_retry(page, context, fixtures, base):
    del context, base
    retry = page.locator(CARD).get_by_role('button', name='重新加载图片', exact=True)
    expect(retry).to_be_visible(timeout=20000)
    count = len(requests_for(fixtures))
    assert 5 <= count <= 9, f'The retry ladder must be bounded: {count}'
    page.wait_for_timeout(1000)
    assert len(requests_for(fixtures)) == count
    fixtures.mode = 'healthy'
    retry.click()
    ready(page)
    expect(retry).to_have_count(0)


def rapid_online_recovery(page, context, fixtures, base):
    del context, base
    ready(page)
    old_video = page.locator(VIDEO).element_handle()
    old_video.evaluate(
        """video => {
          Object.defineProperty(navigator, 'onLine', {configurable: true, value: false});
          video.dispatchEvent(new Event('error'));
          Object.defineProperty(navigator, 'onLine', {configurable: true, value: true});
          window.dispatchEvent(new Event('online'));
        }"""
    )
    page.wait_for_function('old => !old.isConnected', arg=old_video, timeout=5000)
    ready(page)
    assert page.evaluate('navigator.onLine')
    assert len(requests_for(fixtures)) == 2, 'An early online event left the video waiting offline'


def forced_policy(page, context, fixtures, base):
    exhausted_and_manual_retry(page, context, fixtures, base)
    requests = requests_for(fixtures)
    assert len(requests) == 6, 'Five forced-line attempts, then one manual retry'
    assert all(urllib.parse.urlparse(row['url']).hostname == '147052.xyz' for row in requests)


def cancelled(page, context, fixtures, base):
    del context
    page.wait_for_function('selector => !!document.querySelector(selector)?.currentSrc', arg=VIDEO)
    page.goto(base + '/settings', wait_until='networkidle')
    count = len(requests_for(fixtures))
    page.wait_for_timeout(16000)
    assert len(requests_for(fixtures)) == count, 'An unmounted card continued its timeout/retry ladder'


def main():
    base, fixtures_url, rest = parse_runner_args()
    output = output_dir('card-video')
    requested = {arg.split('=', 1)[1] for arg in rest if arg.startswith('--case=')}
    matched = set()
    clip = vp8_fixture_clip()

    def run_case(browser, name, mode, work, suppressed=(), forced_line=None):
        if requested and name not in requested:
            return
        matched.add(name)
        context = browser.new_context(viewport={'width': 1440, 'height': 1000}, service_workers='block')
        fixtures = VideoFixtures(base, fixtures_url, clip, mode)
        context.route('**/*', fixtures)
        if forced_line:
            context.add_init_script(
                """(() => {
                  let policy;
                  Object.defineProperty(window, '__picponyRoutePolicy', {
                    configurable: true, get: () => policy,
                    set: value => { policy = {...value, image: %s}; }
                  });
                })();"""
                % json.dumps(forced_line)
            )
        if suppressed:
            context.add_init_script(
                """(() => {
                  for (const type of %s) document.addEventListener(type, event => {
                    if (event.target.closest?.('[data-image-hero-id="3000"]')) event.stopImmediatePropagation();
                  }, true);
                })();"""
                % json.dumps(suppressed)
            )
        page = context.new_page()
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        try:
            page.goto(base + '/user/1', wait_until='domcontentloaded')
            expect(page.locator(THUMB)).to_have_count(12)
            ready(page, CONTROL)
            work(page, context, fixtures, base)
            assert not errors, errors
            print(json.dumps({'case': name, 'result': 'passed', 'mediaRequests': len(requests_for(fixtures))}), flush=True)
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

    with sync_playwright() as playwright:
        with launch_browser(playwright) as browser:
            run_case(browser, 'transient-and-hover', 'transient', transient_and_hover)
            run_case(browser, 'line-fallback', 'fallback', fallback)
            run_case(browser, 'missing-loadeddata', 'healthy', suppressed_events, ('loadeddata',))
            run_case(
                browser,
                'decoded-without-events',
                'healthy',
                suppressed_events,
                ('loadeddata', 'canplay', 'seeked'),
            )
            run_case(browser, 'timeout-and-stale-event', 'hold', timeout_and_stale_event)
            run_case(browser, 'offline-recovery', 'hold', offline)
            run_case(browser, 'rapid-online-recovery', 'healthy', rapid_online_recovery)
            run_case(browser, 'exhaustion-and-manual-retry', 'permanent', exhausted_and_manual_retry)
            run_case(browser, 'forced-line-policy', 'permanent', forced_policy, forced_line='picpony')
            run_case(browser, 'unmount-cancels-loading', 'hold', cancelled)
            assert not requested - matched, f'Unknown cases: {requested - matched}'
    return 0


if __name__ == '__main__':
    sys.exit(main())

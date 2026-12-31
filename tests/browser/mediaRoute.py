"""Production fixture: node tests/browser/run.mjs --script=tests/browser/mediaRoute.py"""
import os
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright

from fixtures import GalleryFixtures, create_context
from runtime import launch_browser, output_dir, parse_runner_args

EDGE = 'https://derpicdn.muyni.dpdns.org'
CDN = 'https://derpicdn.net'
RELAY = '/api/media'
REMOTE_RELAY = os.environ.get('NEXT_PUBLIC_PICPONY_MEDIA_RELAY_ORIGIN', '').rstrip('/')
WORKER_LABEL = 'Cloudflare'
RELAY_LABEL = '香港中转'
REMOTE_RELAY_LABEL = '台湾中转'
SAMPLE = '/img/view/2014/8/18/702641.png'
LINES = [CDN, EDGE, RELAY] + ([REMOTE_RELAY] if REMOTE_RELAY else [])
LABELS = ['Derpibooru 直连', WORKER_LABEL, RELAY_LABEL] + ([REMOTE_RELAY_LABEL] if REMOTE_RELAY else [])
ROUNDS = 3


def expected_probes(probes, failed=None):
    # The first round is shuffled anew for every manual test.
    first = probes[:len(LINES)]
    assert sorted(first) == sorted(LINES), first
    return [line for i in range(ROUNDS) for line in first[i:] + first[:i] if i == 0 or line != failed]


with sync_playwright() as playwright, launch_browser(playwright) as browser:
    base, fixtures_url, _ = parse_runner_args()
    fixtures = GalleryFixtures(base, fixtures_url)
    policy = {'api_policy': 'auto', 'force_media_acceleration': False}
    media = []
    probes = []
    failed_line = None
    errors = []

    def route(request_route):
        request = request_route.request
        url = urlparse(request.url)
        if url.path == '/api/v1/routing-policy':
            fixtures.json(request_route, {'policy': policy})
            return
        line, path = f'{url.scheme}://{url.netloc}', url.path
        if line == base and path.startswith(RELAY + '/'):
            line, path = RELAY, path[len(RELAY):]
        if line not in LINES:
            fixtures(request_route)
            return

        headers = {'Cache-Control': 'no-store'} if line == RELAY else {'Access-Control-Allow-Origin': '*'}
        if path == SAMPLE:
            probes.append(line)
            fields = request.all_headers()
            if (request.method != 'GET' or request.resource_type != 'fetch' or url.query
                    or any(key in fields for key in ('cookie', 'authorization', 'range'))):
                errors.append(f'Unexpected media probe: {request.method} {request.url}')
        else:
            media.append((line, path, request.resource_type))
        if line == failed_line:
            if line in (RELAY, REMOTE_RELAY):
                headers['X-Media-Quota'] = 'exhausted'
                headers['Access-Control-Expose-Headers'] = 'X-Media-Quota'
            request_route.fulfill(status=429 if line in (RELAY, REMOTE_RELAY) else 503, body='Unavailable', headers=headers)
            return

        body = fixtures.png(3000)
        if path == SAMPLE:
            body = body.ljust(5_375_507, b'\0')
            if line == EDGE:
                first = probes.count(EDGE) == 1
                headers.update({
                    'Access-Control-Expose-Headers': 'X-Media-Family, X-Media-Protocol, X-Media-Colo',
                    'X-Media-Protocol': 'h2' if first else 'h3',
                    'X-Media-Family': 'IPv6' if first else 'IPv4',
                    'X-Media-Colo': 'AMS',
                })
            elif line == RELAY:
                # A same-origin response can expose every header. Only Cloudflare supplies diagnostics.
                headers['X-Media-Colo'] = 'SEA'
        request_route.fulfill(content_type='image/png', body=body, headers=headers)

    context = create_context(browser, base, route_handler=route, device_scale_factor=2)
    page = context.new_page()
    page.on('pageerror', lambda error: errors.append(str(error)))

    def detail(line, *, cold_open=False):
        # Fixture 3000 is a small PNG without a hash: one ordinary request per operation.
        media.clear()
        page.goto(base + '/pic/3000', wait_until='networkidle')
        hints = page.locator('link[rel=preconnect]').evaluate_all(
            '(links) => links.map(l => new URL(l.href).origin)'
        )
        expected = [CDN, line] if line in (EDGE, REMOTE_RELAY) else [CDN]
        assert sorted(h for h in hints if h in LINES) == sorted(expected), hints
        expected_attempts = [line, CDN] if line == failed_line else [line]
        delivered = expected_attempts[-1]

        def hosts(name, kind='image'):
            return [origin for origin, path, resource in media if path.endswith('/3000/' + name) and resource == kind]

        expect(page.locator('img.image-detail-final')).to_have_attribute(
            'src', f'{delivered}/img/2024/1/1/3000/large.png')
        assert hosts('large.png') == expected_attempts, media
        assert hosts('thumb.png') == [CDN], media
        zoom = page.get_by_role('button', name='放大查看原图')
        expect(zoom).to_be_visible()
        assert not hosts('full.png'), 'The detail page must not speculate on the original'
        if cold_open:
            # Hold the lazy viewer code. The confirmed original must start without the viewer DOM.
            held = []
            chunks = '**/_next/static/chunks/*.js*'
            # Finish held handlers before removing the route: Playwright may
            # otherwise auto-continue pending requests during unregistration.
            released = []
            def hold_chunk(route):
                held.append(route.request.url)
                page.wait_for_function('() => window.__releaseViewer === true', timeout=10000)
                route.continue_()
                released.append(route.request.url)

            page.route(chunks, hold_chunk)
            try:
                with page.expect_request('**/3000/full.png', timeout=5000):
                    zoom.click()
                expect(page.locator('.yarl__slide_image')).to_have_count(0)
                assert held, 'Expected a cold viewer chunk'
            finally:
                page.evaluate('window.__releaseViewer = true')
                for _ in range(200):
                    if len(released) == len(held):
                        break
                    page.wait_for_timeout(20)
                assert len(released) == len(held)
                page.unroute(chunks, hold_chunk)
        else:
            zoom.click()
        source = delivered + '/img/2024/1/1/3000/full.png'
        expect(page.locator('.yarl__slide_image')).to_have_attribute('src', source)
        assert page.locator('.yarl__slide_image').get_attribute('crossorigin') is None
        if line != failed_line:
            preload = page.locator(f'link[rel="preload"][as="image"][href="{source}"]')
            expect(preload).to_have_count(1)
            assert preload.get_attribute('crossorigin') is None
        with page.expect_download(timeout=6000) as download:
            page.locator('.yarl__toolbar').get_by_role('button', name='下载原图').click()
        assert download.value.suggested_filename == '3000.png'
        assert download.value.failure() is None
        assert hosts('full.png') == expected_attempts, media
        assert hosts('full.png', 'fetch') == expected_attempts, media
        assert all(origin in (line, CDN) for origin, _, _ in media), media
        assert all(origin == CDN or path.endswith(('/large.png', '/full.png')) for origin, path, _ in media), media

    def select_method(current, target):
        method.click()
        choices = page.get_by_role('listbox', name='媒体加速方式', exact=True)
        expect(choices.get_by_role('option')).to_have_count(len(LINES) - 1)
        expect(choices.get_by_role('option', name=current, exact=True)).to_have_attribute('aria-selected', 'true')
        choices.get_by_role('option', name=target, exact=True).click()
        expect(choices).to_have_count(0)

    def check_preferences(accelerated, value):
        stored = page.evaluate(
            "[localStorage.getItem('picpony_media_acceleration'), localStorage.getItem('picpony_media_method')]"
        )
        expected = ['true' if accelerated else None, value]
        assert stored == expected, stored
        cookies = {c['name']: c['value'] for c in context.cookies(base)}
        assert [cookies.get('mediaAcceleration'), cookies.get('mediaMethod')] == expected

    def apply_policy(force, pinned=None, *, legacy=False):
        policy['force_media_acceleration'] = force
        if legacy:
            policy.pop('forced_media_method', None)
        else:
            policy['forced_media_method'] = pinned
        with page.expect_response('**/api/v1/routing-policy'):
            refresh.click()
        expect(refresh).to_be_enabled()

    def check_pin(pinned, label):
        apply_policy(True, pinned)
        expect(switch).to_have_count(0)
        expect(method).to_have_count(0)
        expect(selector).to_be_disabled()
        expect(media_row).to_contain_text('全站指定')
        expect(media_row.get_by_role('status', name='媒体加速方式')).to_have_text(label)
        expect(row).to_contain_text('当前：' + label)
        expect(parallel).to_be_checked()

    def fits_phone():
        for item in (media_row, row):
            assert item.evaluate('el => el.scrollWidth <= el.clientWidth'), item.inner_text()

    detail(CDN, cold_open=True)
    page.goto(base + '/settings', wait_until='networkidle')
    switch = page.get_by_role('switch', name='媒体加速', exact=True)
    parallel = page.get_by_role('switch', name='并行加载', exact=True)
    method = page.get_by_role('combobox', name='媒体加速方式', exact=True)
    selector = page.locator('[role="combobox"][aria-label="媒体加速方式"]')
    media_row = page.locator('.m3-row').filter(has=selector)
    row = page.locator('.m3-row').filter(has_text='媒体线路测速')
    refresh = page.get_by_role('button', name='重新检测', exact=True)
    section = refresh.locator('xpath=ancestor::section[1]')
    for text in ('Worker A', '智能放置', '中转流量计入本月额度', '100 GB', '仅保存在本设备'):
        expect(section).not_to_contain_text(text)
    expect(switch).not_to_be_checked()
    expect(parallel).to_be_checked()
    expect(method).to_have_count(0)
    expect(selector).to_be_disabled()
    expect(row).to_contain_text('当前：Derpibooru 直连')
    switch.click()
    expect(switch).to_be_checked()
    expect(method).to_be_visible()
    expect(method).to_be_enabled()
    expect(row).to_contain_text('当前：' + WORKER_LABEL)
    check_preferences(True, None)
    viewport = page.viewport_size
    page.set_viewport_size({'width': 360, 'height': 800})
    fits_phone()
    page.set_viewport_size(viewport)
    switch.click()
    expect(switch).not_to_be_checked()
    expect(method).to_have_count(0)
    expect(selector).to_be_disabled()

    # Parallel loading is independently enabled by default, even with acceleration off.
    expect(parallel).to_be_enabled()
    parallel.click()
    expect(parallel).not_to_be_checked()
    assert page.evaluate("localStorage.getItem('picpony_parallel_media')") == 'false'
    parallel.click()
    expect(parallel).to_be_checked()
    expect(switch).not_to_be_checked()
    assert page.evaluate("localStorage.getItem('picpony_parallel_media')") is None
    expect(row).to_contain_text('当前：Derpibooru 直连')
    detail(CDN)
    page.goto(base + '/settings', wait_until='networkidle')
    expect(parallel).to_be_checked()

    # A site pin overrides the default, without opting this device into acceleration.
    check_pin('relay', RELAY_LABEL)
    check_preferences(False, None)
    if REMOTE_RELAY:
        check_pin('taiwan', REMOTE_RELAY_LABEL)
        check_preferences(False, None)
    check_pin('worker', WORKER_LABEL)
    check_preferences(False, None)
    apply_policy(False, 'relay')  # A stale pin does nothing when force is false.
    expect(switch).not_to_be_checked()
    expect(method).to_have_count(0)
    expect(row).to_contain_text('当前：Derpibooru 直连')
    check_preferences(False, None)

    # The old boolean-only policy still leaves the user a choice.
    apply_policy(True, legacy=True)
    expect(switch).to_have_count(0)
    expect(media_row.get_by_text('全站开启', exact=True)).to_be_visible()
    expect(method).to_be_enabled()
    expect(parallel).to_be_checked()

    # Neither visiting settings, changing either switch nor a policy refresh should start a probe.
    assert not probes, probes
    start = row.get_by_role('button', name='开始测速')
    meter = row.get_by_role('progressbar', name='媒体测速进度')
    status = row.get_by_role('status')
    cost = '四条线路各测 3 轮，共约 64.5 MB' if REMOTE_RELAY else '三条线路各测 3 轮，共约 48.4 MB'
    expect(start).to_have_accessible_description(cost)
    expect(row).to_contain_text(cost)
    held = []
    probe_released = []
    def hold_probe(route):
        held.append(route.request.url)
        page.wait_for_function('() => window.__releaseProbe === true', timeout=10000)
        route.abort()
        probe_released.append(True)

    page.route('**' + SAMPLE, hold_probe)
    with page.expect_request('**' + SAMPLE) as first_request:
        start.click()
    expect(meter).to_be_visible()
    urls = [(base + line if line == RELAY else line) + SAMPLE for line in LINES]
    first = first_request.value.url
    expect(status).to_contain_text(f'第 1/{ROUNDS} 轮 · 正在测试：{LABELS[urls.index(first)]}')
    assert held == [first], 'Only the current full probe may start'
    row.get_by_role('button', name='取消测速').click()
    expect(start).to_be_visible()
    expect(meter).to_have_count(0)
    expect(status).to_have_text('')
    expect(row.locator('dl')).to_have_count(0)
    page.evaluate('window.__releaseProbe = true')
    for _ in range(200):
        if probe_released:
            break
        page.wait_for_timeout(20)
    assert probe_released
    page.unroute('**' + SAMPLE, hold_probe)
    start.click()
    again = row.get_by_role('button', name='重新测速')
    expect(again).to_be_visible(timeout=15000)
    order = expected_probes(probes)
    assert probes == order, probes
    expect(row.locator('dt')).to_have_text(LABELS)
    expect(row.get_by_text('平均用时', exact=False)).to_have_count(len(LINES))
    expect(row).to_contain_text('当前：' + WORKER_LABEL)
    expect(meter).to_have_count(0)
    details = row.get_by_role('button', name='连接详情')
    expect(details).to_have_attribute('aria-expanded', 'false')
    expect(row.get_by_role('list')).to_have_count(0)
    details.click()
    expect(details).to_have_attribute('aria-expanded', 'true')
    expect(row.get_by_role('listitem')).to_have_text(['HTTP/2 · IPv6 · AMS ×1', f'HTTP/3 · IPv4 · AMS ×{ROUNDS - 1}'])
    expect(row).not_to_contain_text('SEA')
    page.set_viewport_size({'width': 360, 'height': 800})
    fits_phone()
    row.scroll_into_view_if_needed()
    row.screenshot(path=output_dir('admin-media') / 'speed-360.png', animations='disabled')
    details.click()
    expect(row.get_by_role('list')).to_have_count(0)
    page.set_viewport_size(viewport)
    check_preferences(False, None)

    select_method(WORKER_LABEL, RELAY_LABEL)
    expect(row).to_contain_text('当前：' + RELAY_LABEL)
    check_preferences(False, 'relay')
    check_pin('worker', WORKER_LABEL)
    check_preferences(False, 'relay')
    apply_policy(True, None)
    expect(switch).to_have_count(0)
    expect(method).to_be_enabled()
    expect(row).to_contain_text('当前：' + RELAY_LABEL)
    apply_policy(False)
    expect(switch).not_to_be_checked()
    expect(method).to_have_count(0)
    expect(row).to_contain_text('当前：Derpibooru 直连')
    check_preferences(False, 'relay')
    switch.click()
    expect(switch).to_be_checked()
    expect(method).to_be_enabled()
    expect(row).to_contain_text('当前：' + RELAY_LABEL)

    # Removing a pin must also restore an enabled local switch and its saved line.
    check_pin('worker', WORKER_LABEL)
    check_preferences(True, 'relay')
    apply_policy(False, 'worker')
    expect(switch).to_be_checked()
    expect(method).to_be_enabled()
    expect(row).to_contain_text('当前：' + RELAY_LABEL)
    check_preferences(True, 'relay')
    expect(again).to_be_visible()
    assert probes == order, probes

    # A failed probe must neither fall back to a different origin nor change the selected line.
    probes.clear()
    failed_line = RELAY
    again.click()
    expect(again).to_be_visible(timeout=15000)
    expect(row.get_by_text('平均用时', exact=False)).to_have_count(len(LINES) - 1, timeout=15000)
    assert probes == expected_probes(probes, failed_line), probes
    expect(row.get_by_text('本月中转流量已用完', exact=True)).to_be_visible()
    expect(row).to_contain_text('当前：' + RELAY_LABEL)
    expect(switch).to_be_checked()
    expect(parallel).to_be_checked()
    check_preferences(True, 'relay')

    # Ordinary viewing and downloading, unlike probes, each fall back to the direct CDN once.
    probes.clear()
    detail(RELAY)
    failed_line = None
    detail(RELAY)
    page.goto(base + '/settings', wait_until='networkidle')
    if REMOTE_RELAY:
        select_method(RELAY_LABEL, REMOTE_RELAY_LABEL)
        check_preferences(True, 'taiwan')
        detail(REMOTE_RELAY)
        failed_line = REMOTE_RELAY
        detail(REMOTE_RELAY)
        failed_line = None
        page.goto(base + '/settings', wait_until='networkidle')
        check_preferences(True, 'taiwan')
    select_method(REMOTE_RELAY_LABEL if REMOTE_RELAY else RELAY_LABEL, WORKER_LABEL)
    check_preferences(True, None)
    expect(parallel).to_be_checked()
    parallel.click()
    expect(parallel).not_to_be_checked()
    expect(switch).to_be_checked()
    assert page.evaluate("localStorage.getItem('picpony_parallel_media')") == 'false'
    detail(EDGE)
    failed_line = EDGE
    detail(EDGE)
    assert not probes, probes
    assert not errors, errors
    # launch_browser owns the driver and all of its download targets.
    context.unroute_all(behavior='wait')
    print('PASS: manual tests, policy pins, preference restore and fallback:', LABELS)

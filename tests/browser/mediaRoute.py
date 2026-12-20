"""Production fixture: node tests/browser/run.mjs --script=tests/browser/mediaRoute.py"""
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright

from fixtures import GalleryFixtures, create_context
from runtime import launch_browser, parse_runner_args

EDGE = 'https://derpicdn.muyni.dpdns.org'
CDN = 'https://derpicdn.net'
RELAY = '/api/media'
WORKER_LABEL = 'Worker A（智能放置）'
RELAY_LABEL = '香港服务器中转'
SAMPLE = '/img/view/2014/8/18/702641.png'
ORDER = [CDN, EDGE, RELAY, EDGE, RELAY, CDN, RELAY, CDN, EDGE]


with sync_playwright() as playwright, launch_browser(playwright) as browser:
    base, fixtures_url, _ = parse_runner_args()
    fixtures = GalleryFixtures(base, fixtures_url)
    forced = False
    media = []
    probes = []
    failed_line = None
    errors = []

    def route(request_route):
        request = request_route.request
        url = urlparse(request.url)
        if url.path == '/api/v1/routing-policy':
            fixtures.json(request_route, {'policy': {'api_policy': 'auto', 'force_media_acceleration': forced}})
            return
        line, path = f'{url.scheme}://{url.netloc}', url.path
        if line == base and path.startswith(RELAY + '/'):
            line, path = RELAY, path[len(RELAY):]
        if line not in (CDN, EDGE, RELAY):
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
            if line == RELAY:
                headers['X-Media-Quota'] = 'exhausted'
            request_route.fulfill(status=429 if line == RELAY else 503, body='Unavailable', headers=headers)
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
                # A same-origin response can expose every header. Only Worker A supplies diagnostics.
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
        expected = [CDN, EDGE] if line == EDGE else [CDN]
        assert sorted(h for h in hints if h in (CDN, EDGE)) == sorted(expected), hints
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
            page.route(chunks, lambda route: held.append(route))
            try:
                with page.expect_request('**/3000/full.png', timeout=5000):
                    zoom.click()
                expect(page.locator('.yarl__slide_image')).to_have_count(0)
                assert held, 'Expected a cold viewer chunk'
            finally:
                page.unroute(chunks)
                for chunk in held:
                    chunk.continue_()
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
        expect(choices.get_by_role('option')).to_have_count(2)
        expect(choices.get_by_role('option', name=current, exact=True)).to_have_attribute('aria-selected', 'true')
        choices.get_by_role('option', name=target, exact=True).click()
        expect(choices).to_have_count(0)

    def check_method(value):
        assert page.evaluate("localStorage.getItem('picpony_media_method')") == value
        cookies = {c['name']: c['value'] for c in context.cookies(base)}
        assert cookies.get('mediaMethod') == value

    detail(CDN, cold_open=True)
    page.goto(base + '/settings', wait_until='networkidle')
    switch = page.get_by_role('switch', name='媒体加速', exact=True)
    parallel = page.get_by_role('switch', name='并行加载', exact=True)
    method = page.get_by_role('combobox', name='媒体加速方式', exact=True)
    row = page.locator('.m3-row').filter(has_text='媒体线路测速')
    current = row.locator('dt').filter(has_text='当前')
    expect(switch).not_to_be_checked()
    expect(parallel).to_be_checked()
    expect(method).to_have_count(0)
    expect(row).to_contain_text('当前：原站直连')
    switch.click()
    expect(switch).to_be_checked()
    expect(method).to_be_visible()
    expect(row).to_contain_text('当前：Worker A')
    check_method(None)
    switch.click()
    expect(switch).not_to_be_checked()
    expect(method).to_have_count(0)

    # Parallel loading is independently enabled by default, even with acceleration off.
    expect(parallel).to_be_enabled()
    parallel.click()
    expect(parallel).not_to_be_checked()
    assert page.evaluate("localStorage.getItem('picpony_parallel_media')") == 'false'
    parallel.click()
    expect(parallel).to_be_checked()
    expect(switch).not_to_be_checked()
    assert page.evaluate("localStorage.getItem('picpony_parallel_media')") is None
    expect(row).to_contain_text('当前：原站直连')
    detail(CDN)
    page.goto(base + '/settings', wait_until='networkidle')
    expect(parallel).to_be_checked()
    refresh = page.get_by_role('button', name='重新检测', exact=True)
    forced = True
    refresh.click()
    expect(switch).to_have_count(0)
    expect(page.get_by_text('管理员已统一开启', exact=False)).to_be_visible()
    expect(method).to_be_visible()
    expect(parallel).to_be_checked()

    # Neither visiting settings, changing either switch nor a policy refresh should start a probe.
    assert not probes, probes
    start = row.get_by_role('button', name='开始测速')
    expect(row).to_contain_text('原站直连、Worker A 和香港服务器中转各测 3 轮')
    expect(row).to_contain_text('48.4 MB')
    held = []
    page.route('**' + SAMPLE, lambda route: held.append(route))
    with page.expect_request('**' + SAMPLE):
        start.click()
    expect(row.get_by_role('progressbar')).to_be_visible()
    expect(row).to_contain_text('第 1/3 轮')
    assert [r.request.url for r in held] == [CDN + SAMPLE], 'Only the current full probe may start'
    row.get_by_role('button', name='取消测速').click()
    expect(start).to_be_visible()
    page.unroute('**' + SAMPLE)
    for request in held:
        request.abort()
    start.click()
    expect(row.get_by_role('button', name='重新测速')).to_be_visible(timeout=15000)
    assert probes == ORDER, probes
    expect(row.get_by_text('平均用时', exact=False)).to_have_count(3)
    expect(current).to_contain_text('Worker A')
    expect(row).to_contain_text('HTTP/2 · IPv6 · AMS ×1')
    expect(row).to_contain_text('HTTP/3 · IPv4 · AMS ×2')
    expect(row).not_to_contain_text('SEA')
    viewport = page.viewport_size
    page.set_viewport_size({'width': 360, 'height': 800})
    assert row.evaluate("el => el.scrollWidth <= el.clientWidth"), 'Media test must fit a phone'
    page.set_viewport_size(viewport)
    assert page.evaluate("localStorage.getItem('picpony_media_acceleration')") is None
    check_method(None)

    # A policy can force acceleration, not the choice of method or the local master switch.
    select_method(WORKER_LABEL, RELAY_LABEL)
    expect(current).to_contain_text(RELAY_LABEL)
    check_method('relay')
    forced = False
    refresh.click()
    expect(switch).to_be_visible()
    expect(switch).not_to_be_checked()
    expect(method).to_have_count(0)
    expect(current).to_contain_text('原站直连')
    check_method('relay')
    switch.click()
    expect(switch).to_be_checked()
    expect(method).to_be_visible()
    expect(current).to_contain_text(RELAY_LABEL)
    assert probes == ORDER, probes

    # A failed probe must neither fall back to a different origin nor change the selected line.
    probes.clear()
    failed_line = RELAY
    row.get_by_role('button', name='重新测速').click()
    expect(row.get_by_text('平均用时', exact=False)).to_have_count(2, timeout=15000)
    assert probes == [CDN, EDGE, RELAY, EDGE, CDN, CDN, EDGE], probes
    expect(row).to_contain_text('本月中转流量已用完')
    expect(current).to_contain_text(RELAY_LABEL)
    expect(switch).to_be_checked()
    expect(parallel).to_be_checked()
    check_method('relay')

    # Ordinary viewing and downloading, unlike probes, each fall back to the direct CDN once.
    probes.clear()
    detail(RELAY)
    failed_line = None
    detail(RELAY)
    page.goto(base + '/settings', wait_until='networkidle')
    select_method(RELAY_LABEL, WORKER_LABEL)
    check_method(None)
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
    print('PASS: direct/Worker A/relay choices, manual probes, policy override, quota and outage fallback')

"""Production fixture: node tests/browser/run.mjs --script=tests/browser/mediaRoute.py"""
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright

from fixtures import GalleryFixtures, create_context
from runtime import launch_browser, parse_runner_args

EDGE = 'derpicdn.muyni.dpdns.org'
ALTERNATE = 'derpicdn.lumiuwu.dpdns.org'
CDN = 'derpicdn.net'
SAMPLE = '/img/view/2014/8/18/702641.png'
ORDER = [CDN, EDGE, ALTERNATE, EDGE, ALTERNATE, CDN, ALTERNATE, CDN, EDGE]


with sync_playwright() as playwright, launch_browser(playwright) as browser:
    base, fixtures_url, _ = parse_runner_args()
    fixtures = GalleryFixtures(base, fixtures_url)
    forced = False
    media = []
    probes = []
    fail_edge = False
    fail_alternate = False

    def route(request_route):
        request = request_route.request
        url = urlparse(request.url)
        if url.path == '/api/v1/routing-policy':
            fixtures.json(request_route, {'policy': {'api_policy': 'auto', 'force_media_acceleration': forced}})
            return
        if url.hostname in (EDGE, CDN, ALTERNATE):
            if url.path == SAMPLE:
                probes.append(url.hostname)
                if fail_alternate and url.hostname == ALTERNATE:
                    request_route.fulfill(status=503, body='Unavailable', headers={'Access-Control-Allow-Origin': '*'})
                    return
                headers = {'Access-Control-Allow-Origin': '*'}
                if url.hostname in (EDGE, ALTERNATE):
                    first = url.hostname == EDGE and probes.count(EDGE) == 1
                    headers.update({
                        'Access-Control-Expose-Headers': 'X-Media-Family, X-Media-Protocol, X-Media-Colo',
                        'X-Media-Protocol': 'h2' if first else 'h3',
                        'X-Media-Family': 'IPv6' if first else 'IPv4',
                        'X-Media-Colo': 'AMS' if url.hostname == EDGE else 'SEA',
                    })
                request_route.fulfill(content_type='image/png', body=fixtures.png(3000).ljust(5_375_507, b'\0'),
                                      headers=headers)
                return
            media.append((url.hostname, url.path, request.resource_type))
            if fail_edge and url.hostname == EDGE:
                request_route.fulfill(status=503, body='Worker unavailable', headers={'Access-Control-Allow-Origin': '*'})
                return
            request_route.fulfill(content_type='image/png', body=fixtures.png(3000),
                                  headers={'Access-Control-Allow-Origin': '*'})
            return
        fixtures(request_route)

    context = create_context(browser, base, route_handler=route, device_scale_factor=2)
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))

    def detail(host, *, cold_open=False, protocol=None, anonymous=False):
        media.clear()
        page.goto(base + '/pic/3000', wait_until='networkidle')
        hints = page.locator('link[rel=preconnect]').evaluate_all(
            '(links) => links.map(l => new URL(l.href).hostname)'
        )
        expected = [CDN, EDGE] if host == EDGE else [CDN]
        assert sorted(h for h in hints if h in (CDN, EDGE, ALTERNATE)) == sorted(expected), hints
        delivered = CDN if fail_edge else host
        expected_attempts = [EDGE, CDN] if fail_edge else [host]
        def hosts(name, kind='image'):
            return [origin for origin, path, resource in media if path.endswith('/3000/' + name) and resource == kind]
        expect(page.locator('img.image-detail-final')).to_have_attribute(
            'src', f'https://{delivered}/img/2024/1/1/3000/large.png')
        assert hosts('large.png') == expected_attempts, media
        assert hosts('thumb.png') == [CDN], media
        zoom = page.get_by_role('button', name='放大查看原图')
        expect(zoom).to_be_visible()
        assert not hosts('full.png'), 'The detail page must not speculate on the original'
        if protocol:
            # Playwright interception has no real TCP/QUIC handshake: simulate only resource timing.
            page.evaluate("""proto => {
                const read = performance.getEntriesByName.bind(performance);
                performance.getEntriesByName = (url, type) =>
                    url.endsWith('/3000/large.png') && type === 'resource'
                      ? [{initiatorType: 'img', nextHopProtocol: proto, transferSize: 1024,
                          responseEnd: performance.now(), serverTiming: [{name: 'ppaf', description: 'IPv6'}]}]
                      : read(url, type);
            }""", protocol)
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
        source = 'https://' + delivered + '/img/2024/1/1/3000/full.png'
        expect(page.locator('.yarl__slide_image')).to_have_attribute('src', source)
        expected_mode = 'anonymous' if anonymous else None
        assert page.locator('.yarl__slide_image').get_attribute('crossorigin') == expected_mode
        if not fail_edge:
            preload = page.locator(f'link[rel="preload"][as="image"][href="{source}"]')
            expect(preload).to_have_count(1)
            assert preload.get_attribute('crossorigin') == expected_mode
        with page.expect_download(timeout=6000) as download:
            page.locator('.yarl__toolbar').get_by_role('button', name='下载原图').click()
        assert download.value.suggested_filename == '3000.png'
        assert download.value.failure() is None
        assert hosts('full.png') == expected_attempts, media
        assert hosts('full.png', 'fetch') == expected_attempts, media
        assert all(origin != ALTERNATE for origin, _, _ in media), media
        assert all(origin != EDGE or path.endswith(('/large.png', '/full.png')) for origin, path, _ in media), media

    detail(EDGE, protocol='h3')
    detail(EDGE, cold_open=True, protocol='h2', anonymous=True)
    detail(EDGE, protocol='h2')  # New document, same tab. No second attempt.
    page.goto(base + '/settings', wait_until='networkidle')
    switch = page.get_by_role('switch', name='媒体加速', exact=True)
    expect(switch).to_be_checked()
    switch.click()
    expect(switch).not_to_be_checked()
    detail(CDN)
    page.goto(base + '/settings', wait_until='networkidle')
    refresh = page.get_by_role('button', name='重新检测', exact=True)
    forced = True
    refresh.click()
    expect(switch).to_have_count(0)
    expect(page.get_by_text('管理员已统一开启', exact=False)).to_be_visible()

    # Neither visiting settings, opting out nor a policy refresh should start a transfer.
    assert not probes, probes
    row = page.locator('.m3-row').filter(has_text='媒体线路测速')
    start = row.get_by_role('button', name='开始测速')
    expect(row).to_contain_text('直连、加速线路 A 和 B 各测 3 轮')
    expect(row).to_contain_text('48.4 MB')
    held = []
    page.route('**' + SAMPLE, lambda route: held.append(route))
    with page.expect_request('**' + SAMPLE):
        start.click()
    expect(row.get_by_role('progressbar')).to_be_visible()
    expect(row).to_contain_text('第 1/3 轮')
    row.get_by_role('button', name='取消测速').click()
    expect(start).to_be_visible()
    page.unroute('**' + SAMPLE)
    for request in held:
        request.abort()
    start.click()
    expect(row.get_by_role('button', name='重新测速')).to_be_visible(timeout=15000)
    assert probes == ORDER, probes
    expect(row.get_by_text('平均用时', exact=False)).to_have_count(3)
    expect(row.locator('dt').filter(has_text='当前')).to_contain_text('加速线路 A')
    expect(row.locator('dt').filter(has_text='仅测速')).to_contain_text('加速线路 B')
    expect(row).to_contain_text('HTTP/2 · IPv6 · AMS ×1')
    expect(row).to_contain_text('HTTP/3 · IPv4 · AMS ×2')
    expect(row).to_contain_text('HTTP/3 · IPv4 · SEA ×3')
    viewport = page.viewport_size
    page.set_viewport_size({'width': 360, 'height': 800})
    assert row.evaluate("el => el.scrollWidth <= el.clientWidth"), 'Media test must fit a phone'
    page.set_viewport_size(viewport)
    assert page.evaluate("localStorage.getItem('picpony_media_acceleration')") == 'false'
    forced = False
    refresh.click()
    expect(switch).to_be_visible()
    expect(switch).not_to_be_checked()
    expect(row.locator('dt').filter(has_text='当前')).to_contain_text('原站直连')
    switch.click()
    expect(switch).to_be_checked()
    assert probes == ORDER, probes

    # A failed probe must neither fall back to a different origin nor change the selected line.
    probes.clear()
    fail_alternate = True
    row.get_by_role('button', name='重新测速').click()
    expect(row.get_by_text('平均用时', exact=False)).to_have_count(2, timeout=15000)
    assert probes == [CDN, EDGE, ALTERNATE, EDGE, CDN, CDN, EDGE], probes
    expect(row.locator('dt').filter(has_text='当前')).to_contain_text('加速线路 A')
    expect(switch).to_be_checked()
    detail(EDGE)
    fail_edge = True
    detail(EDGE)
    assert not errors, errors
    # launch_browser owns the driver and all of its download targets.
    context.unroute_all(behavior='wait')
    print('PASS: direct previews, accelerated originals, manual speed test, forced override, opt-out and outage recovery')

"""Production fixture: node tests/browser/run.mjs --script=tests/browser/mediaRoute.py"""
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright

from fixtures import GalleryFixtures, create_context
from runtime import launch_browser, parse_runner_args

EDGE = 'derpicdn.muyni.dpdns.org'
CDN = 'derpicdn.net'


with sync_playwright() as playwright, launch_browser(playwright) as browser:
    base, fixtures_url, _ = parse_runner_args()
    fixtures = GalleryFixtures(base, fixtures_url)
    forced = False
    media = []
    fail_edge = False

    def route(request_route):
        request = request_route.request
        url = urlparse(request.url)
        if url.path == '/api/v1/routing-policy':
            fixtures.json(request_route, {'policy': {'api_policy': 'auto', 'force_media_acceleration': forced}})
            return
        if url.hostname in (EDGE, CDN):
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

    def detail(host, *, cold_open=False):
        media.clear()
        page.goto(base + '/pic/3000', wait_until='networkidle')
        hints = page.locator('link[rel=preconnect]').evaluate_all(
            '(links) => links.map(l => new URL(l.href).hostname)'
        )
        expected = [CDN, EDGE] if host == EDGE else [CDN]
        assert sorted(h for h in hints if h in (CDN, EDGE)) == sorted(expected), hints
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
        with page.expect_download(timeout=6000) as download:
            page.locator('.yarl__toolbar').get_by_role('button', name='下载原图').click()
        assert download.value.suggested_filename == '3000.png'
        assert download.value.failure() is None
        assert hosts('full.png') == expected_attempts, media
        assert hosts('full.png', 'fetch') == expected_attempts, media
        assert all(origin != EDGE or path.endswith(('/large.png', '/full.png')) for origin, path, _ in media), media

    detail(EDGE, cold_open=True)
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
    assert page.evaluate("localStorage.getItem('picpony_media_acceleration')") == 'false'
    forced = False
    refresh.click()
    expect(switch).to_be_visible()
    expect(switch).not_to_be_checked()
    switch.click()
    expect(switch).to_be_checked()
    detail(EDGE)
    fail_edge = True
    detail(EDGE)
    assert not errors, errors
    # launch_browser owns the driver and all of its download targets.
    context.unroute_all(behavior='wait')
    print('PASS: direct previews, accelerated originals, forced override, opt-out and one-way outage recovery')

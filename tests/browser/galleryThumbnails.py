"""Run with node tests/browser/run.mjs --script=tests/browser/galleryThumbnails.py after a production build."""
from collections import defaultdict
from pathlib import PurePosixPath
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright

from fixtures import GalleryFixtures, create_context, unwrap
from runtime import launch_browser, parse_runner_args


base, fixtures, _ = parse_runner_args()
gallery = GalleryFixtures(base, fixtures)
requests = defaultdict(list)
# Return these errors in order, then allow the request to decode normally.
errors = {
    '2000': [404],
    '2001': [503, 404],
    '2002': [503] * 3,
    '2003': [404] * 3,
    '2004': [],
    '2005': [404, 503, 503],
    '2006': [503, 404, 503],
}
exhausted = ('2002', '2005', '2006')


def respond(route):
    request = route.request
    target = unwrap(request.url, base)
    path = PurePosixPath(target.path)
    image_id = path.parent.name
    if request.resource_type == 'image' and image_id in errors:
        optimized = urlparse(request.url).path == '/_next/image'
        size = 'optimized' if optimized else path.stem
        requests[image_id].append(size + ('?retry' if 'retry=' in target.query else ''))
        if errors[image_id]:
            route.fulfill(status=errors[image_id].pop(0), headers={'access-control-allow-origin': '*'}, body='Error')
            return
    gallery(route)


def card(image_id):
    return page.locator(f'.image-card:has([data-image-hero-id="{image_id}"])')


with sync_playwright() as pw, launch_browser(pw) as browser:
    context = create_context(browser, base, route_handler=respond, device_scale_factor=2)
    page = context.new_page()
    try:
        page.goto(base + '/', wait_until='networkidle')
        retry = card('2003').get_by_role('button', name='重新加载图片')
        expect(retry).to_be_visible(timeout=8000)
        for image_id in exhausted:
            expect(card(image_id).get_by_role('button', name='重新加载图片')).to_be_visible()
        for image_id in ('2000', '2001', '2004'):
            expect(card(image_id).locator('img')).not_to_have_js_property('naturalWidth', 0)
        status = page.evaluate("'responseStatus' in PerformanceResourceTiming.prototype")
        normal = ['optimized', 'medium', 'medium?retry']
        assert dict(requests) == {
            '2000': ['optimized', 'small' if status else 'medium'],
            '2001': ['optimized', 'medium', 'small'] if status else normal,
            '2002': normal,
            '2003': ['optimized', 'small'] if status else normal,
            '2004': ['optimized'],
            '2005': ['optimized', 'small', 'small?retry'] if status else normal,
            '2006': ['optimized', 'medium', 'small'] if status else normal,
        }, requests

        requests.clear()
        errors['2003'].clear()
        retry.click()
        expect(card('2003').locator('img')).not_to_have_js_property('naturalWidth', 0)
        expect(retry).to_have_count(0)
        assert requests['2003'] == ['optimized'], requests

        # The remaining failed cards restart automatically on reconnect.
        page.evaluate("window.dispatchEvent(new Event('online'))")
        for image_id in exhausted:
            expect(card(image_id).locator('img')).not_to_have_js_property('naturalWidth', 0)
            expect(card(image_id).get_by_role('button', name='重新加载图片')).to_have_count(0)
            assert requests[image_id] == ['optimized'], requests
        print(f'PASS: 404, 503, manual retry and reconnect (HTTP status exposed: {status})')
    finally:
        context.unroute_all(behavior='wait')
        context.close()

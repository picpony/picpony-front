"""A cold home page turn can recover even when only the browser gallery line is down."""
from urllib.parse import parse_qs

from playwright.sync_api import expect, sync_playwright

from fixtures import GalleryFixtures, create_context, unwrap
from runtime import launch_browser, parse_runner_args


base, fixtures, _ = parse_runner_args()
gallery = GalleryFixtures(base, fixtures)
reads = []
refreshes = []
documents = []
failed_pages = {2, 4}


def respond(route):
    request = route.request
    target = unwrap(request.url, base)
    params = parse_qs(target.query)
    if request.resource_type == 'document':
        documents.append(request.url)
    if target.path == '/' and request.headers.get('rsc') == '1' and 'page' in params:
        refreshes.append(int(params['page'][0]))
    if target.path.endswith('/search/images'):
        number = int(params['page'][0])
        reads.append(number)
        if number in failed_pages:
            return route.abort('connectionfailed')
        if number in (5, 21):
            return gallery.json(route, {}, status=403 if number == 5 else 408)
    gallery(route)


with sync_playwright() as pw, launch_browser(pw) as browser:
    context = create_context(browser, base, route_handler=respond)
    page = context.new_page()
    try:
        page.goto(base + '/', wait_until='networkidle')
        grid = page.locator('[data-pagination-anchor]').filter(has=page.locator('.image-card')).first
        next_page = grid.get_by_role('button', name='下一页', exact=True)
        first = grid.locator('.image-card [data-image-hero-id]').first
        expect(first).to_have_attribute('data-image-hero-id', '2000')
        history = page.evaluate('window.history.length')
        next_page.click()
        failure = grid.get_by_text('第 2 页加载失败', exact=True)
        expect(first).to_have_attribute('data-image-hero-id', '3000', timeout=8000)
        expect(failure).to_have_count(0)
        expect(page).to_have_url(base + '/?page=2')
        assert page.evaluate('window.history.length') == history + 1
        assert documents == [base + '/'], documents
        assert refreshes == [2], refreshes
        assert reads and set(reads) == {2}, reads
        before = list(reads)

        next_page.click()
        expect(first).to_have_attribute('data-image-hero-id', '4000')
        page.go_back()
        expect(first).to_have_attribute('data-image-hero-id', '3000')
        assert reads == before + [3], reads
        assert refreshes == [2], refreshes
        print('PASS: auto-retry recovered page 2 without a reload; normal turn and Back reused the right pages')

        # A seed for another sort must not replace the retained rows or strand the retry.
        context.add_cookies([{'name': 'homeSort', 'value': 'score', 'url': base + '/'}])
        grid.get_by_role('button', name='第 4 页', exact=True).click()
        expect(grid.get_by_text('第 4 页加载失败', exact=True)).to_be_visible()
        expect(first).to_have_attribute('data-image-hero-id', '3000')
        assert refreshes == [2, 4], refreshes
        failed_pages.remove(4)
        before = list(reads)
        grid.get_by_role('button', name='重试', exact=True).click()
        expect(first).to_have_attribute('data-image-hero-id', '5000')
        assert reads == before + [4], reads
        assert documents == [base + '/'], documents
        print('PASS: ignored a different sort and recovered from the browser line')

        # A denial must not be retried on either connection.
        before = list(refreshes)
        next_page.click()
        expect(grid.get_by_text('第 5 页加载失败', exact=True)).to_be_visible()
        expect(grid.get_by_role('button', name='重试', exact=True)).to_have_count(0)
        assert refreshes == before, refreshes

        # Beyond the seed limit each 408 ends one read. A fresh failure must not rearm the turn.
        grid.get_by_role('button', name='第 5 页', exact=True).click()
        field = grid.get_by_role('textbox')
        field.fill('21')
        field.press('Enter')
        expect(grid.get_by_text('第 21 页加载失败', exact=True)).to_be_visible()
        expect(grid.get_by_role('button', name='重试', exact=True)).to_be_visible()
        expect(first).to_have_attribute('data-image-hero-id', '5000')
        assert reads.count(21) == 2 and refreshes == before, (reads, refreshes)
        print('PASS: 403 stopped immediately; a browser-only turn stopped after one automatic retry')
    finally:
        context.unroute_all(behavior='wait')
        context.close()

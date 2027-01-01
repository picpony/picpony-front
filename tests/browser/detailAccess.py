"""Production detail access regression: node tests/browser/run.mjs --detail-access."""
import urllib.parse
from datetime import datetime, timedelta, timezone

from playwright.sync_api import expect, sync_playwright

from fixtures import USER, GalleryFixtures, create_context, image_record, unwrap
from runtime import launch_browser, parse_runner_args


def verify(browser, base, fixtures, image_id, rating, level, allowed, expires=False, **account):
    gallery = GalleryFixtures(base, fixtures)
    pending = []
    media = []
    details = []
    user = None if level is None else {
        **USER, 'birthday': '1990-01-01', 'settings': {'contentFilter': level},
        'settings_revision': 1, 'profile_revision': 1, **account,
    }

    def intercept(route):
        request = route.request
        target = unwrap(request.url, base)
        if target.path == '/api/v1/me' and user:
            pending.append(route)
        elif target.path.endswith(f'/images/{image_id}'):
            details.append(target.path)
            gallery.json(route, {'image': {**image_record(image_id), 'tags': ['pony', rating]}})
        elif f'/{image_id}/' in urllib.parse.unquote(request.url) and request.resource_type in ('image', 'media'):
            media.append(request.url)
            route.fulfill(content_type='image/png', body=gallery.png(image_id))
        else:
            gallery(route)

    context = create_context(
        browser, base, route_handler=intercept, user=user,
        storage={'trixie_content_filter': level or 'developer', 'picpony_developer': 'true'},
        cookies={'browsing': 'developer|-|d|-|'}, preserve_existing_storage=True,
    )
    try:
        page = context.new_page()
        response = page.goto(f'{base}/pic/{image_id}', wait_until='domcontentloaded')
        assert f'/{image_id}/' not in response.text(), 'media URL in HTML or RSC'
        if user:
            expect(page.get_by_text('正在确认查看权限…', exact=True)).to_be_visible()
            assert not media and not details and not gallery.history, 'cached login cannot authorize an open'
            assert len(pending) == 1
            if expires:
                user['developer_access']['maintenance_expires_at'] = (datetime.now(timezone.utc) + timedelta(seconds=3)).isoformat()
            gallery.json(pending.pop(), {'user': user})
        page.wait_for_load_state('networkidle')
        final = page.locator('img[data-image-detail-layer=final]')
        if not allowed:
            expect(page.get_by_text('图片受限' if user else '需要登录', exact=True)).to_be_visible()
            expect(final).to_have_count(0)
            assert not media and not details and not gallery.history
            return
        expect(final).to_be_visible()
        assert media and len(details) == 1
        assert not any(visit.get('preview_url') for visit in gallery.history)
        if expires:
            expect(page.get_by_text('图片受限', exact=True)).to_be_visible(timeout=8000)
            expect(final).to_have_count(0)
            assert len(pending) == 1, 'expiry must recheck the current account'
            gallery.json(pending.pop(), {'user': {**user, 'developer_access': {'active': False}}})
            return
        page.evaluate('''() => {
          localStorage.setItem('trixie_content_filter', 'safe');
          window.dispatchEvent(new Event('settings_updated'));
        }''')
        expect(page.get_by_text('图片受限', exact=True)).to_be_visible()
        expect(final).to_have_count(0)
        page.evaluate('''level => {
          localStorage.setItem('trixie_content_filter', level);
          window.dispatchEvent(new Event('settings_updated'));
        }''', level)
        expect(final).to_be_visible()
        page.evaluate('''() => {
          localStorage.removeItem('user_info');
          window.dispatchEvent(new Event('user_info_updated'));
        }''')
        expect(page.get_by_text('需要登录', exact=True)).to_be_visible()
        expect(final).to_have_count(0)
    finally:
        context.close()


def verify_legacy_previews(browser, base, fixtures):
    gallery = GalleryFixtures(base, fixtures)
    restricted, public, unrelated = 2000000001, 2000000003, 2000000004
    stored = image_record(unrelated)['representations']['small']
    stamp = '2024-01-01T00:00:00Z'
    loaded = []
    batches = []

    def intercept(route):
        request = route.request
        target = unwrap(request.url, base)
        if target.path == '/api/v1/me/browsing-history':
            entries = [{'image_id': i, 'preview_url': stored, 'uploader': 'fixture', 'viewed_at': stamp}
                       for i in (restricted, public)]
            gallery.json(route, {'entries': entries, 'total_pages': 1, 'revision': 1})
        elif target.path == '/api/v1/me/conversations/2/messages':
            messages = [{
                'id': n, 'sender_id': 2, 'receiver_id': 1, 'read_at': stamp, 'created_at': stamp,
                'sender': {'id': 2, 'username': 'fixture', 'avatar': None},
                'content': f'[image_share:{i}:{urllib.parse.quote(stored)}]',
            } for n, i in enumerate((restricted, public), 1)]
            gallery.json(route, {'messages': messages, 'next_cursor': None})
        elif target.path.endswith('/search/images'):
            batches.append(urllib.parse.parse_qs(target.query)['q'][0])
            # Even if the upstream returns an excluded row, the client must still withhold it.
            gallery.json(route, {'images': [dict(image_record(restricted), tags=['explicit']), image_record(public)], 'total': 2})
        elif target.path.endswith(f'/images/{restricted}'):
            gallery.json(route, {'image': dict(image_record(restricted), tags=['explicit'])})
        else:
            if request.resource_type in ('image', 'media'):
                loaded.append(urllib.parse.unquote(request.url))
            gallery(route)

    for path in ('/history', '/messages?tab=chat&to=2'):
        loaded.clear()
        batches.clear()
        context = create_context(browser, base, user=USER, route_handler=intercept)
        try:
            page = context.new_page()
            page.goto(base + path, wait_until='networkidle')
            hidden = page.locator(f'a[href="/pic/{restricted}"]')
            expect(hidden).to_be_visible()
            expect(hidden.locator('img')).to_have_count(0)
            expect(page.locator(f'a[href="/pic/{public}"] img')).to_be_visible()
            assert len(batches) == 1 and all(f'id:{i}' in batches[0] for i in (public, restricted)), batches
            assert any(f'/{public}/' in url for url in loaded), loaded
            hidden.click()
            expect(page.get_by_role('heading', name='图片受限', exact=True)).to_be_visible()
            assert not any(f'/{i}/' in url for i in (restricted, unrelated) for url in loaded), loaded
            assert not gallery.history
        finally:
            context.close()


def verify_pending_chat_share(browser, base, fixtures, width):
    gallery = GalleryFixtures(base, fixtures)
    stamp = '2024-01-01T00:00:00Z'
    sender = {'id': 2, 'username': 'Sender', 'avatar': None}
    thumb = image_record(3002)['representations']['small']
    share = f'[image_share:3002:{urllib.parse.quote(thumb)}]'
    pending = []

    def intercept(route):
        target = unwrap(route.request.url, base)
        if target.path == '/api/v1/me/contacts':
            last = {'id': 1, 'sender_id': 2, 'preview': share, 'truncated': False, 'created_at': stamp}
            contact = {**sender, 'id': 1, 'user_id': 2, 'last_message_at': stamp, 'unread_count': 0, 'last_message': last}
            gallery.json(route, {'contacts': [contact], 'next_cursor': None})
        elif target.path == '/api/v1/me/conversations/2/messages':
            message = {'id': 1, 'sender': sender, 'sender_id': 2, 'receiver_id': 1, 'content': share,
                       'read_at': stamp, 'created_at': stamp}
            gallery.json(route, {'messages': [message], 'next_cursor': None})
        elif target.geturl() == thumb and not pending:
            pending.append(route)
        else:
            gallery(route)

    context = create_context(browser, base, width=width, user=USER, route_handler=intercept)
    try:
        page = context.new_page()
        inbox = base + '/messages?tab=chat'
        page.goto(inbox, wait_until='networkidle')
        contact = page.locator('[data-contact-id="2"]')
        card = page.locator('a[href="/pic/3002"]')
        detail = page.get_by_role('dialog', name='图片详情')

        def activate(locator):
            if width < 500:
                locator.tap()
            else:
                locator.click()

        with page.expect_request(lambda request: unwrap(request.url, base).geturl() == thumb):
            activate(contact)
        assert not card.locator('img').evaluate('img => img.complete')
        activate(card)
        expect(page).to_have_url(base + '/pic/3002')
        expect(detail).to_be_visible()
        gallery(pending[0])
        expect(detail.locator('img[data-image-detail-layer=final]')).to_be_visible()

        page.go_back()
        expect(page).to_have_url(inbox)
        expect(detail).to_have_count(0)
        expect(card).to_be_visible()
        if width < 500:
            page.go_back()
        else:
            page.keyboard.press('Escape')
        expect(card).to_have_count(0)
        activate(contact)
        card.locator('img').evaluate('img => img.decode()')
        activate(card)
        expect(detail).to_be_visible()
    finally:
        context.close()


if __name__ == '__main__':
    base, fixtures, _ = parse_runner_args()
    with sync_playwright() as pw, launch_browser(pw) as browser:
        for width in (390, 1440):
            verify_pending_chat_share(browser, base, fixtures, width)
        verify_legacy_previews(browser, base, fixtures)
        verify(browser, base, fixtures, 2000000001, 'explicit', None, False)
        verify(browser, base, fixtures, 2000000001, 'explicit', 'spoilers', False)
        verify(browser, base, fixtures, 2000000001, 'explicit', 'developer', False, developer_access={'active': False})
        verify(browser, base, fixtures, 2000000001, 'explicit', 'developer', True, developer_access={'active': True})
        verify(browser, base, fixtures, 2000000001, 'explicit', 'developer', True, expires=True, developer_access={'active': True})
        verify(browser, base, fixtures, 2000000002, 'suggestive', 'safe', False)
        verify(browser, base, fixtures, 2000000002, 'suggestive', 'spoilers', False, birthday='2016-01-01')
        verify(browser, base, fixtures, 2000000002, 'suggestive', 'spoilers', True)
    print('PASS: pending chat shares, restricted detail SSR, account verification, media requests, filter changes and logout')

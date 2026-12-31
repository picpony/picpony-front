"""Hold the real production form chunk across dismissals; no live business requests."""
import json
import sys
import time
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import expect, sync_playwright

from fixtures import GalleryFixtures, create_context
from runtime import REPO_ROOT, launch_browser, parse_runner_args


def auth_chunk_paths():
    chunks = REPO_ROOT / '.next' / 'static' / 'chunks'
    paths = {
        '/_next/static/chunks/' + file.relative_to(chunks).as_posix()
        for file in chunks.rglob('*.js')
        if 'picpony_pending_reset' in file.read_text(encoding='utf-8')
    }
    assert paths, 'The production build must contain the authentication forms'
    return paths


def check(browser, base, auth_paths, scenario, touch=False):
    context = browser.new_context(
        viewport={'width': 390 if touch else 1440, 'height': 900},
        is_mobile=touch,
        has_touch=touch,
        service_workers='block',
    )
    pending, errors, loaded = [], [], []
    challenges = []
    released = False

    def route_request(route):
        url = route.request.url
        if not url.startswith(base + '/'):
            route.fulfill(status=204, body='')
        elif urlparse(url).path == '/api/v1/auth/challenges':
            challenges.append(url)
            route.fulfill(status=429, json={'error': {'code': 'RATE_LIMITED', 'message': '请求过于频繁'}})
        elif urlparse(url).path == '/api/v1/announcements/latest':
            route.fulfill(
                status=200,
                content_type='application/json',
                body=json.dumps({'announcement': None}),
            )
        elif urlparse(url).path in auth_paths:
            loaded.append(url)
            if released:
                route.continue_()
            else:
                pending.append(route)
        else:
            route.continue_()

    context.route('**/*', route_request)
    try:
        page = context.new_page()
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto(base + '/history', wait_until='networkidle')
        trigger = page.get_by_role('main').get_by_role('button', name='登录', exact=True)
        expect(trigger).to_be_visible()
        assert not loaded, 'Providing openAuth must not load the forms on a signed-out page'
        trigger.click()
        dialog = page.get_by_role('dialog', name='登录', exact=True)
        expect(dialog.get_by_role('progressbar', name='加载中', exact=True)).to_be_visible()
        deadline = time.monotonic() + 10
        while not pending and time.monotonic() < deadline:
            page.wait_for_timeout(20)
        assert pending, 'Opening the dialog must request its form code'

        if scenario != 'arrive':
            if scenario == 'escape':
                page.keyboard.press('Escape')
            elif scenario == 'back':
                page.evaluate('history.back()')
            else:
                dialog.get_by_role('button', name='关闭', exact=True).click()
            expect(dialog).not_to_be_visible()
            if scenario == 'replace':
                trigger.click()
                expect(dialog.get_by_role('progressbar')).to_be_visible()

        released = True
        for request in pending:
            request.continue_()
        pending.clear()
        page.wait_for_load_state('networkidle')

        if scenario in ('escape', 'back'):
            expect(dialog).not_to_be_visible()
            expect(trigger).to_be_focused()
            assert urlparse(page.url).path == '/history', 'Back closes the layer, not its page'
            trigger.click()

        username = dialog.get_by_label('用户名或邮箱', exact=True)
        expect(username).to_be_visible()
        expect(dialog.get_by_role('progressbar')).to_have_count(0)
        if touch:
            expect(dialog.get_by_role('heading', name='登录', exact=True)).to_be_focused()
            expect(username).not_to_be_focused()
        else:
            expect(username).to_be_focused()
        username.fill('A fresh flow')
        expect(username).to_have_value('A fresh flow')
        if scenario == 'arrive':
            dialog.locator('input[name=password]').fill('local-fixture-only')
            dialog.get_by_role('button', name='登录', exact=True).click()
            guard = page.get_by_role('dialog', name='安全验证', exact=True)
            expect(guard.get_by_text('暂时无法验证', exact=True)).to_be_visible()
            art = guard.locator('img[src*="/img/caicai/guard/cooldown.webp"]')
            expect(art).to_be_visible()
            art.evaluate('img => img.decode()')
            box = art.bounding_box()
            assert box and box['width'] >= 240 and abs(box['width'] - 2 * box['height']) <= 1
            guard.get_by_role('button', name='取消', exact=True).click()
            expect(guard).not_to_be_visible()
            assert len(challenges) == 1
        dialog.get_by_role('button', name='关闭', exact=True).click()
        expect(dialog).not_to_be_visible()
        assert not errors, errors
    finally:
        context.close()


def check_derpi_account(browser, base, upstream):
    """An already bound account needs no secret in storage, even on a fresh browser."""
    gallery = GalleryFixtures(base, upstream)
    owner = json.loads(gallery.proxy.lookup(base + '/api/v1/me')['body'])['user']
    identity = {'id': 42, 'name': 'Cloud Pony'}
    owner.update(upstream_identity=identity, upstream_credential_status='verified',
                 upstream_credential_revision=3, upstream_binding_revision=2)
    credential = dict(revision=3, binding_revision=2, has_key=True, key_available=True,
                      encryption_ready=True, key_hint=None, identity=dict(**identity, status='verified', checked_at=None))
    seen, errors = [], []

    def handle(route):
        req = route.request
        url = urlparse(req.url)
        if '/revelations' in url.path or 'key' in parse_qs(url.query) or 'obsolete-fixture' in req.url:
            errors.append('Unexpected credential transfer')
            return route.abort()
        if url.path == '/api/v1/me':
            return gallery.json(route, {'user': owner})
        if url.path == '/api/v1/me/upstream-credential':
            return gallery.json(route, credential)
        if url.path.startswith('/api/v1/me/derpi/'):
            if req.headers.get('authorization') != 'Bearer fixture-session' or parse_qs(url.query).get('expected_credential_revision') != ['3']:
                errors.append('Missing session or revision')
            seen.append(url.path.rsplit('/', 1)[1])
            return gallery.json(route, {'images': [], 'total': 0, 'filters': [{'id': 7, 'name': 'Fixture filter'}]})
        return gallery(route)

    ctx = create_context(browser, base, route_handler=handle, width=390, motion='off',
                         user={'token': 'fixture-session', 'csrfToken': 'test'}, preserve_existing_storage=True)
    try:
        page = ctx.new_page()
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto(base + '/settings?tab=account', wait_until='networkidle')
        expect(page.get_by_text('Derpibooru 账号：Cloud Pony', exact=True)).to_be_visible()
        page.get_by_role('button', name='更换 API Key', exact=True).click()
        expect(page.locator('input[name="derpibooru-api-key"]')).to_have_value('')
        page.get_by_role('button', name='取消', exact=True).click()
        page.goto(base + '/upload', wait_until='networkidle')
        expect(page.locator('main input[type="file"]')).to_have_count(1)
        page.goto(base + '/favorites?tab=derpibooru', wait_until='networkidle')
        expect(page.get_by_text('暂无收藏', exact=True)).to_be_visible()
        page.goto(base + '/block-groups', wait_until='networkidle')
        page.get_by_role('button', name='从 Derpibooru 导入', exact=True).click()
        expect(page.get_by_text('Fixture filter', exact=True)).to_be_visible()
        assert seen == ['favorites', 'filters'], seen
        # An old tab can still have both legacy values. Neither may survive a reload.
        page.evaluate("""() => {
          localStorage.setItem('derpi_api_key', 'obsolete-fixture');
          const session = JSON.parse(localStorage.getItem('user_info'));
          localStorage.setItem('user_info', JSON.stringify({...session, derpiApiKey: 'obsolete-fixture'}));
        }""")
        page.reload(wait_until='networkidle')
        page.wait_for_function("""() => !localStorage.getItem('derpi_api_key') &&
            !('derpiApiKey' in JSON.parse(localStorage.getItem('user_info'))) &&
            JSON.parse(localStorage.getItem('user_info')).token === 'fixture-session'""")

        # Unbinding on a second device changes only /me; the open page must retire the old rows.
        page.clock.install()
        page.goto(base + '/favorites?tab=derpibooru', wait_until='networkidle')
        expect(page.get_by_text('暂无收藏', exact=True)).to_be_visible()
        owner.update(upstream_identity=None, upstream_credential_status='unbound',
                     upstream_credential_revision=4, upstream_binding_revision=4)
        with page.expect_response(lambda res: urlparse(res.url).path == '/api/v1/me'):
            page.clock.fast_forward(70_000)
        expect(page.get_by_text('需要绑定 API Key', exact=True)).to_be_visible()
        expect(page.get_by_text('暂无收藏', exact=True)).not_to_be_visible()
        assert not errors, errors
    finally:
        ctx.close()


def main():
    base, upstream, _ = parse_runner_args()
    auth_paths = auth_chunk_paths()
    with sync_playwright() as playwright:
        with launch_browser(playwright) as browser:
            for scenario in ('escape', 'back', 'replace'):
                check(browser, base, auth_paths, scenario)
            check(browser, base, auth_paths, 'arrive', touch=True)
            check_derpi_account(browser, base, upstream)
    print(
        json.dumps({
            'ok': True,
            'checks': [
                'deferred-auth-chunk', 'loading-escape', 'loading-back',
                'loading-replacement', 'mouse-focus', 'touch-focus', 'captcha-cooldown-layout',
                'bound-account-without-device-key',
            ],
        })
    )
    return 0


if __name__ == '__main__':
    sys.exit(main())

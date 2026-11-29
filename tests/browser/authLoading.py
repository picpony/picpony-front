"""Hold the real production form chunk across dismissals; no live business requests."""
import json
import sys
import time
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright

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
    released = False

    def route_request(route):
        url = route.request.url
        if not url.startswith(base + '/'):
            route.fulfill(status=204, body='')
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
        dialog.get_by_role('button', name='关闭', exact=True).click()
        expect(dialog).not_to_be_visible()
        assert not errors, errors
    finally:
        context.close()


def main():
    base, _, _ = parse_runner_args()
    auth_paths = auth_chunk_paths()
    with sync_playwright() as playwright:
        with launch_browser(playwright) as browser:
            for scenario in ('escape', 'back', 'replace'):
                check(browser, base, auth_paths, scenario)
            check(browser, base, auth_paths, 'arrive', touch=True)
    print(
        json.dumps({
            'ok': True,
            'checks': [
                'deferred-auth-chunk', 'loading-escape', 'loading-back',
                'loading-replacement', 'mouse-focus', 'touch-focus',
            ],
        })
    )
    return 0


if __name__ == '__main__':
    sys.exit(main())

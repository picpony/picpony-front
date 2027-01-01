"""Black-box route coverage against the production build and local API fixtures."""
import json
import re
import sys
import time
import urllib.parse

from playwright.sync_api import TimeoutError as PlaywrightTimeout
from playwright.sync_api import expect, sync_playwright

from fixtures import ADMIN_USER, STAMP, FixtureProxy, create_context, run_axe_audit
from runtime import launch_browser, output_dir, parse_runner_args

ROUTES = [
    '/', '/?tab=forum', '/about', '/search?q=pony', '/settings', '/policy',
    '/tasks', '/messages', '/messages?tab=notification', '/messages?tab=interaction', '/messages?tab=chat&to=2',
    '/favorites', '/favorites/folder/1', '/favorites/shared/1/1', '/history', '/block-groups', '/upload',
    '/forum/create', '/shop', '/subscriptions', '/subscriptions/rainbow%20dash', '/tag-groups', '/tasks/coins',
    '/forum/1', '/pic/1000', '/user/1', '/derpi/user/fixture', '/claim-badge',
    '/missing-route',
]
ADMIN = [
    'welcome', 'glossary', 'users', 'notifications', 'messages', 'badges',
    'blocktags', 'developer', 'team', 'shop', 'reports', 'blacklist', 'wealth', 'other',
]


def fulfill_json(route, value):
    route.fulfill(status=200, content_type='application/json', body=json.dumps(value))


def refuse(route, message):
    """The Rust backend's refusal: a non-2xx with `{"error":{"code","message"}}`."""
    route.fulfill(
        status=409,
        content_type='application/json',
        body=json.dumps({'error': {'code': 'FIXTURE_REFUSED', 'message': message}}),
    )


def api_route(path):
    """A `page.route` matcher for one PicPony `/api/v1` path, any query."""
    return lambda url: urllib.parse.urlparse(url).path == '/api/v1' + path


def only(method, handler):
    """Hands `method` requests to `handler`; every other one goes on to the context fixtures."""
    return lambda route: handler(route) if route.request.method == method else route.fallback()


def paging_actions(context, base):
    """One Back per explicit turn, including skipped numbers and same-address screen state."""
    page = context.new_page()
    page.set_default_timeout(10000)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.set_viewport_size({'width': 600, 'height': 900})
    pager = page.locator('main [data-pagination]:not([data-tab-pane]:not([data-tab-pane-active]) *)')
    current = pager.locator('[aria-current=page]')

    def turn(number):
        pager.get_by_role('button', name=f'第 {number} 页', exact=True).click()
        expect(current).to_have_text(str(number))

    try:
        page.goto(base + '/', wait_until='networkidle')
        home = page.locator('[data-tab-pane=home-feed]')
        first = home.locator('a[href="/pic/2000"]')
        expect(first).to_be_visible()
        # Playwright may scroll again to make the button clickable. Compare against the
        # actual offset when the page turn starts, before Pagination moves the scroller.
        pager.evaluate("""nav => nav.addEventListener('click', () => {
            nav.dataset.departure = document.querySelector('main').scrollTop;
        }, {capture: true, once: true})""")
        turn(2)
        start = float(pager.get_attribute('data-departure'))
        assert start > 0
        expect(page).to_have_url(base + '/?page=2')
        expect(home.locator('a[href="/pic/3000"]')).to_be_visible()
        page.go_back()
        expect(page).to_have_url(base + '/')
        expect(current).to_have_text('1')
        expect(first).to_be_visible()
        page.wait_for_function("y => Math.abs(document.querySelector('main').scrollTop - y) < 3", arg=start)
        page.go_forward()
        expect(current).to_have_text('2')

        # The forum's page must not overwrite the gallery's ?page=2 underneath it.
        page.locator('[data-tab=forum]').click()
        expect(page.locator('[data-tab-pane=forum]')).to_have_attribute('data-tab-pane-active', '')
        expect(page).to_have_url(base + '/?page=2&tab=forum')
        forum = page.url
        turn(3)
        turn(2)
        page.go_back()
        expect(current).to_have_text('3')
        expect(page).to_have_url(forum)
        page.go_back()
        expect(current).to_have_text('1')
        page.go_forward()
        expect(current).to_have_text('3')
        page.locator('[data-tab=gallery]').click()
        expect(page).to_have_url(base + '/?page=2')
        expect(current).to_have_text('2')
        page.go_back()
        expect(page).to_have_url(base + '/')
        expect(current).to_have_text('1')

        # The fixture has 5,000 pictures. A jump to its full last page must also end the viewer sequence.
        page.set_viewport_size({'width': 1440, 'height': 900})
        current.click()
        field = pager.get_by_role('textbox')
        field.fill('100')
        field.press('Enter')
        expect(page).to_have_url(base + '/?page=100')
        expect(current).to_have_text('100')
        expect(pager.get_by_role('button', name='下一页')).to_be_disabled()
        home.locator('a[href="/pic/101049"]').click()
        expect(page.get_by_role('button', name='下一张')).to_be_disabled()
        page.keyboard.press('Escape')
        expect(page).to_have_url(base + '/?page=100')
        page.go_back()
        expect(page).to_have_url(base + '/')
        expect(current).to_have_text('1')
        page.set_viewport_size({'width': 600, 'height': 900})

        search = base + '/search?q=pony&sort=score&dir=asc'
        page.goto(search, wait_until='networkidle')
        turn(3)
        expect(page).to_have_url(search + '&page=3')
        expect(page.locator('main a[href="/pic/4000"]')).to_be_visible()
        page.go_back()
        expect(page).to_have_url(search)
        expect(current).to_have_text('1')
        page.go_forward()
        expect(current).to_have_text('3')

        # An auto-selected pane has no ?tab= on its first entry. After a switch in place,
        # Back must restore both that pane and its page, without rewriting the bare address.
        def announcements(route):
            older = 'before' in urllib.parse.parse_qs(urllib.parse.urlparse(route.request.url).query)
            row = {
                'id': 1 if older else 2, 'version': '1.0', 'title': 'Older release' if older else 'Latest release',
                'content': 'Fixture release notes', 'created_at': STAMP,
            }
            fulfill_json(route, {'announcements': [row], 'next_cursor': None if older else 2})

        page.route(api_route('/announcements'), announcements)
        page.goto(base + '/messages', wait_until='networkidle')
        notices = page.get_by_role('tab', name='公告', exact=True)
        system = page.get_by_role('tab', name='系统', exact=True)
        expect(notices).to_have_attribute('aria-selected', 'true')
        turn(2)
        expect(page.get_by_role('heading', name='Older release')).to_be_visible()
        expect(page).to_have_url(base + '/messages')
        system.click()
        expect(page).to_have_url(base + '/messages?tab=notification')
        expect(system).to_have_attribute('aria-selected', 'true')
        page.go_back()
        expect(notices).to_have_attribute('aria-selected', 'true')
        expect(current).to_have_text('1')
        expect(page.get_by_role('heading', name='Latest release')).to_be_visible()
        expect(page).to_have_url(base + '/messages')
        page.go_forward()
        expect(system).to_have_attribute('aria-selected', 'true')
        expect(page).to_have_url(base + '/messages?tab=notification')
        expect(page.get_by_text('Fixture notification body', exact=True)).to_be_visible()
        # Applying the explicit tab on Forward must not overwrite the prior bare entry.
        page.go_back()
        expect(notices).to_have_attribute('aria-selected', 'true')
        expect(current).to_have_text('1')
        expect(page).to_have_url(base + '/messages')

        # A manual turn leaves the targeted reply behind but Back restores the original hash.
        def comments(route):
            n = int(urllib.parse.parse_qs(urllib.parse.urlparse(route.request.url).query)['page'][0])
            row = {
                'id': n, 'post_id': 1, 'user_id': 1, 'content': f'Reply {n}', 'created_at': STAMP,
                'author': {**ADMIN_USER, 'equipped_badges': []},
            }
            fulfill_json(route, {'comments': [row], 'total': 21, 'total_pages': 2})

        page.route(api_route('/forum/posts/1/comments'), comments)
        page.goto(base + '/forum/1#reply-1', wait_until='networkidle')
        turn(2)
        expect(page).to_have_url(base + '/forum/1?page=2')
        page.go_back()
        expect(page).to_have_url(base + '/forum/1#reply-1')
        expect(current).to_have_text('1')
        expect(page.locator('#reply-1')).to_be_visible()
        assert not errors, errors
    finally:
        page.close()


def admin_actions(context, base):
    """Exercise real event handlers with delayed, denied and out-of-order local responses."""

    def wait_requests(page, pending, count):
        deadline = time.monotonic() + 5
        while len(pending) < count and time.monotonic() < deadline:
            page.wait_for_timeout(20)
        assert len(pending) == count, f'Expected {count} requests, got {len(pending)}'

    # Keyboard focus must not load a sub-pane. A narrow section jump keeps the same
    # panel instances, so the user's search survives the round trip.
    page = context.new_page()
    banner_reads = []
    page.on('request', lambda req: banner_reads.append(req.url) if '/admin/banner-announcements' in req.url else None)
    try:
        page.set_viewport_size({'width': 390, 'height': 844})
        page.goto(base + '/admin?tab=users', wait_until='networkidle')
        search = page.get_by_role('tabpanel', name='用户管理').get_by_role('searchbox')
        search.fill('Review')
        page.get_by_role('button', name='全部分区', exact=True).click()
        picker = page.get_by_role('dialog', name='全部分区', exact=True)
        picker.get_by_role('button', name='公告管理', exact=True).click()
        expect(picker).to_be_hidden()
        expect(page).to_have_url(base + '/admin?tab=announcement')
        expect(page.locator('[data-tab-pane=users]')).to_have_attribute('inert', '')
        notice = page.get_by_role('tab', name='公告', exact=True)
        notice.press('ArrowRight')
        banner = page.get_by_role('tab', name='横幅公告', exact=True)
        expect(banner).to_be_focused()
        expect(notice).to_have_attribute('aria-selected', 'true')
        assert not banner_reads, 'Arrowing past a tab must not start a read'
        banner.press('Enter')
        expect(page.get_by_role('heading', name='添加横幅公告')).to_be_visible()
        expect(page.get_by_text('暂无横幅公告', exact=True)).to_be_visible()
        assert len(banner_reads) == 1
        page.set_viewport_size({'width': 1440, 'height': 900})
        rail = page.get_by_role('tablist', name='管理面板分区')
        expect(rail).to_have_attribute('aria-orientation', 'vertical')
        rail.get_by_role('tab', name='用户管理', exact=True).click()
        expect(search).to_have_value('Review')
    finally:
        page.close()

    page = context.new_page()
    audit_reads = []
    page.on(
        'request',
        lambda request: audit_reads.append(request.url) if '/api/v1/admin/messages' in request.url else None,
    )
    try:
        page.goto(base + '/admin?tab=messages', wait_until='networkidle')
        expect(page.get_by_label('审计用户 ID', exact=True)).to_be_visible()
        expect(page.get_by_role('button', name='刷新列表', exact=True)).to_have_count(0)
        assert not audit_reads, 'Opening message audit must not read private messages'
        page.get_by_role('button', name='检索', exact=True).click()
        expect(page.get_by_text('请输入有效的用户 ID', exact=True)).to_be_visible()
        assert not audit_reads, 'An empty audit ID must not become an all-site read'
        page.get_by_role('button', name='查看全站私信', exact=True).click()
        expect(page.get_by_text('Review fixture message', exact=True)).to_be_visible()
        pending = []
        page.route(api_route('/admin/messages'), only('GET', pending.append))
        user_id = page.get_by_label('审计用户 ID', exact=True)
        user_id.fill('1')
        user_id.press('Enter')
        wait_requests(page, pending, 1)
        user_id.fill('2')
        user_id.press('Enter')
        wait_requests(page, pending, 2)
        assert len(pending) == 2, 'Both explicit audit searches must be sent'

        def message(text):
            return {
                'messages': [{
                    'id': 10, 'sender_id': 2, 'sender_name': 'Fixture', 'receiver_id': 1,
                    'receiver_name': 'Review Admin', 'content': text, 'read_at': STAMP, 'created_at': STAMP,
                }],
                'next_cursor': None,
            }

        fulfill_json(pending[1], message('latest audit result'))
        expect(page.get_by_text('latest audit result', exact=True)).to_be_visible()
        fulfill_json(pending[0], message('stale audit result'))
        page.wait_for_timeout(100)
        expect(page.get_by_text('latest audit result', exact=True)).to_be_visible()
        expect(page.get_by_text('stale audit result', exact=True)).to_have_count(0)
        page.get_by_role('button', name='检索', exact=True).click()
        wait_requests(page, pending, 3)
        refuse(pending[-1], 'Fixture denied')
        expect(page.get_by_text('Fixture denied', exact=True)).to_be_visible()
        page.get_by_role('button', name='重试', exact=True).click()
        wait_requests(page, pending, 4)
        assert 'user_id=2' in pending[-1].request.url, 'Retry must preserve the selected user'
        fulfill_json(pending[-1], message('audit recovered'))
        expect(page.get_by_text('audit recovered', exact=True)).to_be_visible()
    finally:
        page.close()

    for tab, path, text in [
        ('users', '/admin/users', 'review@example.test'),
        ('shop', '/shop/items', 'Fixture item'),
        ('reports', '/admin/image-reports', 'Fixture report'),
        ('notifications', '/admin/notifications', 'Fixture notice'),
        ('team', '/team-members', 'FixtureDev'),
        ('blacklist', '/admin/image-blocklist', None),
        ('wealth', '/admin/users', 'Review Admin'),
    ]:
        page = context.new_page()
        deny = {'value': True}

        def respond(route, flag=deny):
            if flag['value']:
                refuse(route, 'Fixture collection denied')
            else:
                route.fallback()

        page.route(api_route(path), only('GET', respond))
        try:
            page.goto(base + '/admin?tab=' + tab, wait_until='networkidle')
            expect(page.get_by_text('Fixture collection denied', exact=True)).to_be_visible()
            deny['value'] = False
            page.get_by_role('button', name='重试', exact=True).click()
            expect(page.get_by_text('Fixture collection denied', exact=True)).to_have_count(0)
            if text:
                expect(page.locator('main').get_by_text(text, exact=True).first).to_be_visible()
        finally:
            page.close()

    page = context.new_page()
    pending = []
    # The second cursor is the last known page immediately, before its rows arrive.
    def sent_notice(number):
        return {'id': number, 'recipient_id': None, 'username': None, 'kind': 'system',
                'title': f'Sent notice {number}', 'content': 'Body', 'important': False, 'created_at': STAMP}

    def notification_history(route):
        if 'before' in urllib.parse.parse_qs(urllib.parse.urlparse(route.request.url).query):
            pending.append(route)
        else:
            fulfill_json(route, {'notifications': [sent_notice(2)], 'next_cursor': 2})

    page.route(api_route('/admin/notifications'), only('GET', notification_history))
    try:
        page.goto(base + '/admin?tab=notifications', wait_until='networkidle')
        pager = page.locator('main [data-pagination]')
        forward = pager.get_by_role('button', name='下一页', exact=True)
        previous = pager.get_by_role('button', name='上一页', exact=True)
        assert previous.evaluate('button => button.disabled')
        forward.press('Enter')
        wait_requests(page, pending, 1)
        expect(pager).to_have_attribute('aria-busy', 'true')
        expect(forward).to_be_focused()
        expect(forward).to_have_attribute('aria-disabled', 'true')
        expect(page.locator('main [inert].paging-dim').get_by_text('Sent notice 2', exact=True)).to_have_count(1)
        page.keyboard.press('Enter')
        previous.press('Enter')
        expect(pager.locator('[aria-current=page]')).to_have_text('2')
        assert len(pending) == 1
        fulfill_json(pending[0], {'notifications': [sent_notice(1)], 'next_cursor': None})
        expect(page.get_by_text('Sent notice 1', exact=True)).to_be_visible()
        expect(previous).to_be_focused()
        assert forward.evaluate('button => button.disabled')
        page.keyboard.press('Enter')
        expect(pager.locator('[aria-current=page]')).to_have_text('1')
        expect(previous).to_be_focused()
    finally:
        page.close()

    page = context.new_page()
    pending = []
    page.route(api_route('/admin/notifications'), only('POST', pending.append))
    try:
        page.goto(base + '/admin?tab=notifications', wait_until='networkidle')
        page.get_by_label('通知标题', exact=True).fill('Fixture title')
        body = page.get_by_label('通知正文', exact=True)
        expect(body).to_have_attribute('contenteditable', 'true')
        body.fill('Fixture body')
        send = page.get_by_role('button', name='发送通知', exact=True)
        expect(page.get_by_role('radio', name='全站广播', exact=True)).not_to_be_checked()
        send.click()
        expect(page.get_by_text('请选择发送对象', exact=True)).to_be_visible()
        assert len(pending) == 0, 'An unchosen audience must never become a global broadcast'
        page.get_by_role('radio', name='单个用户', exact=True).focus()
        page.keyboard.press('Space')
        target = page.get_by_label('接收用户 ID', exact=True)
        send.click()
        expect(target).to_have_attribute('aria-invalid', 'true')
        assert not pending, 'An empty individual recipient must not send'
        target.fill('2')
        send.click()
        dialog = page.get_by_role('alertdialog', name='确认发送通知', exact=True)
        expect(dialog).to_contain_text('2')
        assert not pending, 'The recipient must be confirmed before a notification is sent'
        dialog.get_by_role('button', name='取消', exact=True).click()
        expect(dialog).not_to_be_visible()
        expect(send).to_be_focused()
        assert not pending, 'Cancelling confirmation must not write'
        send.click()
        dialog.get_by_role('button', name='确认', exact=True).evaluate('(button) => {button.click(); button.click()}')
        wait_requests(page, pending, 1)
        send.evaluate('(button) => {button.click(); button.click()}')
        page.wait_for_timeout(100)
        assert len(pending) == 1, 'Only one confirmed notification may be pending'
        assert json.loads(pending[0].request.post_data) == {
            'recipient_id': 2, 'title': 'Fixture title', 'content': 'Fixture body', 'important': False,
        }
        fulfill_json(pending[0], {'id': 2})
        expect(page.get_by_label('通知标题', exact=True)).to_have_value('')
        page.get_by_label('通知标题', exact=True).fill('Fixture broadcast')
        expect(body).to_have_attribute('contenteditable', 'true')
        body.fill('Fixture broadcast body')
        page.get_by_role('radio', name='全站广播', exact=True).focus()
        page.keyboard.press('Space')
        send.click()
        broadcast = page.get_by_role('alertdialog', name='确认全站广播', exact=True)
        expect(broadcast).to_contain_text('全站所有用户')
        assert len(pending) == 1, 'Opening the broadcast confirm cannot send it'
        broadcast.get_by_role('button', name='确认', exact=True).click()
        wait_requests(page, pending, 2)
        assert json.loads(pending[1].request.post_data) == {
            'recipient_id': None, 'title': 'Fixture broadcast', 'content': 'Fixture broadcast body', 'important': False,
        }
        refuse(pending[1], '评审通知发送失败')
        expect(page.locator('.z-toast').get_by_text('评审通知发送失败', exact=True)).to_be_visible()
        expect(page.get_by_label('通知标题', exact=True)).to_have_value('Fixture broadcast')
    finally:
        page.close()

    page = context.new_page()
    pending = []
    page.route(api_route('/admin/shop/items'), only('POST', pending.append))
    page.route(api_route('/admin/shop/items/1'), only('PUT', pending.append))
    try:
        page.goto(base + '/admin?tab=shop', wait_until='networkidle')
        add_form = page.get_by_role('form', name='添加商品', exact=True)
        create_item = page.get_by_role('button', name='添加商品', exact=True)
        expect(create_item).to_have_attribute('aria-expanded', 'false')
        expect(add_form).to_have_count(0)
        create_item.click()
        field = add_form.get_by_label('商品名称', exact=False)
        field.fill('New fixture item')
        page.get_by_role('button', name='收起表单', exact=True).click()
        expect(add_form).to_have_count(0)
        create_item.click()
        expect(field).to_have_value('New fixture item')
        add = add_form.get_by_role('button', name='添加商品', exact=True)
        add.evaluate('(button) => {button.click(); button.click()}')
        wait_requests(page, pending, 1)
        assert pending[0].request.method == 'POST'
        assert json.loads(pending[0].request.post_data) == {
            'name': 'New fixture item', 'description': '', 'image_url': None,
            'price': 10, 'stock': 100, 'active': True,
        }
        edit = page.get_by_role('button', name='编辑商品 Fixture item', exact=True)
        expect(edit).to_be_enabled()
        edit.click()
        editor = page.get_by_role('region', name='编辑商品 Fixture item', exact=True)
        expect(editor).to_be_visible()
        expect(editor.get_by_label('商品名称', exact=False)).to_have_value('Fixture item')
        expect(field).to_have_value('New fixture item')
        editor.get_by_label('商品名称', exact=False).fill('Edited fixture item')
        save = editor.get_by_role('button', name='保存修改', exact=True)
        save.evaluate('(button) => {button.click(); button.click()}')
        wait_requests(page, pending, 2)
        assert pending[1].request.method == 'PUT'
        assert json.loads(pending[1].request.post_data) == {
            'name': 'Edited fixture item', 'description': 'Fixture description', 'image_url': None,
            'price': 10, 'stock': 3, 'active': True, 'expected_revision': 1,
        }
        add.evaluate('(button) => button.click()')
        save.evaluate('(button) => button.click()')
        page.wait_for_timeout(100)
        assert len(pending) == 2, 'Neither pending mutation may submit twice'
        expect(add).to_have_attribute('aria-busy', 'true')
        expect(save).to_have_attribute('aria-busy', 'true')
        refuse(pending[0], '评审商品添加失败')
        expect(page.locator('.z-toast').get_by_text('评审商品添加失败', exact=True)).to_be_visible()
        expect(page.get_by_role('alert').filter(has_text='评审商品添加失败')).to_have_count(1)
        expect(field).to_have_value('New fixture item')
        expect(add).not_to_have_attribute('aria-busy', 'true')
        expect(save).to_have_attribute('aria-busy', 'true')
        refuse(pending[1], '评审商品修改失败')
        expect(page.locator('.z-toast').get_by_text('评审商品修改失败', exact=True)).to_be_visible()
        expect(editor.get_by_label('商品名称', exact=False)).to_have_value('Edited fixture item')
        expect(save).not_to_have_attribute('aria-busy', 'true')
        editor.get_by_role('button', name='取消', exact=True).click()
        discard = page.get_by_role('alertdialog', name='确认放弃修改', exact=True)
        discard.get_by_role('button', name='取消', exact=True).click()
        expect(editor.get_by_label('商品名称', exact=False)).to_have_value('Edited fixture item')
        edit.click()
        discard.get_by_role('button', name='放弃修改', exact=True).click()
        expect(editor).not_to_be_visible()
        expect(edit).to_be_focused()
        expect(field).to_have_value('New fixture item')
    finally:
        page.close()
    print(
        'PASS admin behavior: parsed API response, stale responses, denied reads/retry, '
        'confirmed audiences, independent mutation locks and preserved drafts',
        flush=True,
    )


def inspect_route(page, base, output, name, route_path, results, failures):
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    warm_banner = route_path == '/' and name == 'desktop-guest'
    if warm_banner:
        # The SSR seed has raw tags even when a returning visitor has a cached translation.
        page.add_init_script("""
            localStorage.setItem('picpony_tag_translations_v2', JSON.stringify({
              stamp: null, entries: {pony: {c: '小马', category: 'species', t: Date.now()}}
            }));
        """)
    subscription_gallery = route_path.startswith('/subscriptions/')
    response = page.goto(base + route_path, wait_until='domcontentloaded' if subscription_gallery else 'networkidle')
    if route_path.startswith('/messages?tab='):
        labels = {'notification': '系统', 'interaction': '互动', 'chat': '私信'}
        query = urllib.parse.parse_qs(urllib.parse.urlparse(route_path).query)
        requested = query['tab'][0]
        if 'guest' in name and requested in ('interaction', 'chat'):
            expect(page.get_by_role('tab', name='系统', exact=True)).to_have_attribute('aria-selected', 'true')
            expect(page.get_by_role('tab', name=labels[requested], exact=True)).to_have_count(0)
            expect(page).to_have_url(re.compile(r'/messages\?tab=notification$'))
        elif 'to' in query and page.viewport_size['width'] < 500:
            chat = page.get_by_role('dialog', name=re.compile(r'^与 .+ 的私信$'))
            expect(chat).to_be_visible()
            assert chat.get_attribute('aria-modal') != 'true'
            assert page.locator('main#app-main').evaluate('el => Boolean(el.closest("[inert]"))')
            menu = page.locator('[data-app-bar] button').first
            menu.focus()
            expect(menu).to_be_focused()
            page.get_by_role('link', name='跳到主要内容').press('Enter')
            expect(chat).to_be_focused()
        else:
            page.get_by_role('tab', name=labels[requested], exact=True).click()
            expect(page.get_by_role('tab', name=labels[requested], exact=True)).to_have_attribute(
                'aria-selected', 'true'
            )
        page.wait_for_load_state('networkidle')
    page.wait_for_timeout(250)

    if route_path in ['/', '/search?q=pony'] or subscription_gallery:
        page.locator('main a[href^="/pic/"]').first.wait_for(state='visible')
        if warm_banner:
            # No English label should paint before React takes over.
            initial = page.evaluate("""html => new DOMParser().parseFromString(html, 'text/html')
                .querySelector('[data-sidebar-banner-content]')?.textContent""", response.text())
            assert initial is not None and 'pony' not in initial, initial
            expect(page.locator('[data-sidebar-banner-content]')).to_contain_text('小马')
    elif route_path == '/?tab=forum':
        page.locator('main a[href^="/forum/"]').first.wait_for(state='visible')
    elif route_path == '/forum/1':
        page.get_by_text('Review fixture thread', exact=True).first.wait_for(state='visible')
    elif route_path == '/about':
        page.get_by_text('FixtureDev', exact=True).first.wait_for(state='visible')
    elif route_path == '/user/1':
        page.get_by_role('heading', name='fixture', exact=True).wait_for(state='visible')
    elif route_path == '/forum/create':
        if 'guest' in name:
            page.get_by_role('heading', name='需要登录', exact=True).wait_for(state='visible')
        else:
            page.get_by_role('button', name='发布帖子', exact=True).wait_for(state='visible')
    elif route_path == '/shop':
        page.get_by_text('Fixture item', exact=True).first.wait_for(state='visible')
    elif route_path == '/favorites/shared/1/1':
        page.locator('main a[href^="/pic/"]').first.wait_for(state='visible')
    elif route_path == '/missing-route':
        page.get_by_role('heading', name='这里什么都没有', exact=True).wait_for(state='visible')
        expect(page.locator('meta[name="robots"]').first).to_have_attribute('content', 'noindex')
    if 'admin' in name:
        checks = {
            '/admin?tab=users': 'review@example.test',
            '/admin?tab=shop': 'Fixture item',
            '/admin?tab=reports': 'Fixture report',
            '/admin?tab=notifications': 'Fixture notice',
            '/admin?tab=team': 'FixtureDev',
            '/messages?tab=notification': 'Fixture notification body',
        }
        if route_path in checks:
            page.get_by_text(checks[route_path], exact=True).first.wait_for(state='visible')
        if route_path in ['/history', '/favorites/folder/1']:
            page.locator('main a[href^="/pic/"]').first.wait_for(state='visible')
        elif route_path == '/favorites':
            page.locator('main a[href^="/favorites/folder/"]').first.wait_for(state='visible')
        elif route_path == '/tasks/coins':
            page.get_by_text('每日登录', exact=True).first.wait_for(state='visible')
        elif route_path == '/subscriptions':
            page.get_by_text('暂无订阅标签', exact=True).first.wait_for(state='visible')

    try:
        page.wait_for_function(
            "() => !document.querySelector('[data-page-content] "
            "[data-page-loading]:not([data-tab-pane]:not([data-tab-pane-active]) [data-page-loading])')",
            timeout=3000,
        )
    except PlaywrightTimeout:
        pass

    report = run_axe_audit(page)
    if route_path.startswith('/messages?tab=chat&to=') and name == 'mobile-admin':
        page.keyboard.press('Escape')
        expect(page.locator('[data-conversation-screen]')).to_have_count(0)
        assert page.locator('main#app-main').evaluate('el => !el.closest("[inert]")')
    report.update({'profile': name, 'route': route_path, 'status': response.status, 'pageErrors': errors})
    results.append(report)
    bad = report['violations'] or errors or report['invalidNestedControls'] or report['textLength'] == 0
    bad = bad or report['overflow']['document'] > 1 or report['overflow']['main'] > 1
    bad = bad or response.status not in ([200, 404] if route_path == '/missing-route' else [200])
    if bad:
        failures.append(report)
        print(
            f"FAIL {name} {route_path}: axe={[v['id'] for v in report['violations']]} "
            f"errors={errors} overflow={report['overflow']}",
            flush=True,
        )
    else:
        print(f'PASS {name} {route_path}', flush=True)
    if route_path in ['/', '/about', '/settings', '/admin?tab=users'] or bad:
        slug = urllib.parse.quote(route_path, safe='').replace('%', '_')
        page.screenshot(path=str(output / f'{name}-{slug}.png'))


def main():
    base, fixtures_url, rest = parse_runner_args()
    output = output_dir('route-review')
    proxy = FixtureProxy(base, fixtures_url)
    results = []
    failures = []

    profiles = [
        ('desktop-guest', 1440, False, 'light'),
        ('desktop-admin', 1440, True, 'dark'),
        ('mobile-admin', 390, True, 'light'),
    ]
    if '--quick' in rest:
        profiles = profiles[:2]
    if '--actions-only' in rest:
        profiles = profiles[1:2]
    if '--mobile-only' in rest:
        profiles = profiles[-1:]

    with sync_playwright() as playwright:
        with launch_browser(playwright) as browser:
            for name, width, logged_in, scheme in profiles:
                context = create_context(
                    browser,
                    base,
                    route_handler=proxy,
                    width=width,
                    height=900,
                    scheme=scheme,
                    motion='off',
                    motion_speed=None,
                    reduced_motion='reduce',
                    user=ADMIN_USER if logged_in else None,
                )
                try:
                    paths = ROUTES + ([f'/admin?tab={tab}' for tab in ADMIN] if logged_in else ['/admin'])
                    if '--actions-only' in rest:
                        paths = []
                    for route_path in paths:
                        page = context.new_page()
                        try:
                            inspect_route(page, base, output, name, route_path, results, failures)
                        except Exception as error:
                            entry = {
                                'profile': name,
                                'route': route_path,
                                'error': str(error),
                                'text': page.locator('main').inner_text()[:2500],
                            }
                            slug = urllib.parse.quote(route_path, safe='').replace('%', '_')
                            page.screenshot(path=str(output / f'{name}-{slug}-error.png'))
                            failures.append(entry)
                            results.append(entry)
                            print(f'FAIL {name} {route_path}: {error}', flush=True)
                        finally:
                            page.close()
                    if name == 'desktop-admin':
                        try:
                            paging_actions(context, base)
                            results.append({'profile': name, 'route': 'paging history', 'passed': True})
                        except Exception as error:
                            entry = {'profile': name, 'route': 'paging history', 'error': str(error)}
                            failures.append(entry)
                            results.append(entry)
                            print(f'FAIL paging history: {error}', flush=True)
                        try:
                            admin_actions(context, base)
                            results.append({'profile': name, 'route': 'admin behaviors', 'passed': True})
                        except Exception as error:
                            entry = {'profile': name, 'route': 'admin behaviors', 'error': str(error)}
                            failures.append(entry)
                            results.append(entry)
                            print(f'FAIL admin behaviors: {error}', flush=True)
                finally:
                    context.close()

    report_path = output / 'browser-results.json'
    report_path.write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding='utf-8')
    print(f'{len(results)} route/profile checks, {len(failures)} failed; report: {report_path}', flush=True)
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())

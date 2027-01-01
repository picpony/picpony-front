"""Desktop sidebar modes, interrupted layout motion and independent phone state.
Run against a production build with `bun run test:sidebar`. All API/media use fixtures.
"""
import json
import statistics
import sys
import urllib.parse

from playwright.sync_api import expect, sync_playwright

from fixtures import ADMIN_USER, FixtureProxy, create_context
from runtime import launch_browser, output_dir, parse_runner_args

CONTROL = 'button[aria-controls="app-sidebar"]'
EXPANDED_ACCENTS = [True] * 5  # Two divider seals with their cutouts, plus the current row's pin.
POSE = """() => {
  const side = document.querySelector('#app-sidebar'), box = side.getBoundingClientRect();
  const host = document.querySelector('[data-image-detail-host]').getBoundingClientRect();
  const page = document.querySelector('.app-scroller');
  const visual = page.querySelector('[data-image-detail-background-visual]');
  const mascot = page.querySelector('[data-mascot] [aria-label="展开吉祥物"] img');
  const cardEl = page.querySelector('[data-masonry-id]');
  const card = cardEl?.getBoundingClientRect();
  const scoreEl = cardEl?.querySelector('[data-card-badge="bottom-left"]');
  const score = scoreEl?.getBoundingClientRect();
  const bannerEl = page.querySelector('[data-sidebar-banner]');
  const bannerRect = bannerEl?.getBoundingClientRect();
  const bannerEdge = bannerRect && document.elementFromPoint(
    Math.min(host.right, bannerRect.right) - 8, bannerRect.top + bannerRect.height / 2);
  const bannerBadge = bannerEl?.querySelector('[data-featured-badge]')?.getBoundingClientRect();
  const tabBtn = page.querySelector('[data-sidebar-clip] [role="tab"]')?.getBoundingClientRect();
  const label = side.querySelector('.sidebar-row .sidebar-label');
  const search = side.querySelector('.sidebar-row[href="/search"]');
  const upload = side.querySelector('.sidebar-row[href="/upload"]');
  const festiveAccents = [];
  if (['christmas', 'newyear'].includes(document.documentElement.dataset.palette)) {
    const showsPseudo = (el, pseudo) => {
      const style = getComputedStyle(el, pseudo);
      return style.content !== 'none' && style.display !== 'none';
    };
    for (const divider of side.querySelectorAll('.sidebar-divider')) {
      festiveAccents.push(showsPseudo(divider, '::before'), showsPseudo(divider, '::after'));
    }
    const current = side.querySelector('.sidebar-row[aria-current]');
    if (current) festiveAccents.push(showsPseudo(current, '::after'));
  }
  return {width: box.width, right: box.right, page: host.left,
    mascotTop: mascot?.getBoundingClientRect().top ?? null,
    contentWidth: page.getBoundingClientRect().width, heldWidth: page.style.minWidth,
    layoutWidth: visual.getBoundingClientRect().width,
    visualContain: getComputedStyle(visual).contain,
    banner: bannerRect ? {left: bannerRect.left - host.left, width: bannerRect.width} : null,
    bannerEdgeVisible: bannerEl?.contains(bannerEdge),
    bannerBadgeWidth: bannerBadge ? bannerBadge.width : null,
    tabWidth: tabBtn ? tabBtn.width : null,
    card: card ? {left: card.left - host.left, top: card.top, width: card.width, height: card.height} : null,
    cardBadge: card && score ? {
      width: score.width, height: score.height,
      insetLeft: score.left - card.left, insetBottom: card.bottom - score.bottom,
    } : null,
    mode: side.dataset.sidebarMode, inert: side.inert, festiveAccents,
    seamRadii: upload ? [parseFloat(getComputedStyle(search).borderBottomLeftRadius),
                         parseFloat(getComputedStyle(upload).borderTopLeftRadius)] : [],
    label: Number(getComputedStyle(label).opacity)};
}"""
SETTLED = """() => !document.getAnimations().some(a => {
  const el = a.effect?.target;
  return el instanceof Element && el.closest('#app-sidebar') &&
    a instanceof CSSTransition && a.playState === 'running';
}) && !document.querySelector('.app-scroller').hasAttribute('data-sidebar-resizing')"""


def make_interceptor(proxy, *, me_override=None, feed_requests=None):
    # Keep writes for reloads within this context, not for the next user scenario.
    if me_override is not None:
        me_override = me_override.copy()

    def intercepted(route):
        parsed = urllib.parse.urlparse(route.request.url)
        if feed_requests is not None and '/search/images' in route.request.url:
            feed_requests.append(route.request.url)
        if parsed.path == '/api/v1/me/unread-counts':
            route.fulfill(
                content_type='application/json',
                body=json.dumps({'messages': 12, 'notifications': 3, 'interactions': 1, 'forum': 4}),
            )
            return
        if me_override is not None and parsed.path == '/api/v1/me':
            route.fulfill(content_type='application/json', body=json.dumps({'user': me_override}))
            return
        if me_override is not None and parsed.path == '/api/v1/me/preferences' and route.request.method == 'PUT':
            me_override['settings'] = route.request.post_data_json['settings']
            me_override['settings_revision'] += 1
            route.fulfill(json={
                'settings': me_override['settings'],
                'revision': me_override['settings_revision'],
                'adjustments': [],
            })
            return
        proxy(route)

    return intercepted


FILTER_STATE = """() => {
  const collapse = document.querySelector('#app-sidebar .sidebar-filter-collapse');
  const card = collapse?.querySelector('[data-sidebar-filter]');
  const input = card?.querySelector('input[type="range"]');
  const stopEls = Array.from(card?.querySelectorAll('[data-sidebar-filter-stop]') ?? []);
  const activeStop = card?.querySelector('[data-sidebar-filter-stop][data-active="true"]');
  const stops = stopEls.map(el => el.dataset.sidebarFilterStop);
  const stopMeta = stopEls.map(el => ({
    id: el.dataset.sidebarFilterStop,
    tag: el.tagName,
    role: el.getAttribute('role'),
    ariaPressed: el.getAttribute('aria-pressed'),
    tabIndex: el.getAttribute('tabindex'),
    cursor: getComputedStyle(el).cursor,
  }));
  const scroller = document.querySelector('#app-sidebar .popover-scrollbar');
  const home = document.querySelector('#app-sidebar a[href="/"]');
  const forum = document.querySelector('#app-sidebar a[href="/?tab=forum"]');
  const cRect = collapse?.getBoundingClientRect();
  const cardRect = card?.getBoundingClientRect();
  const cardStyle = card ? getComputedStyle(card) : null;
  return {
    mounted: Boolean(collapse),
    open: collapse?.dataset.open ?? null,
    inert: Boolean(collapse?.inert),
    ariaHidden: collapse?.getAttribute('aria-hidden'),
    height: cRect ? Math.round(cRect.height) : 0,
    scrollOverflow: scroller ? scroller.scrollWidth - scroller.clientWidth : -1,
    gapHomeToForum: home && forum ? Math.round(forum.getBoundingClientRect().top - home.getBoundingClientRect().bottom) : -1,
    gapTop: home && cardRect ? Math.round(cardRect.top - home.getBoundingClientRect().bottom) : -1,
    gapBottom: forum && cardRect ? Math.round(forum.getBoundingClientRect().top - cardRect.bottom) : -1,
    radii: cardStyle
      ? [
          cardStyle.borderTopLeftRadius,
          cardStyle.borderTopRightRadius,
          cardStyle.borderBottomRightRadius,
          cardStyle.borderBottomLeftRadius,
        ]
      : null,
    disabled: Boolean(input?.disabled),
    min: input ? Number(input.min) : null,
    max: input ? Number(input.max) : null,
    value: input ? Number(input.value) : null,
    valueText: input?.getAttribute('aria-valuetext') ?? null,
    activeStop: activeStop?.dataset.sidebarFilterStop ?? null,
    activeStopText: activeStop?.textContent ?? null,
    stops,
    stopMeta,
    stored: localStorage.getItem('trixie_content_filter'),
  };
}"""


def verify_sidebar_content_filter(browser, base, fixtures_url):
    proxy = FixtureProxy(base, fixtures_url)
    adult_user = {
        **ADMIN_USER,
        'csrfToken': 'fixture-csrf',
        'birthday': '1998-05-10',
        'created_at': '2024-01-01T00:00:00Z',
        'profile_revision': 1,
        'settings': {'contentFilter': 'safe'},
        'settings_revision': 1,
        'equipped_badges': [],
    }

    # 1. Signed out, missing birthday and under-16 accounts do not mount the sidebar filter at all.
    for label, user_record in (
        ('signed-out', None),
        ('no-birthday', {**adult_user, 'birthday': None}),
        ('too-young', {**adult_user, 'birthday': '2016-05-10'}),
    ):
        context = create_context(
            browser,
            base,
            route_handler=make_interceptor(proxy, me_override=user_record) if user_record else make_interceptor(proxy),
            width=1440,
            height=900,
            motion='standard',
            motion_speed='default',
            entrance_motion='off',
            reduced_motion='no-preference',
            user=user_record,
            storage={'sidebar_collapsed': 'expanded'},
            preserve_existing_storage=True,
            cookies={'entranceMotion': 'off', 'motion': 'standard', 'motionSpeed': 'default', 'sidebarCollapsed': 'expanded'},
        )
        try:
            page = ready(context, base)
            st = page.evaluate(FILTER_STATE)
            assert st['mounted'] is False and st['height'] == 0, (label, st)
            assert abs(st['gapHomeToForum'] - 2) <= 1, (label, st)
        finally:
            context.close()

    # 2. Eligible adult account: visible on expanded `/`, hidden on forum/routes/icons/hidden,
    #    docks with uniform 4dp corners and 2dp seams, keeps stop labels non-interactive,
    #    switches `safe <-> spoilers` via slider keyboard/track clicks and refreshes the home gallery feed.
    feed_requests = []
    context = create_context(
        browser,
        base,
        route_handler=make_interceptor(proxy, me_override=adult_user, feed_requests=feed_requests),
        width=1440,
        height=900,
        motion='standard',
        motion_speed='default',
        entrance_motion='off',
        reduced_motion='no-preference',
        user=adult_user,
        storage={'sidebar_collapsed': 'expanded'},
        preserve_existing_storage=True,
        cookies={'entranceMotion': 'off', 'motion': 'standard', 'motionSpeed': 'default', 'sidebarCollapsed': 'expanded'},
    )
    try:
        page = ready(context, base)
        st = page.evaluate(FILTER_STATE)
        assert st['open'] == 'true' and not st['inert'] and st['height'] > 60, st
        assert st['scrollOverflow'] <= 1, st
        assert st['radii'] == ['4px', '4px', '4px', '4px'], st
        assert abs(st['gapTop'] - 2) <= 1 and abs(st['gapBottom'] - 2) <= 1, st
        assert st['disabled'] is False and st['min'] == 0 and st['max'] == 1 and st['value'] == 0, st
        assert st['stops'] == ['safe', 'spoilers'] and st['activeStop'] == 'safe' and st['activeStopText'] == '完全安全', st
        assert all(
            m['tag'] != 'BUTTON' and m['role'] is None and m['ariaPressed'] is None and m['tabIndex'] is None
            for m in st['stopMeta']
        ), st['stopMeta']

        # Switch to 论坛: collapses inertly and restores exact 2dp seam between 首页 and 论坛.
        # The tab commits after the first frame; SETTLED alone can pass before the collapse starts.
        forum = page.locator('#app-sidebar a[href="/?tab=forum"]')
        forum.click()
        expect(forum).to_have_attribute('aria-current', 'page')
        page.wait_for_function(SETTLED)
        st_forum = page.evaluate(FILTER_STATE)
        assert st_forum['open'] == 'false' and st_forum['inert'] and st_forum['height'] == 0, st_forum
        assert abs(st_forum['gapHomeToForum'] - 2) <= 1, st_forum

        # Switch back to 首页: re-expands smoothly.
        home = page.locator('#app-sidebar a[href="/"]')
        home.click()
        expect(home).to_have_attribute('aria-current', 'page')
        page.wait_for_function(SETTLED)
        st_back = page.evaluate(FILTER_STATE)
        assert st_back['open'] == 'true' and not st_back['inert'] and st_back['height'] > 60, st_back

        # Desktop icons & hidden modes hide the filter cleanly without horizontal overflow.
        cycle(page, 'icons', True)
        st_icons = page.evaluate(FILTER_STATE)
        assert st_icons['open'] == 'false' and st_icons['inert'] and st_icons['height'] == 0, st_icons
        assert st_icons['scrollOverflow'] <= 1, st_icons
        assert abs(st_icons['gapHomeToForum'] - 2) <= 1, st_icons
        cycle(page, 'hidden', True)
        st_hidden = page.evaluate(FILTER_STATE)
        assert st_hidden['open'] == 'false' and st_hidden['inert'] and st_hidden['height'] == 0, st_hidden
        cycle(page, 'expanded', True)
        st_exp = page.evaluate(FILTER_STATE)
        assert st_exp['open'] == 'true' and not st_exp['inert'] and st_exp['height'] > 60, st_exp

        # Switch to spoilers via keyboard and verify storage, cookie and home gallery refresh.
        before_reads = len(feed_requests)
        slider = page.locator('#app-sidebar [data-sidebar-filter] input[type="range"]')
        slider.focus()
        scroller = page.locator('main.app-scroller')
        assert scroller.evaluate('el => { el.scrollTop = 1500; return el.scrollTop; }') > 900
        slider.press('ArrowRight')
        page.wait_for_function("() => localStorage.getItem('trixie_content_filter') === 'spoilers'")
        assert scroller.evaluate('el => el.scrollTop') == 0, 'a new feed must not leave its loader above the viewport'
        page.wait_for_timeout(150)
        st_spoilers = page.evaluate(FILTER_STATE)
        assert st_spoilers['value'] == 1 and st_spoilers['valueText'] == '中等限制', st_spoilers
        assert st_spoilers['activeStop'] == 'spoilers' and st_spoilers['activeStopText'] == '中等限制', st_spoilers
        assert len(feed_requests) > before_reads, 'switching contentFilter must refresh the home gallery'
        browsing_cookie = next((c['value'] for c in context.cookies() if c['name'] == 'browsing'), '')
        assert 'spoilers' in urllib.parse.unquote(browsing_cookie), browsing_cookie

        # Stop labels are non-interactive text: clicking them must not switch contentFilter.
        page.locator('#app-sidebar [data-sidebar-filter-stop="safe"]').click()
        page.wait_for_timeout(120)
        st_still_spoilers = page.evaluate(FILTER_STATE)
        assert st_still_spoilers['stored'] == 'spoilers' and st_still_spoilers['value'] == 1, st_still_spoilers

        # Clicking the left end of the slider track itself switches back to safe.
        slider_box = slider.bounding_box()
        assert slider_box and slider_box['width'] > 120, slider_box
        page.mouse.click(slider_box['x'] + 18, slider_box['y'] + slider_box['height'] / 2)
        page.wait_for_function("() => localStorage.getItem('trixie_content_filter') === 'safe'")
        st_safe = page.evaluate(FILTER_STATE)
        assert st_safe['value'] == 0 and st_safe['activeStop'] == 'safe', st_safe

        # Navigating to another route hides the filter.
        page.locator('#app-sidebar a[href="/settings"]').click()
        page.wait_for_url(base + '/settings')
        page.wait_for_function(SETTLED)
        st_settings = page.evaluate(FILTER_STATE)
        assert st_settings['open'] == 'false' and st_settings['inert'] and st_settings['height'] == 0, st_settings

        # Hide the shortcut by keyboard. The settings selector still works, including across reloads.
        toggle = page.get_by_role('switch', name='显示侧边栏分级滑块', exact=True)
        expect(toggle).to_be_checked()
        toggle.press('Space')
        expect(toggle).not_to_be_checked()
        expect(slider).to_have_count(0)
        page.get_by_role('combobox', name='内容分级', exact=True).click()
        with page.expect_response(lambda res: res.url.endswith('/me/preferences') and
                                  res.request.post_data_json['settings'].get('contentFilter') == 'spoilers') as saved:
            page.get_by_role('option', name='中等限制（Spoilers）', exact=True).click()
        assert saved.value.request.post_data_json['settings']['showSidebarContentFilter'] is False

        page.goto(base, wait_until='networkidle')
        hidden = page.evaluate(FILTER_STATE)
        assert not hidden['mounted'] and hidden['stored'] == 'spoilers', hidden
        assert abs(hidden['gapHomeToForum'] - 2) <= 1, hidden

        page.locator('#app-sidebar a[href="/settings"]').click()
        expect(toggle).not_to_be_checked()
        page.get_by_text('显示侧边栏分级滑块', exact=True).click()
        expect(toggle).to_be_checked()
        page.locator('#app-sidebar a[href="/"]').click()
        expect(slider).to_be_visible()
        expect(slider).to_have_attribute('aria-valuetext', '中等限制')
    finally:
        context.close()

    # 3. Developer mode enabled on adult account: 3 stops (`safe`, `spoilers`, `developer`).
    dev_user = {**adult_user, 'developer_access': {'active': True}}
    context = create_context(
        browser,
        base,
        route_handler=make_interceptor(proxy, me_override=dev_user),
        width=1440,
        height=900,
        motion='standard',
        motion_speed='default',
        entrance_motion='off',
        reduced_motion='no-preference',
        user=dev_user,
        storage={'sidebar_collapsed': 'expanded', 'picpony_developer': 'true'},
        preserve_existing_storage=True,
        cookies={'entranceMotion': 'off', 'motion': 'standard', 'motionSpeed': 'default', 'sidebarCollapsed': 'expanded'},
    )
    try:
        page = ready(context, base)
        st = page.evaluate(FILTER_STATE)
        assert st['open'] == 'true' and st['disabled'] is False and st['min'] == 0 and st['max'] == 2 and st['value'] == 0, st
        assert st['stops'] == ['safe', 'spoilers', 'developer'], st
        slider = page.locator('#app-sidebar [data-sidebar-filter] input[type="range"]')
        slider.focus()
        slider.press('End')
        page.wait_for_function("() => localStorage.getItem('trixie_content_filter') === 'developer'")
        st_dev = page.evaluate(FILTER_STATE)
        assert st_dev['value'] == 2 and st_dev['valueText'] == '开发者模式' and st_dev['activeStop'] == 'developer', st_dev
    finally:
        context.close()

    # 4. Phone modal drawer on `/`: slider visible and horizontal touch drag must not close the drawer.
    context = create_context(
        browser,
        base,
        route_handler=make_interceptor(proxy, me_override=adult_user),
        width=390,
        height=844,
        motion='standard',
        motion_speed='default',
        entrance_motion='off',
        reduced_motion='no-preference',
        user=adult_user,
        storage={'sidebar_collapsed': 'expanded'},
        preserve_existing_storage=True,
        is_mobile=True,
        has_touch=True,
        cookies={'entranceMotion': 'off', 'motion': 'standard', 'motionSpeed': 'default', 'sidebarCollapsed': 'expanded'},
    )
    try:
        page = ready(context, base)
        page.locator(CONTROL).click()
        expect(page.locator('#app-sidebar')).to_have_attribute('aria-modal', 'true')
        page.wait_for_function(SETTLED)
        page.wait_for_timeout(200)
        st_mobile = page.evaluate(FILTER_STATE)
        assert st_mobile['open'] == 'true' and not st_mobile['inert'] and st_mobile['height'] > 60, st_mobile
        assert st_mobile['scrollOverflow'] <= 1, st_mobile

        # Dispatch a strong leftward touch drag across the slider: drawer must remain open at full width.
        slider_box = page.locator('#app-sidebar [data-sidebar-filter] input[type="range"]').bounding_box()
        assert slider_box and slider_box['width'] > 120, slider_box
        cdp = context.new_cdp_session(page)
        start_x = slider_box['x'] + slider_box['width'] * 0.85
        end_x = slider_box['x'] + slider_box['width'] * 0.15
        mid_y = slider_box['y'] + slider_box['height'] / 2
        cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': start_x, 'y': mid_y, 'id': 1}]})
        for step in range(1, 9):
            x = start_x + (end_x - start_x) * step / 8
            cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': x, 'y': mid_y, 'id': 1}]})
            page.wait_for_timeout(12)
        cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
        page.wait_for_timeout(450)
        expect(page.locator('#app-sidebar')).to_have_attribute('aria-modal', 'true')
        assert page.locator('#app-sidebar').bounding_box()['x'] >= -1
    finally:
        context.close()

    print('PASS: sidebar content filter visibility, modes, eligibility gating, feed refresh and mobile drag', flush=True)


def context_for(browser, base, handler, tier='standard', speed='default', mode='expanded', signed_in=True, width=1440):
    return create_context(
        browser,
        base,
        route_handler=handler,
        width=width,
        height=900,
        motion=tier,
        motion_speed=speed,
        entrance_motion='off',
        reduced_motion='no-preference',
        user=ADMIN_USER if signed_in else None,
        storage={'sidebar_collapsed': mode},
        preserve_existing_storage=True,
        is_mobile=width < 768,
        has_touch=width < 768,
        cookies={'entranceMotion': 'off', 'motion': tier, 'motionSpeed': speed, 'sidebarCollapsed': mode},
    )


def ready(context, base):
    page = context.new_page()
    page.goto(base, wait_until='networkidle')
    expect(page.locator(CONTROL)).to_be_visible()
    page.wait_for_function(SETTLED)
    return page


def assert_mode(page, mode):
    page.wait_for_function(SETTLED)
    pose = page.evaluate(POSE)
    assert pose['mode'] == mode, pose
    assert abs(pose['width'] - (288 if mode == 'expanded' else 80)) < 1, pose
    assert abs(pose['page'] - ({'expanded': 288, 'icons': 80, 'hidden': 0}[mode] + 12)) < 1, pose
    assert pose['inert'] == (mode == 'hidden'), pose
    assert pose['label'] == (1 if mode == 'expanded' else 0), pose
    assert pose['heldWidth'] == '', pose
    return pose


def assert_section_seams(page, *, joined):
    nav = page.locator('#app-sidebar .sidebar-nav')
    for before_href, after_href, is_joined in (
        ('/search', '/upload', joined),
        ('/forum/create', '/favorites', joined),
        ('/tag-groups', '/settings', False),
    ):
        before = nav.locator(f'a[href="{before_href}"]')
        after = nav.locator(f'a[href="{after_href}"]')
        radius = '4px' if is_joined else '16px'
        for side in ('left', 'right'):
            expect(before).to_have_css(f'border-bottom-{side}-radius', radius)
            expect(after).to_have_css(f'border-top-{side}-radius', radius)
        before_box = before.bounding_box()
        gap = after.bounding_box()['y'] - (before_box['y'] + before_box['height'])
        assert (abs(gap - 2) < 0.5 if is_joined else gap > 2), (before_href, after_href, gap)


def cycle(page, target, animated=True):
    page.evaluate(
        """() => {
          window.sidebarFrames = [];
          window.sidebarCapture = true;
          const tick = () => {
            window.sidebarFrames.push(("""
        + POSE
        + """)());
            if (window.sidebarCapture) requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }"""
    )
    before = page.evaluate(POSE)
    page.locator(CONTROL).click()
    after = assert_mode(page, target)
    frames = page.evaluate('() => { window.sidebarCapture = false; return window.sidebarFrames; }')
    if before['mascotTop'] is not None:
        # Showing or hiding the home pill must not move the collapsed mascot down or back up.
        tops = [f['mascotTop'] for f in [before, *frames, after]]
        assert max(tops) - min(tops) < 1, (target, tops)
    if target == 'hidden':
        # The icon rail is still on screen while sliding out. Its decorations must stay hidden.
        for frame in [before, *frames, after]:
            assert not any(frame['festiveAccents']), frame
    assert all(abs(f['page'] - f['right'] - 12) < 1 for f in frames), frames
    direction = 1 if after['page'] > before['page'] else -1
    positions = [f['page'] for f in frames]
    assert all(direction * (b - a) >= -1 for a, b in zip(positions, positions[1:])), positions
    start_radii, end_radii = before['seamRadii'], after['seamRadii']
    if animated:
        assert any(min(before['page'], after['page']) + 1 < p < max(before['page'], after['page']) - 1 for p in positions), (
            positions
        )
        moving = [
            f for f in frames if min(before['page'], after['page']) + 1 < f['page'] < max(before['page'], after['page']) - 1
        ]
        if start_radii != end_radii:
            for frame in moving:
                progress = (frame['page'] - before['page']) / (after['page'] - before['page'])
                expected_radii = [start + (end - start) * progress for start, end in zip(start_radii, end_radii)]
                assert all(
                    abs(radius - expected) < 0.6 for radius, expected in zip(frame['seamRadii'], expected_radii)
                ), (frame['page'], frame['seamRadii'], expected_radii)
        wider = max(before['contentWidth'], after['contentWidth'])
        assert all(abs(f['contentWidth'] - wider) < 1 for f in moving), moving
        assert all(abs(f['layoutWidth'] - after['layoutWidth']) < 1 for f in moving), moving
        assert all(f['visualContain'] == 'layout style' for f in moving), moving
        assert after['visualContain'] in ('content', 'layout paint style'), after
        if before['banner'] and after['banner']:
            low, high = sorted([before['banner']['width'], after['banner']['width']])
            if high - low > 2:
                assert any(low + 0.5 < f['banner']['width'] < high - 0.5 for f in moving), moving
                if before['bannerEdgeVisible'] and after['bannerEdgeVisible']:
                    assert all(f['bannerEdgeVisible'] for f in moving), 'A clipped wrapper cuts off the resizing banner'
                assert all(
                    abs(
                        (f['banner']['width'] - before['banner']['width'])
                        / (after['banner']['width'] - before['banner']['width'])
                        - (f['page'] - before['page']) / (after['page'] - before['page'])
                    )
                    < 0.05
                    for f in moving
                ), moving
            if before['bannerBadgeWidth'] is not None:
                assert all(abs(f['bannerBadgeWidth'] - before['bannerBadgeWidth']) < 0.6 for f in moving), moving
        if before['tabWidth'] is not None:
            assert all(abs(f['tabWidth'] - before['tabWidth']) < 0.6 for f in moving), moving
        if before['card'] and after['card']:
            low, high = sorted([before['card']['width'], after['card']['width']])
            if high - low > 2:
                assert any(low + 0.5 < f['card']['width'] < high - 0.5 for f in moving), moving
                assert all(
                    abs(
                        (f['card']['width'] - before['card']['width']) / (after['card']['width'] - before['card']['width'])
                        - (f['page'] - before['page']) / (after['page'] - before['page'])
                    )
                    < 0.05
                    for f in moving
                ), moving
                ratio = before['card']['width'] / before['card']['height']
                assert all(abs(f['card']['width'] / f['card']['height'] - ratio) < 0.01 for f in moving), moving
                if before['cardBadge'] is not None:
                    assert all(
                        abs(f['cardBadge']['width'] - before['cardBadge']['width']) < 0.6
                        and abs(f['cardBadge']['height'] - before['cardBadge']['height']) < 0.6
                        and abs(f['cardBadge']['insetLeft'] - before['cardBadge']['insetLeft']) < 0.8
                        and abs(f['cardBadge']['insetBottom'] - before['cardBadge']['insetBottom']) < 0.8
                        for f in moving
                    ), moving
            low, high = sorted([before['card']['left'], after['card']['left']])
            if high - low > 2:
                assert any(low + 0.5 < f['card']['left'] < high - 0.5 for f in moving), moving
    else:
        assert not any(
            min(before['page'], after['page']) + 1 < p < max(before['page'], after['page']) - 1 for p in positions
        ), positions
        assert all(f['seamRadii'] in (start_radii, end_radii) for f in frames), frames


def verify_shop_cart(browser, base, handler):
    context = context_for(browser, base, handler, width=1280)
    try:
        page = ready(context, base + '/shop')
        page.get_by_role('button', name='加入购物车', exact=True).first.click()
        # Both columns are fluid: the panel stays at the right gutter and the floating bar
        # stays centered. Measure the painted cart, including the first frame and reversals.
        for width, cart in (
            (1280, page.get_by_role('complementary', name='购物车')),
            (910, page.locator('main [data-selection-travel]')),
        ):
            page.set_viewport_size({'width': width, 'height': 900})
            expect(cart).to_be_visible()
            cart.evaluate(
                """el => {
                  const host = document.querySelector('[data-image-detail-host]');
                  const docked = el.matches('aside');
                  window.cartOffsets = [];
                  const sample = () => {
                    const box = el.getBoundingClientRect(), slot = host.getBoundingClientRect();
                    window.cartOffsets.push(docked ? slot.right - box.right :
                      (slot.left + slot.right - box.left - box.right) / 2);
                    window.cartFrame = requestAnimationFrame(sample);
                  };
                  sample();
                }"""
            )
            for mode in ('icons', 'hidden', 'expanded'):
                cycle(page, mode)
            page.locator(CONTROL).evaluate(
                """async button => {
                  for (let i = 0; i < 3; i++) {
                    button.click();
                    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                  }
                }"""
            )
            assert_mode(page, 'expanded')
            offsets = page.evaluate('() => { cancelAnimationFrame(window.cartFrame); return window.cartOffsets; }')
            assert max(offsets) - min(offsets) < 1, (width, offsets)
            assert cart.evaluate(
                """el => getComputedStyle(el.closest('[data-sidebar-sticky]')).transform === 'none'"""
            )
    finally:
        context.close()


def main():
    base, fixtures_url, rest = parse_runner_args()
    output = output_dir('sidebar-regression')
    handler = make_interceptor(FixtureProxy(base, fixtures_url))

    with sync_playwright() as playwright:
        with launch_browser(playwright) as browser:
            for tier, speed, palette in (
                ('standard', 'default', 'newyear'),
                ('standard', 'slow', 'christmas'),
                ('reduced', 'default', 'newyear'),
                ('off', 'default', 'christmas'),
            ):
                context = context_for(browser, base, handler, tier, speed)
                try:
                    page = ready(context, base)
                    errors = []
                    page.on('pageerror', lambda error: errors.append(str(error)))
                    assert_mode(page, 'expanded')
                    cycle(page, 'icons', tier != 'off')
                    assert_section_seams(page, joined=True)
                    home = page.locator('#app-sidebar a[href="/"]')
                    expect(home).to_have_accessible_name('首页')
                    page.keyboard.press('Shift')
                    home.focus()
                    expect(page.get_by_role('tooltip', name='首页', exact=True)).to_be_visible()
                    page.locator(CONTROL).focus()
                    badge = page.locator('#app-sidebar a[href="/messages"] .sidebar-trailing')
                    expect(badge).to_be_visible()
                    assert badge.bounding_box()['x'] + badge.bounding_box()['width'] <= 80
                    assert badge.evaluate(
                        """el => {
                          const b = el.getBoundingClientRect();
                          return [[b.left + 3, b.top + 3], [b.right - 3, b.top + 3],
                                  [b.left + 3, b.bottom - 3], [b.right - 3, b.bottom - 3]]
                            .every(([x, y]) => el.contains(document.elementFromPoint(x, y)));
                        }"""
                    ), 'Unread badge is clipped by the row indicator'
                    page.screenshot(path=str(output / f'{tier}-{speed}-icons.png'))
                    page.reload(wait_until='networkidle')
                    page.evaluate('palette => document.documentElement.dataset.palette = palette', palette)
                    assert_mode(page, 'icons')
                    cycle(page, 'hidden', tier != 'off')
                    cycle(page, 'expanded', tier != 'off')
                    assert page.evaluate(POSE)['festiveAccents'] == EXPANDED_ACCENTS, palette
                    assert_section_seams(page, joined=False)
                    page.evaluate(
                        """async () => {
                          const button = document.querySelector('"""
                        + CONTROL
                        + """');
                          for (let i = 0; i < 5; i++) {
                            button.click();
                            await new Promise(resolve => setTimeout(resolve, 35));
                          }
                        }"""
                    )
                    assert_mode(page, 'hidden')
                    assert page.evaluate('localStorage.getItem("sidebar_collapsed")') == 'hidden'
                    assert next(c['value'] for c in context.cookies() if c['name'] == 'sidebarCollapsed') == 'hidden'
                    page.set_viewport_size({'width': 390, 'height': 844})
                    expect(page.locator('#app-sidebar')).to_have_attribute('aria-hidden', 'true')
                    page.locator(CONTROL).click()
                    expect(page.locator('#app-sidebar')).to_have_attribute('aria-modal', 'true')
                    page.wait_for_function(SETTLED)
                    phone = page.evaluate(POSE)
                    assert phone['label'] == 1
                    assert phone['festiveAccents'] == EXPANDED_ACCENTS, (palette, phone)
                    assert_section_seams(page, joined=False)
                    page.keyboard.press('Escape')
                    expect(page.locator('#app-sidebar')).to_have_attribute('aria-hidden', 'true')
                    assert page.evaluate('localStorage.getItem("sidebar_collapsed")') == 'hidden'
                    page.set_viewport_size({'width': 1440, 'height': 900})
                    assert_mode(page, 'hidden')
                    assert not errors, errors
                    print(f'PASS: sidebar {tier}/{speed}: cycle, layout, tooltip, badge, reload, interruption, resize', flush=True)
                finally:
                    context.close()

            # Releasing a width hold must not depend on a normal transitionend event.
            context = context_for(browser, base, handler, signed_in=False)
            try:
                context.add_init_script("localStorage.setItem('picpony_mascot_collapsed', 'true')")
                mascot = dict(id=1, name='fixture', image_url='/api/v1/mascots/images/test.png', tips='')
                context.route('**/api/v1/mascots', lambda route: route.fulfill(json=dict(enabled=True, mascots=[mascot])))
                page = ready(context, base)
                expect(page.get_by_role('button', name='展开吉祥物').locator('img')).to_be_visible()
                page.locator(CONTROL).click()
                page.wait_for_function('document.querySelector(".app-scroller").style.minWidth !== ""')
                page.set_viewport_size({'width': 1000, 'height': 900})
                page.wait_for_function('document.querySelector(".app-scroller").style.minWidth === ""')
                page.wait_for_function(SETTLED)
                assert abs(page.evaluate(POSE)['contentWidth'] - 896) < 1
                page.set_viewport_size({'width': 1440, 'height': 900})
                cycle(page, 'hidden')
                expect(page.get_by_role('tablist', name='首页分区')).to_be_visible()
                cycle(page, 'expanded')
                page.locator(CONTROL).click()
                page.wait_for_function('document.querySelector(".app-scroller").style.minWidth !== ""')
                page.evaluate('document.documentElement.dataset.motion = "off"')
                assert_mode(page, 'icons')
            finally:
                context.close()

            context = context_for(browser, base, handler, mode='invalid', signed_in=False)
            try:
                page = ready(context, base)
                assert_mode(page, 'expanded')
            finally:
                context.close()

            context = context_for(browser, base, handler, mode='icons', signed_in=False, width=390)
            try:
                page = ready(context, base)
                for _ in range(2):
                    page.locator(CONTROL).click()
                    expect(page.locator('#app-sidebar')).to_have_attribute('aria-modal', 'true')
                    page.wait_for_function(SETTLED)
                    assert page.evaluate(POSE)['label'] == 1
                    page.locator('.z-drawer-scrim').click(position={'x': 350, 'y': 400})
                    expect(page.locator('#app-sidebar')).to_have_attribute('aria-hidden', 'true')
                assert page.evaluate('localStorage.getItem("sidebar_collapsed")') == 'icons'
            finally:
                context.close()

            # Hold the destination's RSC payload so the real Link pending state stays observable.
            context = context_for(browser, base, handler, signed_in=False)
            held = []
            releasing = {'value': False}

            def hold_settings(route):
                if releasing['value']:
                    route.continue_()
                else:
                    held.append(route)

            context.route('**/settings?*', hold_settings)
            try:
                page = context.new_page()
                page.goto(base, wait_until='domcontentloaded')
                settings = page.locator('#app-sidebar a[href="/settings"]')
                expect(settings).to_be_visible()
                settings.click()
                expect(settings.locator('.sidebar-trailing').get_by_text('正在打开')).to_be_visible()
                page.locator(CONTROL).click()
                assert_mode(page, 'icons')
                progress = settings.locator('.sidebar-row-layout > span:first-child .m3-progress-spin')
                expect(progress).to_be_visible()
                expect(settings.get_by_text('正在打开')).to_have_count(0)
                expect(settings.locator('.sidebar-trailing .m3-progress-spin')).to_have_count(0)
                cell = settings.locator('.sidebar-row-layout > span:first-child').bounding_box()
                assert cell['width'] == cell['height'] == 24, cell
                assert progress.evaluate('el => [el.width.baseVal.value, el.height.baseVal.value]') == [24, 24]
                page.screenshot(path=str(output / 'icons-pending.png'))
                releasing['value'] = True
                for route in held:
                    try:
                        route.continue_()
                    except Exception:
                        pass
                page.wait_for_url(base + '/settings')
                expect(progress).to_have_count(0)
                expect(settings.locator('.sidebar-row-layout > span:first-child svg')).to_be_visible()
            finally:
                context.close()

            # Overlay motion remains independent of feedback, including a speed change mid-run.
            for effects, animated in (('feedback:off,overlay:standard', True), ('feedback:standard,overlay:off', False)):
                context = context_for(browser, base, handler, tier='custom')
                try:
                    context.add_cookies([{'name': 'motionEffects', 'value': effects, 'url': base}])
                    context.add_init_script('localStorage.setItem("picpony_motion_effects",' + json.dumps(effects) + ')')
                    page = ready(context, base)
                    cycle(page, 'icons', animated)
                    cycle(page, 'hidden', animated)
                    cycle(page, 'expanded', animated)
                    if animated:
                        page.evaluate(
                            """async () => {
                              document.querySelector('"""
                            + CONTROL
                            + """').click();
                              await new Promise(resolve => setTimeout(resolve, 40));
                              document.documentElement.dataset.motionSpeed = 'slow';
                            }"""
                        )
                        assert_mode(page, 'icons')
                finally:
                    context.close()
            print('PASS: invalid preference fallback, phone cycle, icon loading and custom motion isolation', flush=True)
            verify_sidebar_content_filter(browser, base, fixtures_url)
            verify_shop_cart(browser, base, handler)
            print('PASS: docked and floating cart alignment through sidebar cycles and interruptions', flush=True)

            if '--performance' in rest:
                context = context_for(browser, base, handler, signed_in=False)
                try:
                    page = ready(context, base)
                    page.wait_for_timeout(1200)
                    cdp = context.new_cdp_session(page)
                    cdp.send('Performance.enable')
                    cdp.send('Emulation.setCPUThrottlingRate', {'rate': 4})
                    keys = ['LayoutDuration', 'RecalcStyleDuration', 'ScriptDuration', 'TaskDuration']

                    def metrics():
                        return {m['name']: m['value'] for m in cdp.send('Performance.getMetrics')['metrics']}

                    samples = []
                    for _ in range(9):
                        before = metrics()
                        gaps = page.evaluate(
                            """() => new Promise(resolve => {
                              let last = performance.now(), start = last, gaps = [];
                              document.querySelector('"""
                            + CONTROL
                            + """').click();
                              function tick(now) {
                                gaps.push(now - last); last = now;
                                if (now - start < 850) requestAnimationFrame(tick); else resolve(gaps);
                              }
                              requestAnimationFrame(tick);
                            })"""
                        )
                        page.wait_for_function(SETTLED)
                        after = metrics()
                        samples.append({
                            **{k: round((after[k] - before[k]) * 1000, 2) for k in keys},
                            'p95FrameMs': round(sorted(gaps)[int(len(gaps) * 0.95)], 2),
                            'maxFrameMs': round(max(gaps), 2),
                        })
                    print(
                        json.dumps({
                            'build': 'production',
                            'viewport': '1440x900',
                            'DPR': 1,
                            'CPU': 4,
                            'scenario': 'expanded -> icons -> hidden -> expanded',
                            'samples': samples,
                            'median': {k: statistics.median(s[k] for s in samples) for k in samples[0]},
                        }),
                        flush=True,
                    )
                finally:
                    context.close()

    return 0


if __name__ == '__main__':
    sys.exit(main())

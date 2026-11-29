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
POSE = """() => {
  const side = document.querySelector('#app-sidebar'), box = side.getBoundingClientRect();
  const host = document.querySelector('[data-image-detail-host]').getBoundingClientRect();
  const page = document.querySelector('.app-scroller');
  const card = page.querySelector('[data-masonry-id]')?.getBoundingClientRect();
  const label = side.querySelector('.sidebar-row .sidebar-label');
  return {width: box.width, right: box.right, page: host.left,
    contentWidth: page.getBoundingClientRect().width, heldWidth: page.style.minWidth,
    layoutWidth: page.querySelector('[data-image-detail-background-visual]').getBoundingClientRect().width,
    card: card ? {left: card.left - host.left, top: card.top, width: card.width, height: card.height} : null,
    mode: side.dataset.sidebarMode, inert: side.inert,
    label: Number(getComputedStyle(label).opacity)};
}"""
SETTLED = """() => !document.getAnimations().some(a => {
  const el = a.effect?.target;
  return el instanceof Element && el.closest('#app-sidebar') &&
    a instanceof CSSTransition && a.playState === 'running';
}) && !document.querySelector('.app-scroller').hasAttribute('data-sidebar-resizing')"""


def make_interceptor(proxy):
    def intercepted(route):
        parsed = urllib.parse.urlparse(route.request.url)
        if parsed.path == '/api/v1/me/unread-counts':
            route.fulfill(
                content_type='application/json',
                body=json.dumps({'messages': 12, 'notifications': 3, 'interactions': 1, 'forum': 4}),
            )
            return
        proxy(route)

    return intercepted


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
    assert all(abs(f['page'] - f['right'] - 12) < 1 for f in frames), frames
    direction = 1 if after['page'] > before['page'] else -1
    positions = [f['page'] for f in frames]
    assert all(direction * (b - a) >= -1 for a, b in zip(positions, positions[1:])), positions
    if animated:
        assert any(min(before['page'], after['page']) + 1 < p < max(before['page'], after['page']) - 1 for p in positions), (
            positions
        )
        moving = [
            f for f in frames if min(before['page'], after['page']) + 1 < f['page'] < max(before['page'], after['page']) - 1
        ]
        wider = max(before['contentWidth'], after['contentWidth'])
        assert all(abs(f['contentWidth'] - wider) < 1 for f in moving), moving
        assert all(abs(f['layoutWidth'] - after['layoutWidth']) < 1 for f in moving), moving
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
            low, high = sorted([before['card']['left'], after['card']['left']])
            if high - low > 2:
                assert any(low + 0.5 < f['card']['left'] < high - 0.5 for f in moving), moving
    else:
        assert not any(
            min(before['page'], after['page']) + 1 < p < max(before['page'], after['page']) - 1 for p in positions
        ), positions


def main():
    base, fixtures_url, rest = parse_runner_args()
    output = output_dir('sidebar-regression')
    handler = make_interceptor(FixtureProxy(base, fixtures_url))

    with sync_playwright() as playwright:
        with launch_browser(playwright) as browser:
            for tier, speed in (
                ('standard', 'default'),
                ('standard', 'slow'),
                ('reduced', 'default'),
                ('off', 'default'),
            ):
                context = context_for(browser, base, handler, tier, speed)
                try:
                    page = ready(context, base)
                    errors = []
                    page.on('pageerror', lambda error: errors.append(str(error)))
                    assert_mode(page, 'expanded')
                    cycle(page, 'icons', tier != 'off')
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
                    assert_mode(page, 'icons')
                    cycle(page, 'hidden', tier != 'off')
                    cycle(page, 'expanded', tier != 'off')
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
                    assert page.evaluate(POSE)['label'] == 1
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
                page = ready(context, base)
                page.locator(CONTROL).click()
                page.wait_for_function('document.querySelector(".app-scroller").style.minWidth !== ""')
                page.set_viewport_size({'width': 1000, 'height': 900})
                page.wait_for_function('document.querySelector(".app-scroller").style.minWidth === ""')
                page.wait_for_function(SETTLED)
                assert abs(page.evaluate(POSE)['contentWidth'] - 896) < 1
                page.set_viewport_size({'width': 1440, 'height': 900})
                cycle(page, 'hidden')
                cycle(page, 'expanded')
                page.locator(CONTROL).click()
                page.wait_for_function('document.querySelector(".app-scroller").style.minWidth !== ""')
                page.evaluate('document.documentElement.dataset.motion = "off"')
                assert_mode(page, 'icons')
            finally:
                context.close()

            for saved, expected in (('true', 'hidden'), ('false', 'expanded'), ('invalid', 'expanded')):
                context = context_for(browser, base, handler, mode=saved, signed_in=False)
                try:
                    page = ready(context, base)
                    assert_mode(page, expected)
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
            print('PASS: legacy preferences, phone cycle, icon loading and custom motion isolation', flush=True)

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

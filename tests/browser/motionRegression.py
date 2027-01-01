"""Motion regression against the production build and local API fixtures.

Run with `bun run test:motion` (`tests/browser/run.mjs --motion`).
Expected durations are derived directly from `app/globals.css` `--motion-base-spring-*` tokens
multiplied by each tier's speed scale.
"""
import json
import re
import sys

from playwright.sync_api import sync_playwright

from fixtures import ADMIN_USER, STAMP, FixtureProxy, create_context, image_record, unwrap
from runtime import REPO_ROOT, launch_browser, output_dir, parse_runner_args

TIERS = [
    ('standard', 'default', 1.0),
    ('standard', 'fast', 0.7),
    ('standard', 'slow', 1.4),
    ('reduced', 'default', 1.0),
    ('off', 'default', 0.0),
]
TOLERANCE_MS = 2
REQUIRED_ROLES = (
    'fast-effects',
    'fast-spatial',
    'default-effects',
    'default-spatial',
    'slow-effects',
    'slow-spatial',
    'layout',
)

CAPTURE_START = """(ms) => {
  window.__cap = { done: false, list: [] };
  const seen = new Set(document.getAnimations());
  const t0 = performance.now();
  const tick = () => {
    for (const a of document.getAnimations()) if (!seen.has(a)) {
      seen.add(a);
      if (a.timeline && 'source' in a.timeline) continue;
      const e = a.effect, el = e && e.target;
      window.__cap.list.push({
        name: a.animationName || a.transitionProperty || '',
        type: a.constructor.name,
        dur: Math.round(e ? e.getComputedTiming().duration : 0),
        pseudo: (e && e.pseudoElement) || '',
        cls: el ? String(el.getAttribute('class') || '') : '',
        tag: el ? el.tagName : '',
        modal: Boolean(el?.matches('[data-modal-overlay] > *')),
        homeGlyph: Boolean(el?.closest('.home-tab-glyph')),
        featured: Boolean(el?.matches('.m3-collapse') && el.querySelector('[data-sidebar-banner]')),
        id: el ? el.id : '',
      });
    }
    if (performance.now() - t0 < ms) requestAnimationFrame(tick);
    else window.__cap.done = true;
  };
  tick();
}"""

TRANSITIONS = """([selector, pseudo]) => {
  const el = document.querySelector(selector);
  if (!el) return null;
  const cs = getComputedStyle(el, pseudo || null);
  const props = cs.transitionProperty.split(', '), durs = cs.transitionDuration.split(', ');
  const out = {};
  props.forEach((p, i) => { out[p] = Math.round(parseFloat(durs[i % durs.length]) * 1000); });
  return out;
}"""

SAMPLE = """(selector) => new Promise((resolve) => {
  const out = [];
  const t0 = performance.now();
  const f = () => {
    const el = document.querySelector(selector);
    if (el) {
      const cs = getComputedStyle(el);
      const m = cs.transform === 'none' ? 1 : new DOMMatrix(cs.transform).a;
      out.push([+cs.opacity, m]);
    }
    if (performance.now() - t0 < 450) requestAnimationFrame(f);
    else resolve(out);
  };
  f();
})"""


def load_spring_durations():
    """Read base spring durations (ms) directly from `app/globals.css`."""
    css = (REPO_ROOT / 'app' / 'globals.css').read_text(encoding='utf-8')
    found = {
        match.group(1): int(match.group(2))
        for match in re.finditer(r'--motion-base-spring-([a-z-]+)\s*:\s*(\d+)ms\b', css)
    }
    missing = [role for role in REQUIRED_ROLES if role not in found]
    assert not missing, f'Missing --motion-base-spring-* tokens in app/globals.css: {missing}'
    return found


def capture(page, action, ms=900):
    page.evaluate(CAPTURE_START, ms)
    action()
    page.wait_for_function('() => window.__cap && window.__cap.done', timeout=ms + 15000)
    return page.evaluate('() => window.__cap.list')


def near(actual, expected):
    return actual is not None and abs(actual - expected) <= TOLERANCE_MS


def gallery_loading_loops(page, motion):
    # Exercise the shipped CSS even when every fixture image is already decoded.
    return page.locator('main.app-scroller').evaluate("""(main, motion) => {
      const probe = document.createElement('div');
      probe.style.position = 'absolute';
      main.append(probe);
      const states = [];
      const classes = motion === 'off' ? ['m3e-loading-shape'] : ['skeleton', 'text-shimmer', 'm3-progress-arc'];
      for (const cls of [...classes, 'm3-progress-spin', 'm3-linear-bar', 'animate-dot-bounce']) {
        probe.className = cls;
        const style = getComputedStyle(probe, cls === 'skeleton' ? '::after' : null);
        states.push(style.animationName === 'none' ? cls + ' missing' : style.animationPlayState);
      }
      probe.remove();
      return states;
    }""", motion)


def durations(items, predicate):
    return sorted({a['dur'] for a in items if predicate(a)})


def new_context(browser, base, proxy, motion, speed, width=1440, entrance='off'):
    return create_context(
        browser,
        base,
        route_handler=proxy,
        width=width,
        height=900,
        motion=motion,
        motion_speed=speed,
        entrance_motion=entrance,
        reduced_motion='no-preference',
        user=ADMIN_USER,
        cookies={'motion': motion, 'motionSpeed': speed, 'entranceMotion': entrance},
    )


def quick_entry(browser, base, proxy):
    """Observe the first paint too: the deferred scrollbar must not restart the page fade."""
    context = new_context(browser, base, proxy, 'standard', 'default', entrance='non-blocking')
    try:
        page = context.new_page()
        page.add_init_script("""
          window.entryAnimations = [];
          document.addEventListener('animationstart', ({target, animationName}) => {
            if (target.matches('.app-splash')) {
              const style = getComputedStyle(target);
              const fade = ['app-splash-leave', 'app-splash-lift'].includes(animationName);
              const visibleFade = fade && parseFloat(style.animationDuration) > 0 && style.pointerEvents === 'none';
              window.entryAnimations.push(visibleFade ? 'fade' : 'invalid exit');
            } else if (target.closest('.app-splash')) {
              const wholeIcon = target.matches('svg.splash-art') && parseFloat(getComputedStyle(target).animationDuration) > 0;
              window.entryAnimations.push(wholeIcon ? animationName : 'unexpected artwork track');
            } else if (target.matches('main [data-page-content]')) {
              window.entryAnimations.push(animationName);
            }
          });
        """)
        response = page.goto(base + '/', wait_until='networkidle')
        page.wait_for_function("""() => {
          const page = document.querySelector('main[data-overlayscrollbars-viewport] [data-page-content]');
          return page && !document.querySelector('.app-splash') && getComputedStyle(page).opacity === '1';
        }""")
        return 'class="splash-art"' in response.text(), page.evaluate('window.entryAnimations')
    finally:
        context.close()


def check_splash(browser, base, proxy, tier, check):
    """The blocking splash plays once, and yields input only after the brush lands."""
    context = new_context(browser, base, proxy, 'standard', 'default', width=390, entrance='blocking')
    try:
        page = context.new_page()
        page.add_init_script("""
          window.splashSteps = [];
          document.addEventListener('animationstart', ({target}) => {
            if (target.matches('.splash-aperture')) {
              const blades = Array.from(target.children, blade => getComputedStyle(blade).fill);
              window.splashSteps.push(new Set(blades).size);
              window.splashArt = target.ownerSVGElement;
            }
            if (target.matches('.app-splash')) window.splashSteps.push(getComputedStyle(target).pointerEvents);
          });
          document.addEventListener('animationend', ({target, animationName}) => {
            if (target.matches('.splash-brush') && animationName === 'splash-settle') window.splashSteps.push('brush');
          });
        """)
        page.goto(base + '/', wait_until='networkidle')
        page.locator('.app-splash').wait_for(state='detached')
        steps = page.evaluate('window.splashSteps')
        check(tier, 'blocking splash settles the six-colour aperture and brush before releasing input',
              steps == [6, 'brush', 'none'], steps)

        # Reuse the actual server artwork without relying on the active calendar window.
        editions = page.evaluate("""() => {
          const svg = window.splashArt;
          if (!svg) return [];
          document.body.append(svg);
          const {dataset} = document.documentElement;
          function visible(palette) {
            dataset.palette = palette;
            return Array.from(svg.querySelectorAll('[data-season]'))
              .filter(el => getComputedStyle(el).display !== 'none').map(el => el.dataset.season);
          }
          const shown = ['default', 'christmas', 'newyear'].map(visible);
          delete dataset.entrance;
          for (const theme of ['default', 'christmas', 'newyear']) {
            const expected = theme === 'default' ? [] : [theme];
            const scenes = visible(theme);
            const tracks = svg.getAnimations({subtree: true});
            const wholeIcon = tracks.length === 1 && tracks[0].effect.target === svg && tracks[0].animationName === 'fadeIn';
            if (scenes.join() !== expected.join() || !wholeIcon) return [];
          }
          dataset.festive = 'off';
          return [...shown, visible('christmas'), visible('newyear')];
        }""")
        check(tier, 'quick entry keeps the same enabled holiday artwork without animating its parts',
              editions == [[], ['christmas'], ['newyear'], [], []], editions)
    finally:
        context.close()


def check_cold_thread_end(page, base, proxy, tier, check):
    """Hold a summary-only thread through the route snapshot and the visible loading state."""
    def summaries(route):
        data = json.loads(proxy.lookup(route.request.url)['body'])
        for post in data['posts']:
            if post['id'] == 6:
                post.update(content_summary=True, title='Cold thread')
        route.fulfill(json=data)

    pending = []
    page.route(lambda url: unwrap(url, base).path == '/api/v1/forum/posts', summaries)
    page.route(lambda url: unwrap(url, base).path == '/api/v1/forum/posts/6', lambda route: pending.append(route))
    page.set_viewport_size({'width': 390, 'height': 960 if tier.startswith('off/') else 680})
    page.goto(base + '/?tab=forum', wait_until='networkidle')
    main = page.locator('main.app-scroller')
    row = main.locator('[data-forum-row="6"]')
    # Wait for the signed-in projection to replace the full server seed before pressing.
    row.get_by_text('Cold thread', exact=True).wait_for()
    # A height-only resize does not resize the tall list itself.
    page.set_viewport_size({'width': 390, 'height': 844})
    page.locator('.os-slot-page > .os-scrollbar-vertical').wait_for(state='attached')
    row.scroll_into_view_if_needed()
    offset = main.evaluate('s => s.scrollTop')
    row.tap()
    page.wait_for_function("""() => {
      const s = document.querySelector('main.app-scroller');
      const loading = s.querySelector('[data-page-content] [data-route-fallback]');
      if (!loading) return false;
      const footer = s.querySelector('footer'), view = s.getBoundingClientRect();
      const crop = document.querySelector('[data-route-crossfade-window]');
      const track = s.parentElement.querySelector(':scope > .os-scrollbar-vertical');
      const frames = window.threadEdges ??= [];
      frames.push({
        edge: footer.getBoundingClientRect().top - view.bottom,
        clip: crop.getBoundingClientRect().bottom - view.bottom,
        extra: s.scrollHeight - s.clientHeight - footer.offsetHeight,
        indicator: loading.querySelector('.m3e-loading-indicator').getBoundingClientRect().top,
        held: s.parentElement.hasAttribute('data-route-hold'),
        hidden: track && getComputedStyle(track).visibility === 'hidden',
      });
      return frames.length >= 3 && !s.hasAttribute('data-route-transit') && loading.textContent.includes('正在加载帖子');
    }""")
    frames = page.evaluate('window.threadEdges')
    check(tier, 'cold thread keeps the footer and snapshot at the viewport edge without borrowing list overflow',
          all(abs(f[key]) <= 1 for f in frames for key in ('edge', 'clip', 'extra')), frames)
    positions = [f['indicator'] for f in frames]
    check(tier, 'the thread loading indicator stays put', max(positions) - min(positions) <= 1, positions)
    if tier == 'standard/default':
        held = [f for f in frames if f['held']]
        check(tier, 'the held list never shows the temporary scrollbar and releases it at handoff',
              held and all(f['hidden'] for f in held) and not frames[-1]['held'])
    assert len(pending) == 1, 'a cold thread must count one view'

    # A missing post has no long content to mask a leaked height reservation.
    pending.pop().fulfill(status=404, json={'error': {'code': 'NOT_FOUND', 'message': 'Not found'}})
    main.get_by_text('帖子不存在或已被删除', exact=True).wait_for()
    check(tier, 'short thread error releases the loading floor',
          main.evaluate('s => s.scrollHeight === s.clientHeight'))
    page.go_back(wait_until='commit')
    row.wait_for()
    page.wait_for_function("!document.querySelector('[data-route-transit]')")
    restored = main.evaluate('s => s.scrollTop')
    check(tier, 'cold thread Back restores the pressed list offset',
          offset > 0 and abs(restored - offset) <= 1, [offset, restored])


def check_reply_restore(page, base, tier, check):
    """Return to a short cached post with a saved offset deep in an uncached reply list."""
    replies = {'total': 12, 'total_pages': 1, 'comments': [
        {'id': i + 1, 'post_id': 7, 'user_id': 1, 'content': f'Reply {i + 1}', 'created_at': STAMP,
         'author': {**ADMIN_USER, 'equipped_badges': []}} for i in range(12)
    ]}

    def comments(url):
        return unwrap(url, base).path == '/api/v1/forum/posts/7/comments'

    page.route(comments, lambda route: route.fulfill(json=replies))
    page.goto(base + '/forum/7', wait_until='networkidle')
    main = page.locator('main.app-scroller')
    main.locator('#reply-12').wait_for()
    main.evaluate('s => s.scrollTop = 470')
    page.locator('header a[href="/"]').first.click()
    page.wait_for_url(base + '/')

    # Changing session drops the viewer-specific read but keeps the public preview.
    page.evaluate("""() => {
      localStorage.removeItem('user_info');
      window.dispatchEvent(new Event('user_info_updated'));
    }""")
    page.wait_for_function("""() => !document.querySelector('[data-route-transit]')
      && document.querySelector('main [data-masonry-id]')""")
    pending = []
    page.route(comments, lambda route: pending.append(route))
    page.go_back(wait_until='commit')
    main.get_by_text('正在加载回复…', exact=True).wait_for()
    top = main.evaluate('s => s.scrollTop')
    check(tier, 'restoration does not scroll into the temporary footer while replies load',
          top == 0, top)
    pending.pop().fulfill(json=replies)
    main.locator('#reply-12').wait_for()
    restored = main.evaluate('s => s.scrollTop')
    check(tier, 'reply list restores the saved reading position', abs(restored - 470) <= 1, restored)


def check_page_end(page, base, tier, check):
    """Scroll during a real, delayed tab read, then navigate through the same live footer."""
    pending = []
    page.route('**/api/v1/notifications?*', lambda route: pending.append(route))
    page.route('**/api/v1/announcements?*', lambda route: route.fulfill(json={
        'announcements': [{'id': i + 1, 'version': '1.0', 'title': f'Release {i}',
                           'content': 'Announcement text. ' * 12, 'created_at': STAMP} for i in range(10)],
        'next_cursor': None,
    }))
    page.set_viewport_size({'width': 375, 'height': 568})
    page.goto(base + '/messages?tab=announcement', wait_until='networkidle')
    main = page.locator('main.app-scroller')
    page.get_by_text('Release 0', exact=True).wait_for()
    start = main.evaluate('s => s.scrollHeight')
    main.evaluate("""s => {
      const footer = s.querySelector('footer.site-footer');
      const frames = [];
      const sample = () => {
        if (!window.endProbe) return;
        const paint = getComputedStyle(footer);
        const row = s.querySelector('[data-tab-pane=notification][data-tab-pane-active]');
        const rect = footer.getBoundingClientRect(), view = s.getBoundingClientRect();
        const leaving = s.querySelector('[data-tab-sizing] > [data-tab-pane-leaving]');
        const panel = leaving?.parentElement;
        const masked = panel?.style.maskImage || panel?.style.webkitMaskImage;
        const maskCut = masked ? Math.min(rect.top, view.bottom, leaving.getBoundingClientRect().bottom)
          - panel.getBoundingClientRect().bottom : 0;
        const snapshot = document.querySelector('[data-route-crossfade-layer] > *');
        // In scroll coordinates, so a real wheel tick does not count as a layout jump.
        const edge = Math.round(Math.min(view.height, rect.top - view.top + s.scrollTop));
        frames.push({height: s.scrollHeight, scroll: s.scrollTop, active: !!row, edge, maskCut,
          moving: !!s.querySelector('[data-tab-pane-leaving]'), visible: rect.top < view.bottom - 1,
          pending: !!row?.querySelector('[data-page-loading]'), shown: paint.visibility === 'visible',
          solid: paint.opacity === '1' && getComputedStyle(footer.parentElement).opacity === '1',
          snapshot: snapshot ? location.pathname : null,
          clipped: !snapshot || snapshot.closest('[data-route-crossfade-window]').getBoundingClientRect().bottom <= rect.top + 1,
          single: footer.isConnected && !footer.closest('[data-page-content]')
            && document.querySelectorAll('footer.site-footer').length === 1});
        requestAnimationFrame(sample);
      };
      window.endProbe = frames;
      sample();
    }""")
    page.get_by_role('tab', name='系统', exact=True).tap()
    main.locator('[data-tab-pane-active] [data-page-loading]').wait_for()
    page.wait_for_function('window.endProbe.filter(f => f.pending).length >= 5')
    check(tier, 'a cold tab does not pull an offscreen footer up before the reader scrolls',
          page.evaluate('window.endProbe.every(f => !f.visible)'))
    page.mouse.move(185, 295)
    page.mouse.wheel(0, 380)
    page.wait_for_function('window.endProbe.some(f => f.pending && f.scroll > 0)')
    page.wait_for_function("!document.querySelector('[data-tab-pane-leaving]')")
    check(tier, 'cold page exposes the footer before API completion',
          page.evaluate('window.endProbe.at(-1).shown && window.endProbe.at(-1).visible'))
    assert len(pending) == 1, 'the cold tab must start exactly one request'
    pending.pop().fulfill(json={'notifications': [
        {'id': 1, 'kind': 'system', 'title': 'Landed', 'content': 'Just one notice', 'important': False,
         'broadcast': False, 'created_at': STAMP, 'read': True},
    ], 'next_cursor': None})
    page.get_by_text('Landed', exact=True).wait_for()
    page.wait_for_function('window.endProbe.some(f => f.active && !f.pending && f.shown)')
    page.mouse.wheel(0, -380)
    page.wait_for_function('window.endProbe.at(-1).scroll === 0')
    page.mouse.wheel(0, 380)
    page.wait_for_function('window.endProbe.at(-1).scroll > 0')
    frames = page.evaluate('window.endProbe.filter(f => f.active)')
    heights = {f['height'] for f in frames}
    check(tier, 'cold inbox scroll uses the destination range through first scroll back',
          len(heights) == 1 and start > max(heights) and max(f['scroll'] for f in frames) < 160, sorted(heights))
    check(tier, 'cold inbox footer is visible during the request, not just after it',
          all(f['shown'] for f in frames) and any(f['pending'] and f['visible'] for f in frames))
    if tier == 'standard/default':
        # Playwright hover scrolls a partially visible tab into view. Press its visible
        # portion directly so any movement here is a change to the page’s own range.
        pose = 's => [s.scrollTop, s.scrollHeight]'
        resting = main.evaluate(pose)
        box = page.get_by_role('tab', name='公告', exact=True).bounding_box()
        page.mouse.move(box['x'] + box['width'] / 2, box['y'] + box['height'] - 6)
        page.mouse.down()
        main.locator('[data-tab-primed]').wait_for()
        primed = main.evaluate(pose)
        page.mouse.move(150, 360)
        page.mouse.up()
        main.locator('[data-tab-primed]').wait_for(state='detached')
        released = main.evaluate(pose)
        check(tier, 'a cancelled press keeps the one-row inbox at its exact offset',
              resting[0] > 0 and resting == primed == released, [resting, primed, released])
    page.mouse.wheel(0, -380)
    page.wait_for_function('window.endProbe.at(-1).scroll === 0')

    # Visit both warm directions. The footer must start with the strip, not when it lands.
    # Reproduce the subpixel DOMRect / layout discrepancy of a fractional phone scale
    # without relying on an engine-specific device scale flag.
    plane = main.locator('[data-page-plane]')
    plane.evaluate("el => el.style.transform = 'scaleX(0.99999)'")
    for label, sign in [('公告', 1), ('系统', -1)]:
        mark = page.evaluate('window.endProbe.length - 1')
        page.get_by_role('tab', name=label, exact=True).tap()
        page.wait_for_function("""() => !document.querySelector('[data-tab-pane-leaving]')
          && !document.querySelector('.page-end').getAnimations().length""")
        run = page.evaluate('i => window.endProbe.slice(i)', mark)
        y = [f['edge'] for f in run]
        between = [f for f in run if f['moving'] and min(y) < f['edge'] < max(y)]
        check(tier, f'{label} footer travels with the strip without jumping or doubling back',
              sign * (y[-1] - y[0]) > 10 and all(sign * (b - a) >= -1 for a, b in zip(y, y[1:]))
              and (len(between) >= 2 if tier.startswith('standard/') else not between), y)
    plane.evaluate("el => el.style.transform = ''")

    main.locator('footer a[href="/policy"]').click()
    page.wait_for_url(base + '/policy')
    idle = """() => !document.querySelector('[data-route-transit], [data-route-crossfade-layer] > *')
      && !document.querySelector('.page-end').getAnimations().length"""
    page.get_by_role('tab', name='服务协议', exact=True).wait_for()
    page.wait_for_function(idle)
    page.locator('header a[href="/messages"]').tap()
    page.get_by_text('Landed', exact=True).wait_for()
    page.wait_for_function(idle)

    if tier == 'standard/default':
        # Both edges remain visible on desktop: a cut still looks wrong even if neither
        # endpoint is hidden. Turn the live strip back before it finishes.
        page.set_viewport_size({'width': 1440, 'height': 900})
        page.wait_for_function('window.endProbe.at(-1).edge > 500')
        chat = page.get_by_role('tab', name='私信', exact=True)
        system = page.get_by_role('tab', name='系统', exact=True)
        for tab, sign in [(chat, 1), (system, -1)]:
            mark = page.evaluate('window.endProbe.length - 1')
            tab.tap()
            page.wait_for_function(idle)
            page.wait_for_function("!document.querySelector('[data-tab-pane-leaving]')")
            run = page.evaluate('i => window.endProbe.slice(i)', mark)
            edges = [f['edge'] for f in run]
            cut = max(f['maskCut'] for f in run)
            check(tier, 'the horizontal fade covers all departing rows above the footer', cut <= 1, cut)
            check(tier, 'desktop footer follows both visible tab heights',
                  all(f['visible'] for f in run) and sign * (edges[-1] - edges[0]) > 10
                  and len(set(edges)) >= 4
                  and all(sign * (b - a) >= -1 for a, b in zip(edges, edges[1:])), edges)
        mark = page.evaluate('window.endProbe.length - 1')
        chat.tap()
        page.wait_for_function('i => window.endProbe.at(-1).edge > window.endProbe[i].edge + 10', arg=mark)
        system.tap()
        page.wait_for_function(idle)
        page.wait_for_function("!document.querySelector('[data-tab-pane-leaving]')")
        edges = page.evaluate('i => window.endProbe.slice(i).map(f => f.edge)', mark)
        check(tier, 'reversing a live footer starts from its painted position',
              abs(edges[0] - edges[-1]) <= 1 and max(edges) > edges[0] + 10
              and max(abs(b - a) for a, b in zip(edges, edges[1:])) < 80, edges)

        # Let the strip finish before the response. Neither the still-empty pane
        # nor the loader is a stop on the way from one tall list to another.
        page.get_by_role('tab', name='公告', exact=True).tap()
        page.wait_for_function(idle)
        page.wait_for_function("!document.querySelector('[data-tab-pane-leaving]')")
        mark = page.evaluate('window.endProbe.length')
        page.get_by_role('tab', name='互动', exact=True).tap()
        main.locator('[data-tab-pane-active] [data-page-loading]').wait_for()
        page.wait_for_function("!document.querySelector('[data-tab-pane-leaving]')")
        assert len(pending) == 1
        pending.pop().fulfill(json={'notifications': [
            {'id': i + 2, 'kind': 'interaction', 'title': f'Interaction {i}', 'content': 'New activity',
             'important': False, 'broadcast': False, 'created_at': STAMP, 'read': True} for i in range(12)
        ], 'next_cursor': None})
        page.get_by_text('Interaction 0', exact=True).wait_for()
        page.wait_for_function(idle)
        run = page.evaluate('i => window.endProbe.slice(i)', mark)
        check(tier, 'a cold long-to-long switch never exposes the footer, including after tab settlement',
              run and all(not f['visible'] for f in run), [f['edge'] for f in run])

    routes = page.evaluate('Array.from(new Set(window.endProbe.map(f => f.snapshot).filter(Boolean)))')
    check(tier, 'observed both route snapshots unless motion is off',
          routes == ([] if tier.startswith('off/') else ['/policy', '/messages']), routes)
    stable = page.evaluate('''() => {
      const frames = window.endProbe;
      delete window.endProbe;
      return frames.every(f => f.solid && f.shown && f.single && f.clipped);
    }''')
    check(tier, 'one solid footer outside both route snapshots, with no overdraw', stable)

    if tier == 'standard/default':
        # At this offset the short destination is already at its scroll limit.
        # A downward wheel must still reach the footer before the response.
        page.set_viewport_size({'width': 375, 'height': 568})
        page.goto(base + '/messages?tab=announcement', wait_until='networkidle')
        main.evaluate('s => s.scrollTop = 70')
        page.get_by_role('tab', name='系统', exact=True).tap()
        main.locator('[data-tab-pane-active] [data-page-loading]').wait_for()
        page.wait_for_function("!document.querySelector('[data-tab-pane-leaving]')")
        before = main.evaluate('s => [s.scrollTop, s.scrollHeight - s.clientHeight]')
        page.mouse.move(185, 295)
        page.mouse.wheel(0, 380)
        page.wait_for_function("""() => { const s = document.querySelector('main.app-scroller');
          return s.querySelector('footer').getBoundingClientRect().top < s.getBoundingClientRect().bottom - 1;
        }""")
        check(tier, 'scrolled cold tab keeps the footer within reach', 0 < before[0] < before[1], before)
        pending.pop().fulfill(json={'notifications': [], 'next_cursor': None})


def check_paging(page, base, tier, check):
    main = page.locator('main.app-scroller')
    # A short final page and a full page of wrapped labels must both leave the
    # inline chooser, the scroll offset and the painted footer exactly in place.
    page.route('**/api/v1/ponies', lambda route: route.fulfill(json={'enabled': True, 'ponies': [
        {'name': ('Long name ' * 6 if 8 <= i < 16 else 'Pony ') + str(i), 'path': f'pony_{i}'}
        for i in range(18)
    ]}))
    page.goto(base + '/settings?tab=personalise', wait_until='networkidle')
    pager = main.locator('[data-tab-pane=personalise] [data-pagination]')
    choices = main.get_by_role('group', name='桌面小马角色')
    choices.wait_for()
    for width in (375, 620, 1440):
        page.set_viewport_size({'width': width, 'height': 568 if width == 375 else 900})
        main.evaluate('s => s.scrollTop = s.scrollHeight')
        page.wait_for_function("!document.querySelector('.page-end').getAnimations().length")
        pager.evaluate("""nav => {
          const s = nav.closest('main'), end = s.querySelector('footer');
          const frames = window.pagerFrames = [];
          function tick() {
            if (frames !== window.pagerFrames) return;
            frames.push([s.scrollTop, s.scrollHeight, nav.getBoundingClientRect().top, end.getBoundingClientRect().top]);
            requestAnimationFrame(tick);
          }
          tick();
        }""")
        for number in (2, 3, 1):
            pager.get_by_role('button', name=f'第 {number} 页').tap()
            pager.locator(f'[aria-current=page][value="{number}"]').wait_for()
            if number == 2 and width == 375:
                label = 'Long name ' * 6 + '15'
                card = choices.get_by_role('button', name=label, exact=True)
                touch = {'pointerType': 'touch', 'pointerId': 71, 'isPrimary': True}
                card.dispatch_event('pointerdown', touch)
                tip = page.get_by_role('tooltip', name=label, exact=True)
                tip.wait_for()
                card.dispatch_event('pointerup', touch)
                card.evaluate('button => button.click()')
                check(tier, 'holding a long name reveals it without choosing the pony',
                      card.get_attribute('aria-pressed') == 'false')
                # Let the touch hint leave. Otherwise Playwright scrolls the page
                # to find a hit point on the temporarily covered next number.
                tip.wait_for(state='hidden')
            if number == 3:
                check(tier, f'short last page remains in view at {width}px', choices.evaluate("""grid => {
                  const view = grid.closest('main').getBoundingClientRect();
                  const labels = grid.querySelectorAll('button > .line-clamp-2');
                  return labels.length === 2 && [...labels].every(label => {
                    const box = label.getBoundingClientRect();
                    return box.height > 0 && box.top >= view.top && box.bottom <= view.bottom;
                  });
                }"""))
        frames = page.evaluate('() => { const f = window.pagerFrames; delete window.pagerFrames; return f; }')
        poses = list(dict.fromkeys(map(tuple, frames)))
        check(tier, f'inline paging keeps its geometry at {width}px', len(poses) == 1, poses[:8])


def check_gallery_turn(page, base, tier, check):
    # Warm both pages and exercise both pager modes. Returning to the first
    # page also removes an empty featured slot while the glide is running.
    main = page.locator('main.app-scroller')
    page.route(lambda url: unwrap(url, base).path.endswith('/images/featured'),
               lambda route: route.fulfill(json={'image': None, 'interactions': []}))
    page.goto(base + '/?page=2', wait_until='networkidle')
    feed = main.locator('[data-tab-pane=home-feed]')
    pager = feed.locator('[data-pagination]')
    for number, jump in [(3, False), (2, False), (3, True), (1, True), (2, False)]:
        main.evaluate('s => s.scrollTop = s.scrollHeight')
        if jump:
            pager.locator('[aria-current=page]').tap()
            field = pager.get_by_role('textbox')
            field.fill(str(number))
        feed.evaluate("""pane => {
          const anchor = pane.querySelector('[data-pagination-anchor]'), s = pane.closest('main');
          const old = anchor.querySelector('[data-masonry-id]');
          const frames = window.turnFrames = [];
          function tick() {
            const inset = anchor.getBoundingClientRect().top - s.getBoundingClientRect().top;
            frames.push(Math.round(inset));
            if (old.isConnected) requestAnimationFrame(tick);
            else frames.done = true;
          }
          tick();
        }""")
        if jump:
            field.press('Enter')
        else:
            pager.get_by_role('button', name=f'第 {number} 页').tap()
        feed.locator(f'[data-masonry-id="{(number + 1) * 1000}"]').wait_for()
        page.wait_for_function('window.turnFrames.done')
        insets = page.evaluate('window.turnFrames')
        check(tier, f'gallery page {number} (jump={jump}) swaps at the anchor without a reversal',
              insets[0] < 0 and abs(insets[-1] - 8) <= 1 and all(b >= a for a, b in zip(insets, insets[1:])), insets)

    page.route(lambda url: unwrap(url, base).path.endswith('/search/images') and 'page=4' in unwrap(url, base).query,
               lambda route: route.fulfill(json={'images': [image_record(5000)], 'total': 151}))
    pager.get_by_role('button', name='第 4 页').tap()
    feed.locator('[data-masonry-id="5000"]').wait_for()
    pager.get_by_role('button', name='第 2 页').tap()
    feed.locator('[data-masonry-id="3000"]').wait_for()
    inset = feed.locator('[data-pagination-anchor]').evaluate("""a =>
      a.getBoundingClientRect().top - a.closest('main').getBoundingClientRect().top""")
    check(tier, 'a short page can return to a full page at its anchor', abs(inset - 8) <= 1, inset)

    # The floating home tabs are outside the page scroller. The gallery must
    # yield even if the reader switches tabs before its glide finishes.
    page.set_viewport_size({'width': 390, 'height': 844})
    main.evaluate('s => s.scrollTop = s.scrollHeight')
    pager.get_by_role('button', name='第 3 页').tap()
    page.locator('nav[aria-label="首页导航"] [data-tab=forum]').tap()
    main.locator('[data-tab-pane=forum][data-tab-pane-active]').wait_for()
    page.wait_for_function("!document.querySelector('[data-tab-pane-leaving], [data-tab-pane=home-feed] .paging-dim')")
    check(tier, 'switching to the forum takes over the gallery glide', main.evaluate('s => s.scrollTop') == 0)


def main():
    base, fixtures_url, rest = parse_runner_args()
    output = output_dir('motion-regression')
    proxy = FixtureProxy(base, fixtures_url)
    springs = load_spring_durations()
    base_roles = tuple(springs[role] for role in REQUIRED_ROLES)
    results, failures = [], []

    def check(tier, name, ok, detail=''):
        entry = {'tier': tier, 'check': name, 'passed': bool(ok), 'detail': detail}
        results.append(entry)
        if not ok:
            failures.append(entry)
        suffix = f' — {detail}' if detail and not ok else ''
        print(f"{'ok  ' if ok else 'FAIL'} [{tier}] {name}{suffix}", flush=True)

    def run_tier(browser, motion, speed, scale):
        tier = f'{motion}/{speed}'
        if tier == 'standard/default':
            check_splash(browser, base, proxy, tier, check)
            icon, entries = quick_entry(browser, base, proxy)
            check(tier, 'quick entry fades the icon in once and the cover out once when the page is presented',
                  icon and sorted(entries) == ['fade', 'fadeIn', 'pageIn'], entries)

        fe, fs, de, ds, se, ss, ly = (round(v * scale) for v in base_roles)
        context = new_context(browser, base, proxy, motion, speed)
        try:
            page = context.new_page()
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))

            page.goto(base + '/')
            page.wait_for_timeout(2500)
            lists = page.evaluate(TRANSITIONS, ['nav .transition-ui', ''])
            ink = ['color', 'background-color', 'border-color', 'box-shadow', 'opacity']
            travel = ['transform', 'translate', 'scale', 'rotate']
            check(tier, 'transition-ui ink on FastEffects', lists and all(near(lists.get(p), fe) for p in ink), lists)
            if scale:
                check(tier, 'transition-ui travel on FastSpatial', all(near(lists.get(p), fs) for p in travel), lists)
            else:
                check(tier, 'transition-ui travel dropped under off', not any(p in lists for p in travel), lists)
            for selector, expected in (('a[aria-label="PicPony 首页"]', fe), ('[role=tab]', de)):
                lists = page.evaluate(TRANSITIONS, [selector, ''])
                check(
                    tier,
                    f'focus ring on spring effects: {selector}',
                    lists and near(lists.get('box-shadow'), expected),
                    lists,
                )

            page.mouse.move(5, 890)

            # Header logo animation trigger area must match the enclosing <Link>'s full clickable
            # hit box (including the top/bottom touch-size band outside `.logo-mask`).
            logo_link = page.locator('a[aria-label="PicPony 首页"]').first
            link_box = logo_link.bounding_box()
            mask_box = logo_link.locator('.logo-mask').first.bounding_box()
            top_y = link_box['y'] + 2
            bottom_y = link_box['y'] + link_box['height'] - 2
            mid_x = link_box['x'] + link_box['width'] / 2
            in_padding_band = (top_y < mask_box['y']) and (bottom_y > mask_box['y'] + mask_box['height'])
            page.mouse.move(mid_x, top_y)
            if motion == 'standard':
                page.wait_for_function(
                    '() => Boolean(document.querySelector(\'a[aria-label="PicPony 首页"] .logo-trace[data-shown]\'))',
                    timeout=5000,
                )
                shown_top = True
                page.mouse.move(mid_x, bottom_y)
                page.wait_for_timeout(100)
                shown_bottom = page.evaluate(
                    '() => Boolean(document.querySelector(\'a[aria-label="PicPony 首页"] .logo-trace[data-shown]\'))'
                )
                page.mouse.move(5, 890)
                page.wait_for_function(
                    '() => !document.querySelector(\'a[aria-label="PicPony 首页"] .logo-trace[data-shown]\')',
                    timeout=5000,
                )
                cleared = True
                check(
                    tier,
                    'header logo trace trigger matches full clickable link box',
                    in_padding_band and shown_top and shown_bottom and cleared,
                    {'link': link_box, 'mask': mask_box, 'top': shown_top, 'bottom': shown_bottom, 'cleared': cleared},
                )
            else:
                page.wait_for_timeout(200)
                shown = page.evaluate(
                    '() => Boolean(document.querySelector(\'a[aria-label="PicPony 首页"] .logo-trace[data-shown]\'))'
                )
                page.mouse.move(5, 890)
                check(
                    tier,
                    'header logo trace stays inactive below standard tier',
                    in_padding_band and not shown,
                    {'link': link_box, 'mask': mask_box, 'shown': shown},
                )

            items = capture(page, lambda: page.get_by_role('link', name='图片 #2000').first.hover(), 500)
            got = durations(items, lambda a: 'media-hover-scrim' in a['cls'])
            check(tier, 'gallery hover scrim on FastEffects', got == ([fe] if scale else []), got)

            # Open an image detail overlay from the gallery and verify light/dark switching plays
            # the View Transition reveal while settled on `detail-idle` (both overlay and direct).
            theme_toggle = page.locator('header[data-app-bar] button[aria-label*="切换为"]').first

            def check_detail_theme_reveal(label):
                before_dark = page.evaluate('() => document.documentElement.classList.contains("dark")')
                items = capture(page, lambda: theme_toggle.click(), 900)
                after_dark = page.evaluate('() => document.documentElement.classList.contains("dark")')
                page.wait_for_function('() => !document.documentElement.hasAttribute("data-theme-vt")', timeout=5000)
                vt_names = [
                    a['name']
                    for a in items
                    if a['pseudo'] == '::view-transition-new(root)' and a['name'].startswith('theme-circular-reveal-')
                ]
                vt_durs = durations(
                    items,
                    lambda a: a['pseudo'] == '::view-transition-new(root)'
                    and a['name'].startswith('theme-circular-reveal-'),
                )
                if not scale:
                    ok = (after_dark != before_dark) and not vt_names
                elif motion == 'reduced':
                    ok = (after_dark != before_dark) and len(vt_names) == 1 and len(vt_durs) == 1 and near(vt_durs[0], se)
                else:
                    ok = (after_dark != before_dark) and len(vt_names) == 1 and bool(vt_durs) and vt_durs[0] > 0
                check(tier, f'theme reveal on {label}', ok, {'before': before_dark, 'after': after_dark, 'vt': vt_durs})
                theme_toggle.click()
                page.wait_for_function(
                    '(want) => document.documentElement.classList.contains("dark") === want && !document.documentElement.hasAttribute("data-theme-vt")',
                    arg=before_dark,
                    timeout=5000,
                )

            page.get_by_role('link', name='图片 #2000').first.click()
            page.wait_for_function(
                '() => document.documentElement.dataset.imageHeroState === "detail-idle" && Boolean(document.querySelector("[data-image-detail-overlay]"))',
                timeout=10000,
            )
            page.wait_for_timeout(300)
            loops = gallery_loading_loops(page, motion)
            check(tier, 'covered gallery pauses loading loops', set(loops) == {'paused'}, loops)
            check_detail_theme_reveal('image detail overlay')
            for label, surface in [('收藏到…', page.get_by_role('dialog', name='收藏到…')),
                                   ('播放幻灯片', page.locator('.pic-lightbox'))]:
                button = page.locator(f'[data-image-detail-actions] button[aria-label="{label}"]')
                button.evaluate("""button => {
                  const stack = button.querySelector('svg > g');
                  const edge = stack.firstElementChild;
                  const rest = edge.getAttribute('d');
                  const fill = button.querySelector('clipPath circle');
                  const sample = window.__stack = {leaned: false, filled: false, reset: true};
                  const observer = new MutationObserver(() => {
                    const pose = stack.transform.baseVal[0]?.matrix;
                    sample.leaned ||= pose?.e < 0 && pose.f === -pose.e && edge.getAttribute('d') !== rest;
                    sample.filled ||= fill.r.baseVal.value > 0;
                    sample.reset = !pose && edge.getAttribute('d') === rest && !fill.r.baseVal.value;
                  });
                  observer.observe(button.querySelector('svg'), {subtree: true, attributeFilter: ['transform', 'd', 'r']});
                  window.__stopStack = () => observer.disconnect();
                }""")
                button.click()
                surface.wait_for()
                if motion == 'standard':
                    page.wait_for_function('window.__stack.filled && window.__stack.reset', timeout=3000)
                page.keyboard.press('Escape')
                surface.wait_for(state='hidden')
                pose = page.evaluate('() => { window.__stopStack(); return window.__stack; }')
                check(tier, f'{label} leans down-left, fills and returns to its outline',
                      pose == {'leaned': motion == 'standard', 'filled': motion == 'standard', 'reset': True}, pose)
            if tier == 'standard/default':
                # A direct /pic visit has no sequence. Press the actual gallery star, then
                # step away and back without remounting the action bar.
                # The index refresh after each write must reflect the same membership.
                saved = True

                def save_favourite(route):
                    nonlocal saved
                    saved = json.loads(route.request.post_data)['saved']
                    route.fulfill(json={'image_id': 2000, 'folder_ids': [1] if saved else [], 'favorited': saved})

                def favourites_index(route):
                    if saved:
                        route.fallback()
                        return
                    index = json.loads(proxy.lookup(route.request.url)['body'])
                    index['items'] = [row for row in index['items'] if row['image_id'] != 2000]
                    index['total'] = len(index['items'])
                    route.fulfill(json=index)

                page.route('**/me/favorites?*', favourites_index)
                page.route('**/me/favorites/2000', save_favourite)
                star = page.locator('[data-image-detail-overlay] button[aria-label="收藏"]').first
                star.click()
                page.locator('[data-image-detail-overlay] button[aria-label="收藏"][aria-pressed=false]').first.wait_for()
                check(tier, 'unfavourite starts the original falling star', page.locator('[data-icon-toss]').count() == 1)
                items = capture(page, star.click, 900)
                check(tier, 'favourite draws the star once', sum(a['name'] == 'reaction-fill' for a in items) == 1)
                for label, target in [('下一张', 2001), ('上一张', 2000)]:
                    step = page.get_by_role('button', name=label, exact=True).first
                    items = capture(page, step.click, 1400)
                    check(tier, f'no repeated fill on {label}', page.url.endswith(f'/pic/{target}')
                          and star.get_attribute('aria-pressed') == 'true'
                          and not any(a['name'] == 'reaction-fill' for a in items), page.url)
            page.keyboard.press('Escape')
            page.wait_for_function(
                '() => document.documentElement.dataset.imageHeroState === "gallery-idle" && !document.querySelector("[data-image-detail-overlay]")',
                timeout=10000,
            )
            page.wait_for_timeout(300)
            loops = gallery_loading_loops(page, motion)
            check(tier, 'visible gallery resumes loading loops', set(loops) == {'running'}, loops)

            items = capture(page, lambda: page.get_by_role('button', name='侧边栏仅显示图标').click(), 900)
            got = durations(items, lambda a: a['id'] == 'app-sidebar' and a['name'] in ('width', 'translate', 'margin-right'))
            check(tier, 'docked drawer on layout spring', got == ([ly] if scale else []), got)
            page.wait_for_timeout(500)

            page.goto(base + '/search?q=pony')
            page.wait_for_timeout(2000)
            lists = page.evaluate(TRANSITIONS, ['.m3-field > fieldset', '::after'])
            check(tier, 'field focus indicator on FastEffects', lists is None or near(lists.get('opacity'), fe), lists)
            search = page.get_by_role('button', name='以图搜图', exact=True).first
            items = capture(page, search.click, 950)
            got = durations(items, lambda a: a['name'] == 'search-glyph-sheen')
            check(tier, 'image search glints only with standard feedback', got == ([fs] if motion == 'standard' else []), got)

            page.goto(base + '/about', wait_until='networkidle')
            # Keep the system clipboard untouched. Resolve the second request first, then
            # refuse a retry: only the current successful card should draw a check.
            page.evaluate("""() => {
              window.__copies = [];
              Object.defineProperty(navigator, 'clipboard', {value: {
                writeText: text => new Promise((ok, fail) => window.__copies.push({text, ok, fail})),
              }});
              document.execCommand = () => false;
            }""")
            community = page.locator('[data-qr-tone=community] button')
            patron = page.locator('[data-qr-tone=patron] button')
            community.click()
            patron.click()
            check(tier, 'copy press does not imply success', not page.locator('.copy-glyph[data-copied]').count())
            items = capture(page, lambda: page.evaluate("() => { __copies[1].ok(); __copies[0].ok(); }"), 800)
            got = durations(items, lambda a: a['name'] == 'copy-check')
            check(tier, 'only the latest copy draws a check',
                  got == ([ds] if motion == 'standard' else [])
                  and patron.locator('[data-copied]').count() == 1 and not community.locator('[data-copied]').count(), got)
            patron.click()
            items = capture(page, lambda: page.evaluate("() => __copies[2].fail()"), 550)
            check(tier, 'failed retry restores paper, not success',
                  not page.locator('.copy-glyph[data-copied]').count() and not any(a['name'] == 'copy-check' for a in items))

            # Both arrows are one cloud apart *after* the growth of the success cutout.
            page.locator('#app-sidebar a[href="/upload"]').click()
            page.wait_for_url(base + '/upload')
            page.wait_for_timeout(850)
            upload = page.locator('#app-sidebar a[href="/upload"] svg:has([id^=upload-path-])')
            pitch = upload.evaluate("""svg => {
              const [first, second] = svg.querySelectorAll(':scope > g use');
              const dy = second.getBoundingClientRect().top - first.getBoundingClientRect().top;
              return dy * svg.viewBox.baseVal.height / svg.getBoundingClientRect().height;
            }""")
            check(tier, 'upload arrows keep the same pitch at full size', abs(pitch - 16) < 0.01, pitch)

            page.goto(base + '/pic/1000')
            page.wait_for_timeout(3000)
            check_detail_theme_reveal('direct image detail page')
            report = page.get_by_role('button', name='举报').first
            if scale:
                page.evaluate(CAPTURE_START, 700)
                report.click()
                samples = page.evaluate(SAMPLE, '[role=dialog] > div, [role=dialog]')
                page.wait_for_function('() => window.__cap.done')
                items = page.evaluate('() => window.__cap.list')
                opacity = [s[0] for s in samples]
                check(tier, 'modal opacity monotonic', all(b >= a - 1e-3 for a, b in zip(opacity, opacity[1:])), opacity[:6])
                check(tier, 'modal never scales past 1', max((s[1] for s in samples), default=1) <= 1.0005)
            else:
                items = capture(page, lambda: report.click(), 700)
            # A settings toast can leave while the report dialog is moving. Measure its panel and scrim only.
            got = durations(items, lambda a: a['type'] == 'Animation' and a['modal'])
            check(
                tier,
                'modal enters on surfaceArrival (DefaultEffects + DefaultSpatial)',
                got == (sorted({de, ds}) if scale else []),
                got,
            )
            page.wait_for_timeout(700)
            items = capture(page, lambda: page.keyboard.press('Escape'), 700)
            got = durations(items, lambda a: a['type'] == 'Animation' and a['modal'])
            check(tier, 'modal exits on DefaultEffects', got == ([de] if scale else []), got)
            page.wait_for_timeout(500)

            items = capture(page, lambda: page.locator('main img[alt="图片 #1000"]').first.click(), 1200)
            got = durations(items, lambda a: 'yarl__root' in a['cls'] or a['name'] == 'm3-lightbox-in')
            check(tier, 'lightbox enters on SlowEffects + SlowSpatial', got == (sorted({se, ss}) if scale else []), got)
            page.wait_for_timeout(700)
            items = capture(page, lambda: page.keyboard.press('Escape'), 1200)
            got = durations(items, lambda a: 'yarl__root' in a['cls'])
            check(tier, 'lightbox exits on DefaultEffects', got == ([de] if scale else []), got)

            # Look inside the live SVG: a ripple or a menu animation is not glyph feedback.
            share = page.locator('[data-image-detail-actions] button[aria-label="分享"]').first
            share.evaluate("""button => {
              const parts = button.querySelectorAll('svg > g > path');
              window.__fold = [];
              const observer = new MutationObserver(() => {
                const pose = Array.from(parts, arm => arm.transform.baseVal[0]?.angle ?? 0);
                if (Math.abs(pose[0]) > Math.abs(window.__fold[0] ?? 0)) window.__fold = pose;
              });
              for (const arm of parts) observer.observe(arm, {attributeFilter: ['transform']});
            }""")
            share.click()
            page.wait_for_timeout(750)
            fold = page.evaluate('window.__fold')
            moved = len(fold) == 2 and 0 < fold[0] <= 11 and fold[0] == -fold[1]
            reset = share.locator('svg [transform]').count() == 0
            check(tier, 'share folds around its hub then resets', reset and (moved if motion == 'standard' else not fold), fold)

            page.goto(base + '/pic/2000')
            page.wait_for_timeout(3500)
            fills = page.evaluate("() => document.getAnimations().filter(a => a.animationName === 'reaction-fill').length")
            check(tier, 'no fill for a picture that loads favourited', fills == 0, fills)

            def like_route(route):
                want = json.loads(route.request.post_data or '{}').get('liked')
                if want:
                    route.fulfill(status=200, content_type='application/json', body=json.dumps({'liked': True, 'like_count': 1}))
                else:
                    route.fulfill(
                        status=500,
                        content_type='application/json',
                        body=json.dumps({'error': {'code': 'FIXTURE', 'message': 'fixture failure'}}),
                    )

            page.route('**/me/forum/posts/1/like', like_route)
            page.goto(base + '/forum/1')
            page.wait_for_timeout(3000)
            like = page.get_by_role('button', name='点赞').first
            items = capture(page, lambda: like.click(), 900)
            got = durations(items, lambda a: a['name'] == 'reaction-fill')
            check(tier, 'like press plays the fill once', got == [fs], got)
            page.wait_for_timeout(300)
            # A rejected write may retract the falling copy before the next frame.
            # Observe the viewport layer at insertion, not the icon slot or the press ripple.
            like.evaluate("""button => {
              window.__dropPath = null;
              const original = button.querySelector('svg').getBoundingClientRect();
              const observer = new MutationObserver(() => {
                const copy = document.querySelector('[data-icon-toss]');
                if (!copy) return;
                observer.disconnect();
                const frames = copy.getAnimations()[0].effect.getKeyframes();
                const ys = frames.map(frame => new DOMMatrix(frame.transform).m42);
                window.__dropPath = {
                  aligned: Math.abs(parseFloat(copy.style.left) - original.left) < 1 &&
                    Math.abs(parseFloat(copy.style.top) - original.top) < 1,
                  rises: Math.min(...ys) < 0,
                  falls: ys[ys.length - 1] + original.top >= innerHeight,
                };
              });
              observer.observe(document.body, {childList: true});
              window.__stopDropProbe = () => observer.disconnect();
            }""")
            items = capture(page, lambda: like.click(), 900)
            got = [a for a in items if a['name'] == 'reaction-fill']
            check(tier, 'no fill when a failed un-like restores the thumb', not got, got)
            path = page.evaluate('() => { window.__stopDropProbe(); return window.__dropPath; }')
            expected = {'aligned': True, 'rises': True, 'falls': True} if motion == 'standard' else None
            check(tier, 'un-like drops the icon past the viewport and cancels on refusal',
                  path == expected and not page.locator('[data-icon-toss]').count(), path)

            if speed == 'default':
                page.goto(base + '/shop', wait_until='networkidle')
                cart = page.get_by_role('button', name='加入购物车', exact=True).first
                cart.click()
                cart.click()
                # Do not mistake either earlier impulse for the final successful add.
                page.wait_for_timeout(650)
                cart.evaluate("""button => {
                  window.__cart = button.querySelector('svg');
                  window.__drop = false;
                  const observer = new MutationObserver(() => {
                    if (!window.__cart.querySelector('g > path[transform]')) return;
                    window.__drop = true;
                    observer.disconnect();
                  });
                  observer.observe(window.__cart.querySelector('g > path'), {attributeFilter: ['transform']});
                }""")
                cart.click()
                full = page.get_by_role('button', name='已达库存上限', exact=True).first
                full.wait_for()
                page.wait_for_timeout(650)
                result = full.evaluate("""b => ({
                  same: b.querySelector('svg') === window.__cart, moved: window.__drop,
                  clean: !b.querySelector('svg [transform]'), disabled: b.disabled
                })""")
                check(tier, 'last cart item retains its glyph and settles',
                      result == {'same': True, 'moved': motion == 'standard', 'clean': True, 'disabled': True}, result)

            if tier == 'standard/default':
                # A gallery reselect resumes page 2. Its fixed href must not warm page 1.
                reads = []
                page.on('request', lambda req: reads.append(unwrap(req.url, base).path))
                page.goto(base + '/?page=2', wait_until='networkidle')
                page.locator('#app-sidebar a[href="/"]').hover()
                page.wait_for_timeout(250)  # Past the hover intent delay.
                check(tier, 'gallery reselect does not fetch the first-page banner',
                      not any(path.endswith('/images/featured') for path in reads))

                # The flight origin is stable even when the crop below it moves.
                page.goto(base + '/?tab=forum', wait_until='networkidle')
                post = page.locator('[data-tab-pane=forum] a[href="/forum/1"]').first
                post.hover()
                post.click()
                flight = page.locator('[data-forum-transform]').first
                host = flight.evaluate("""el => el.parentElement ===
                  document.querySelector('[data-route-crossfade-window]').parentElement""")
                check(tier, 'forum flight is a sibling of the moving crop', host)
                flight.wait_for(state='detached')

            check(tier, 'no page errors', not errors, errors[:3])
        finally:
            context.close()

        context = new_context(browser, base, proxy, motion, speed, width=390)
        try:
            page = context.new_page()
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.goto(base + '/')
            page.wait_for_timeout(2500)
            if tier == 'standard/default':
                logo = page.locator('a[aria-label="PicPony 首页"]')
                trace = logo.locator('.logo-trace[data-shown]')
                logo.tap()
                trace.wait_for(state='attached', timeout=5000)
                # Only some engines focus a tapped link. A swipe should not need to move focus.
                focused = logo.evaluate('el => el === document.activeElement')
                main = page.locator('main.app-scroller')
                main.dispatch_event('pointerdown', {'pointerType': 'touch'})
                main.dispatch_event('pointercancel', {'pointerType': 'touch'})
                check(tier, 'swiping outside the header logo clears its trace without moving focus',
                      not trace.count() and logo.evaluate('el => el === document.activeElement') == focused)
                logo.tap()
                check(tier, 'tapping the header logo again shows the trace', trace.count() == 1)
                logo.dispatch_event('pointerdown', {'pointerType': 'touch'})
                logo.dispatch_event('pointercancel', {'pointerType': 'touch'})
                check(tier, 'cancelling a touch on the header logo clears its trace', not trace.count())
            drawer = page.locator('#app-sidebar')
            if motion == 'reduced':
                pose = drawer.evaluate("""el => {
                    const style = getComputedStyle(el);
                    return [parseFloat(style.translate), Number(style.opacity), el.inert];
                }""")
                check(tier, 'closed drawer is just 8px away, transparent and inert', pose == [-8, 0, True], pose)
            items = capture(page, lambda: page.locator('header button').first.click(), 900)
            got = durations(items, lambda a: a['id'] == 'app-sidebar' or 'z-drawer-scrim' in a['cls'])
            check(
                tier,
                'phone drawer uses short effects travel under reduced, spatial travel under standard',
                got == (sorted({de, ds}) if motion == 'standard' else [de] if scale else []),
                got,
            )
            page.wait_for_timeout(500)
            page.screenshot(path=str(output / f'phone-drawer-{motion}-{speed}.png'))
            items = capture(page, lambda: page.keyboard.press('Escape'), 900)
            got = durations(items, lambda a: a['id'] == 'app-sidebar' or 'z-drawer-scrim' in a['cls'])
            check(
                tier,
                'phone drawer and scrim close on FastEffects + DefaultEffects',
                got == (sorted({fe, de}) if scale else []),
                got,
            )
            forum = page.locator('nav[aria-label="首页导航"] [data-tab=forum]')
            items = capture(page, forum.tap, 800)
            got = [a['dur'] for a in items if a['homeGlyph'] and a['name'] == 'clip-path']
            # Capture starts before the tap. Read the final clip after the actual
            # transition, not while a slow spring is still overshooting 100%.
            shown = forum.locator('.home-tab-glyph > svg').evaluate_all("""async els => {
              const clips = els.flatMap(el => el.getAnimations()).filter(a => a.transitionProperty === 'clip-path');
              await Promise.all(clips.map(a => a.finished));
              return els.map(el => getComputedStyle(el).clipPath);
            }""")
            check(tier, 'both home glyphs exchange their outline and fill',
                  got == ([ds] * 4 if motion == 'standard' else []) and len(shown) == 2
                  and '100%' in shown[0] and '100%' not in shown[1], [got, shown])

            if tier == 'standard/default':
                page.locator('main [data-forum-row="1"]').tap()
                layout = """card => {
                  const body = card.querySelector('.bbcode-content').getBoundingClientRect();
                  return [body.width, Math.round(body.top - card.getBoundingClientRect().top)];
                }"""
                copy = page.locator('[data-forum-transform] [role=article]')
                before = copy.evaluate(layout)
                copy.wait_for(state='detached')
                after = page.locator('main [data-forum-card]').evaluate(layout)
                check(tier, 'phone thread keeps its body width and offset at handoff', before == after, [before, after])

            # The gallery tab row is the anchor. Adding a card above it changes scrollTop,
            # not the position of the target just tapped. Only the first feed page has one.
            main = page.locator('main.app-scroller')
            row = main.get_by_role('tablist', name='图库视图')
            banner = main.locator('[data-sidebar-banner]')
            feed = row.get_by_role('tab', name='全部', exact=True)
            discussed = row.get_by_role('tab', name='本站讨论', exact=True)
            page.goto(base + '/?page=2', wait_until='networkidle')
            main.evaluate('el => el.scrollTop = 12')
            for tab, url in [(discussed, '/?view=discussed'), (feed, '/?page=2')]:
                items = capture(page, tab.tap, 1000)
                check(tier, f'no featured card on {url}', page.url == base + url and not banner.count()
                      and not any(a['featured'] for a in items) and abs(main.evaluate('el => el.scrollTop') - 12) < 2)

            response = page.goto(base + '/?view=discussed', wait_until='networkidle')
            check(tier, 'direct discussion has no featured card or placeholder',
                  'data-sidebar-banner' not in response.text() and not banner.count())
            main.locator('[data-tab-pane=home-discussed] [data-masonry-id]').first.wait_for()
            main.evaluate('el => el.scrollTop = 12')
            top = row.bounding_box()['y']
            for tab, opening in [(feed, True), (discussed, False)]:
                view = 'feed' if opening else 'discussion'
                items = capture(page, tab.tap, 1000)
                tracks = {a['name']: a['dur'] for a in items if a['featured']}
                expected = {'opacity': de if opening else fe} if scale else {}
                if motion == 'standard':
                    expected['clip-path'] = ly
                check(tier, f'{view} featured card motion', tracks == expected, tracks)
                after = row.bounding_box()['y']
                check(tier, f'{view} keeps the tab row in place',
                      page.url == base + ('/' if opening else '/?view=discussed')
                      and banner.count() == int(opening) and abs(after - top) < 2, [page.url, top, after])

            if tier == 'standard/default':
                # Reopen without a seed. The heading must not follow the skeleton offscreen
                # when an empty/filtered image removes the slot before the reveal ends.
                def featured(url):
                    return unwrap(url, base).path.endswith('/images/featured')

                held = []
                page.route(featured, lambda route: held.append(route))
                page.goto(base + '/?view=discussed', wait_until='networkidle')
                before = row.bounding_box()['y']
                with page.expect_request(lambda request: featured(request.url)):
                    feed.tap()
                banner.wait_for()
                held.pop().fulfill(json={'image': None, 'interactions': []})
                banner.wait_for(state='detached')
                page.wait_for_function("!document.querySelector('[data-tab-pane-leaving]')")
                after = row.bounding_box()['y']
                check(tier, 'empty recommendation preserves the gallery row', abs(after - before) < 2, [before, after])
                page.unroute(featured)

            if speed == 'default':
                check_page_end(page, base, tier, check)
                check_cold_thread_end(page, base, proxy, tier, check)
            if tier == 'standard/default':
                check_reply_restore(page, base, tier, check)
                check_paging(page, base, tier, check)
                check_gallery_turn(page, base, tier, check)
            check(tier, 'no page errors during touch and route checks', not errors, errors[:3])
        finally:
            context.close()

    with sync_playwright() as playwright:
        with launch_browser(playwright) as browser:
            only = [arg for arg in rest if '/' in arg]
            for motion, speed, scale in TIERS:
                if only and f'{motion}/{speed}' not in only:
                    continue
                try:
                    run_tier(browser, motion, speed, scale)
                except Exception as error:
                    check(f'{motion}/{speed}', 'tier ran to completion', False, str(error)[:300])

    report_path = output / 'motion-results.json'
    report_path.write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding='utf-8')
    print(f'{len(results)} motion checks, {len(failures)} failed; report: {report_path}', flush=True)
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())

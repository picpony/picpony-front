"""Motion regression against the production build and local API fixtures.

Run with `bun run test:motion` (`tests/browser/run.mjs --motion`).
Expected durations are derived directly from `app/globals.css` `--motion-base-spring-*` tokens
multiplied by each tier's speed scale.
"""
import json
import re
import sys

from playwright.sync_api import sync_playwright

from fixtures import ADMIN_USER, FixtureProxy, create_context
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
        homeGlyph: Boolean(el?.closest('.home-tab-glyph')),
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


def durations(items, predicate):
    return sorted({a['dur'] for a in items if predicate(a)})


def new_context(browser, base, proxy, motion, speed, width=1440):
    return create_context(
        browser,
        base,
        route_handler=proxy,
        width=width,
        height=900,
        motion=motion,
        motion_speed=speed,
        entrance_motion='off',
        reduced_motion='no-preference',
        user=ADMIN_USER,
        cookies={'motion': motion, 'motionSpeed': speed, 'entranceMotion': 'off'},
    )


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
            check_detail_theme_reveal('image detail overlay')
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
            got = durations(items, lambda a: a['type'] == 'Animation' and 'ripple' not in a['cls'])
            check(
                tier,
                'modal enters on surfaceArrival (DefaultEffects + DefaultSpatial)',
                got == (sorted({de, ds}) if scale else []),
                got,
            )
            page.wait_for_timeout(700)
            items = capture(page, lambda: page.keyboard.press('Escape'), 700)
            got = durations(items, lambda a: a['type'] == 'Animation' and 'ripple' not in a['cls'])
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

            check(tier, 'no page errors', not errors, errors[:3])
        finally:
            context.close()

        context = new_context(browser, base, proxy, motion, speed, width=390)
        try:
            page = context.new_page()
            page.goto(base + '/')
            page.wait_for_timeout(2500)
            items = capture(page, lambda: page.locator('header button').first.click(), 900)
            got = durations(items, lambda a: a['id'] == 'app-sidebar' or 'z-drawer-scrim' in a['cls'])
            check(
                tier,
                'phone drawer and scrim open on DefaultSpatial + DefaultEffects',
                got == (sorted({de, ds}) if scale else []),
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
            shown = forum.locator('.home-tab-glyph > svg').evaluate_all("els => els.map(el => getComputedStyle(el).clipPath)")
            check(tier, 'both home glyphs exchange their outline and fill',
                  got == ([ds] * 4 if motion == 'standard' else []) and len(shown) == 2
                  and '100%' in shown[0] and '100%' not in shown[1], [got, shown])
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

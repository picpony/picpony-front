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

LIFT = """(ms) => new Promise((resolve) => {
  const button = [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === '点赞');
  const out = [];
  const t0 = performance.now();
  button.click();
  const f = () => {
    const group = button.querySelector('svg g');
    out.push(group ? group.getAttribute('transform') : null);
    if (performance.now() - t0 < ms) requestAnimationFrame(f);
    else resolve(out);
  };
  f();
})"""


def lift_angles(samples):
    """The angle of every frame the thumb was turned by, and whether it came back to rest."""
    angles = [float(re.search(r'rotate\\(([-\\d.]+)', s).group(1)) for s in samples if s]
    return angles, samples[-1] is None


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
            items = capture(page, lambda: page.get_by_role('link', name='图片 #2000').first.hover(), 500)
            got = durations(items, lambda a: 'media-hover-scrim' in a['cls'])
            check(tier, 'gallery hover scrim on FastEffects', got == ([fe] if scale else []), got)

            items = capture(page, lambda: page.get_by_role('button', name='侧边栏仅显示图标').click(), 900)
            got = durations(items, lambda a: a['id'] == 'app-sidebar' and a['name'] in ('width', 'translate', 'margin-right'))
            check(tier, 'docked drawer on layout spring', got == ([ly] if scale else []), got)
            page.wait_for_timeout(500)

            page.goto(base + '/search?q=pony')
            page.wait_for_timeout(2000)
            lists = page.evaluate(TRANSITIONS, ['.m3-field > fieldset', '::after'])
            check(tier, 'field focus indicator on FastEffects', lists is None or near(lists.get('opacity'), fe), lists)

            page.goto(base + '/pic/1000')
            page.wait_for_timeout(3000)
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

            page.goto(base + '/pic/2000')
            page.wait_for_timeout(3500)
            fills = page.evaluate("() => document.getAnimations().filter(a => a.animationName === 'reaction-fill').length")
            check(tier, 'no fill for a picture that loads favourited', fills == 0, fills)
            next_button = page.get_by_role('button', name='下一张')
            if next_button.count():
                items = capture(page, lambda: next_button.first.click(), 1500)
                got = [a for a in items if a['name'] == 'reaction-fill']
                check(tier, 'no fill walking to a favourited neighbour', not got, got)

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
            angles, at_rest = lift_angles(page.evaluate(LIFT, 900))
            plays = motion == 'standard'
            check(
                tier,
                'like press lifts the thumb about its bottom-left corner and settles back',
                (min(angles) < 0 if angles else False) == plays and at_rest,
                angles[:6],
            )
            page.wait_for_timeout(300)
            angles, at_rest = lift_angles(page.evaluate(LIFT, 900))
            check(
                tier,
                'un-like press lifts the thumb again',
                (min(angles) < 0 if angles else False) == plays and at_rest,
                angles[:6],
            )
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

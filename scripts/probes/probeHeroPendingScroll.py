"""Scroll while a picture is opening and its detail record has not arrived yet.

Reproduces the "opening, detail still loading, scrolling drops frames" report and measures rAF
gaps, long tasks, compositor main-thread scroll reasons, and early detail-body reveal.

Run: `bun run build && bun run perf:hero-pending` (`--cpu=4`)
"""
import json
import math
import pathlib
import statistics
import sys

_BROWSER_LIB = pathlib.Path(__file__).resolve().parents[2] / 'tests' / 'browser' / 'lib'
if str(_BROWSER_LIB) not in sys.path:
    sys.path.insert(0, str(_BROWSER_LIB))

from playwright.sync_api import expect, sync_playwright
from fixtures import GalleryFixtures, THUMB, USER, create_context
from runtime import launch_browser, parse_runner_args


class SafeFixtures(GalleryFixtures):
    def __init__(self, base, fixtures_url, **kwargs):
        super().__init__(base, fixtures_url, **kwargs)
        self.misses = set()

    def __call__(self, route):
        try:
            super().__call__(route)
        except Exception:
            self.misses.add(route.request.url[:120])
            try:
                route.fulfill(status=404, body='')
            except Exception:
                pass


def swipe(cdp, page, x, y, distance=420, steps=14):
    """A real touch fling: finger moves up `distance` px over ~steps*8ms and lifts."""
    cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': x, 'y': y}]})
    for step in range(1, steps + 1):
        cdp.send(
            'Input.dispatchTouchEvent',
            {'type': 'touchMove', 'touchPoints': [{'x': x, 'y': y - distance * step / steps}]},
        )
        page.wait_for_timeout(8)
    cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})


RECORDER = """() => {
  window.__p = {frames: [], tasks: [], marks: []};
  window.__rec = false;
  const f = t => { if (window.__rec) window.__p.frames.push(t); requestAnimationFrame(f); };
  requestAnimationFrame(f);
  new PerformanceObserver(l => { if (window.__rec) for (const e of l.getEntries())
    window.__p.tasks.push(Math.round(e.duration)); }).observe({type: 'longtask'});
  new MutationObserver(() => { if (window.__rec) window.__p.marks.push(
    [Math.round(performance.now()), document.documentElement.dataset.imageHeroState]); })
    .observe(document.documentElement, {attributes: true, attributeFilter: ['data-image-hero-state']});
}"""

STATE = """() => {
  const stage = document.querySelector('[data-image-hero-stage-scroll]');
  const route = document.querySelector('[data-image-hero-surface-id] .image-detail-overlay-scroll');
  const overlay = route && route.closest('[data-image-detail-overlay]');
  const body = document.querySelector('[data-image-hero-surface-id] [data-image-detail-reveal="body"]');
  return {
    phase: document.documentElement.dataset.imageHeroState,
    stageRange: stage ? stage.scrollHeight - stage.clientHeight : null,
    stageTop: stage ? Math.round(stage.scrollTop) : null,
    routeRange: route ? route.scrollHeight - route.clientHeight : null,
    routeTop: route ? Math.round(route.scrollTop) : null,
    routeVisible: overlay ? getComputedStyle(overlay).visibility : null,
    bodyText: body ? body.innerText.length : 0,
  };
}"""


def quantile(values, p):
    values = sorted(values)
    return round(values[min(len(values) - 1, math.ceil(len(values) * p) - 1)], 1) if values else 0


def summarize(page, label):
    log = page.evaluate('window.__rec=false;window.__p')
    gaps = [b - a for a, b in zip(log['frames'], log['frames'][1:])]
    over = sum(g > 25 for g in gaps)
    print(
        json.dumps(
            {
                'case': label,
                'frames': len(gaps),
                'medianMs': round(statistics.median(gaps), 1) if gaps else 0,
                'p95Ms': quantile(gaps, 0.95),
                'maxMs': quantile(gaps, 1),
                'gapsOver25ms': over,
                'longTasks': log['tasks'],
                'phases': log['marks'],
            }
        ),
        flush=True,
    )


def scroll_reasons(chunks):
    reasons = {}
    for ev in chunks:
        text = json.dumps(ev.get('args', {}))
        if 'main_thread_scrolling_reasons' in text or 'MainThreadScrollingReason' in text:
            reasons[text[:200]] = reasons.get(text[:200], 0) + 1
    return reasons


def run_case(browser, base, fixtures_url, width, touch, *, cpu, all_misses):
    fixtures = SafeFixtures(base, fixtures_url, hold_uploads=False, hold_details=True)
    context = create_context(
        browser,
        base,
        route_handler=fixtures,
        width=width,
        height=900,
        is_mobile=touch,
        has_touch=touch,
        reduced_motion='no-preference',
        motion='standard',
        user=USER,
        init_scripts=('globalThis.__HERO_PROBE__ = true;',),
    )
    page = context.new_page()
    page.set_default_timeout(15000)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    cdp = context.new_cdp_session(page)
    name = 'mobile' if touch else 'desktop'
    try:
        page.goto(base + '/user/1', wait_until='networkidle')
        expect(page.locator('[data-tab-pane-active] ' + THUMB)).to_have_count(12)
        page.evaluate(RECORDER)
        if touch:
            cdp.send('Emulation.setTouchEmulationEnabled', {'enabled': True, 'maxTouchPoints': 1})
            page.wait_for_timeout(50)
        cdp.send('Emulation.setCPUThrottlingRate', {'rate': cpu})
        page.wait_for_timeout(600)
        source = page.locator(f'[data-tab-pane-active] {THUMB}[data-image-hero-id="3001"]')
        chunks = []
        on_data = lambda e: chunks.extend(e['value'])
        cdp.on('Tracing.dataCollected', on_data)
        cdp.send(
            'Tracing.start',
            {
                'categories': 'toplevel,cc,input,benchmark,disabled-by-default-devtools.timeline.frame,devtools.timeline',
                'transferMode': 'ReportEvents',
            },
        )
        page.evaluate('window.__rec=true')
        source.locator('..').evaluate('n=>n.click()')
        page.wait_for_timeout(30)
        states = [page.evaluate(STATE)]
        cx, cy = width / 2, 600
        if touch:
            for _ in range(3):
                swipe(cdp, page, cx, cy)
                states.append(page.evaluate(STATE))
        else:
            page.mouse.move(cx, cy)
            for k in range(40):
                page.mouse.wheel(0, 50)
                page.wait_for_timeout(16)
                if k % 10 == 9:
                    states.append(page.evaluate(STATE))
        summarize(page, f'{name}-scroll-while-pending')
        done = []
        cdp.once('Tracing.tracingComplete', lambda _: done.append(1))
        cdp.send('Tracing.end')
        while not done:
            page.wait_for_timeout(50)
        cdp.remove_listener('Tracing.dataCollected', on_data)
        for s in states:
            print('   state', json.dumps(s))
        states_count = {}
        main_tasks = {}
        for ev in chunks:
            if ev.get('name') == 'PipelineReporter' and ev.get('ph') in ('b', 'X'):
                args = ev.get('args', {})
                reporter = args.get('chrome_frame_reporter') or args.get('frame_reporter') or {}
                st = reporter.get('state', '?')
                states_count[st] = states_count.get(st, 0) + 1
            if ev.get('ph') == 'X' and ev.get('dur', 0) > 8000 and ev.get('name') in (
                'FunctionCall',
                'Layout',
                'UpdateLayoutTree',
                'Paint',
                'EvaluateScript',
                'RunTask',
                'ThreadControllerImpl::RunTask',
                'TimerFire',
                'FireAnimationFrame',
                'EventDispatch',
                'PrePaint',
                'Commit',
                'Layerize',
            ):
                data = ev.get('args', {}).get('data', {})
                key = ev['name'] + ':' + str(data.get('functionName') or data.get('type') or '')
                main_tasks.setdefault(key, []).append(round(ev['dur'] / 1000))
        print('   frames', json.dumps(states_count))
        for k, v in sorted(main_tasks.items(), key=lambda kv: -sum(kv[1]))[:14]:
            print('   heavy', k, v[:8])
        for r, c in list(scroll_reasons(chunks).items())[:5]:
            print('   mainThreadReason', c, r)

        page.evaluate('window.__p={frames:[],tasks:[],marks:[]};window.__rec=true')
        fixtures.release_details()
        page.wait_for_function("document.documentElement.dataset.imageHeroState==='detail-idle'", polling='raf')
        summarize(page, f'{name}-release-to-idle')
        print('   final', json.dumps(page.evaluate(STATE)), 'errors', errors[:3])
        page.keyboard.press('Escape')
        page.wait_for_function("document.documentElement.dataset.imageHeroState==='gallery-idle'", polling='raf')

        # Early reveal: record held for 120ms only, i.e. lands mid-flight.
        fixtures.hold_details = True
        page.wait_for_timeout(500)
        early_id = 3008
        other = page.locator(f'[data-tab-pane-active] {THUMB}[data-image-hero-id="{early_id}"]')
        page.evaluate(
            """() => {
              window.__seen = null;
              window.__timeline = [];
              const t0 = performance.now();
              window.__t0 = t0;
              const tick = () => {
                const o = document.querySelector('[data-image-hero-surface-id]');
                const b = o && o.querySelector('[data-image-detail-reveal="body"]');
                const vis = o ? getComputedStyle(o).visibility : 'none';
                const text = b ? b.innerText.length : 0;
                const phase = document.documentElement.dataset.imageHeroState;
                const row = [Math.round(performance.now() - t0), phase, vis, text];
                const last = window.__timeline[window.__timeline.length - 1];
                if (!last || last[1] !== row[1] || last[2] !== row[2] || (last[3] > 20) !== (row[3] > 20)) {
                  window.__timeline.push(row);
                }
                if (!window.__seen && text > 20 && vis === 'visible') window.__seen = [row[0], phase];
                if (phase !== 'detail-idle' || !window.__seen) requestAnimationFrame(tick);
              };
              requestAnimationFrame(tick);
            }"""
        )
        other.locator('..').evaluate('n=>n.click()')
        page.wait_for_timeout(120)
        fixtures.release_details()
        page.wait_for_function("document.documentElement.dataset.imageHeroState==='detail-idle'", polling='raf')
        page.wait_for_function('window.__seen')
        print(
            json.dumps(
                {
                    'case': f'{name}-body-visible-at',
                    'value': page.evaluate('window.__seen'),
                    'timeline': page.evaluate('window.__timeline'),
                    'events': page.evaluate(
                        """(id) => [
                          ...performance.getEntriesByType('resource')
                            .filter(e => new RegExp('/images/' + id + '(\\\\?|$)').test(e.name))
                            .map(e => ['record', Math.round(e.responseEnd - window.__t0)]),
                          ...performance.getEntriesByType('mark')
                            .filter(e => e.startTime > window.__t0 && /early-reveal|body-publish|hero-phase/.test(e.name))
                            .map(e => [e.name, Math.round(e.startTime - window.__t0)]),
                        ]""",
                        early_id,
                    ),
                }
            ),
            flush=True,
        )
        page.keyboard.press('Escape')
        page.wait_for_function("document.documentElement.dataset.imageHeroState==='gallery-idle'", polling='raf')
    finally:
        all_misses.update(fixtures.misses)
        cdp.detach()
        context.close()


def main():
    runner = parse_runner_args()
    cpu = int(next((a.split('=', 1)[1] for a in runner.rest if a.startswith('--cpu=')), '4'))
    all_misses = set()
    with sync_playwright() as playwright:
        with launch_browser(playwright, args=['--enable-gpu-rasterization']) as browser:
            for width, touch in ((1440, False), (390, True)):
                run_case(browser, runner.base, runner.fixtures, width, touch, cpu=cpu, all_misses=all_misses)
    print('fixture misses', sorted(all_misses)[:10])


if __name__ == '__main__':
    main()

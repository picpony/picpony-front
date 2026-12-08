"""Where the main thread goes during a Hero open/close: every task over 40ms, broken into children.

Run: `bun run perf:hero-cost` (`--cpu=4 --mobile --scroll --close --pull --window=<markA>,<markB>`)
"""
import collections
import json
import pathlib
import sys

_BROWSER_LIB = pathlib.Path(__file__).resolve().parents[2] / 'tests' / 'browser' / 'lib'
if str(_BROWSER_LIB) not in sys.path:
    sys.path.insert(0, str(_BROWSER_LIB))

from playwright.sync_api import expect, sync_playwright
from fixtures import GalleryFixtures, THUMB, USER, create_context
from runtime import launch_browser, parse_runner_args

TRACKED_EVENTS = (
    'FunctionCall',
    'UpdateLayoutTree',
    'Layout',
    'Paint',
    'PrePaint',
    'Commit',
    'TimerFire',
    'FireAnimationFrame',
    'EventDispatch',
    'MajorGC',
    'MinorGC',
    'V8.GC_SCAVENGER',
    'ParseHTML',
    'Decode Image',
    'HitTest',
    'IntersectionObserverController::computeIntersections',
    'Document::updateStyle',
    'v8.compile',
    'v8.parseOnBackground',
    'EvaluateScript',
    'v8.run',
    'RunMicrotasks',
    'Layerize',
    'UpdateLayer',
    'ScrollLayer',
    'PaintImage',
    'Animation',
)


SUMMARY_EVENTS = ('Layout', 'UpdateLayoutTree', 'Paint', 'Layerize', 'Commit')


def dedupe_tasks(tasks):
    """Keep only outermost RunTask / ThreadControllerImpl::RunTask events per thread."""
    kept = []
    outer_end = {}
    for task in sorted(tasks, key=lambda e: (e.get('ts', 0), -e.get('dur', 0))):
        key = (task.get('pid'), task.get('tid'))
        ts = task.get('ts', 0)
        end = ts + task.get('dur', 0)
        if ts < outer_end.get(key, -1):
            outer_end[key] = max(outer_end[key], end)
            continue
        kept.append(task)
        outer_end[key] = end
    return kept


def analyse(events, label, window_arg=None):
    by_tid = collections.defaultdict(list)
    for ev in events:
        if ev.get('ph') == 'X':
            by_tid[(ev['pid'], ev['tid'])].append(ev)
    if not by_tid:
        print(label, 'no trace events collected')
        return
    main = max(by_tid.items(), key=lambda kv: sum(x.get('dur', 0) for x in kv[1] if x['name'] == 'FunctionCall'))[1]
    main.sort(key=lambda e: e['ts'])
    t0 = next((e['ts'] for e in events if e.get('name') == 'probe:press'), main[0]['ts'])
    tasks = dedupe_tasks(
        [e for e in main if e['name'] in ('RunTask', 'ThreadControllerImpl::RunTask') and e.get('dur', 0) > 40000]
    )
    print(label, 'tasks>40ms:', len(tasks))
    for task in tasks:
        kids = [e for e in main if task['ts'] < e['ts'] < task['ts'] + task['dur'] and e is not task]
        agg = collections.Counter()
        fn = collections.Counter()
        for kid in kids:
            if kid['name'] in TRACKED_EVENTS:
                agg[kid['name']] += kid.get('dur', 0)
            if kid['name'] == 'FunctionCall':
                d = kid.get('args', {}).get('data', {})
                fn[(d.get('functionName') or '?') + '@' + (d.get('url') or '').split('/')[-1][:24]] += kid.get('dur', 0)
            if kid['name'] in ('EventDispatch', 'TimerFire'):
                d = kid.get('args', {}).get('data', {})
                fn['#' + kid['name'] + ':' + str(d.get('type') or d.get('timerId'))] += kid.get('dur', 0)
        print(
            f"  at {round((task['ts'] - t0) / 1000)}ms dur {round(task['dur'] / 1000)}ms ::",
            ', '.join(f'{n} {round(v / 1000, 1)}' for n, v in agg.most_common(8)),
        )
        print('     ', ', '.join(f'{n} {round(v / 1000, 1)}' for n, v in fn.most_common(5)))
    totals = []
    for name in SUMMARY_EVENTS:
        matched = [e for e in main if e['ts'] >= t0 and e['name'] == name]
        ms = round(sum(e.get('dur', 0) for e in matched) / 1000, 1)
        totals.append(f'{name} {ms}ms ({len(matched)})')
    print('  totals:', ', '.join(totals))
    seen = set()
    marks = []
    for ev in sorted(events, key=lambda e: e.get('ts', 0)):
        n = ev.get('name', '')
        if (
            (n.startswith('hero-phase:') or n.startswith('hx:') or n.startswith('probe:'))
            and ev.get('ph') in ('R', 'I', 'n', 'b', 'e')
        ) or ((n.startswith('hx:') or n.startswith('probe:')) and n not in seen):
            if (n, ev['ts']) in seen:
                continue
            seen.add((n, ev['ts']))
            marks.append((n, round((ev['ts'] - t0) / 1000)))
    print('  phases', marks)
    if window_arg and ',' in window_arg:
        a, b = window_arg.split(',', 1)
        ta = next((e['ts'] for e in events if e.get('name') == a), None)
        tb = next((e['ts'] for e in events if e.get('name') == b), None)
        if ta and tb:
            for ev in main:
                if ta <= ev['ts'] <= tb and ev.get('dur', 0) > 1500:
                    d = ev.get('args', {}).get('data', {}) or {}
                    stack = d.get('stackTrace')
                    top_fn = stack[0].get('functionName', '') if isinstance(stack, list) and stack else ''
                    print(
                        '    ',
                        round((ev['ts'] - ta) / 1000, 1),
                        ev['name'],
                        round(ev['dur'] / 1000, 1),
                        json.dumps({k: v for k, v in (ev.get('args') or {}).items() if k != 'beginData'})[:400],
                        d.get('functionName', ''),
                        d.get('elementCount', ''),
                        top_fn,
                    )


def main():
    runner = parse_runner_args()
    rest = runner.rest
    cpu = next((float(a.split('=', 1)[1]) for a in rest if a.startswith('--cpu=')), 4.0)
    mobile = '--mobile' in rest
    scroll = '--scroll' in rest
    pull = '--pull' in rest
    close = '--close' in rest or pull
    window_arg = next((a.split('=', 1)[1] for a in rest if a.startswith('--window=')), None)

    with sync_playwright() as playwright:
        with launch_browser(playwright) as browser:
            width = 390 if mobile else 1440
            fixtures = GalleryFixtures(runner.base, runner.fixtures, hold_uploads=False, hold_details=False)
            context = create_context(
                browser,
                runner.base,
                route_handler=fixtures,
                width=width,
                height=844 if mobile else 900,
                reduced_motion='no-preference',
                is_mobile=mobile,
                has_touch=mobile,
                device_scale_factor=3 if mobile else 1,
                motion='standard',
                user=USER,
                init_scripts=(
                    'globalThis.__HERO_PROBE__=true;',
                    """new MutationObserver(()=>performance.mark('hero-phase:'+document.documentElement.dataset.imageHeroState))
                      .observe(document.documentElement,{attributes:true,attributeFilter:['data-image-hero-state']});""",
                ),
            )
            page = context.new_page()
            page.set_default_timeout(20000)
            cdp = context.new_cdp_session(page)
            try:
                page.goto(runner.base + '/user/1', wait_until='networkidle')
                expect(page.locator('[data-tab-pane-active] ' + THUMB)).to_have_count(12)
                page.wait_for_timeout(1500)
                cdp.send('Emulation.setCPUThrottlingRate', {'rate': cpu})
                for run in range(3):
                    th = page.locator(f'[data-tab-pane-active] {THUMB}[data-image-hero-id="{3000 + run}"]')
                    th.scroll_into_view_if_needed()
                    page.wait_for_timeout(800)
                    box = th.bounding_box()
                    x, y = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2

                    def press():
                        if mobile:
                            cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': x, 'y': y}]})
                            cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
                        else:
                            page.mouse.move(x, y)
                            page.mouse.down()
                            page.mouse.up()

                    if close:
                        press()
                        page.wait_for_function("document.documentElement.dataset.imageHeroState==='detail-idle'")
                        page.wait_for_timeout(900)
                    chunks = []
                    on_data = lambda e: chunks.extend(e['value'])
                    cdp.on('Tracing.dataCollected', on_data)
                    cdp.send(
                        'Tracing.start',
                        {
                            'categories': (
                                'toplevel,devtools.timeline,disabled-by-default-devtools.timeline,'
                                'blink.user_timing,v8,disabled-by-default-devtools.timeline.stack'
                            ),
                            'transferMode': 'ReportEvents',
                        },
                    )
                    page.wait_for_timeout(100)
                    page.evaluate("performance.mark('probe:press')")
                    if close:
                        if pull:
                            cx, cy = width / 2, 300
                            cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': cx, 'y': cy}]})
                            for k in range(1, 13):
                                cdp.send(
                                    'Input.dispatchTouchEvent',
                                    {'type': 'touchMove', 'touchPoints': [{'x': cx, 'y': cy + k * 14}]},
                                )
                                page.wait_for_timeout(16)
                            page.evaluate("performance.mark('probe:release')")
                            cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
                        else:
                            page.keyboard.press('Escape')
                        page.wait_for_function("document.documentElement.dataset.imageHeroState==='gallery-idle'")
                    else:
                        press()
                        if scroll:
                            page.mouse.move(width / 2, 600)
                            for _ in range(24):
                                page.mouse.wheel(0, 40)
                                page.wait_for_timeout(16)
                        page.wait_for_function("document.documentElement.dataset.imageHeroState==='detail-idle'")
                    page.wait_for_timeout(500)
                    done = []
                    cdp.once('Tracing.tracingComplete', lambda _: done.append(1))
                    cdp.send('Tracing.end')
                    while not done:
                        page.wait_for_timeout(50)
                    cdp.remove_listener('Tracing.dataCollected', on_data)
                    analyse(chunks, f'run{run}', window_arg=window_arg)
                    if not close:
                        page.keyboard.press('Escape')
                        page.wait_for_function("document.documentElement.dataset.imageHeroState==='gallery-idle'")
                    page.wait_for_timeout(600)
            finally:
                cdp.detach()
                context.close()


if __name__ == '__main__':
    main()

"""Production hero frame/trace probe. Run via `bun run perf:hero`.

Measures a real browser with its normal compositor enabled. Fixtures isolate network
variability. rAF gaps measure main-thread pacing, not physical display presentation.
Trace windows contain only the operation; screenshots are taken separately.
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
from runtime import launch_browser, output_dir, parse_runner_args

RECORDER = """() => {
  window.__heroPerf = {frames: [], phases: [], tasks: []};
  window.__heroRecord = false;
  const frame = t => {
    if (window.__heroRecord) window.__heroPerf.frames.push(t);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  new PerformanceObserver(list => {
    if (window.__heroRecord) for (const e of list.getEntries())
      window.__heroPerf.tasks.push({at: e.startTime, duration: e.duration});
  }).observe({type: 'longtask', buffered: false});
  new MutationObserver(() => {
    if (!window.__heroRecord) return;
    const phase = document.documentElement.dataset.imageHeroDismissGesture || document.documentElement.dataset.imageHeroState;
    window.__heroPerf.phases.push({at: performance.now(), phase});
    performance.mark('hero-phase:' + phase);
  }).observe(document.documentElement, {attributes: true, attributeFilter: ['data-image-hero-state', 'data-image-hero-dismiss-gesture']});
}"""


def quantile(values, p):
    values = sorted(values)
    return round(values[min(len(values) - 1, math.ceil(len(values) * p) - 1)], 2) if values else 0


def start_trace(page, cdp):
    chunks = []
    collected = lambda e: chunks.extend(e['value'])
    cdp.on('Tracing.dataCollected', collected)
    cdp.send(
        'Tracing.start',
        {
            'categories': 'toplevel,devtools.timeline,blink.user_timing',
            'options': 'record-as-much-as-possible',
            'transferMode': 'ReportEvents',
        },
    )
    page.evaluate(
        "window.__heroPerf={frames:[],phases:[],tasks:[]};window.__heroRecord=true;performance.mark('hero-probe:start')"
    )
    return chunks, collected


def stop_trace(page, cdp, trace, name, out_path, results, cadences):
    chunks, collected = trace
    log = page.evaluate("performance.mark('hero-probe:end');window.__heroRecord=false;window.__heroPerf")
    ended = []
    completed = lambda _: ended.append(True)
    cdp.on('Tracing.tracingComplete', completed)
    cdp.send('Tracing.end')
    for _ in range(100):
        if ended:
            break
        page.wait_for_timeout(20)
    assert ended, 'Trace did not finish'
    cdp.remove_listener('Tracing.dataCollected', collected)
    cdp.remove_listener('Tracing.tracingComplete', completed)
    start = next(e['ts'] for e in chunks if e.get('name') == 'hero-probe:start')
    end = next(e['ts'] for e in chunks if e.get('name') == 'hero-probe:end')
    events = [e for e in chunks if start <= e.get('ts', 0) <= end]

    def costs_in(window):
        costs = {}
        for event in ('Layout', 'UpdateLayoutTree', 'Paint', 'PrePaint', 'FunctionCall'):
            selected = [e for e in window if e.get('name') == event and e.get('ph') == 'X']
            costs[event] = {'count': len(selected), 'ms': round(sum(e.get('dur', 0) for e in selected) / 1000, 2)}
        return costs

    costs = costs_in(events)
    flight_start = next(
        (e['ts'] for e in events if e.get('name') in ('hero-phase:opening.flight', 'hero-phase:closing.flight')),
        None,
    )
    flight_end = next(
        (e['ts'] for e in events if e.get('name') in ('hero-phase:opening.landed', 'hero-phase:gallery-idle')),
        None,
    )
    gaps = [b - a for a, b in zip(log['frames'], log['frames'][1:])]
    profile = name.split('-', 1)[0]
    if name.endswith('-idle') and gaps:
        cadences[profile] = statistics.median(gaps)
    cadence = cadences.get(profile, 1000 / 60)
    result = {
        'case': name,
        'durationMs': round((end - start) / 1000),
        'frameCount': len(log['frames']),
        'medianFrameMs': round(statistics.median(gaps), 2) if gaps else 0,
        'p95FrameMs': quantile(gaps, 0.95),
        'maxFrameMs': quantile(gaps, 1),
        'idleFrameMs': round(cadence, 2),
        'gapsOverIdleCadence': sum(x > cadence * 1.5 for x in gaps),
        'costs': costs,
        'longTasks': log['tasks'],
        'phases': log['phases'],
    }
    if flight_start and flight_end:
        result['flightCosts'] = costs_in([e for e in events if flight_start <= e['ts'] <= flight_end])
    (out_path / f'{name}.trace.json').write_text(json.dumps({'traceEvents': chunks}), encoding='utf-8')
    (out_path / f'{name}.json').write_text(
        json.dumps({**result, 'frames': log['frames']}, indent=2),
        encoding='utf-8',
    )
    results.append(result)
    print(json.dumps(result), flush=True)


def run_profile(browser, base, fixtures_url, name, width, *, pull_only, out_path, results, cadences):
    fixtures = GalleryFixtures(base, fixtures_url, hold_uploads=False, hold_details=False)
    context = create_context(
        browser,
        base,
        route_handler=fixtures,
        width=width,
        height=900,
        reduced_motion='no-preference',
        motion='standard',
        motion_speed='default',
        user=USER,
    )
    page = context.new_page()
    page.set_default_timeout(12000)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    cdp = context.new_cdp_session(page)
    try:
        page.goto(base + '/user/1', wait_until='networkidle')
        expect(page.locator('[data-tab-pane-active] ' + THUMB)).to_have_count(12)
        page.evaluate(RECORDER)
        source = page.locator('[data-tab-pane-active] ' + THUMB + '[data-image-hero-id="3000"]')
        source.evaluate(
            "n=>{const s=document.querySelector('[data-image-hero-gallery-scroll]');"
            "s.scrollTop+=n.getBoundingClientRect().top-s.getBoundingClientRect().top-140;}"
        )
        page.wait_for_timeout(800)
        trace = start_trace(page, cdp)
        page.wait_for_timeout(600)
        stop_trace(page, cdp, trace, f'{name}-idle', out_path, results, cadences)
        for iteration in range(0 if pull_only else 4):
            trace = start_trace(page, cdp)
            source.locator('..').evaluate('(n)=>n.click()')
            page.wait_for_function("document.documentElement.dataset.imageHeroState==='detail-idle'", polling='raf')
            stop_trace(page, cdp, trace, f'{name}-open-{iteration}', out_path, results, cadences)
            page.wait_for_timeout(350)
            trace = start_trace(page, cdp)
            page.keyboard.press('Escape')
            page.wait_for_function("document.documentElement.dataset.imageHeroState==='gallery-idle'", polling='raf')
            stop_trace(page, cdp, trace, f'{name}-return-{iteration}', out_path, results, cadences)
            page.wait_for_timeout(350)
        source.locator('..').evaluate('(n)=>n.click()')
        expect(page.locator('html')).to_have_attribute('data-image-hero-state', 'detail-idle')
        page.wait_for_timeout(500)
        route = page.locator('[data-image-hero-surface-id] .image-detail-overlay-scroll')
        route.evaluate('n=>n.scrollTop=0')
        cdp.send('Emulation.setTouchEmulationEnabled', {'enabled': True, 'maxTouchPoints': 1})
        page.wait_for_timeout(50)
        box = route.bounding_box()
        x = box['x'] + box['width'] * 0.75
        y = box['y'] + 180
        trace = start_trace(page, cdp)
        cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': x, 'y': y}]})
        for step in range(1, 37):
            cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': x, 'y': y + step * 2}]})
            page.wait_for_timeout(8)
        assert page.locator('[data-image-hero-pulling]').count() > 0, 'No native pull started'
        cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
        page.wait_for_function("!document.querySelector('[data-image-hero-pulling]')")
        stop_trace(page, cdp, trace, f'{name}-pull', out_path, results, cadences)
        assert not errors, errors
        page.screenshot(path=str(out_path / f'{name}-detail.png'))
        page.keyboard.press('Escape')
        expect(page.locator('html')).to_have_attribute('data-image-hero-state', 'gallery-idle')
    finally:
        cdp.detach()
        context.close()


def main():
    runner = parse_runner_args()
    label = next((a.split('=', 1)[1] for a in runner.rest if a.startswith('--label=')), 'current')
    pull_only = '--pull-only' in runner.rest
    out_path = output_dir('hero-performance', label)
    results = []
    cadences = {}

    with sync_playwright() as playwright:
        with launch_browser(playwright) as browser:
            for name, width in (('desktop', 1440), ('mobile', 390)):
                run_profile(
                    browser,
                    runner.base,
                    runner.fixtures,
                    name,
                    width,
                    pull_only=pull_only,
                    out_path=out_path,
                    results=results,
                    cadences=cadences,
                )

    (out_path / 'results.json').write_text(json.dumps(results, indent=2), encoding='utf-8')
    print(f'Hero performance report: {out_path / "results.json"}', flush=True)


if __name__ == '__main__':
    main()

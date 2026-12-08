"""Strict acceptance for the hero interaction matrix: input-to-first-frame latency,
compositor dropped frames, and main-thread long tasks read off a Chrome trace.

Run: bun run test:hero-matrix [--cpu=1,4] [--runs=3] [--only=A1,C1] [--breakdown]
Exit status is non-zero when any row misses its budget.
"""
import collections
import json
import statistics
import sys

from playwright.sync_api import expect, sync_playwright

from fixtures import THUMB, USER, GalleryFixtures, create_context
from runtime import launch_browser, parse_runner_args

VSYNC = 1000 / 60

# Budgets: (first-frame latency ms, dropped frames during the transition, longest main task ms)
BUDGET = {
    'A1': {1: (50, 0, 50), 4: (100, 2, 100)},
    'A1m': {1: (50, 0, 50), 4: (100, 2, 100)},
    'A2': {1: (50, 0, 50), 4: (100, 2, 100)},
    'A2t': {1: (50, 0, 50), 4: (100, 2, 100)},
    'A3': {1: (40, 0, 50), 4: (70, 2, 100)},
    'B1': {1: (40, 0, 50), 4: (70, 2, 100)},
    'B2': {1: (50, 0, 50), 4: (100, 2, 100)},
    'C1': {1: (40, 0, 50), 4: (70, 2, 100)},
    'C2': {1: (40, 0, 50), 4: (70, 2, 100)},
    'D1': {1: (40, 0, 50), 4: (70, 2, 100)},
}
MOVE_BUDGET = {1: 40, 4: 72}
SCROLL_BUDGET = {1: 0, 4: 2}

TITLES = {
    'A1': 'tap open (touch)',
    'A1m': 'click open (mouse)',
    'A2': 'open + wheel during flight',
    'A2t': 'open + touch scroll during flight',
    'A3': 'open, then Back mid-flight (reverse)',
    'B1': 'Escape close',
    'B2': 'browser Back close',
    'C1': 'pull-to-dismiss release',
    'C2': 'pull past threshold then retreat (cancel)',
    'D1': 'horizontal swipe to next',
}

PROBE_INIT = """
globalThis.__HERO_PROBE__ = true;
globalThis.__HERO_PROBE_OFF__ = __OFF__;
window.__probeInputs = [];
for (const type of ['pointerdown','pointermove','pointerup','keydown','wheel','click','touchmove','popstate'])
  addEventListener(type, (e) => { window.__probeInputs.push({ type, t: e.timeStamp || performance.now() }); }, { capture: true, passive: true });
new MutationObserver(() => performance.mark('hero-phase:' + document.documentElement.dataset.imageHeroState))
  .observe(document.documentElement, { attributes: true, attributeFilter: ['data-image-hero-state'] });
"""


class Trace:
    def __init__(self, events, sync_now):
        self.events = events
        sync = next(e for e in events if e.get('name') == 'probe:sync')
        self.offset = sync['ts'] / 1000 - sync_now
        by_tid = collections.defaultdict(list)
        for event in events:
            if event.get('ph') == 'X':
                by_tid[(event['pid'], event['tid'])].append(event)
        self.main = max(
            by_tid.items(),
            key=lambda kv: sum(x.get('dur', 0) for x in kv[1] if x['name'] == 'FunctionCall'),
        )[1]
        self.commits = sorted(
            e['ts'] / 1000 for e in self.main if e['name'] in ('Commit', 'CommitLoad') or e['name'] == 'Layerize'
        )
        self.commits = sorted(e['ts'] / 1000 + e.get('dur', 0) / 1000 for e in self.main if e['name'] == 'Commit') or self.commits
        renderer = self.main[0]['pid']
        begins = {}
        by_seq = {}
        for event in events:
            if event.get('name') != 'PipelineReporter' or event.get('pid') != renderer:
                continue
            key = event.get('id2', {}).get('local')
            if event.get('ph') == 'b':
                begins[key] = event
            elif event.get('ph') == 'e':
                begin = begins.pop(key, None)
                if not begin:
                    continue
                fr = begin['args']['frame_reporter']
                seq = fr.get('frame_sequence')
                row = (
                    begin['ts'] / 1000,
                    event['ts'] / 1000,
                    fr.get('state'),
                    fr.get('scroll_state'),
                    fr.get('has_compositor_animation'),
                )
                prev = by_seq.get(seq)
                if prev is None or (prev[2] in ('STATE_DROPPED', 'STATE_NO_UPDATE_DESIRED') and row[2].startswith('STATE_PRESENTED')):
                    by_seq[seq] = row
        self.frames = sorted(by_seq.values())
        self.inputs = []
        for event in events:
            name = event.get('name', '')
            if not name.startswith('InputLatency::') or not event.get('args'):
                continue
            comps = {
                x['component_type'].replace('COMPONENT_INPUT_EVENT_', '').replace('COMPONENT_', ''): x['time_us'] / 1000
                for x in event['args'].get('chrome_latency_info', {}).get('component_info', [])
            }
            origin = comps.get('LATENCY_ORIGINAL')
            swap = comps.get('LATENCY_RENDERER_SWAP') or comps.get('GPU_SWAP_BUFFER') or comps.get('LATENCY_FRAME_SWAP')
            if origin is None:
                continue
            self.inputs.append({
                'type': name.split('::', 1)[1],
                'origin': origin,
                'swap': swap,
                'main': 'LATENCY_RENDERING_SCHEDULED_MAIN' in comps,
            })
        impl = [e for e in events if e.get('pid') == renderer and e.get('ph') == 'X']
        self.activations = sorted(e['ts'] / 1000 for e in impl if e['name'] == 'LayerTreeHostImpl::ActivateSyncTree')
        self.draws = sorted((e['ts'] + e.get('dur', 0)) / 1000 for e in impl if e['name'] == 'ProxyImpl::ScheduledActionDraw')
        self.tasks = [e for e in self.main if e['name'] in ('RunTask', 'ThreadControllerImpl::RunTask')]

    def page(self, ms):
        return ms + self.offset

    def marks(self, prefix):
        return sorted(
            e['ts'] / 1000 for e in self.events if e.get('name', '').startswith(prefix) and e.get('ph') in ('R', 'I', 'n', 'b')
        )

    def presented_after(self, t):
        commit = next((c for c in self.commits if c >= t), None)
        if commit is None:
            return None
        for begin, present, state, _, _ in self.frames:
            if present >= commit and state in ('STATE_PRESENTED_ALL', 'STATE_PRESENTED_PARTIAL') and begin <= commit + VSYNC * 2:
                if state == 'STATE_PRESENTED_PARTIAL' and begin < commit:
                    continue
                return present
        return None

    def drawn_after(self, t):
        commit = next((c for c in self.commits if c >= t), None)
        if commit is None:
            return None
        active = next((a for a in self.activations if a >= commit - 0.5), None)
        if active is None:
            return None
        return next((d for d in self.draws if d >= active), None)

    def dropped(self, a, b):
        frames = [f for f in self.frames if a <= f[0] <= b and (f[4] or f[3] not in (None, 'SCROLL_NONE'))]
        drops = sum(1 for f in frames if f[2] == 'STATE_DROPPED')
        presented = [f for f in frames if f[2] not in ('STATE_DROPPED', 'STATE_NO_UPDATE_DESIRED')]
        for x, y in zip(presented, presented[1:]):
            gap = y[0] - x[0]
            if gap > VSYNC * 1.5:
                drops += round(gap / VSYNC) - 1
        main_scroll = sum(1 for f in frames if f[3] == 'SCROLL_MAIN_THREAD')
        return drops, len(presented), main_scroll

    def longest_task(self, a, b):
        return max((e['dur'] / 1000 for e in self.tasks if a <= e['ts'] / 1000 <= b), default=0)

    def phase_breakdown(self, a, b):
        style_us = layout_us = paint_us = 0
        style_n = layout_n = 0
        for ev in self.main:
            ts = ev['ts'] / 1000
            if not (a <= ts <= b):
                continue
            name = ev['name']
            if name == 'UpdateLayoutTree':
                style_us += ev.get('dur', 0)
                style_n += 1
            elif name == 'Layout':
                layout_us += ev.get('dur', 0)
                layout_n += 1
            elif name == 'Paint':
                paint_us += ev.get('dur', 0)
        return {
            'style_ms': round(style_us / 1000, 1),
            'layout_ms': round(layout_us / 1000, 1),
            'paint_ms': round(paint_us / 1000, 1),
            'style_n': style_n,
            'layout_n': layout_n,
        }


def run_case(page, cdp, case, run, mobile, width, tap_hold):
    thumb = page.locator(f'[data-tab-pane-active] {THUMB}[data-image-hero-id="{3000 + run % 4}"]')

    def touch_tap(x, y):
        cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': x, 'y': y}]})
        page.wait_for_timeout(tap_hold)
        cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})

    def click(x, y):
        page.mouse.move(x, y)
        page.mouse.down()
        page.wait_for_timeout(tap_hold)
        page.mouse.up()

    def center():
        box = thumb.bounding_box()
        return box['x'] + box['width'] / 2, box['y'] + box['height'] / 2

    def open_settled():
        x, y = center()
        if mobile:
            touch_tap(x, y)
        else:
            click(x, y)
        page.wait_for_function("document.documentElement.dataset.imageHeroState==='detail-idle'")
        page.wait_for_timeout(900)

    if case in ('A1', 'A1m', 'A2', 'A2t', 'A3'):
        thumb.scroll_into_view_if_needed()
        page.wait_for_timeout(700)
    else:
        thumb.scroll_into_view_if_needed()
        page.wait_for_timeout(500)
        open_settled()
    yield
    if case in ('A1', 'A2t'):
        x, y = center()
        touch_tap(x, y)
        if case == 'A2t':
            page.wait_for_timeout(30)
            sx, sy = width / 2, 700
            cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': sx, 'y': sy}]})
            for k in range(1, 16):
                cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': sx, 'y': sy - k * 18}]})
                page.wait_for_timeout(16)
            cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
        settle = 'detail-idle'
    elif case in ('A1m', 'A2'):
        x, y = center()
        click(x, y)
        if case == 'A2':
            page.mouse.move(width / 2, 600)
            for _ in range(24):
                page.mouse.wheel(0, 40)
                page.wait_for_timeout(16)
        settle = 'detail-idle'
    elif case == 'A3':
        x, y = center()
        touch_tap(x, y)
        page.wait_for_timeout(120)
        page.evaluate("performance.mark('probe:back'); history.back()")
        settle = 'gallery-idle'
    elif case == 'B1':
        page.keyboard.press('Escape')
        settle = 'gallery-idle'
    elif case == 'B2':
        page.evaluate("performance.mark('probe:back'); history.back()")
        settle = 'gallery-idle'
    elif case in ('C1', 'C2'):
        page.locator('[data-image-hero-surface-id] .image-detail-overlay-scroll').first.evaluate('n=>n.scrollTop=0')
        cx, cy = width / 2, 300
        path = (
            [14 * k for k in range(1, 13)]
            if case == 'C1'
            else [14 * k for k in range(1, 14)] + [180, 165, 150, 135, 120]
        )
        cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': cx, 'y': cy}]})
        for dy in path:
            cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': cx, 'y': cy + dy}]})
            page.wait_for_timeout(16)
        cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
        settle = 'gallery-idle' if case == 'C1' else None
    elif case == 'D1':
        y = 400
        x0 = width * 0.8
        dx = -width * 0.6
        cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': x0, 'y': y}]})
        for i in range(1, 9):
            cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': x0 + dx * i / 8, 'y': y + i}]})
            page.wait_for_timeout(14)
        cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
        settle = None
    if settle:
        page.wait_for_function(f"document.documentElement.dataset.imageHeroState==='{settle}'")
    page.wait_for_timeout(700)
    yield settle


def measure(case, tr, inputs):
    out = {}

    def first_input(types, after=None):
        xs = [tr.page(i['t']) for i in inputs if i['type'] in types and (after is None or tr.page(i['t']) >= after)]
        return min(xs) if xs else None

    if case in ('A1', 'A1m', 'A2', 'A2t'):
        t_in = first_input({'pointerup', 'click'})
        resp = tr.marks('hx:respond:forward')
    elif case == 'A3':
        t_in = (tr.marks('probe:back') or [None])[0]
        resp = [m for m in tr.marks('hx:respond:reverse') if t_in and m >= t_in]
    elif case == 'B1':
        t_in = first_input({'keydown'})
        resp = tr.marks('hx:respond:back')
    elif case == 'B2':
        t_in = (tr.marks('probe:back') or [None])[0]
        resp = tr.marks('hx:respond:back')
    elif case == 'C1':
        t_in = max((tr.page(i['t']) for i in inputs if i['type'] == 'pointerup'), default=None)
        resp = tr.marks('hx:respond:back')
    else:
        t_in = max((tr.page(i['t']) for i in inputs if i['type'] == 'pointerup'), default=None)
        resp = []
    end = tr.marks('hero-phase:detail-idle') + tr.marks('hero-phase:gallery-idle')
    end = max(end) if end else (t_in or 0) + 900
    if case in ('C2', 'D1') and t_in:
        end = t_in + 700
    anchor = resp[0] if (t_in and resp) else (t_in if case in ('C2', 'D1') else None)
    if t_in and anchor:
        drawn = tr.drawn_after(anchor)
        present = tr.presented_after(anchor)
        out['latency'] = round(drawn - t_in, 1) if drawn else None
        out['present'] = round(present - t_in, 1) if present else None
        out['work'] = round(anchor - t_in, 1)
        out['respond_to_draw'] = round(drawn - anchor, 1) if drawn else None
    else:
        out['latency'] = out['present'] = out['respond_to_draw'] = None
    start = t_in or 0
    drops, frames, _ = tr.dropped((out.get('latency') or 0) + start, end)
    out['dropped'], out['frames'] = drops, frames
    out['longtask'] = round(tr.longest_task(start - 5, end), 1)
    out.update(tr.phase_breakdown(start - 5, end))
    p95 = lambda xs: round(sorted(xs)[min(len(xs) - 1, int(len(xs) * 0.95))], 1) if xs else None
    if case in ('C1', 'C2', 'D1'):
        writes = tr.marks('hx:pull-write' if case != 'D1' else 'hx:step-write')
        lat = []
        for item in inputs:
            if item['type'] != 'pointermove':
                continue
            m = tr.page(item['t'])
            w = next((x for x in writes if x >= m - 0.5), None)
            if w is None or w - m > 100:
                continue
            pr = tr.drawn_after(w)
            if pr:
                lat.append(pr - m)
        out['move_p95'] = p95(lat)
        out['move_n'] = len(lat)
    if case in ('A2', 'A2t'):
        ups = [i for i in tr.inputs if i['type'] == 'GestureScrollUpdate' and i['swap']]
        out['scroll_p95'] = p95([i['swap'] - i['origin'] for i in ups])
        out['scroll_n'] = len(ups)
        out['scroll_main'] = sum(1 for i in ups if i['main'])
        out['scroll_janky'] = sum(1 for i in ups if i['swap'] - i['origin'] > VSYNC * 2.5)
    return out


def verdict(case, cpu, rows):
    budget = BUDGET[case][int(cpu)]
    lat = [r['latency'] for r in rows if r.get('latency') is not None]
    pres = [r['present'] for r in rows if r.get('present') is not None]
    res = {
        'latency': round(statistics.median(lat), 1) if lat else None,
        'present': round(statistics.median(pres), 1) if pres else None,
        'dropped': max(r['dropped'] for r in rows),
        'longtask': max(r['longtask'] for r in rows),
    }
    fails = []
    if case not in ('C2', 'D1') and (res['latency'] is None or res['latency'] > budget[0]):
        fails.append(f"latency {res['latency']}>{budget[0]}")
    if res['dropped'] > budget[1]:
        fails.append(f"dropped {res['dropped']}>{budget[1]}")
    if res['longtask'] > budget[2]:
        fails.append(f"longtask {res['longtask']}>{budget[2]}")
    mp = [r['move_p95'] for r in rows if r.get('move_p95') is not None]
    if mp:
        res['move_p95'] = max(mp)
        if res['move_p95'] > MOVE_BUDGET[int(cpu)]:
            fails.append(f"move p95 {res['move_p95']}>{MOVE_BUDGET[int(cpu)]}")
    if any('scroll_n' in r for r in rows):
        res['scroll_janky'] = max(r['scroll_janky'] for r in rows)
        res['scroll_p95'] = max((r['scroll_p95'] or 999) for r in rows)
        res['scroll_n'] = min(r['scroll_n'] for r in rows)
        res['scroll_main'] = max(r['scroll_main'] for r in rows)
        if res['scroll_janky'] > SCROLL_BUDGET[int(cpu)]:
            fails.append(f"scroll updates >2.5 vsync: {res['scroll_janky']}")
        if res['scroll_main']:
            fails.append(f"main-thread scheduled scroll updates {res['scroll_main']}")
        if res['scroll_n'] == 0:
            fails.append('no scroll updates presented')
    return res, fails


def main():
    base, fixtures_url, rest = parse_runner_args()
    arg = lambda name, default: next((a.split('=', 1)[1] for a in rest if a.startswith(f'--{name}=')), default)
    cpus = [float(c) for c in arg('cpu', '1,4').split(',')]
    runs = int(arg('runs', '3'))
    only = set(filter(None, arg('only', '').split(',')))
    dump = arg('dump', '')
    tap_hold = int(arg('hold', '80'))
    off = [f for f in arg('off', '').split(',') if f]
    out_path = arg('out', '')
    breakdown = '--breakdown' in rest

    cases = [c for c in BUDGET if not only or c in only]
    report = []
    failed = False

    with sync_playwright() as playwright:
        with launch_browser(playwright) as browser:
            for mobile in (True, False):
                mine = [c for c in cases if (c not in ('A1m', 'A2', 'B1')) == mobile]
                if not mine:
                    continue
                width = 390 if mobile else 1440
                context = create_context(
                    browser,
                    base,
                    route_handler=GalleryFixtures(base, fixtures_url),
                    width=width,
                    height=844 if mobile else 900,
                    device_scale_factor=3 if mobile else 1,
                    is_mobile=mobile,
                    has_touch=mobile,
                    motion='standard',
                    motion_speed=None,
                    reduced_motion='no-preference',
                    user=USER,
                    init_scripts=(PROBE_INIT.replace('__OFF__', json.dumps(off)),),
                )
                try:
                    page = context.new_page()
                    page.set_default_timeout(20000)
                    cdp = context.new_cdp_session(page)
                    page.goto(base + '/user/1', wait_until='networkidle')
                    expect(page.locator('[data-tab-pane-active] ' + THUMB)).to_have_count(12)
                    page.wait_for_timeout(1500)
                    for cpu in cpus:
                        cdp.send('Emulation.setCPUThrottlingRate', {'rate': cpu})
                        for case in mine:
                            rows = []
                            for run in range(runs):
                                gen = run_case(page, cdp, case, run, mobile, width, tap_hold)
                                next(gen)
                                chunks = []
                                handler = lambda e, buf=chunks: buf.extend(e['value'])
                                cdp.on('Tracing.dataCollected', handler)
                                cdp.send(
                                    'Tracing.start',
                                    {
                                        'categories': 'toplevel,input,latencyInfo,devtools.timeline,disabled-by-default-devtools.timeline,blink.user_timing,cc,benchmark,disabled-by-default-devtools.timeline.frame',
                                        'transferMode': 'ReportEvents',
                                    },
                                )
                                page.wait_for_timeout(80)
                                sync_now = page.evaluate("window.__probeInputs.length=0; performance.mark('probe:sync').startTime")
                                next(gen, None)
                                inputs = page.evaluate('window.__probeInputs')
                                if dump:
                                    print('marks', page.evaluate("performance.getEntriesByType('mark').slice(-12).map(m=>m.name)"))
                                done = []
                                cdp.once('Tracing.tracingComplete', lambda _, flag=done: flag.append(1))
                                cdp.send('Tracing.end')
                                while not done:
                                    page.wait_for_timeout(50)
                                cdp.remove_listener('Tracing.dataCollected', handler)
                                if dump:
                                    with open(f'{dump}-{case}-{int(cpu)}-{run}.json', 'w', encoding='utf-8') as handle:
                                        json.dump({'events': chunks, 'sync': sync_now, 'inputs': inputs}, handle)
                                rows.append(measure(case, Trace(chunks, sync_now), inputs))
                                state = page.evaluate('document.documentElement.dataset.imageHeroState')
                                if state != 'gallery-idle':
                                    page.wait_for_timeout(400)
                                    page.keyboard.press('Escape')
                                    page.wait_for_function("document.documentElement.dataset.imageHeroState==='gallery-idle'")
                                page.wait_for_timeout(500)
                            res, fails = verdict(case, cpu, rows)
                            failed |= bool(fails)
                            report.append({'case': case, 'title': TITLES[case], 'cpu': cpu, **res, 'runs': rows, 'fails': fails})
                            mark = 'PASS' if not fails else 'FAIL ' + '; '.join(fails)
                            print(
                                f"[{case:>3} {int(cpu)}x] {TITLES[case]:<42} lat {res['latency']}ms (presented {res['present']}) "
                                f"drop {res['dropped']} task {res['longtask']}ms"
                                + (f" move95 {res.get('move_p95')}" if 'move_p95' in res else '')
                                + (
                                    f" scroll p95 {res['scroll_p95']} janky {res['scroll_janky']}/{res['scroll_n']} main {res['scroll_main']}"
                                    if 'scroll_n' in res
                                    else ''
                                )
                                + f'  {mark}',
                                flush=True,
                            )
                            if breakdown:
                                works = [r['work'] for r in rows if r.get('work') is not None]
                                r2ds = [r['respond_to_draw'] for r in rows if r.get('respond_to_draw') is not None]
                                med = lambda xs: round(statistics.median(xs), 1) if xs else None
                                med_i = lambda xs: int(round(statistics.median(xs))) if xs else 0
                                print(
                                    f"         work {med(works)}ms r2d {med(r2ds)}ms "
                                    f"style {med([r['style_ms'] for r in rows])}ms({med_i([r['style_n'] for r in rows])}) "
                                    f"layout {med([r['layout_ms'] for r in rows])}ms({med_i([r['layout_n'] for r in rows])}) "
                                    f"paint {med([r['paint_ms'] for r in rows])}ms",
                                    flush=True,
                                )
                finally:
                    context.close()

    if out_path:
        with open(out_path, 'w', encoding='utf-8') as handle:
            json.dump(report, handle, indent=1)
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())

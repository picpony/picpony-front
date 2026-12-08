"""Gestures during an open, sampled every frame on a touch phone.

  pull-<ms>        : downward pull started <ms> after tap, released past dismiss distance
  pullback-<ms>    : downward pull released short of dismiss distance
  fling-<ms>       : upward fling started <ms> after tap
  retarget         : second card tapped while first is still opening
  retarget-reverse / retarget-same : Escape mid-open, then another/same card tapped mid-reverse

Run: `bun run build && bun run perf:hero-gestures` (add `--cpu=4` to throttle)
Flags: --only=<case prefix>  --repeat=<n>  --trace  --invalidations  --profile  --film=<dir>
       --dump  --marks  --click  --debug (include `zhit`/`ztaplog` diagnostic cases)
"""
import base64
import json
import os
import pathlib
import sys

_BROWSER_LIB = pathlib.Path(__file__).resolve().parents[2] / 'tests' / 'browser' / 'lib'
if str(_BROWSER_LIB) not in sys.path:
    sys.path.insert(0, str(_BROWSER_LIB))

from playwright.sync_api import expect, sync_playwright
from fixtures import GalleryFixtures, THUMB, USER, create_context
from runtime import launch_browser, output_dir, parse_runner_args


class SafeFixtures(GalleryFixtures):
    def __call__(self, route):
        try:
            super().__call__(route)
        except Exception:
            try:
                route.fulfill(status=404, body='')
            except Exception:
                pass


SAMPLER = """() => {
  window.__g = []; window.__gOn = true; const t0 = performance.now(); window.__gt0 = t0;
  const visible = (n) => { if (!n) return false; const s = getComputedStyle(n); return s.visibility !== 'hidden' && Number(s.opacity) > 0.01; };
  const detail = !!window.__gDetail;
  const tick = () => {
    if (!window.__gOn) return;
    const root = document.documentElement;
    const layer = document.querySelector('.image-hero-flight-layer[data-image-hero-role="foreground"]');
    const flyer = layer && layer.querySelector('.image-hero-flyer');
    const route = document.querySelector('[data-image-hero-surface-id]');
    const media = route && route.querySelector('[data-image-hero-role="detail"]');
    let pic = null, who = '';
    if (flyer && visible(layer) && visible(flyer)) { pic = flyer.getBoundingClientRect(); who = 'flyer'; }
    else if (media && visible(route)) { pic = media.getBoundingClientRect(); who = 'route'; }
    const stage = document.querySelector('[data-image-hero-stage-scroll]');
    const rs = route && route.querySelector('.image-detail-overlay-scroll');
    window.__g.push({
      t: Math.round(performance.now() - t0),
      phase: root.dataset.imageHeroState,
      gesture: root.dataset.imageHeroDismissGesture || '',
      who,
      top: pic ? Math.round(pic.top * 10) / 10 : null,
      h: pic ? Math.round(pic.height) : null,
      stageTop: stage ? Math.round(stage.scrollTop) : null,
      routeTop: rs ? Math.round(rs.scrollTop) : null,
      layers: !detail ? [] : [...document.querySelectorAll('.image-hero-flight-layer')].map((l) => {
        const f = l.querySelector('.image-hero-flyer');
        const r = f && f.getBoundingClientRect();
        return [
          l.dataset.imageHeroRole,
          visible(l) && visible(f) ? 1 : 0,
          r ? Math.round(r.top) : null,
          r ? Math.round(r.height) : null,
          getComputedStyle(l).zIndex,
          l.parentElement && (l.parentElement.className || l.parentElement.tagName).toString().slice(0, 40),
        ];
      }),
      thumbs: !detail ? '' : [...document.querySelectorAll('[data-tab-pane-active] [data-image-hero-id]')]
        .filter((n) => n.tagName === 'IMG' && Number(getComputedStyle(n).opacity) < 0.5)
        .map((n) => n.dataset.imageHeroId)
        .join(','),
    });
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}"""


def analyse(name, frames, expect_end):
    moving = [f for f in frames if f['top'] is not None]
    jumps = []
    for a, b in zip(moving, moving[1:]):
        if a['who'] == b['who'] or {a['who'], b['who']} == {'flyer', 'route'}:
            jumps.append((abs(b['top'] - a['top']), b['t'], a['who'] + '>' + b['who']))
    jumps.sort(reverse=True)

    misses = []
    for a, b, c in zip(moving, moving[1:], moving[2:]):
        if not (a['who'] == b['who'] == c['who']) or b['t'] == a['t']:
            continue
        predicted = b['top'] + (b['top'] - a['top']) * (c['t'] - b['t']) / (b['t'] - a['t'])
        misses.append((round(abs(c['top'] - predicted), 1), c['t'], c['who']))
    for a, b in zip(moving, moving[1:]):
        if {a['who'], b['who']} == {'flyer', 'route'}:
            misses.append((round(abs(b['top'] - a['top']), 1), b['t'], a['who'] + '>' + b['who']))
    misses.sort(reverse=True)

    best, start = 0, None
    for a, b in zip(moving, moving[1:]):
        running = b['phase'] not in ('gallery-idle', 'detail-idle')
        if running and abs(b['top'] - a['top']) < 0.25 and b['gesture'] != 'dragging':
            start = a['t'] if start is None else start
            best = max(best, b['t'] - start)
        else:
            start = None

    phases = []
    for f in frames:
        if not phases or phases[-1][1] != f['phase']:
            phases.append([f['t'], f['phase']])
    print(
        json.dumps(
            {
                'case': name,
                'maxJumpPx': jumps[0][0] if jumps else 0,
                'at': jumps[0][1:] if jumps else None,
                'top3': jumps[:3],
                'maxMissPx': misses[0] if misses else None,
                'longestHoldMs': best,
                'end': frames[-1]['phase'] if frames else None,
                'expectEnd': expect_end,
                'phases': phases,
            }
        ),
        flush=True,
    )


def touch_path(cdp, page, x, y0, y1, steps, step_ms, release=True):
    cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': x, 'y': y0}]})
    for i in range(1, steps + 1):
        cdp.send(
            'Input.dispatchTouchEvent',
            {'type': 'touchMove', 'touchPoints': [{'x': x, 'y': y0 + (y1 - y0) * i / steps}]},
        )
        page.wait_for_timeout(step_ms)
    if release:
        cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})


def tap(page, cdp, image_id, *, use_click):
    """A real touch tap at the card's centre; `use_click` restores a synthetic click."""
    card = page.locator(f'[data-tab-pane-active] {THUMB}[data-image-hero-id="{image_id}"]').locator('..')
    if use_click:
        card.evaluate('n=>n.click()')
        return
    box = card.evaluate('n=>{const r=n.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]}')
    cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': box[0], 'y': box[1]}]})
    page.wait_for_timeout(60)
    cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})


def pull(after, distance, release_ms):
    def action(page, cdp, *, use_click):
        tap(page, cdp, 3001, use_click=use_click)
        page.wait_for_timeout(after)
        touch_path(cdp, page, 200, 300, 300 + distance, 12, release_ms // 12)

    return action


def fling(after):
    def action(page, cdp, *, use_click):
        tap(page, cdp, 3001, use_click=use_click)
        page.wait_for_timeout(after)
        touch_path(cdp, page, 200, 700, 250, 10, 8)
        page.wait_for_timeout(300)
        touch_path(cdp, page, 200, 700, 400, 10, 8)

    return action


def retarget(page, cdp, *, use_click):
    tap(page, cdp, 3001, use_click=use_click)
    page.wait_for_timeout(120)
    tap(page, cdp, 3000, use_click=use_click)


def escape_then(image_id):
    def action(page, cdp, *, use_click):
        tap(page, cdp, 3001, use_click=use_click)
        page.wait_for_timeout(160)
        page.keyboard.press('Escape')
        page.wait_for_timeout(60)
        tap(page, cdp, image_id, use_click=use_click)

    return action


HIT = """(id) => {
  const c = document.querySelector(`[data-tab-pane-active] [data-image-hero-id="${id}"]`).parentElement;
  const r = c.getBoundingClientRect();
  const x = r.left + r.width / 2, y = r.top + r.height / 2;
  const e = document.elementFromPoint(x, y);
  return [
    document.documentElement.dataset.imageHeroState,
    e ? (e.tagName + '.' + (e.className || '').toString().slice(0, 50) + JSON.stringify(e.dataset)).slice(0, 160) : null,
  ];
}"""


def tap_log(page, cdp, *, use_click):
    page.evaluate(
        """()=>{window.__ev=[];const t0=performance.now();
        for(const k of ['pointerdown','pointerup','pointercancel','touchstart','touchend','click']){
          document.addEventListener(k,(e)=>{window.__ev.push([k,Math.round(performance.now()-t0),(e.target.className||e.target.tagName||'').toString().slice(0,30),e.defaultPrevented])},true);
          document.addEventListener(k,(e)=>{window.__ev.push([k+'/bubble',Math.round(performance.now()-t0),e.defaultPrevented])},false);
        }}"""
    )
    tap(page, cdp, 3001, use_click=use_click)
    page.wait_for_timeout(120)
    tap(page, cdp, 3000, use_click=use_click)
    page.wait_for_timeout(900)
    for ev in page.evaluate('window.__ev'):
        print('   ev', ev)


def hit_probe(page, cdp, *, use_click):
    print(
        '   cards',
        page.evaluate(
            "()=>[...document.querySelectorAll('[data-tab-pane-active] [data-image-hero-role=thumbnail]')]"
            '.slice(0,8).map(n=>{const r=n.getBoundingClientRect();return [n.dataset.imageHeroId,Math.round(r.left),Math.round(r.top)]})'
        ),
    )
    tap(page, cdp, 3001, use_click=use_click)
    for _ in range(4):
        page.wait_for_timeout(60)
        print('   hit-open', page.evaluate(HIT, 3000))
    page.keyboard.press('Escape')
    for _ in range(4):
        page.wait_for_timeout(50)
        print('   hit-rev', page.evaluate(HIT, 3000))


CASES = [
    ('pull-80', pull(80, 260, 180), 'gallery-idle'),
    ('pull-250', pull(250, 260, 180), 'gallery-idle'),
    ('pull-450', pull(450, 260, 180), 'gallery-idle'),
    ('pullback-150', pull(150, 40, 240), 'detail-idle'),
    ('fling-60', fling(60), 'detail-idle'),
    ('fling-250', fling(250), 'detail-idle'),
    ('fling-450', fling(450), 'detail-idle'),
    ('retarget', retarget, 'detail-idle'),
    ('retarget-reverse', escape_then(3000), 'detail-idle'),
    ('retarget-same', escape_then(3001), 'detail-idle'),
]

DEBUG_CASES = [
    ('zhit', hit_probe, 'gallery-idle'),
    ('ztaplog', tap_log, 'detail-idle'),
]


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


def run_case(browser, base, fixtures_url, name, action, expect_end, opts):
    fixtures = SafeFixtures(base, fixtures_url, hold_uploads=False, hold_details=False)
    context = create_context(
        browser,
        base,
        route_handler=fixtures,
        width=390,
        height=844,
        is_mobile=True,
        has_touch=True,
        reduced_motion='no-preference',
        motion='standard',
        user=USER,
        init_scripts=('globalThis.__HERO_PROBE__ = true;',),
    )
    init_path = os.environ.get('HERO_PROBE_INIT')
    if init_path:
        context.add_init_script(path=init_path)
    page = context.new_page()
    page.set_default_timeout(15000)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    cdp = context.new_cdp_session(page)
    try:
        page.goto(base + '/user/1', wait_until='networkidle')
        expect(page.locator('[data-tab-pane-active] ' + THUMB)).to_have_count(12)
        cdp.send('Emulation.setTouchEmulationEnabled', {'enabled': True, 'maxTouchPoints': 1})
        cdp.send('Emulation.setCPUThrottlingRate', {'rate': opts['cpu']})
        page.wait_for_timeout(600)
        if opts['dump']:
            page.evaluate('window.__gDetail = true')
        page.evaluate(SAMPLER)
        chunks = []
        if opts['trace']:
            categories = [
                'toplevel',
                'devtools.timeline',
                'blink.user_timing',
                'v8.execute',
                'disabled-by-default-devtools.timeline',
                'benchmark',
                'cc',
                'disabled-by-default-devtools.timeline.frame',
            ]
            if opts['invalidations']:
                categories.append('disabled-by-default-devtools.timeline.invalidationTracking')
            cdp.on('Tracing.dataCollected', lambda e: chunks.extend(e['value']))
            cdp.send(
                'Tracing.start',
                {
                    'categories': ','.join(categories),
                    'transferMode': 'ReportEvents',
                },
            )
        film = []
        if opts['film']:
            def on_frame(ev):
                film.append((ev['metadata']['timestamp'], ev['data']))
                try:
                    cdp.send('Page.screencastFrameAck', {'sessionId': ev['sessionId']})
                except Exception:
                    pass

            cdp.on('Page.screencastFrame', on_frame)
            cdp.send(
                'Page.startScreencast',
                {'format': 'jpeg', 'quality': 60, 'maxWidth': 390, 'maxHeight': 844, 'everyNthFrame': 1},
            )
        if opts['profile']:
            cdp.send('Profiler.enable')
            cdp.send('Profiler.setSamplingInterval', {'interval': 200})
            cdp.send('Profiler.start')
        action(page, cdp, use_click=opts['click'])
        try:
            page.wait_for_function(f"document.documentElement.dataset.imageHeroState==='{expect_end}'", timeout=6000)
        except Exception:
            pass
        page.wait_for_timeout(400)
        frames = page.evaluate('window.__gOn=false;window.__g')
        if opts['profile']:
            prof = cdp.send('Profiler.stop')['profile']
            prof_dir = pathlib.Path(opts['profile_dir'])
            prof_dir.mkdir(parents=True, exist_ok=True)
            with open(prof_dir / f'{name}.cpuprofile', 'w', encoding='utf-8') as handle:
                json.dump(prof, handle)
        if opts['film']:
            film_dir = pathlib.Path(opts['film'])
            cdp.send('Page.stopScreencast')
            film_dir.mkdir(parents=True, exist_ok=True)
            t0 = film[0][0] if film else 0
            for ts, data in film:
                with open(film_dir / f'{name}-{int((ts - t0) * 1000):05d}.jpg', 'wb') as handle:
                    handle.write(base64.b64decode(data))
            with open(film_dir / f'{name}.json', 'w', encoding='utf-8') as handle:
                json.dump(frames, handle)
        if opts['trace']:
            done = []
            cdp.once('Tracing.tracingComplete', lambda _: done.append(1))
            cdp.send('Tracing.end')
            while not done:
                page.wait_for_timeout(50)
            if opts['film']:
                with open(pathlib.Path(opts['film']) / f'{name}.trace.json', 'w', encoding='utf-8') as handle:
                    json.dump(chunks, handle)
            marks = sorted((e['ts'], e['name']) for e in chunks if e.get('name', '').startswith('hero-phase:') and e.get('ts'))
            begin = next((ts for ts, n in marks if n == 'hero-phase:opening.flight'), marks[0][0] if marks else 0)
            finish = next((ts for ts, n in reversed(marks) if n.endswith('-idle')), float('inf'))
            states = {}
            for ev in chunks:
                if ev.get('name') != 'PipelineReporter' or ev.get('ph') != 'b' or not (begin <= ev.get('ts', 0) <= finish):
                    continue
                args = ev.get('args', {})
                fr = args.get('frame_reporter') or args.get('chrome_frame_reporter') or {}
                st = fr.get('state', '?').replace('STATE_', '')
                if st == 'NO_UPDATE_DESIRED':
                    continue
                key = st + ('*' if fr.get('affects_smoothness') else '')
                states[key] = states.get(key, 0) + 1
                if st == 'DROPPED' and fr.get('affects_smoothness'):
                    phase = next((n.split(':', 1)[1] for ts, n in reversed(marks) if ts <= ev['ts']), '?')
                    states.setdefault('drops', []).append((round((ev['ts'] - begin) / 1000), phase))
            print('   frames', states, flush=True)
            tasks = dedupe_tasks(
                [
                    e
                    for e in chunks
                    if e.get('ph') == 'X'
                    and e.get('name') in ('RunTask', 'ThreadControllerImpl::RunTask')
                    and e.get('dur', 0) > 30000
                ]
            )
            base_ts = min((e['ts'] for e in chunks if e.get('ts')), default=0)
            for task in tasks:
                inner = [
                    e
                    for e in chunks
                    if e.get('ph') == 'X'
                    and e.get('pid') == task.get('pid')
                    and e.get('tid') == task.get('tid')
                    and task['ts'] <= e.get('ts', 0) <= task['ts'] + task['dur']
                    and e.get('dur', 0) > 4000
                    and e.get('name') not in ('RunTask', 'ThreadControllerImpl::RunTask')
                ]
                desc = []
                for ev in sorted(inner, key=lambda e: -e['dur'])[:8]:
                    d = ev.get('args', {}).get('data', {})
                    desc.append(
                        f"{ev['name']}:{d.get('functionName') or d.get('type') or d.get('url', '')[-30:] or ''}:{round(ev['dur'] / 1000)}"
                    )
                print('   task', round((task['ts'] - base_ts) / 1000), round(task['dur'] / 1000), desc)
        analyse(name, frames, expect_end)
        if opts['marks']:
            print(
                '   marks',
                page.evaluate(
                    "()=>performance.getEntriesByType('mark')"
                    ".filter(m=>m.startTime>window.__gt0&&/hx:(rev|pull|respond)|hero-phase/.test(m.name))"
                    '.map(m=>[m.name,Math.round(m.startTime-window.__gt0)])'
                ),
            )
            print(
                '   rm',
                page.evaluate(
                    '()=>(globalThis.__RM__||[]).filter(r=>r[0]>window.__gt0).map(r=>[r[0]-Math.round(window.__gt0),r[1],r[2],r[3]])'
                ),
            )
        if opts['dump']:
            for f in frames:
                print('   ', f['t'], f['phase'], f['gesture'], f['who'], f['top'], f['stageTop'], f['routeTop'])
        if errors:
            print('   errors', errors[:3])
        return frames
    finally:
        cdp.detach()
        context.close()


def main():
    runner = parse_runner_args()
    rest = runner.rest
    only = next((a.split('=', 1)[1] for a in rest if a.startswith('--only=')), '')
    include_debug = '--debug' in rest or only.startswith('z')
    profile_env = os.environ.get('HERO_PROBE_PROFILE_DIR')
    opts = {
        'cpu': int(next((a.split('=', 1)[1] for a in rest if a.startswith('--cpu=')), '4')),
        'repeat': int(next((a.split('=', 1)[1] for a in rest if a.startswith('--repeat=')), '1')),
        'film': next((a.split('=', 1)[1] for a in rest if a.startswith('--film=')), ''),
        'profile': '--profile' in rest,
        'profile_dir': pathlib.Path(profile_env) if profile_env else output_dir('hero-gestures', create=False),
        'trace': '--trace' in rest or '--invalidations' in rest,
        'invalidations': '--invalidations' in rest,
        'dump': '--dump' in rest,
        'marks': '--marks' in rest,
        'click': '--click' in rest,
    }
    cases = list(CASES) + (list(DEBUG_CASES) if include_debug else [])

    with sync_playwright() as playwright:
        with launch_browser(playwright) as browser:
            for name, action, end in cases:
                if only and not name.startswith(only):
                    continue
                for _ in range(opts['repeat']):
                    run_case(browser, runner.base, runner.fixtures, name, action, end, opts)


if __name__ == '__main__':
    main()

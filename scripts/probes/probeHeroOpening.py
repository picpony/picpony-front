"""Scroll smoothness during an opening, and the wait between flyer landing and detail completion.

Run: `bun run perf:hero-open` (`--cpu=4 --opens=5 --detail-delay=0 --no-scroll --dump`)
"""
import json
import pathlib
import re
import statistics
import sys
import time

_BROWSER_LIB = pathlib.Path(__file__).resolve().parents[2] / 'tests' / 'browser' / 'lib'
if str(_BROWSER_LIB) not in sys.path:
    sys.path.insert(0, str(_BROWSER_LIB))

from playwright.sync_api import expect, sync_playwright
from fixtures import GalleryFixtures, THUMB, USER, create_context
from runtime import launch_browser, parse_runner_args

DETAIL_IMAGE_RE = re.compile(r'/images/\d+')

RECORDER = """() => {
  window.__p = {frames: [], tasks: []};
  window.__rec = false;
  const frame = t => {
    if (window.__rec) {
      const st = document.querySelector('[data-image-hero-stage-scroll]');
      const rt = document.querySelector('[data-image-hero-surface-id] .image-detail-overlay-scroll');
      const body = document.querySelector('[data-image-hero-surface-id] [data-image-detail-reveal="body"] button');
      window.__p.frames.push({
        t,
        stage: st ? st.scrollTop : null,
        route: rt ? rt.scrollTop : null,
        body: body && body.checkVisibility() ? 100 : null,
        state: document.documentElement.dataset.imageHeroState,
      });
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  new PerformanceObserver(list => {
    if (window.__rec) for (const e of list.getEntries()) window.__p.tasks.push({at: e.startTime, d: e.duration});
  }).observe({type: 'longtask'});
}"""


class DelayedFixtures(GalleryFixtures):
    def __init__(self, base, fixtures_url, *, detail_delay_ms=0, **kwargs):
        super().__init__(base, fixtures_url, **kwargs)
        self.detail_delay_ms = detail_delay_ms

    def __call__(self, route):
        if self.detail_delay_ms and DETAIL_IMAGE_RE.search(route.request.url):
            time.sleep(self.detail_delay_ms / 1000)
        super().__call__(route)


def run_width(browser, base, fixtures_url, width, *, cpu, opens, detail_delay, no_scroll, dump):
    mobile = width < 500
    fixtures = DelayedFixtures(base, fixtures_url, detail_delay_ms=detail_delay, hold_uploads=False, hold_details=False)
    context = create_context(
        browser,
        base,
        route_handler=fixtures,
        width=width,
        height=900,
        reduced_motion='no-preference',
        is_mobile=mobile,
        has_touch=mobile,
        motion='standard',
        motion_speed='default',
        user=USER,
        init_scripts=('(' + RECORDER + ')()',),
    )
    page = context.new_page()
    page.set_default_timeout(10000)
    cdp = context.new_cdp_session(page)
    out = []
    try:
        page.goto(base + '/user/1', wait_until='networkidle')
        expect(page.locator('[data-tab-pane-active] ' + THUMB)).to_have_count(12)
        page.wait_for_timeout(800)
        if cpu > 1:
            cdp.send('Emulation.setCPUThrottlingRate', {'rate': cpu})
        ids = page.eval_on_selector_all('[data-tab-pane-active] ' + THUMB, 'ns => ns.map(n => Number(n.dataset.imageHeroId))')
        for n in range(opens):
            image_id = ids[n % len(ids)]
            thumb = page.locator(f'[data-tab-pane-active] {THUMB}[data-image-hero-id="{image_id}"]')
            thumb.scroll_into_view_if_needed()
            page.wait_for_timeout(500)
            box = thumb.bounding_box()
            x, y = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
            t0 = page.evaluate('window.__p={frames:[],tasks:[]};window.__rec=true;performance.now()')
            if mobile:
                cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': x, 'y': y}]})
                cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
            else:
                page.mouse.move(x, y)
                page.mouse.down()
                page.mouse.up()
            page.wait_for_timeout(30)
            cx, cy = width / 2, 600
            if not no_scroll:
                if mobile:
                    for _ in range(3):
                        cdp.send(
                            'Input.synthesizeScrollGesture',
                            {
                                'x': int(cx),
                                'y': int(cy),
                                'yDistance': -260,
                                'speed': 1400,
                                'gestureSourceType': 'touch',
                                'preventFling': False,
                            },
                        )
                else:
                    page.mouse.move(cx, cy)
                    for _ in range(24):
                        page.mouse.wheel(0, 40)
                        page.wait_for_timeout(16)
            try:
                page.wait_for_function("document.documentElement.dataset.imageHeroState==='detail-idle'", timeout=8000)
            except Exception:
                pass
            page.wait_for_timeout(700)
            data = page.evaluate('window.__rec=false;window.__p')
            frames = data['frames']
            phases = []
            for f in frames:
                if not phases or phases[-1]['phase'] != f['state']:
                    phases.append({'phase': f['state'], 'at': f['t']})
            idle_at = next((p['at'] for p in phases if p['phase'] == 'detail-idle'), None)
            landed_at = next((p['at'] for p in phases if p['phase'] == 'opening.landed'), None)
            win = [f for f in frames if idle_at is None or f['t'] <= idle_at]
            gaps = [b['t'] - a['t'] for a, b in zip(win, win[1:])]
            body_at = next((f['t'] for f in frames if f['body'] and f['body'] > 40), None)
            moved = sum(
                1 for a, b in zip(win, win[1:]) if (b['stage'] or b['route'] or 0) != (a['stage'] or a['route'] or 0)
            )
            res = {
                'id': image_id,
                'landed': round(landed_at - t0) if landed_at else None,
                'idle': round(idle_at - t0) if idle_at else None,
                'body': round(body_at - t0) if body_at else None,
                'frames': len(win),
                'p50gap': round(statistics.median(gaps), 1) if gaps else None,
                'maxgap': round(max(gaps), 1) if gaps else None,
                'over33': sum(1 for g in gaps if g > 33.4),
                'scrollFramesMoved': moved,
                'longtasks': [round(t['d']) for t in data['tasks'] if idle_at is None or t['at'] <= idle_at],
                'phases': [(p['phase'], round(p['at'] - t0)) for p in phases],
            }
            if dump:
                print(
                    '  ',
                    ' '.join(
                        f"{round(f['t'] - t0)}:{f['state'][:9] if f['state'] else '-'}:{f['stage']}/{f['route']}"
                        for f in frames[:90]
                    ),
                )
            out.append(res)
            print(width, json.dumps(res), flush=True)
            page.keyboard.press('Escape')
            try:
                page.wait_for_function("document.documentElement.dataset.imageHeroState==='gallery-idle'", timeout=6000)
            except Exception:
                page.goto(base + '/user/1', wait_until='networkidle')
            page.wait_for_timeout(700)
        return out
    finally:
        cdp.detach()
        context.close()


def main():
    runner = parse_runner_args()
    rest = runner.rest
    cpu = next((float(a.split('=', 1)[1]) for a in rest if a.startswith('--cpu=')), 1.0)
    opens = next((int(a.split('=', 1)[1]) for a in rest if a.startswith('--opens=')), 5)
    detail_delay = next((int(a.split('=', 1)[1]) for a in rest if a.startswith('--detail-delay=')), 0)
    no_scroll = '--no-scroll' in rest
    dump = '--dump' in rest

    with sync_playwright() as playwright:
        with launch_browser(playwright) as browser:
            for width in (1440, 390):
                run_width(
                    browser,
                    runner.base,
                    runner.fixtures,
                    width,
                    cpu=cpu,
                    opens=opens,
                    detail_delay=detail_delay,
                    no_scroll=no_scroll,
                    dump=dump,
                )


if __name__ == '__main__':
    main()

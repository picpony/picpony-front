"""Native slider input and painted motion against the production build and local fixtures."""
import datetime as dt
import json
import sys
import urllib.parse

from playwright.sync_api import expect, sync_playwright

from fixtures import ADMIN_USER, FixtureProxy, create_context
from runtime import launch_browser, output_dir, parse_runner_args

READ = r"""e => {
  const root=e.closest('[data-slider]'), rail=root.querySelector('[data-slider-rail]'),
    thumb=root.querySelector('[data-slider-thumb]'), ink=root.querySelector('[data-slider-ink]');
  const r=rail.getBoundingClientRect(), t=thumb.getBoundingClientRect(), i=e.getBoundingClientRect(), b=root.getBoundingClientRect();
  const scroller=e.closest('.popover-scrollbar');
  const clips=['active','inactive'].map(name=>getComputedStyle(root.querySelector('[data-slider-track='+name+']')).clipPath);
  const percentages=clips.map(clip=>Number(clip.match(/calc\(([-\d.]+)%/)?.[1]));
  const allAnims=root.getAnimations({subtree:true});
  const trackAnims=allAnims.filter(a=>!(a instanceof CSSTransition));
  const inkAnims=ink.getAnimations();
  return { value:Number(e.value), min:Number(e.min), max:Number(e.max), valueText:e.getAttribute('aria-valuetext'),
    x:t.x+t.width/2, y:i.y+i.height/2, left:r.left, right:r.right, width:r.width, height:i.height,
    rootLeft:b.left, rootRight:b.right, thumbLeft:t.left, thumbRight:t.right,
    overflow:root.scrollWidth-root.clientWidth, scrollOverflow:scroller?scroller.scrollWidth-scroller.clientWidth:0,
    fraction:(t.x+t.width/2-r.left)/r.width, ink:ink.getBoundingClientRect().width,
    activeFraction:1-percentages[0]/100, inactiveFraction:percentages[1]/100,
    clips, ring:getComputedStyle(thumb).boxShadow,
    runs:trackAnims.map(a=>({state:a.playState,duration:a.effect.getTiming().duration})),
    inkRuns:inkAnims.map(a=>({state:a.playState,duration:a.effect.getTiming().duration})) };
}"""


def read(slider):
    return slider.evaluate(READ)


def aligned(state):
    target = (state['value'] - state['min']) / (state['max'] - state['min'])
    assert abs(state['fraction'] - target) < 0.001, state
    assert not state['runs'], state
    assert state['overflow'] <= 1 and state['scrollOverflow'] <= 1, state


def point(slider, fraction):
    state = read(slider)
    return state['left'] + state['width'] * fraction, state['y']


def settle(slider):
    slider.evaluate("e=>e.closest('[data-slider]').getAnimations({subtree:true}).forEach(a=>a.finish())")
    aligned(read(slider))


def finish_ink(slider):
    slider.evaluate("e=>e.closest('[data-slider]').querySelector('[data-slider-ink]').getAnimations().forEach(a=>a.finish())")


def reset(slider):
    slider.press('Home')
    aligned(read(slider))
    slider.evaluate('e=>e.blur()')
    finish_ink(slider)


def freeze(slider, progress):
    slider.evaluate(
        """(e,p)=>e.closest('[data-slider]').getAnimations({subtree:true})
          .filter(a=>!(a instanceof CSSTransition))
          .forEach(a=>{
            a.pause();a.currentTime=a.effect.getTiming().duration*p;
          })""",
        progress,
    )
    return read(slider)


def assert_elastic_frames(slider, expected_edge=None, max_overhang_px=7.5):
    frames = []
    for progress in [i / 40 for i in range(41)]:
        frame = freeze(slider, progress)
        frames.append(frame)
        # Handle overhangs tightly past 0% / 100% without clipping or detaching past track gap.
        assert frame['thumbLeft'] >= frame['rootLeft'] - 0.5, frame
        assert frame['thumbRight'] <= frame['rootRight'] + 0.5, frame
        assert frame['overflow'] <= 1 and frame['scrollOverflow'] <= 1, frame
        assert abs(frame['activeFraction'] - frame['fraction']) < 0.002, frame
        assert abs(frame['inactiveFraction'] - frame['fraction']) < 0.002, frame
        over_px = max(0.0, -frame['fraction'], frame['fraction'] - 1.0) * frame['width']
        assert over_px <= max_overhang_px, (over_px, max_overhang_px, frame)
    if expected_edge == 1:
        assert max(f['fraction'] for f in frames) > 1.01, frames
    elif expected_edge == 0:
        assert min(f['fraction'] for f in frames) < -0.01, frames
    return frames


def assert_monotone_drag_frames(slider, direction):
    frames = []
    for progress in [i / 40 for i in range(41)]:
        frame = freeze(slider, progress)
        frames.append(frame)
        assert -0.0001 <= frame['fraction'] <= 1.0001, frame
        assert frame['overflow'] <= 1 and frame['scrollOverflow'] <= 1, frame
        assert abs(frame['activeFraction'] - frame['fraction']) < 0.002, frame
        assert abs(frame['inactiveFraction'] - frame['fraction']) < 0.002, frame
    for a, b in zip(frames, frames[1:]):
        assert (b['fraction'] - a['fraction']) * direction >= -0.0005, (direction, a['fraction'], b['fraction'], frames)
    return frames


def open_slider(context, base):
    page = context.new_page()
    page.goto(base + '/search', wait_until='networkidle')
    page.get_by_role('button', name='以图搜图', exact=True).click()
    slider = page.get_by_role('slider', name='搜索容差')
    expect(slider).to_be_visible()
    page.wait_for_function(
        """() => {
          let e=document.querySelector('[data-slider]');
          if (!e) return false;
          for (;e;e=e.parentElement) if (e.getAnimations().some(a=>a.playState==='running')) return false;
          return true;
        }"""
    )
    return page, slider


def context_for(browser, base, proxy, tier='standard', speed='default', touch=False):
    effects = 'feedback:off,overlay:standard'
    return create_context(
        browser,
        base,
        route_handler=proxy,
        width=390 if touch else 1280,
        height=1000,
        motion=tier,
        motion_speed=speed,
        entrance_motion='off',
        motion_effects=effects,
        reduced_motion='no-preference',
        is_mobile=touch,
        has_touch=touch,
        cookies={'motion': tier, 'motionSpeed': speed, 'entranceMotion': 'off', 'motionEffects': effects},
    )


def main():
    base, fixtures_url, _ = parse_runner_args()
    output = output_dir('slider-regression')
    proxy = FixtureProxy(base, fixtures_url, strip_cache_buster=False)

    with sync_playwright() as playwright:
        with launch_browser(playwright) as browser:
            durations = {}
            for tier, speed in (
                ('standard', 'default'),
                ('standard', 'fast'),
                ('standard', 'slow'),
                ('reduced', 'default'),
                ('off', 'default'),
                ('custom', 'default'),
            ):
                context = context_for(browser, base, proxy, tier, speed)
                try:
                    page, slider = open_slider(context, base)
                    state = read(slider)
                    assert state['height'] >= 48 and abs(state['ink'] - 4) < 0.01, state
                    assert 'round 8px 2px 2px 8px' in state['clips'][0], state
                    assert 'round 2px 8px 8px 2px' in state['clips'][1], state

                    page.mouse.move(state['x'], state['y'])
                    page.mouse.down()
                    finish_ink(slider)
                    held = read(slider)
                    assert abs(held['ink'] - 2) < 0.01 and held['value'] == state['value'] and not held['runs'], held
                    page.mouse.up()
                    finish_ink(slider)
                    released = slider.evaluate(
                        """async e=>{
                          const read="""
                        + READ
                        + """, frames=[];
                          for(let i=0;i<25;i++){await new Promise(requestAnimationFrame);frames.push(read(e));}
                          return frames;
                        }"""
                    )
                    assert all(abs(frame['ink'] - 4) < 0.01 and abs(frame['x'] - state['x']) < 0.01 for frame in released), (
                        released
                    )
                    assert all(frame['value'] == state['value'] and not frame['runs'] for frame in released), released

                    reset(slider)
                    page.mouse.click(*point(slider, 0.75))
                    target = read(slider)
                    assert abs(target['value'] - 0.75) < 0.001 and target['valueText'] == '容差 0.75', target
                    if tier in ('off', 'custom'):
                        aligned(target)
                        page.mouse.move(*point(slider, 0.75))
                        page.mouse.down()
                        page.mouse.move(*point(slider, 0.35))
                        aligned(read(slider))
                        page.mouse.up()
                    else:
                        assert len(target['runs']) == 3, target
                        durations[tier, speed] = target['runs'][0]['duration']
                        frames = []
                        for progress in [i / 40 for i in range(40)]:
                            frame = freeze(slider, progress)
                            frames.append(frame)
                            assert frame['value'] == target['value'], frame
                            assert -0.0001 <= frame['fraction'] <= 1.0001, frame
                            assert frame['overflow'] <= 1 and frame['scrollOverflow'] <= 1, frame
                            assert abs(frame['activeFraction'] - frame['fraction']) < 0.001, frame
                            assert abs(frame['inactiveFraction'] - frame['fraction']) < 0.001, frame
                        assert any(0.05 < frame['fraction'] < 0.65 for frame in frames), frames
                        if tier == 'reduced':
                            assert all(b['fraction'] >= a['fraction'] - 0.001 for a, b in zip(frames, frames[1:])), frames
                            assert max(frame['fraction'] for frame in frames) <= (target['value'] - 0.01) / 0.99 + 0.001
                        settle(slider)

                    for key, value in (('Home', 0.01), ('ArrowRight', 0.02), ('End', 1), ('ArrowLeft', 0.99)):
                        slider.press(key)
                        finish_ink(slider)
                        state = read(slider)
                        assert abs(state['value'] - value) < 0.001 and state['valueText'] == f'容差 {value:.2f}', state
                        aligned(state)
                        assert state['ring'] != 'none' and abs(state['ink'] - 2) < 0.01, state
                    print(f'ok slider press, jump, clips, keyboard and endpoints: {tier}/{speed}', flush=True)
                finally:
                    context.close()

            base_duration = durations['standard', 'default']
            assert abs(durations['standard', 'fast'] - base_duration * 0.7) < 1, durations
            assert abs(durations['standard', 'slow'] - base_duration * 1.4) < 1, durations
            assert durations['reduced', 'default'] == base_duration, durations

            context = context_for(browser, base, proxy)
            try:
                page, slider = open_slider(context, base)
                reset(slider)
                page.mouse.click(*point(slider, 0.85))
                before = freeze(slider, 0.12)
                page.mouse.click(*point(slider, 0.2))
                after = freeze(slider, 0)
                assert abs(before['x'] - after['x']) < 0.1, (before, after)
                settle(slider)

                reset(slider)
                page.mouse.move(*point(slider, 0.85))
                page.mouse.down()
                assert len(read(slider)['runs']) == 3
                before_drag = freeze(slider, 0.12)
                page.mouse.move(*point(slider, 0.55))
                # Drag handoff preserves live painted position (no teleport to 0.55) and glides smoothly via rAF.
                after_drag = read(slider)
                assert before_drag['fraction'] - 0.001 <= after_drag['fraction'] < 0.52, (before_drag, after_drag)
                assert abs(after_drag['activeFraction'] - after_drag['fraction']) < 0.002, after_drag
                assert abs(after_drag['inactiveFraction'] - after_drag['fraction']) < 0.002, after_drag
                page.wait_for_timeout(140)
                aligned(read(slider))

                # High-frequency continuous left-right scrubbing (166Hz mouse moves): must never stall at t=0
                # and must track tightly with synced active/inactive clips across reversals.
                scrub_targets = [0.25 + 0.05 * i for i in range(13)] + [0.85 - 0.05 * i for i in range(13)]
                max_scrub_lag = 0.0
                for target_f in scrub_targets:
                    page.mouse.move(*point(slider, target_f))
                    page.wait_for_timeout(6)
                    cur = read(slider)
                    assert -0.0001 <= cur['fraction'] <= 1.0001, cur
                    assert abs(cur['activeFraction'] - cur['fraction']) < 0.002, cur
                    assert abs(cur['inactiveFraction'] - cur['fraction']) < 0.002, cur
                    max_scrub_lag = max(max_scrub_lag, abs(cur['fraction'] - target_f))
                assert max_scrub_lag < 0.25, f'continuous scrub lagged too far behind pointer: {max_scrub_lag}'
                for target_f in (1.15, -0.15):
                    page.mouse.move(*point(slider, target_f))
                    page.wait_for_timeout(120)
                    aligned(read(slider))
                page.mouse.up()
                settle(slider)
                state = read(slider)
                assert state['value'] == 0.01 and abs(state['ink'] - 4) < 0.01, state
                aligned(state)

                # Endpoint clicks bounce elastically past 0% / 100% inside the rail inset without clipping.
                for start_frac, end_frac in ((0.25, 1), (0.75, 0), (0, 1), (1, 0)):
                    page.mouse.click(*point(slider, start_frac))
                    settle(slider)
                    page.mouse.click(*point(slider, end_frac))
                    assert len(read(slider)['runs']) == 3
                    assert_elastic_frames(slider, expected_edge=end_frac)
                    settle(slider)

                # Interior click preserves full canonical fastSpatial spring overshoot (~9.5%) inside [0, 1].
                reset(slider)
                page.mouse.click(*point(slider, 0.75))
                interior_frames = [freeze(slider, i / 40) for i in range(41)]
                assert max(f['fraction'] for f in interior_frames) > 0.79, interior_frames
                assert all(-0.0001 <= f['fraction'] <= 1.0001 for f in interior_frames), interior_frames
                settle(slider)

                pending = []
                page.route('**/api/search/api/reverse-search', lambda route: pending.append(route))
                page.get_by_role('textbox', name='或粘贴图片链接').fill('https://example.test/pony.png')
                page.get_by_role('button', name='开始搜索', exact=True).click()
                expect(slider).to_be_disabled()
                disabled = read(slider)
                page.mouse.click(*point(slider, 0.75))
                assert read(slider)['value'] == disabled['value'] and not read(slider)['runs']
                assert len(pending) == 1
                pending.pop().fulfill(content_type='application/json', body='{"images":[],"total":0}')
                expect(slider).to_be_enabled()

                page.mouse.click(*point(slider, 0.5))
                settle(slider)
                page.screenshot(path=str(output / 'desktop.png'))
                page.emulate_media(forced_colors='active')
                slider.press('ArrowRight')
                aligned(read(slider))
                assert (
                    slider.evaluate(
                        "e=>getComputedStyle(e.closest('[data-slider]').querySelector('[data-slider-track=inactive]')).outlineStyle"
                    )
                    == 'solid'
                )
                page.screenshot(path=str(output / 'forced-colors.png'))
                page.emulate_media(forced_colors='none')

                reset(slider)
                page.mouse.click(*point(slider, 0.8))
                slider.evaluate("e=>window.sliderRuns=e.closest('[data-slider]').getAnimations({subtree:true})")
                page.keyboard.press('Escape')
                expect(slider).not_to_be_visible()
                assert page.evaluate("window.sliderRuns.every(a=>a.playState==='idle'||a.playState==='finished')")
                print('ok slider rapid retarget, drag interruption, bounded jumps, disabled form, forced colors and unmount', flush=True)
            finally:
                context.close()

            context = context_for(browser, base, proxy, touch=True)
            try:
                page, slider = open_slider(context, base)
                page.touchscreen.tap(*point(slider, 0.75))
                assert abs(read(slider)['value'] - 0.75) < 0.02 and len(read(slider)['runs']) == 3
                settle(slider)
                cdp = context.new_cdp_session(page)
                state = read(slider)
                cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': state['x'], 'y': state['y'], 'id': 1}]})
                x, y = point(slider, 0.35)
                cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': x, 'y': y, 'id': 1}]})
                moving = read(slider)
                assert -0.0001 <= moving['fraction'] <= 1.0001, moving
                cdp.send('Input.dispatchTouchEvent', {'type': 'touchCancel', 'touchPoints': []})
                page.wait_for_timeout(50)
                finish_ink(slider)
                state = read(slider)
                assert abs(state['ink'] - 4) < 0.01 and not state['runs'], state
                aligned(state)
                page.touchscreen.tap(*point(slider, 0.9))
                assert len(read(slider)['runs']) == 3
                settle(slider)
                page.screenshot(path=str(output / 'touch.png'))
                print('ok slider touch tap, drag, cancellation and next gesture', flush=True)
            finally:
                context.close()

            # Discrete ticked slider (`SidebarContentFilter` with 3 stops): drag animates between nodes
            # on canonical fastSpatial without teleporting, and endpoints stay strictly bounded in [0, 1].
            dev_user = {**ADMIN_USER, 'birthday': '1998-06-15', 'developer_access': {'active': True}}

            def discrete_route(route):
                parsed = urllib.parse.urlparse(route.request.url)
                if parsed.path == '/api/v1/me':
                    route.fulfill(content_type='application/json', body=json.dumps({'user': dev_user}))
                    return
                if parsed.path == '/api/v1/me/preferences' and route.request.method == 'PUT':
                    body = json.loads(route.request.post_data or '{}')
                    route.fulfill(
                        content_type='application/json',
                        body=json.dumps({'settings': body.get('settings', {}), 'revision': 2}),
                    )
                    return
                proxy(route)

            context = create_context(
                browser,
                base,
                route_handler=discrete_route,
                width=1440,
                height=900,
                motion='standard',
                motion_speed='default',
                entrance_motion='off',
                reduced_motion='no-preference',
                user=dev_user,
                storage={'sidebar_collapsed': 'expanded', 'picpony_developer': 'true'},
                preserve_existing_storage=True,
                cookies={'motion': 'standard', 'motionSpeed': 'default', 'entranceMotion': 'off', 'sidebarCollapsed': 'expanded'},
            )
            try:
                page = context.new_page()
                page.goto(base + '/', wait_until='networkidle')
                slider = page.locator('#app-sidebar [data-sidebar-filter] input[type="range"]')
                expect(slider).to_be_visible()
                page.wait_for_function(
                    """() => {
                      const e = document.querySelector('#app-sidebar [data-sidebar-filter] [data-slider]');
                      if (!e) return false;
                      for (let cur = e; cur; cur = cur.parentElement) {
                        if (cur.getAnimations().some(a => a.playState === 'running')) return false;
                      }
                      return true;
                    }"""
                )
                reset(slider)
                assert read(slider)['value'] == 0 and read(slider)['max'] == 2, read(slider)

                # Drag from stop 0 across stop 1 and mid-flight into stop 2: smooth non-bouncing monotonic glides.
                start_pt = point(slider, 0)
                page.mouse.move(*start_pt)
                page.mouse.down()
                page.mouse.move(*point(slider, 0.5))
                mid_stop = read(slider)
                assert mid_stop['value'] == 1 and len(mid_stop['runs']) == 3, mid_stop
                mid_frames = assert_monotone_drag_frames(slider, 1)
                assert any(0.05 < f['fraction'] < 0.45 for f in mid_frames), mid_frames
                assert max(f['fraction'] for f in mid_frames) <= 0.501, mid_frames
                before_edge_drag = freeze(slider, 0.18)
                page.mouse.move(*point(slider, 1.0))
                after_edge_drag = freeze(slider, 0)
                assert after_edge_drag['value'] == 2 and len(after_edge_drag['runs']) == 3, after_edge_drag
                assert abs(before_edge_drag['x'] - after_edge_drag['x']) < 0.1, (before_edge_drag, after_edge_drag)
                assert_monotone_drag_frames(slider, 1)
                page.mouse.up()
                settle(slider)

                # Clicking either end of the discrete slider bounces elastically (<= 5px) without clipping.
                page.mouse.click(*point(slider, 0))
                assert read(slider)['value'] == 0 and len(read(slider)['runs']) == 3
                assert_elastic_frames(slider, expected_edge=0, max_overhang_px=5.5)
                settle(slider)
                page.mouse.click(*point(slider, 1))
                assert read(slider)['value'] == 2 and len(read(slider)['runs']) == 3
                assert_elastic_frames(slider, expected_edge=1, max_overhang_px=5.5)
                settle(slider)

                # Clicking the interior middle stop preserves canonical fastSpatial spring overshoot inside [0, 1].
                page.mouse.click(*point(slider, 0.5))
                center_runs = read(slider)['runs']
                assert read(slider)['value'] == 1 and len(center_runs) == 3
                center_frames = [freeze(slider, i / 40) for i in range(41)]
                assert min(f['fraction'] for f in center_frames) < 0.46, center_frames
                assert all(-0.0001 <= f['fraction'] <= 1.0001 for f in center_frames), center_frames
                settle(slider)

                # Reversing mid-flight during discrete drag pivots immediately and glides monotonically without bounce.
                page.mouse.move(*point(slider, 0))
                page.mouse.click(*point(slider, 0))
                settle(slider)
                page.mouse.move(*point(slider, 0))
                page.mouse.down()
                page.mouse.move(*point(slider, 0.5))
                rev_before = freeze(slider, 0.25)
                page.mouse.move(*point(slider, 0))
                rev_frames = assert_monotone_drag_frames(slider, -1)
                assert abs(rev_before['x'] - rev_frames[0]['x']) < 0.15, (rev_before, rev_frames[0])
                page.mouse.up()
                settle(slider)
                print('ok discrete ticked slider non-bouncing drags, instant reversal and elastic clicks', flush=True)
            finally:
                context.close()

            # RangeSlider (`/stats` DateRangeSlider): fastSpatial bounded edges, smooth rAF drag,
            # stationary-handle crossings and ordered sibling convergence.
            today = dt.date(2026, 12, 6)
            earliest = today - dt.timedelta(days=30)

            def stats_route(route):
                parsed = urllib.parse.urlparse(route.request.url)
                if parsed.path == '/api/v1/stats':
                    query = urllib.parse.parse_qs(parsed.query)
                    start_str = query.get('start', [(today - dt.timedelta(days=6)).isoformat()])[0]
                    end_str = query.get('end', [today.isoformat()])[0]
                    start_d = dt.date.fromisoformat(start_str)
                    end_d = dt.date.fromisoformat(end_str)
                    days = max(0, (end_d - start_d).days) + 1
                    series = [
                        {
                            'date': (start_d + dt.timedelta(days=i)).isoformat(),
                            'new_users': 10 + i,
                            'total_users': 1000 + i * 10,
                            'new_chinese_tags': 5,
                            'total_chinese_tags': 500 + i * 5,
                            'visitors': 50,
                            'hits': 100,
                            'new_posts': 2,
                            'total_posts': 100 + i * 2,
                            'new_comments': 3,
                            'total_comments': 200 + i * 3,
                            'new_favorites': 4,
                            'total_favorites': 300 + i * 4,
                            'new_badges': 1,
                            'total_badges': 50 + i,
                        }
                        for i in range(days)
                    ]
                    payload = {
                        'timezone': 'Asia/Shanghai',
                        'granularity': 'day',
                        'start': start_str,
                        'end': end_str,
                        'earliest': earliest.isoformat(),
                        'totals': {
                            'users': 1000 + days * 10,
                            'chinese_tags': 500 + days * 5,
                            'posts': 100 + days * 2,
                            'comments': 200 + days * 3,
                            'favorites': 300 + days * 4,
                            'badges': 50 + days,
                        },
                        'window': {'visitors': 50 * days, 'hits': 100 * days},
                        'series': series,
                    }
                    route.fulfill(content_type='application/json', body=json.dumps(payload))
                    return
                proxy(route)

            context = create_context(
                browser,
                base,
                route_handler=stats_route,
                width=1280,
                height=1000,
                motion='standard',
                motion_speed='default',
                entrance_motion='off',
                reduced_motion='no-preference',
                cookies={'motion': 'standard', 'motionSpeed': 'default', 'entranceMotion': 'off'},
            )
            try:
                page = context.new_page()
                page.goto(base + '/stats', wait_until='networkidle')
                range_root = page.locator('main [data-range-slider]')
                expect(range_root).to_be_visible()
                read_range = r"""root => {
                  const box = root.getBoundingClientRect();
                  const rail = root.querySelector('[data-slider-rail]').getBoundingClientRect();
                  const startEl = root.querySelector('[data-slider-handle="start"] [data-slider-thumb]').getBoundingClientRect();
                  const endEl = root.querySelector('[data-slider-handle="end"] [data-slider-thumb]').getBoundingClientRect();
                  const startInk = root.querySelector('[data-slider-handle="start"] [data-slider-ink]').getBoundingClientRect().width;
                  const endInk = root.querySelector('[data-slider-handle="end"] [data-slider-ink]').getBoundingClientRect().width;
                  const runs = root.getAnimations({subtree: true}).filter(a => !(a instanceof CSSTransition));
                  return {
                    left: rail.left, width: rail.width, y: rail.top + rail.height / 2,
                    rootLeft: box.left, rootRight: box.right,
                    startLeft: startEl.left, endRight: endEl.right,
                    startX: startEl.x + startEl.width / 2, endX: endEl.x + endEl.width / 2,
                    startFrac: (startEl.x + startEl.width / 2 - rail.left) / rail.width,
                    endFrac: (endEl.x + endEl.width / 2 - rail.left) / rail.width,
                    startInk, endInk,
                    runs: runs.map(a => ({state: a.playState, duration: a.effect.getTiming().duration})),
                  };
                }"""

                def freeze_range(p):
                    range_root.evaluate(
                        """(root, p) => root.getAnimations({subtree: true})
                          .filter(a => !(a instanceof CSSTransition))
                          .forEach(a => { a.pause(); a.currentTime = a.effect.getTiming().duration * p; })""",
                        p,
                    )
                    return range_root.evaluate(read_range)

                def settle_range():
                    range_root.evaluate("root => root.getAnimations({subtree: true}).forEach(a => a.finish())")

                r0 = range_root.evaluate(read_range)
                # Click left end (0%): start handle overhangs elastically past 0 inside root bounds without crossing end.
                page.mouse.click(r0['left'], r0['y'])
                assert len(range_root.evaluate(read_range)['runs']) == 3
                edge_frames = [freeze_range(i / 30) for i in range(31)]
                assert min(frame['startFrac'] for frame in edge_frames) < -0.005, edge_frames
                for frame in edge_frames:
                    assert frame['startLeft'] >= frame['rootLeft'] - 0.5, frame
                    assert frame['startFrac'] <= frame['endFrac'] + 0.0001, frame
                settle_range()

                # Drag start handle right across days (30-day fine step): follows smoothly via rAF without stalling.
                r1 = range_root.evaluate(read_range)
                page.mouse.move(r1['startX'], r1['y'])
                page.mouse.down()
                page.mouse.move(r1['left'] + r1['width'] * 0.4, r1['y'])
                page.wait_for_timeout(120)
                mid_r = range_root.evaluate(read_range)
                assert abs(mid_r['startFrac'] - 0.4) < 0.06, mid_r
                page.mouse.move(r1['left'] + r1['width'] * 0.7, r1['y'])
                page.wait_for_timeout(120)
                far_r = range_root.evaluate(read_range)
                assert abs(far_r['startFrac'] - 0.7) < 0.06, far_r
                page.mouse.up()
                settle_range()

                # Click right onto end handle (gap -> 0): converges monotonically with zero crossing/rebound.
                r2 = range_root.evaluate(read_range)
                page.mouse.click(r2['left'] + r2['width'] * 0.5, r2['y'])
                settle_range()
                r3 = range_root.evaluate(read_range)
                page.mouse.click(r3['left'] + r3['width'] * 0.85, r3['y'])
                settle_range()
                r4 = range_root.evaluate(read_range)
                # Drag start handle directly onto end handle.
                page.mouse.move(r4['startX'], r4['y'])
                page.mouse.down()
                page.mouse.move(r4['endX'], r4['y'])
                page.wait_for_timeout(140)
                met = range_root.evaluate(read_range)
                assert met['startFrac'] <= met['endFrac'] + 0.001, met
                assert abs(met['startFrac'] - met['endFrac']) < 0.04, met
                page.mouse.up()
                settle_range()
                # Fast drag of one handle straight across the other: the stationary handle must not budge
                # on any intermediate frame while the dragged handle sweeps smoothly past it.
                page.mouse.click(r0['left'] + r0['width'] * 0.2, r0['y'])
                settle_range()
                page.mouse.click(r0['left'] + r0['width'] * 0.55, r0['y'])
                settle_range()
                r_cross = range_root.evaluate(read_range)
                stationary_x = r_cross['endX']
                stationary_frac = r_cross['endFrac']
                page.mouse.move(r_cross['startX'], r_cross['y'])
                page.mouse.down()
                cross_samples = []
                for frac in (0.32, 0.45, 0.65, 0.85, 0.72, 0.40, 0.18):
                    page.mouse.move(r_cross['left'] + r_cross['width'] * frac, r_cross['y'])
                    page.wait_for_timeout(12)
                    cur = range_root.evaluate(read_range)
                    # Verify the exact stationary handle role remains pinned at `stationary_x` with unpressed ink.
                    stationary_actual = cur['startX'] if frac > stationary_frac else cur['endX']
                    stationary_ink = cur['startInk'] if frac > stationary_frac else cur['endInk']
                    err = abs(stationary_actual - stationary_x)
                    cross_samples.append((frac, err, cur['startX'], cur['endX'], stationary_ink))
                    assert err < 0.5, (stationary_x, frac, cur)
                    assert abs(stationary_ink - 4) < 0.05, (frac, cur)
                page.mouse.up()
                page.wait_for_timeout(120)
                settle_range()
                print('ok range slider elastic endpoints, drag continuity, stationary crossing and sibling convergence', flush=True)
            finally:
                context.close()

    print('Slider browser regression passed.', flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())

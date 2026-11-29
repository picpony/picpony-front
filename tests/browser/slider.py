"""Native slider input and painted motion against the production build and local fixtures."""
import sys

from playwright.sync_api import expect, sync_playwright

from fixtures import FixtureProxy, create_context
from runtime import launch_browser, output_dir, parse_runner_args

READ = r"""e => {
  const root=e.closest('[data-slider]'), rail=root.querySelector('[data-slider-rail]'),
    thumb=root.querySelector('[data-slider-thumb]'), ink=root.querySelector('[data-slider-ink]');
  const r=rail.getBoundingClientRect(), t=thumb.getBoundingClientRect(), i=e.getBoundingClientRect();
  const scroller=e.closest('.popover-scrollbar');
  const clips=['active','inactive'].map(name=>getComputedStyle(root.querySelector('[data-slider-track='+name+']')).clipPath);
  const percentages=clips.map(clip=>Number(clip.match(/calc\(([-\d.]+)%/)?.[1]));
  return { value:Number(e.value), min:Number(e.min), max:Number(e.max), valueText:e.getAttribute('aria-valuetext'),
    x:t.x+t.width/2, y:i.y+i.height/2, left:r.left, right:r.right, width:r.width, height:i.height,
    overflow:root.scrollWidth-root.clientWidth, scrollOverflow:scroller.scrollWidth-scroller.clientWidth,
    fraction:(t.x+t.width/2-r.left)/r.width, ink:ink.getBoundingClientRect().width,
    activeFraction:1-percentages[0]/100, inactiveFraction:percentages[1]/100,
    clips, ring:getComputedStyle(thumb).boxShadow,
    runs:root.getAnimations({subtree:true}).map(a=>({state:a.playState,duration:a.effect.getTiming().duration})) };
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


def reset(slider):
    slider.press('Home')
    aligned(read(slider))
    slider.evaluate('e=>e.blur()')


def freeze(slider, progress):
    slider.evaluate(
        """(e,p)=>e.closest('[data-slider]').getAnimations({subtree:true}).forEach(a=>{
          a.pause();a.currentTime=a.effect.getTiming().duration*p;
        })""",
        progress,
    )
    return read(slider)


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
                    held = read(slider)
                    assert abs(held['ink'] - 2) < 0.01 and held['value'] == state['value'], held
                    page.mouse.up()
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
                assert read(slider)['runs']
                for fraction in (0.55, 0.35, 1.15, -0.15):
                    page.mouse.move(*point(slider, fraction))
                    aligned(read(slider))
                page.mouse.up()
                state = read(slider)
                assert state['value'] == 0.01 and abs(state['ink'] - 4) < 0.01, state
                aligned(state)

                for start_frac, end_frac in ((0.25, 1), (0.75, 0)):
                    page.mouse.click(*point(slider, start_frac))
                    settle(slider)
                    page.mouse.click(*point(slider, end_frac))
                    for progress in [i / 40 for i in range(40)]:
                        frame = freeze(slider, progress)
                        assert -0.0001 <= frame['fraction'] <= 1.0001, frame
                        assert frame['overflow'] <= 1 and frame['scrollOverflow'] <= 1, frame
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
                aligned(read(slider))
                cdp.send('Input.dispatchTouchEvent', {'type': 'touchCancel', 'touchPoints': []})
                page.wait_for_timeout(50)
                state = read(slider)
                assert abs(state['ink'] - 4) < 0.01 and not state['runs'], state
                page.touchscreen.tap(*point(slider, 0.9))
                assert read(slider)['runs']
                settle(slider)
                page.screenshot(path=str(output / 'touch.png'))
                print('ok slider touch tap, drag, cancellation and next gesture', flush=True)
            finally:
                context.close()

    print('Slider browser regression passed.', flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())

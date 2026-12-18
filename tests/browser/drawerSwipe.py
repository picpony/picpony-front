"""Playwright assertions for `tests/browser/drawerSwipe.mjs`."""
import sys

from playwright.sync_api import sync_playwright

from runtime import launch_browser

STATE = """() => {
  const d = document.querySelector('.drawer'), s = document.querySelector('.scrim');
  return {
    open: window.state().open,
    right: Math.round(d.getBoundingClientRect().right),
    scrim: Math.round(parseFloat(getComputedStyle(s).opacity) * 100) / 100,
    inline: (d.getAttribute('style') || '') + '|' + (s.getAttribute('style') || ''),
    changes: window.changes.slice(),
  };
}"""

DRAG = """([x0, dx, steps, selector]) => {
  const target = selector ? document.querySelector(selector) : document.body;
  const point = (x) => new Touch({identifier: 1, target, clientX: x, clientY: 420});
  target.dispatchEvent(new TouchEvent('touchstart', {bubbles: true, cancelable: true, touches: [point(x0)], changedTouches: [point(x0)]}));
  for (let i = 1; i <= steps; i++) {
    const t = point(x0 + dx * i / steps);
    document.dispatchEvent(new TouchEvent('touchmove', {bubbles: true, cancelable: true, touches: [t], changedTouches: [t]}));
  }
}"""

END = """([kind, selector]) => {
  const target = selector ? document.querySelector(selector) : document.body;
  const t = new Touch({identifier: 1, target, clientX: 0, clientY: 420});
  document.dispatchEvent(new TouchEvent(kind, {bubbles: true, cancelable: true, touches: [], changedTouches: [t]}));
}"""


def run(origin):
    with sync_playwright() as playwright:
        with launch_browser(playwright) as browser:
            page = browser.new_page(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True)
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.goto(origin, wait_until='networkidle')
            page.wait_for_function('typeof window.setOpen === "function"')

            def start(tier='standard'):
                page.evaluate('t => { window.__tier = t; window.setEnabled(true); window.setOpen(true); }', tier)
                page.wait_for_timeout(250)
                page.evaluate('() => { window.changes = []; }')

            def drag(x0, dx, steps=8, selector=None):
                page.evaluate(DRAG, [x0, dx, steps, selector])
                page.wait_for_timeout(30)

            def end(kind, selector=None):
                page.evaluate(END, [kind, selector])

            def check(label, expected_open):
                page.wait_for_timeout(600)
                st = page.evaluate(STATE)
                assert st['inline'] == '|', (label, 'inline styles left', st)
                assert st['open'] == expected_open, (label, 'open', st)
                assert (st['right'] > 0) == expected_open, (label, 'panel on screen', st)
                assert (st['scrim'] > 0) == expected_open, (label, 'scrim', st)
                return st

            # A release shut, and one that springs back open: both handed back, React told once.
            start()
            drag(240, -200)
            end('touchend')
            assert check('release shut', False)['changes'] == [False]
            start()
            drag(240, -40)
            end('touchend')
            assert check('release open', True)['changes'] == [True]

            # Even beyond the commit threshold, a system cancellation never requests a close.
            for tier in ('standard', 'reduced', 'off'):
                start(tier)
                drag(240, -160)
                mid = page.evaluate(STATE)
                assert mid['right'] == 128 and mid['scrim'] == 0.44, ('finger tracking', tier, mid)
                end('touchcancel')
                assert check('cancelled long drag: ' + tier, True)['changes'] == []

            # Back while the edge gesture's finger is on the open drawer, then the system cancels the touch.
            start()
            drag(4, 80)
            page.evaluate('window.setOpen(false)')
            page.wait_for_timeout(200)
            end('touchcancel')
            st = check('closed during the edge drag', False)
            assert True not in st['changes'], ('reopened by its own release', st)

            # The same with a finger that never ends.
            start()
            drag(240, -120)
            page.evaluate('window.setOpen(false)')
            check('closed, finger never ends', False)
            end('touchend')
            check('the late lift finds nothing to do', False)

            # Closed while a release springs it open: turned round, not reopened.
            start()
            drag(240, -40)
            end('touchend')
            page.wait_for_timeout(30)
            page.evaluate('window.setOpen(false)')
            st = check('closed during the release', False)
            assert st['changes'] == [], ('the release told React after the close', st)

            # A route change that disables the swipe mid-drag (a picture's route) and closes the drawer.
            start()
            drag(240, -100)
            page.evaluate('() => { window.setOpen(false); window.setEnabled(false); }')
            end('touchcancel')
            check('disabled and closed mid-drag', False)

            # Disabled mid-drag with the drawer left open (the docked breakpoint): as React has it.
            start()
            drag(240, -100)
            page.evaluate('window.setEnabled(false)')
            end('touchcancel')
            check('disabled mid-drag, still open', True)

            # Disabled while a release springs it shut: the shut still lands.
            start()
            drag(240, -200)
            end('touchend')
            page.wait_for_timeout(20)
            page.evaluate('window.setEnabled(false)')
            check('disabled during a closing release', False)

            # 关闭: the release lands at once, and a close from elsewhere still stands.
            start('off')
            drag(240, -200)
            end('touchend')
            check('off: release shut', False)
            start('off')
            drag(4, 80)
            page.evaluate('window.setOpen(false)')
            end('touchcancel')
            st = check('off: closed during the drag', False)
            assert True not in st['changes'], st

            # Dynamically mounted slider / `[data-no-drawer-swipe]` inside the open drawer must
            # never initiate a drawer swipe-to-close gesture.
            start()
            page.evaluate('window.setShowSlider(true)')
            drag(240, -200, selector='input[type="range"]')
            st_mid = page.evaluate(STATE)
            assert st_mid['right'] == 288 and st_mid['inline'] == '|', ('slider drag moved drawer', st_mid)
            end('touchend', selector='input[type="range"]')
            assert check('slider drag ignored', True)['changes'] == []
            drag(240, -200, selector='[data-no-drawer-swipe]')
            end('touchend', selector='[data-no-drawer-swipe]')
            assert check('guard container drag ignored', True)['changes'] == []
            page.evaluate('window.setShowSlider(false)')

            assert not errors, errors
            print(
                'PASS: drawer swipe - release shut and open, cancelled long drag, external close (cancelled, lifted late, '
                'never lifted), a close during a release, disabled mid-drag (closed and open), disabled during '
                'a release, off tier, slider/guard drag non-interference'
            )


if __name__ == '__main__':
    run(sys.argv[1])

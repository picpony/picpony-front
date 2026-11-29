"""Which thread scrolls the picture while it is opening.

Traces a wheel stream during gallery, opening, and detail states and lists the compositor's
verdict for each scroll it began (main-thread scrolling reasons, if any).
Run: `bun run perf:hero-scroll`
"""
import json
import pathlib
import sys

_BROWSER_LIB = pathlib.Path(__file__).resolve().parents[2] / 'tests' / 'browser' / 'lib'
if str(_BROWSER_LIB) not in sys.path:
    sys.path.insert(0, str(_BROWSER_LIB))

from playwright.sync_api import expect, sync_playwright
from fixtures import GalleryFixtures, THUMB, USER, create_context
from runtime import launch_browser, parse_runner_args


def main():
    runner = parse_runner_args()
    with sync_playwright() as playwright:
        with launch_browser(playwright) as browser:
            fixtures = GalleryFixtures(runner.base, runner.fixtures, hold_uploads=False, hold_details=False)
            context = create_context(
                browser,
                runner.base,
                route_handler=fixtures,
                width=1440,
                height=900,
                reduced_motion='no-preference',
                motion='standard',
                user=USER,
            )
            page = context.new_page()
            cdp = context.new_cdp_session(page)
            try:
                page.goto(runner.base + '/user/1', wait_until='networkidle')
                expect(page.locator('[data-tab-pane-active] ' + THUMB)).to_have_count(12)
                page.wait_for_timeout(800)
                for mode in ('gallery', 'opening', 'detail'):
                    chunks = []
                    on_data = lambda e: chunks.extend(e['value'])
                    cdp.on('Tracing.dataCollected', on_data)
                    cdp.send(
                        'Tracing.start',
                        {
                            'categories': 'cc,input,latencyInfo,disabled-by-default-cc.debug.scheduler',
                            'transferMode': 'ReportEvents',
                        },
                    )
                    if mode == 'opening':
                        thumb = page.locator(f'[data-tab-pane-active] {THUMB}[data-image-hero-id="3001"]')
                        thumb.locator('..').click(no_wait_after=True)
                        page.wait_for_timeout(40)
                    page.mouse.move(720, 600)
                    for _ in range(12):
                        page.mouse.wheel(0, 60)
                        page.wait_for_timeout(16)
                    page.wait_for_timeout(600)
                    done = []
                    cdp.once('Tracing.tracingComplete', lambda _: done.append(1))
                    cdp.send('Tracing.end')
                    while not done:
                        page.wait_for_timeout(100)
                    cdp.remove_listener('Tracing.dataCollected', on_data)

                    reasons = {}
                    names = {}
                    for ev in chunks:
                        n = ev.get('name', '')
                        if 'Scroll' in n or 'scroll' in n:
                            names[n] = names.get(n, 0) + 1
                        args_text = json.dumps(ev.get('args', {}))
                        if (
                            'main_thread_scrolling_reasons' in args_text
                            or 'MainThreadScrollingReason' in args_text
                            or 'main_thread_repaint' in args_text
                        ):
                            reasons[args_text[:300]] = reasons.get(args_text[:300], 0) + 1
                    print(mode, json.dumps(sorted(names.items(), key=lambda kv: -kv[1])[:14]))
                    for reason, count in list(reasons.items())[:6]:
                        print('   ', count, reason)
                    page.wait_for_timeout(300)
                    if mode == 'opening':
                        page.wait_for_function("document.documentElement.dataset.imageHeroState==='detail-idle'")
            finally:
                cdp.detach()
                context.close()


if __name__ == '__main__':
    main()

"""Repeated open / Back at random moments to verify hero recovery invariants.

Run: bun run build && bun run test:hero-stress [--rounds=N] [--seed=N] [--headed]
"""
import json
import random
import sys

from playwright.sync_api import expect, sync_playwright

from fixtures import THUMB, USER, GalleryFixtures, create_context
from runtime import launch_browser, output_dir, parse_runner_args

GALLERY = '[data-image-hero-gallery-scroll]'
ACTIONS = ('back', 'escape', 'button', 'reopen', 'other', 'wait')

PROBE = """() => {
  const root = document.documentElement;
  const overlay = document.querySelector('[data-image-hero-surface-id]');
  const main = document.querySelector('[data-image-hero-gallery-scroll]');
  const ov = overlay && getComputedStyle(overlay);
  const stage = document.querySelector('[data-image-hero-stage]');
  return {
    state: root.dataset.imageHeroState || null,
    path: location.pathname,
    overlay: Boolean(overlay),
    overlayVisible: Boolean(ov && ov.visibility !== 'hidden' && overlay.getBoundingClientRect().width > 0),
    overlayInert: Boolean(overlay && overlay.closest('[inert]')),
    sealed: overlay?.dataset.imageHeroRouteState || null,
    galleryInert: Boolean(main && (main.closest('[inert]') || main.getAttribute('aria-hidden') === 'true')),
    scrollHidden: main?.hasAttribute('data-scroll-hidden') || false,
    stage: Boolean(stage),
    flyers: document.querySelectorAll('.image-hero-flight-layer').length,
    marker: history.state?.__picponyImageHero ? history.state.__picponyImageHero.role : null,
    modal: Boolean(document.querySelector('[aria-modal="true"]:not([data-image-detail-overlay])')),
  };
}"""


def probe(page):
    return page.evaluate(PROBE)


def settled(page, timeout=5000):
    """Wait until the engine reports an idle phase, then read the screen."""
    try:
        page.wait_for_function(
            """() => ['gallery-idle','detail-idle'].includes(document.documentElement.dataset.imageHeroState)""",
            timeout=timeout,
        )
    except Exception:
        pass
    page.wait_for_timeout(450)
    return probe(page)


def consistent(state):
    on_detail = state['path'].startswith('/pic/')
    if state['state'] == 'detail-idle':
        return on_detail and state['overlay'] and state['overlayVisible'] and not state['overlayInert'] and state['flyers'] == 0
    if state['state'] == 'gallery-idle':
        return (
            (not on_detail)
            and not state['galleryInert']
            and not state['scrollHidden']
            and state['flyers'] == 0
            and not state['stage']
        )
    return False


def card(page, image_id):
    return page.locator(f'[data-tab-pane-active] {THUMB}[data-image-hero-id="{image_id}"]').locator('..')


def run_width(browser, base, fixtures_url, output, width, rounds, seed):
    rng = random.Random(seed)
    context = create_context(
        browser,
        base,
        route_handler=GalleryFixtures(base, fixtures_url),
        width=width,
        height=900,
        motion='standard',
        motion_speed='default',
        reduced_motion='no-preference',
        user=USER,
    )
    failures, errors = [], []
    try:
        page = context.new_page()
        page.set_default_timeout(8000)
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto(base + '/user/1', wait_until='networkidle')
        expect(page.locator('[data-tab-pane-active] ' + THUMB)).to_have_count(12)
        page.wait_for_timeout(600)
        ids = page.eval_on_selector_all(
            '[data-tab-pane-active] ' + THUMB,
            'ns => ns.slice(0,4).map(n => Number(n.dataset.imageHeroId))',
        )
        for round_no in range(rounds):
            seq = []
            for _ in range(rng.randint(2, 5)):
                action = rng.choice(ACTIONS)
                gap = rng.choice([0, 16, 40, 90, 140, 200, 260, 320, 420])
                state = probe(page)
                try:
                    # The provisional entry keeps the gallery URL throughout opening.flight.
                    if action == 'wait':
                        seq.append('wait')
                    elif action in ('reopen', 'other') or state['state'] == 'gallery-idle':
                        image_id = ids[0] if action != 'other' else rng.choice(ids[1:])
                        card(page, image_id).click(force=True, timeout=1500, no_wait_after=True)
                        seq.append(f'open{image_id}')
                    elif action == 'back':
                        page.evaluate('history.back()')
                        seq.append('back')
                    elif action == 'escape':
                        page.keyboard.press('Escape')
                        seq.append('esc')
                    elif action == 'button':
                        btn = page.locator('[data-image-detail-back-button]:not([data-image-hero-stage-back])')
                        if btn.count():
                            btn.first.click(force=True, timeout=800, no_wait_after=True)
                            seq.append('btn')
                        else:
                            page.evaluate('history.back()')
                            seq.append('back*')
                except Exception:
                    seq.append(f'{action}!')
                page.wait_for_timeout(gap)
                seq.append(str(gap))
            end = settled(page)
            for _ in range(3):
                if not end.get('modal'):
                    break
                page.keyboard.press('Escape')
                end = settled(page)
            if not consistent(end):
                page.wait_for_timeout(3500)
                end = probe(page)
            ok = consistent(end)
            print(('ok   ' if ok else 'FAIL ') + f'{width} r{round_no} {" ".join(seq)} -> {json.dumps(end)}', flush=True)
            if not ok:
                failures.append({'round': round_no, 'seq': seq, 'end': end})
                page.screenshot(path=str(output / f'stress-{width}-{round_no}.png'))
                page.goto(base + '/user/1', wait_until='networkidle')
                page.wait_for_timeout(600)
                continue
            if end['state'] == 'detail-idle':
                page.keyboard.press('Escape')
                end = settled(page)
                if not consistent(end) or end['state'] != 'gallery-idle':
                    print(f'FAIL {width} r{round_no} close-after -> {json.dumps(end)}', flush=True)
                    failures.append({'round': round_no, 'seq': seq + ['close'], 'end': end})
                    page.goto(base + '/user/1', wait_until='networkidle')
                    page.wait_for_timeout(600)
    finally:
        try:
            context.unroute_all(behavior='ignoreErrors')
        finally:
            context.close()
    return failures, errors


def main():
    base, fixtures_url, rest = parse_runner_args()
    rounds = next((int(a.split('=', 1)[1]) for a in rest if a.startswith('--rounds=')), 40)
    seed = next((int(a.split('=', 1)[1]) for a in rest if a.startswith('--seed=')), 7)
    headed = '--headed' in rest
    output = output_dir('hero-stress')

    inconsistent_rounds = page_errors = 0
    with sync_playwright() as playwright:
        with launch_browser(playwright, headless=not headed) as browser:
            for width in (1440, 390):
                failures, errors = run_width(browser, base, fixtures_url, output, width, rounds, seed + width)
                inconsistent_rounds += len(failures)
                page_errors += len(errors)
                if errors:
                    print(f'{width} page errors:', errors[:5], flush=True)
    print(f'{inconsistent_rounds} inconsistent rounds, {page_errors} page errors', flush=True)
    return 1 if inconsistent_rounds or page_errors else 0


if __name__ == '__main__':
    sys.exit(main())

"""Built CSS, stored themes, Chrome 109 JS fallback paths, and overlay motion on a real browser."""
import json
import re
import sys

from playwright.sync_api import expect, sync_playwright

from fixtures import GalleryFixtures, create_context
from runtime import launch_browser, output_dir, parse_runner_args

CSS_CHECKS = """() => {
  const fixture = document.createElement('section');
  fixture.innerHTML = `
    <div class="bg-scrim-veil"></div>
    <div class="bg-accent-red"></div>
    <div class="text-shimmer"></div>
    <div class="skeleton"></div>
    <div style="--tw-ring-inset:inset"><button class="ring-2 focus-ring">Ring</button></div>
    <div class="backdrop-filter" style="--tw-backdrop-blur:blur(4px)"></div>
    <div class="spring-fast-spatial transition-transform"></div>
    <div class="m3-field" data-labelled><input disabled><fieldset></fieldset></div>
    <div data-colour style="color:var(--md-sys-color-on-surface)"></div>
    <div data-row-run>
      <div class="m3-row" data-row="first">First</div>
      <div class="m3-row" data-row="last">Last</div>
      <span>pager</span>
    </div>
    <div class="sidebar-run">
      <span>hint</span>
      <div class="sidebar-row" data-srow="first">First</div>
      <div class="sidebar-row" data-srow="last">Last</div>
      <span>tip</span>
    </div>
    <div class="bbcode-content">
      <span data-highlight="" style="--rt-highlight:#d84493;--rt-highlight-fallback:rgba(216, 68, 147, 0.35)">Hi</span>
    </div>
    <div class="scroll-fade-x" data-overflow-start="" data-overflow-end=""></div>
    <div class="logo-mask"></div>`;
  fixture.style.cssText = 'position:fixed;left:-1000px;top:0;width:240px';
  document.body.append(fixture);
  const css = (selector, pseudo) => getComputedStyle(fixture.querySelector(selector), pseudo);
  const root = getComputedStyle(document.documentElement);
  const spatial = css('.spring-fast-spatial');
  const node = fixture.querySelector('.spring-fast-spatial');
  const animation = node.animate([{transform:'translateX(0px)'},{transform:'translateX(100px)'}], {
    duration:1000, easing:spatial.transitionTimingFunction, fill:'both'
  });
  animation.pause(); animation.currentTime = 400;
  const scrollFade = css('.scroll-fade-x');
  const logoMask = css('.logo-mask');
  const lastRow = css('[data-row="last"]');
  const firstSidebarRow = css('[data-srow="first"]');
  const lastSidebarRow = css('[data-srow="last"]');
  const result = {
    scrim: css('.bg-scrim-veil').backgroundColor,
    accent: css('.bg-accent-red').backgroundColor,
    textShimmer: css('.text-shimmer').backgroundImage,
    shimmer: css('.skeleton', '::after').backgroundImage,
    ring: css('button').boxShadow,
    blur: css('.backdrop-filter').backdropFilter,
    duration: spatial.transitionDuration,
    travel: new DOMMatrixReadOnly(getComputedStyle(node).transform).m41,
    disabled: css('fieldset').borderColor,
    ink: css('[data-colour]').color,
    channels: root.getPropertyValue('--md-sys-color-on-surface-rgb').trim(),
    rowBottomLeft: lastRow.borderBottomLeftRadius,
    rowBottomRight: lastRow.borderBottomRightRadius,
    sidebarFirstTopLeft: firstSidebarRow.borderTopLeftRadius,
    sidebarFirstTopRight: firstSidebarRow.borderTopRightRadius,
    sidebarLastTopLeft: lastSidebarRow.borderTopLeftRadius,
    sidebarLastBottomLeft: lastSidebarRow.borderBottomLeftRadius,
    sidebarLastBottomRight: lastSidebarRow.borderBottomRightRadius,
    highlightBg: css('[data-highlight]').backgroundColor,
    scrollFadeMask: scrollFade.maskImage || 'none',
    scrollFadeWebkitMask: scrollFade.webkitMaskImage || 'none',
    logoMask: logoMask.maskImage || 'none',
    logoWebkitMask: logoMask.webkitMaskImage || 'none',
  };
  animation.cancel(); fixture.remove(); return result;
}"""

# Emulates Chrome 109's JS feature surface on modern Edge CI so Chrome 109 runtime fallback
# branches (sampled tracks, Tooltip pre-paint pose, immediate theme cut, -webkit-mask-*,
# ScrollTimeline/onscrollend/URLSearchParams.size absences) execute under CI instead of being
# bypassed by modern native feature detection.
CHROME_109_JS_FALLBACK_INIT = """(() => {
  if (typeof CSS !== 'undefined' && typeof CSS.supports === 'function') {
    const origSupports = CSS.supports.bind(CSS);
    CSS.supports = (...args) => {
      const joined = args.join(':').toLowerCase();
      if (
        joined.includes('linear(') ||
        joined.includes('field-sizing') ||
        /(?:^|[^-])mask-image/.test(joined)
      ) {
        return false;
      }
      return origSupports(...args);
    };
  }
  try { delete window.CSSStartingStyleRule; } catch {}
  try { delete globalThis.CSSStartingStyleRule; } catch {}
  if (typeof Document !== 'undefined' && Document.prototype) {
    try { Object.defineProperty(Document.prototype, 'startViewTransition', { value: undefined, configurable: true }); } catch {}
  }
  try { Object.defineProperty(document, 'startViewTransition', { value: undefined, configurable: true }); } catch {}
  try { Object.defineProperty(window, 'ScrollTimeline', { value: undefined, configurable: true }); } catch {}
  try { delete window.onscrollend; } catch {}
  try { delete Window.prototype.onscrollend; } catch {}
  if (typeof URLSearchParams !== 'undefined' && URLSearchParams.prototype) {
    try { delete URLSearchParams.prototype.size; } catch {}
  }
})();"""


def assert_styles(styles):
    assert styles['scrim'] == 'rgba(0, 0, 0, 0.32)', styles
    assert styles['accent'] != 'rgba(0, 0, 0, 0)', styles
    assert styles['textShimmer'] != 'none' and styles['shimmer'] != 'none', styles
    assert styles['ring'] != 'none' and 'inset' not in styles['ring'], styles
    assert styles['blur'].startswith('blur('), styles
    assert styles['travel'] > 100, 'Spatial overshoot disappeared: ' + str(styles)
    assert styles['disabled'].endswith(', 0.12)'), styles
    channels = ', '.join(styles['channels'].split())
    assert styles['ink'] == f'rgb({channels})', styles
    assert float(styles['duration'].removesuffix('s')) > 0, styles
    assert styles['rowBottomLeft'] == '16px' and styles['rowBottomRight'] == '16px', styles
    assert styles['sidebarFirstTopLeft'] == '16px' and styles['sidebarFirstTopRight'] == '16px', styles
    assert styles['sidebarLastTopLeft'] == '4px', styles
    assert styles['sidebarLastBottomLeft'] == '16px' and styles['sidebarLastBottomRight'] == '16px', styles
    assert styles['highlightBg'] not in ('', 'transparent', 'rgba(0, 0, 0, 0)'), styles
    assert styles['scrollFadeMask'] != 'none' or styles['scrollFadeWebkitMask'] != 'none', styles
    assert styles['logoMask'] != 'none' or styles['logoWebkitMask'] != 'none', styles


def run_desktop_interactions(page, base, *, expect_legacy_tracks=False):
    page.get_by_text('点击登录', exact=True).click()
    dialog = page.get_by_role('dialog')
    expect(dialog).to_be_visible()
    page.wait_for_timeout(500)
    scrim = page.locator('.bg-scrim-veil').last
    assert scrim.evaluate('(el) => getComputedStyle(el).backgroundColor') == 'rgba(0, 0, 0, 0.32)'
    page.keyboard.press('Escape')
    expect(dialog).to_have_count(0)

    page.goto(base + '/settings', wait_until='networkidle')
    page.wait_for_timeout(600)
    tabs = page.get_by_role('tab')
    assert tabs.count() > 1
    page.evaluate(
        """() => {
          window.__compatTracks = [];
          const until = performance.now() + 1600;
          const record = () => {
            for (const animation of document.getAnimations()) {
              if (animation.id === 'tab-strip' || animation.id === 'tab-lean') {
                window.__compatTracks.push({id: animation.id, frames: animation.effect.getKeyframes().length});
              }
            }
            if (performance.now() < until) requestAnimationFrame(record);
          }; requestAnimationFrame(record);
        }"""
    )
    tabs.nth(1).click()
    expect(tabs.nth(1)).to_have_attribute('aria-selected', 'true')
    page.wait_for_function('window.__compatTracks.length > 0')
    tabs.first.click()
    expect(tabs.first).to_have_attribute('aria-selected', 'true')
    page.wait_for_timeout(600)
    tracks = page.evaluate('window.__compatTracks')
    if expect_legacy_tracks:
        expected = 3
    else:
        expected = 2 if page.evaluate("CSS.supports('transition-timing-function', 'linear(0, 1)')") else 3
    assert any(t['id'] == 'tab-strip' and t['frames'] >= expected for t in tracks), tracks

    theme = page.get_by_role('button', name=re.compile('切换为'))
    page.evaluate(
        """() => {
          window.__tooltipExit = {done: false, before: null, closed: []};
          const result = window.__tooltipExit;
          const deadline = performance.now() + 4000;
          let born = null, dismissed = null;
          const record = now => {
            const el = document.querySelector('[role=tooltip]');
            if (el && born === null) born = now;
            if (el) {
              const opacity = +getComputedStyle(el).opacity;
              if (el.dataset.open === 'false') result.closed.push(opacity);
              if (dismissed === null && now - born >= 40) {
                result.before = opacity;
                dismissed = now;
                document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}));
              }
            }
            if (now >= deadline || (dismissed !== null && now - dismissed > 700)) {
              result.done = true; return;
            }
            requestAnimationFrame(record);
          }; requestAnimationFrame(record);
        }"""
    )
    theme.hover()
    page.wait_for_function('window.__tooltipExit.done')
    leaving = page.evaluate('window.__tooltipExit')
    assert leaving['before'] is not None and 0 < leaving['before'] < 1, leaving
    assert leaving['closed'] and max(leaving['closed']) <= leaving['closed'][0] + 0.005, leaving
    expect(page.get_by_role('tooltip')).to_have_count(0)
    page.mouse.move(0, 0)
    theme.hover()
    tooltip = page.get_by_role('tooltip')
    expect(tooltip).to_be_visible()
    place = tooltip.evaluate('(el) => [el.style.left, el.style.top, el.style.bottom]')
    page.wait_for_timeout(450)
    assert tooltip.evaluate('(el) => [el.style.left, el.style.top, el.style.bottom]') == place
    dark = page.locator('html').evaluate('(el) => el.classList.contains("dark")')
    for target in (not dark, dark):
        theme.click()
        page.wait_for_function(
            '(dark) => document.documentElement.classList.contains("dark") === dark',
            arg=target,
        )
        page.wait_for_function('!document.documentElement.hasAttribute("data-theme-vt")')


def main():
    base, fixtures_url, _ = parse_runner_args()
    output = output_dir('browser-compatibility')

    cases = [
        (1366, 'default', 'light', False),
        (390, 'default', 'dark', False),
        (1366, 'custom', 'light', False),
        (390, 'custom', 'dark', False),
        (1366, 'default', 'light', True),
    ]

    with sync_playwright() as playwright:
        with launch_browser(playwright) as browser:
            results = []
            for width, palette, scheme, emulate_109 in cases:
                context = create_context(
                    browser,
                    base,
                    route_handler=GalleryFixtures(base, fixtures_url),
                    width=width,
                    height=900,
                    scheme=scheme,
                    motion='standard',
                    motion_speed='default',
                    init_scripts=(CHROME_109_JS_FALLBACK_INIT,) if emulate_109 else (),
                    storage={
                        'picpony_palette': palette,
                        'picpony_palette_custom': '#237a94',
                        'darkMode': scheme,
                    },
                    cookies={
                        'palette': palette,
                        'paletteCustom': '#237a94',
                        'darkMode': scheme,
                        'motion': 'standard',
                        'motionSpeed': 'default',
                    },
                )
                try:
                    page = context.new_page()
                    errors = []
                    console_errors = []
                    page.on('pageerror', lambda error: errors.append(str(error)))
                    page.on(
                        'console',
                        lambda msg: console_errors.append(msg.text) if msg.type == 'error' else None,
                    )
                    page.goto(base, wait_until='networkidle')
                    page.wait_for_timeout(600)
                    expect(page.locator('html')).to_have_attribute('data-palette', palette)

                    if emulate_109:
                        emulated = page.evaluate(
                            """() => ({
                              linear: CSS.supports('transition-timing-function', 'linear(0, 1)'),
                              fieldSizing: CSS.supports('field-sizing', 'content'),
                              maskImage: CSS.supports('mask-image', 'linear-gradient(#000, #000)'),
                              webkitMask: CSS.supports('-webkit-mask-image', 'linear-gradient(#000, #000)'),
                              startingStyle: 'CSSStartingStyleRule' in window,
                              viewTransition: typeof document.startViewTransition,
                              scrollTimeline: typeof window.ScrollTimeline,
                              scrollend: 'onscrollend' in window,
                              uspSize: typeof new URLSearchParams('a=1').size,
                            })"""
                        )
                        assert emulated['linear'] is False, emulated
                        assert emulated['fieldSizing'] is False, emulated
                        assert emulated['maskImage'] is False and emulated['webkitMask'] is True, emulated
                        assert emulated['startingStyle'] is False, emulated
                        assert emulated['viewTransition'] == 'undefined', emulated
                        assert emulated['scrollTimeline'] == 'undefined', emulated
                        assert emulated['scrollend'] is False, emulated
                        assert emulated['uspSize'] == 'undefined', emulated

                    styles = page.evaluate(CSS_CHECKS)
                    assert_styles(styles)
                    if palette == 'custom':
                        expect(page.locator('#palette-custom')).to_have_count(1)

                    if width > 500:
                        run_desktop_interactions(page, base, expect_legacy_tracks=emulate_109)

                    page.goto(base + '/pic/1000', wait_until='networkidle')
                    expect(page.get_by_text('下载原图', exact=True)).to_be_visible()
                    assert not errors, errors
                    assert not console_errors, console_errors
                    tag = 'emulated109' if emulate_109 else 'native'
                    page.screenshot(path=str(output / f'{browser.version}-{tag}-{width}-{palette}-{scheme}.png'))
                    results.append(
                        {'mode': tag, 'width': width, 'palette': palette, 'scheme': scheme, 'styles': styles}
                    )
                    print(f'PASS {browser.version} {tag} {width}px {palette}/{scheme}', flush=True)
                finally:
                    context.close()
            (output / f'{browser.version}.json').write_text(json.dumps(results, indent=2), encoding='utf-8')
    return 0


if __name__ == '__main__':
    sys.exit(main())

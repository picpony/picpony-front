"""Built CSS, stored themes, Chrome 109 / FF 115 / Safari 16.4 JS fallback paths, and surface checks."""
import json
import re
import sys

from playwright.sync_api import expect, sync_playwright

from fixtures import USER, GalleryFixtures, create_context, unwrap
from runtime import browser_engine, launch_browser, output_dir, parse_runner_args

CSS_CHECKS = """() => {
  const fixture = document.createElement('section');
  fixture.innerHTML = `
    <div class="bg-scrim-veil"></div>
    <div class="bg-accent-red"></div>
    <div class="text-shimmer"></div>
    <div class="skeleton"></div>
    <div style="--tw-ring-inset:inset"><button class="ring-2 focus-ring">Ring</button></div>
    <div class="backdrop-filter" style="--tw-backdrop-blur:blur(4px)"></div>
    <div data-fixed-blur class="[backdrop-filter:blur(4px)]"></div>
    <div data-native-blur style="--probe:blur(4px);-webkit-backdrop-filter:var(--probe);backdrop-filter:var(--probe)"></div>
    <div class="spring-fast-spatial transition-transform"></div>
    <div class="m3-field" data-labelled data-disabled><input disabled><fieldset></fieldset></div>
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
  const blurOf = (backdrop) =>
    backdrop.backdropFilter && backdrop.backdropFilter !== 'none'
      ? backdrop.backdropFilter
      : backdrop.webkitBackdropFilter || backdrop.backdropFilter || '';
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
    blur: blurOf(css('[data-fixed-blur]')),
    utilityBlur: blurOf(css('.backdrop-filter')),
    blurToken: css('.backdrop-filter').getPropertyValue('--tw-backdrop-blur').trim(),
    nativeBlur: blurOf(css('[data-native-blur]')),
    prefixOnly: !CSS.supports('backdrop-filter', 'blur(4px)') && CSS.supports('-webkit-backdrop-filter', 'blur(4px)'),
    duration: spatial.transitionDuration,
    travel: new DOMMatrixReadOnly(getComputedStyle(node).transform).m41,
    disabledFill: css('fieldset').backgroundColor,
    disabledBorder: css('fieldset').borderWidth,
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

# Emulates Chrome 109's JS feature surface so runtime fallback branches (sampled tracks,
# Tooltip pre-paint pose, immediate theme cut, -webkit-mask-*, ScrollTimeline/onscrollend/
# URLSearchParams.size absences) execute under CI instead of being bypassed natively.
CHROME_109_JS_FALLBACK_INIT = r"""(() => {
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

# Emulates Firefox 115 ESR's JS feature surface (missing :has(), content-visibility,
# directional touch-action, CSSStartingStyleRule, startViewTransition, ScrollTimeline,
# requestVideoFrameCallback, CSS.registerProperty, Intl.Segmenter, Request.keepalive,
# scrollIntoViewIfNeeded, ClipboardItem, parseHTMLUnsafe/setHTMLUnsafe).
FIREFOX_115_JS_FALLBACK_INIT = r"""(() => {
  if (typeof CSS !== 'undefined' && typeof CSS.supports === 'function') {
    const origSupports = CSS.supports.bind(CSS);
    CSS.supports = (...args) => {
      const joined = args.join(':').toLowerCase();
      if (
        joined.includes(':has(') ||
        joined.includes('content-visibility') ||
        joined.includes('field-sizing') ||
        /\bzoom\b/.test(joined) ||
        (joined.includes('touch-action') && /pan-(?:up|down|left|right)/.test(joined))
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
    try { delete Document.parseHTMLUnsafe; } catch {}
  }
  try { Object.defineProperty(document, 'startViewTransition', { value: undefined, configurable: true }); } catch {}
  try { Object.defineProperty(window, 'ScrollTimeline', { value: undefined, configurable: true }); } catch {}
  if (typeof HTMLVideoElement !== 'undefined' && HTMLVideoElement.prototype) {
    try { delete HTMLVideoElement.prototype.requestVideoFrameCallback; } catch {}
    try { delete HTMLVideoElement.prototype.cancelVideoFrameCallback; } catch {}
  }
  if (typeof CSS !== 'undefined') {
    try { delete CSS.registerProperty; } catch {}
  }
  if (typeof Intl !== 'undefined') {
    try { delete Intl.Segmenter; } catch {}
  }
  if (typeof Request !== 'undefined' && Request.prototype) {
    try { delete Request.prototype.keepalive; } catch {}
  }
  if (typeof Element !== 'undefined' && Element.prototype) {
    try { delete Element.prototype.scrollIntoViewIfNeeded; } catch {}
    try { delete Element.prototype.setHTMLUnsafe; } catch {}
  }
  try { delete window.ClipboardItem; } catch {}
})();"""

# Emulates Safari 16.4 (macOS & iOS) JS feature surface (missing linear(), content-visibility,
# directional touch-action, scrollbar-width/color/gutter, overflow-clip-margin, requestIdleCallback,
# Element.checkVisibility, CSSStartingStyleRule, startViewTransition, ScrollTimeline, onscrollend,
# URLSearchParams.size, parseHTMLUnsafe/setHTMLUnsafe, ReadableStream async iterator).
SAFARI_16_4_JS_FALLBACK_INIT = r"""(() => {
  if (typeof CSS !== 'undefined' && typeof CSS.supports === 'function') {
    const origSupports = CSS.supports.bind(CSS);
    CSS.supports = (...args) => {
      const joined = args.join(':').toLowerCase();
      if (
        joined.includes('linear(') ||
        joined.includes('content-visibility') ||
        joined.includes('field-sizing') ||
        joined.includes('scrollbar-width') ||
        joined.includes('scrollbar-color') ||
        joined.includes('scrollbar-gutter') ||
        joined.includes('overflow-clip-margin') ||
        (joined.includes('touch-action') && /pan-(?:up|down|left|right)/.test(joined))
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
    try { delete Document.parseHTMLUnsafe; } catch {}
  }
  try { Object.defineProperty(document, 'startViewTransition', { value: undefined, configurable: true }); } catch {}
  try { Object.defineProperty(window, 'ScrollTimeline', { value: undefined, configurable: true }); } catch {}
  try { delete window.onscrollend; } catch {}
  try { delete Window.prototype.onscrollend; } catch {}
  try { delete window.requestIdleCallback; } catch {}
  try { delete window.cancelIdleCallback; } catch {}
  try { delete globalThis.requestIdleCallback; } catch {}
  try { delete globalThis.cancelIdleCallback; } catch {}
  if (typeof Element !== 'undefined' && Element.prototype) {
    try { delete Element.prototype.checkVisibility; } catch {}
    try { delete Element.prototype.setHTMLUnsafe; } catch {}
  }
  if (typeof URLSearchParams !== 'undefined' && URLSearchParams.prototype) {
    try { delete URLSearchParams.prototype.size; } catch {}
  }
  if (typeof ReadableStream !== 'undefined' && ReadableStream.prototype && typeof Symbol !== 'undefined') {
    try { delete ReadableStream.prototype[Symbol.asyncIterator]; } catch {}
  }
})();"""

EMULATION_SCRIPTS = {
    'native': (),
    'emulated-chrome109': (CHROME_109_JS_FALLBACK_INIT,),
    'emulated-ff115': (FIREFOX_115_JS_FALLBACK_INIT,),
    'emulated-safari164': (SAFARI_16_4_JS_FALLBACK_INIT,),
}

RGBA_RE = re.compile(
    r'^rgba?\(\s*([0-9.]+)\s*[,\s]\s*([0-9.]+)\s*[,\s]\s*([0-9.]+)(?:\s*[,/]\s*([0-9.]+))?\s*\)$'
)


def parse_rgba(value):
    match = RGBA_RE.match(value.strip())
    assert match, f'Unexpected color serialization: {value!r}'
    r, g, b = (float(match.group(i)) for i in (1, 2, 3))
    a = float(match.group(4)) if match.group(4) is not None else 1.0
    return (r, g, b, a)


def assert_rgba_alpha(value, expected_alpha, *, rgb=None, tol=0.01):
    """Compare RGBA channels with 8-bit alpha rounding tolerance across Blink, Gecko, and WebKit."""
    r, g, b, a = parse_rgba(value)
    if rgb is not None:
        assert (round(r), round(g), round(b)) == rgb, f'Expected RGB {rgb}, got {value!r}'
    assert abs(a - expected_alpha) <= tol, f'Expected alpha ~{expected_alpha} (±{tol}), got {value!r}'


class CompatFixtures(GalleryFixtures):
    """Extends `GalleryFixtures` with a Markdown Derpibooru bio for read-only Markdown coverage."""

    def __call__(self, route):
        target = unwrap(route.request.url, self.base)
        api_path = target.path.replace('/api/v1/json', '')
        if api_path.startswith('/profiles/'):
            self.json(
                route,
                {
                    'user': {
                        'id': 1,
                        'name': 'fixture',
                        'slug': 'fixture',
                        'avatar': None,
                        'avatar_url': None,
                        'description': '**Compat** markdown with `inline-code` and >>1000',
                        'uploads_count': 48,
                        'comments_count': 3,
                        'posts_count': 2,
                        'created_at': '2024-01-01T00:00:00Z',
                        'awards': [],
                    },
                },
            )
            return
        super().__call__(route)


def assert_styles(styles):
    assert_rgba_alpha(styles['scrim'], 0.32, rgb=(0, 0, 0))
    assert styles['accent'] != 'rgba(0, 0, 0, 0)', styles
    assert styles['textShimmer'] != 'none' and styles['shimmer'] != 'none', styles
    assert styles['ring'] != 'none' and 'inset' not in styles['ring'], styles
    # WebKitGTK/Win builds with prefix-only support can parse a literal but not a var() in this
    # property. Always require real blur from the compiled literal; compare the composed utility
    # to an independent native control, not to a browser name or a hard-coded engine version.
    assert styles['blur'] == styles['blurToken'] == 'blur(4px)', styles
    assert styles['utilityBlur'] == styles['nativeBlur'], styles
    assert styles['nativeBlur'] == 'blur(4px)' or (styles['prefixOnly'] and styles['nativeBlur'] == 'none'), styles
    assert styles['travel'] > 100, 'Spatial overshoot disappeared: ' + str(styles)
    assert_rgba_alpha(styles['disabledFill'], 0.04)
    assert styles['disabledBorder'] == '0px', styles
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


def verify_emulation(page, profile):
    if profile == 'emulated-chrome109':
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
    elif profile == 'emulated-ff115':
        emulated = page.evaluate(
            """() => ({
              hasSel: CSS.supports('selector(:has(*))'),
              contentVisibility: CSS.supports('content-visibility', 'hidden'),
              panDown: CSS.supports('touch-action', 'pan-down'),
              startingStyle: 'CSSStartingStyleRule' in window,
              viewTransition: typeof document.startViewTransition,
              videoFrameCb: 'requestVideoFrameCallback' in HTMLVideoElement.prototype,
              keepalive: 'keepalive' in Request.prototype,
              segmenter: typeof Intl.Segmenter,
            })"""
        )
        assert emulated['hasSel'] is False, emulated
        assert emulated['contentVisibility'] is False, emulated
        assert emulated['panDown'] is False, emulated
        assert emulated['startingStyle'] is False, emulated
        assert emulated['viewTransition'] == 'undefined', emulated
        assert emulated['videoFrameCb'] is False, emulated
        assert emulated['keepalive'] is False, emulated
        assert emulated['segmenter'] == 'undefined', emulated
    elif profile == 'emulated-safari164':
        emulated = page.evaluate(
            """() => ({
              linear: CSS.supports('transition-timing-function', 'linear(0, 1)'),
              contentVisibility: CSS.supports('content-visibility', 'hidden'),
              panDown: CSS.supports('touch-action', 'pan-down'),
              scrollbarWidth: CSS.supports('scrollbar-width', 'thin'),
              idleCallback: typeof window.requestIdleCallback,
              checkVisibility: typeof document.body.checkVisibility,
              scrollend: 'onscrollend' in window,
              uspSize: typeof new URLSearchParams('a=1').size,
            })"""
        )
        assert emulated['linear'] is False, emulated
        assert emulated['contentVisibility'] is False, emulated
        assert emulated['panDown'] is False, emulated
        assert emulated['scrollbarWidth'] is False, emulated
        assert emulated['idleCallback'] == 'undefined', emulated
        assert emulated['checkVisibility'] == 'undefined', emulated
        assert emulated['scrollend'] is False, emulated
        assert emulated['uspSize'] == 'undefined', emulated


def run_desktop_interactions(page, base, *, expect_legacy_tracks=False):
    page.get_by_text('点击登录', exact=True).click()
    dialog = page.get_by_role('dialog')
    expect(dialog).to_be_visible()
    page.wait_for_timeout(500)
    scrim = page.locator('.bg-scrim-veil').last
    assert_rgba_alpha(scrim.evaluate('(el) => getComputedStyle(el).backgroundColor'), 0.32, rgb=(0, 0, 0))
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
    leaving = None
    for attempt in range(2):
        page.evaluate(
            """() => {
              window.__tooltipExit = {done: false, before: null, sawZero: false, dismissDt: null, closed: []};
              const result = window.__tooltipExit;
              const deadline = performance.now() + 4000;
              let born = null, dismissed = null;
              const record = now => {
                const el = document.querySelector('[role=tooltip]');
                if (el && born === null) born = now;
                if (el) {
                  const opacity = +getComputedStyle(el).opacity;
                  if (el.dataset.open === 'true' && opacity === 0) result.sawZero = true;
                  if (el.dataset.open === 'false') result.closed.push(opacity);
                  // Dismiss as soon as the 138ms fast-effects fade-in is visibly in flight so a
                  // slow CI frame cannot overshoot into opacity=1 while waiting on a fixed delay.
                  if (dismissed === null && ((opacity > 0 && opacity < 1) || now - born >= 40)) {
                    result.before = opacity;
                    result.dismissDt = Math.round(now - born);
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
        expect(page.get_by_role('tooltip')).to_have_count(0)
        if leaving['before'] is not None and 0 < leaving['before'] < 1:
            break
        # Retry once only when entry genuinely began at opacity=0 and a single CI frame stalled
        # past the 138ms fast-effects duration before the next rAF could sample mid-flight.
        if attempt == 0 and leaving['sawZero'] and (leaving['dismissDt'] or 0) >= 138:
            page.mouse.move(0, 0)
            continue
        break
    assert leaving['before'] is not None and 0 < leaving['before'] < 1, leaving
    assert leaving['closed'] and max(leaving['closed']) <= leaving['closed'][0] + 0.005, leaving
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


def check_detail_scroll_start(page, base):
    """WebKit can drop a native pan if a scroll ancestor is promoted under the finger."""
    page.goto(base + '/search?q=pony', wait_until='networkidle')
    page.locator('.image-card [data-image-hero-role=thumbnail]').first.tap()
    expect(page.locator('html')).to_have_attribute('data-image-hero-state', 'detail-idle')
    viewport = page.locator('[data-image-hero-close-ready] .image-detail-overlay-scroll[data-overlayscrollbars-viewport]')
    expect(viewport.locator('[data-image-detail-final-ready=true]')).to_be_visible()
    result = viewport.evaluate("""async viewport => {
      const slot = viewport.closest('.os-detail-slot');
      const media = viewport.querySelector('[data-image-detail-media]').getBoundingClientRect();
      const x = media.left + media.width / 2, y = media.top + media.height / 2;
      const target = document.elementFromPoint(x, y);
      const send = (type, dy) => target.dispatchEvent(new PointerEvent(type, {bubbles: true, cancelable: true,
        pointerType: 'touch', pointerId: 77, isPrimary: true, clientX: x, clientY: y + dy}));
      const before = getComputedStyle(slot).willChange;
      send('pointerdown', 0);
      await new Promise(requestAnimationFrame);
      const pressed = getComputedStyle(slot).willChange;
      const drift = send('pointermove', 1);
      const upward = send('pointermove', -30);
      send('pointercancel', -30);
      send('pointerdown', 0);
      const pullClaimed = !send('pointermove', 25);
      send('pointercancel', 25);
      return {before, pressed, drift, upward, pullClaimed, directional: CSS.supports('touch-action', 'pan-down'),
        atTop: viewport.scrollTop === 0, range: viewport.scrollHeight - viewport.clientHeight,
        hit: viewport.contains(target)};
    }""")
    assert result['hit'] and result['atTop'] and result['range'] > 0, result
    assert result['upward'] and result['pullClaimed'], result
    if not result['directional']:
        assert result['drift'] and result['pressed'] == result['before'], result


def run_surface_checks(page, base):
    """Exercise /about (WebGL + Lottie), Markdown rendering, and /pic/1000 Lightbox without mutations."""
    page.goto(base + '/about', wait_until='networkidle')
    expect(page.get_by_text('FixtureDev', exact=True).first).to_be_visible()
    page.wait_for_function(
        """() => {
          const canvas = document.querySelector('canvas');
          const lottieSvg = document.querySelector('[role="img"][aria-label="PicPony"] svg');
          const logoFallback = document.querySelector('.logo-mask');
          return Boolean(canvas && canvas.getBoundingClientRect().width > 0 && (lottieSvg || logoFallback));
        }"""
    )

    page.goto(base + '/derpi/user/fixture', wait_until='networkidle')
    expect(page.locator('main strong', has_text='Compat')).to_be_visible()
    expect(page.locator('main code', has_text='inline-code')).to_be_visible()
    expect(page.locator('main a[href="/pic/1000"]', has_text='>>1000')).to_be_visible()

    page.goto(base + '/pic/1000', wait_until='networkidle')
    expect(page.get_by_text('下载原图', exact=True)).to_be_visible()
    zoom = page.locator('[data-image-detail-zoom]')
    zoom.focus()
    zoom.click()
    lightbox = page.locator('.yarl__root')
    expect(lightbox).to_be_visible()
    page.keyboard.press('Escape')
    expect(lightbox).to_have_count(0)


# WebKit does not implement the standard `interactive-widget` viewport key
# (used for Android on-screen keyboards in `app/layout.tsx`) and logs that
# parser notice at console `error` severity.
def ignored_console_errors(engine: str) -> set[str]:
    if engine == 'webkit':
        return {'Viewport argument key "interactive-widget" not recognized and ignored.'}
    return set()


def run_readonly_editor_check(browser, base, fixtures_url, engine):
    """Verify the rich-text editor mounts and edits cleanly on /forum/create with zero backend write requests."""
    context = create_context(
        browser,
        base,
        route_handler=CompatFixtures(base, fixtures_url),
        width=1366,
        height=900,
        scheme='light',
        motion='standard',
        motion_speed='default',
        user=USER,
        is_mobile=False,
    )
    try:
        page = context.new_page()
        errors, console_errors, writes = [], [], []
        ignored_console = ignored_console_errors(engine)
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.on(
            'console',
            lambda msg: console_errors.append(msg.text)
            if msg.type == 'error' and msg.text not in ignored_console
            else None,
        )
        page.on(
            'request',
            lambda req: writes.append(f'{req.method} {req.url}')
            if req.method not in ('GET', 'HEAD', 'OPTIONS') and '/api/v1/' in req.url
            else None,
        )
        page.goto(base + '/forum/create', wait_until='networkidle')
        editor = page.locator('.rich-text-editor:not([aria-hidden])')
        slate = editor.locator('[role=textbox]')
        expect(slate).to_be_visible()
        slate.click()
        slate.fill('兼容性检查')
        expect(slate).to_have_text('兼容性检查')
        assert not writes, f'Read-only editor check triggered writes: {writes}'
        assert not errors, errors
        assert not console_errors, console_errors
        print(f'PASS {engine}/{browser.version} editor-readonly 1366px', flush=True)
    finally:
        context.close()


def main():
    base, fixtures_url, _ = parse_runner_args()
    engine = browser_engine()
    output = output_dir('browser-compatibility')

    cases = [
        (1366, 'default', 'light', 'native'),
        (390, 'default', 'dark', 'native'),
        (1366, 'custom', 'light', 'native'),
        (390, 'custom', 'dark', 'native'),
    ]
    if engine == 'chromium':
        cases.extend([
            (1366, 'default', 'light', 'emulated-chrome109'),
            (1366, 'default', 'light', 'emulated-ff115'),
            (1366, 'default', 'light', 'emulated-safari164'),
        ])
    elif engine == 'firefox':
        cases.append((1366, 'default', 'light', 'emulated-ff115'))
    elif engine == 'webkit':
        cases.append((1366, 'default', 'light', 'emulated-safari164'))

    with sync_playwright() as playwright:
        with launch_browser(playwright, engine=engine) as browser:
            results = []
            for width, palette, scheme, profile in cases:
                context = create_context(
                    browser,
                    base,
                    route_handler=CompatFixtures(base, fixtures_url),
                    width=width,
                    height=900,
                    scheme=scheme,
                    motion='standard',
                    motion_speed='default',
                    is_mobile=(width < 500 and engine != 'firefox'),
                    init_scripts=EMULATION_SCRIPTS[profile],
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
                    ignored_console = ignored_console_errors(engine)
                    page.on(
                        'console',
                        lambda msg: console_errors.append(msg.text)
                        if msg.type == 'error' and msg.text not in ignored_console
                        else None,
                    )
                    page.goto(base, wait_until='networkidle')
                    page.wait_for_timeout(600)
                    expect(page.locator('html')).to_have_attribute('data-palette', palette)

                    if profile != 'native':
                        verify_emulation(page, profile)

                    styles = page.evaluate(CSS_CHECKS)
                    assert_styles(styles)
                    if palette == 'custom':
                        expect(page.locator('#palette-custom')).to_have_count(1)

                    if width > 500:
                        run_desktop_interactions(
                            page,
                            base,
                            expect_legacy_tracks=profile in ('emulated-chrome109', 'emulated-safari164'),
                        )
                    elif palette == 'default':
                        check_detail_scroll_start(page, base)

                    if width > 500 and palette == 'default':
                        run_surface_checks(page, base)
                    else:
                        page.goto(base + '/pic/1000', wait_until='networkidle')
                        expect(page.get_by_text('下载原图', exact=True)).to_be_visible()

                    assert not errors, errors
                    assert not console_errors, console_errors
                    page.screenshot(
                        path=str(output / f'{engine}-{browser.version}-{profile}-{width}-{palette}-{scheme}.png')
                    )
                    results.append(
                        {
                            'engine': engine,
                            'mode': profile,
                            'width': width,
                            'palette': palette,
                            'scheme': scheme,
                            'styles': styles,
                        }
                    )
                    print(f'PASS {engine}/{browser.version} {profile} {width}px {palette}/{scheme}', flush=True)
                finally:
                    context.close()

            run_readonly_editor_check(browser, base, fixtures_url, engine)
            (output / f'{engine}-{browser.version}.json').write_text(json.dumps(results, indent=2), encoding='utf-8')
    return 0


if __name__ == '__main__':
    sys.exit(main())

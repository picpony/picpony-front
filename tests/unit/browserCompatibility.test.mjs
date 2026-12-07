import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { auditCssText, auditJsText, extractInlineBootScripts } from '../../scripts/audit/compatAudit.mjs';
import { createTsLoader, loadTsModule } from '../helpers/vmLoader.mjs';

function motion(native) {
  const load = createTsLoader({ globals: { CSS: { supports: () => native } }, jsx: false });
  const spring = load('lib/spring.ts');
  const sampling = load('lib/sampledAnimation.ts');
  return { ...spring, ...sampling };
}

function interpolate(samples, time) {
  const index = samples.findIndex(({ offset }) => offset >= time);
  if (index <= 0) return samples[0].progress;
  const a = samples[index - 1];
  const b = samples[index];
  return a.progress + ((b.progress - a.progress) * (time - a.offset)) / (b.offset - a.offset);
}

function bezier(easing, time) {
  const [x1, y1, x2, y2] = easing.match(/[\d.]+/g).map(Number);
  const at = (a, b, t) => 3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t * t * b + t ** 3;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if (at(x1, x2, mid) < time) lo = mid;
    else hi = mid;
  }
  return at(y1, y2, (lo + hi) / 2);
}

test('spring fits bound displacement error and never add bounce to effects', () => {
  const legacy = motion(false);
  const native = motion(true);
  for (const [shape, spec] of Object.entries(legacy.SHAPE_SPEC)) {
    const fallback = legacy.springEasing(shape);
    assert.match(fallback, /^cubic-bezier\(/);
    assert.equal(native.springEasing(shape), native.springToLinear(spec));
    let previous = 0;
    let peak = 0;
    for (let i = 0; i <= 1000; i++) {
      const t = i / 1000;
      const value = bezier(fallback, t);
      assert.ok(
        Math.abs(value - legacy.springEase(spec)(t)) < (shape === 'spatialFast' ? 0.051 : 0.02),
        `${shape} at ${t}`,
      );
      if (shape === 'effects') assert.ok(value >= previous && value <= 1, 'Effects must be monotone');
      previous = value;
      peak = Math.max(peak, value);
    }
    if (shape !== 'effects') assert.ok(peak > 1, 'Spatial motion retains overshoot');
  }
});

test('legacy tracks keep overshoot, reversals and return-to-origin motion', () => {
  const samples = [
    { offset: 0, progress: 0 },
    { offset: 0.25, progress: 1.1 },
    { offset: 0.6, progress: -0.2 },
    { offset: 1, progress: 0 },
  ];
  for (const [from, to] of [
    [0, 240],
    [240, 0],
  ]) {
    const frame = (p) => ({ transform: `translateX(${from + (to - from) * p}px)` });
    const native = motion(true).sampledTrack(samples, frame);
    const legacy = motion(false).sampledTrack(samples, frame);
    assert.equal(native.keyframes.length, 2);
    assert.match(native.easing, /1\.1 25%.*-0\.2 60%/);
    assert.equal(legacy.easing, 'linear');
    for (let i = 0; i < samples.length; i++) {
      assert.equal(legacy.keyframes[i].offset, samples[i].offset);
      assert.equal(legacy.keyframes[i].transform, frame(samples[i].progress).transform);
    }
    assert.equal(legacy.keyframes.at(-1).transform, frame(0).transform);
  }
});

test('sampled springs follow the physical clock, including fade windows', () => {
  const legacy = motion(false);
  for (const spec of Object.values(legacy.SHAPE_SPEC)) {
    const ease = legacy.springEase(spec);
    const samples = legacy.sampleEasing(ease);
    assert.ok(samples.length < 100, 'No dense per-element sampling');
    assert.equal(samples[0].offset, 0);
    assert.equal(samples.at(-1).offset, 1);
    for (let i = 0; i <= 1000; i++) {
      assert.ok(Math.abs(interpolate(samples, i / 1000) - ease(i / 1000)) < 0.002);
    }
    const fraction = (p) => Math.min(1, Math.max(0, (p - 0.15) / 0.7));
    const track = legacy.sampledTrack(samples, (p) => ({ opacity: p }), fraction);
    assert.equal(track.keyframes[0].opacity, 0);
    assert.equal(track.keyframes.at(-1).opacity, 1);
    assert.ok(track.keyframes.every(({ opacity }) => opacity >= 0 && opacity <= 1));
  }
});

test('inline masks select the supported property family and stay safe without CSS global', () => {
  for (const native of [false, true]) {
    const masks = loadTsModule('lib/maskStyle.ts', {
      globals: { CSS: { supports: (property) => property.startsWith('-webkit-') || native } },
      jsx: false,
    });
    assert.equal(masks.supportsMask(), true);
    for (const part of ['image', 'size', 'position', 'repeat']) {
      assert.equal(masks.maskProperty(part), `${native ? '' : '-webkit-'}mask-${part}`);
    }
  }
  const noCss = loadTsModule('lib/maskStyle.ts', { jsx: false });
  assert.equal(noCss.supportsMask(), false);
  for (const part of ['image', 'size', 'position', 'repeat']) {
    assert.equal(noCss.maskProperty(part), `-webkit-mask-${part}`);
  }
});

test('inline boot scripts (prePaint, motionCustomBootScript, inlineRoutePolicyScript) are browser-floor safe', async () => {
  const { scripts, hasNoscriptPageHeld } = await extractInlineBootScripts();
  assert.equal(scripts.length, 3);
  assert.equal(hasNoscriptPageHeld, true, 'app/layout.tsx <noscript> must mirror .page-chrome[data-page-held]');

  for (const { file, code } of scripts) {
    const { violations } = auditJsText(code, { file });
    assert.deepEqual(violations, [], `${file} had Chrome 109 violations: ${JSON.stringify(violations)}`);
  }

  // Execute extracted prePaint in a minimal DOM sandbox without Chrome 110+ globals.
  const prePaint = scripts.find((s) => s.file === 'app/layout.tsx#prePaint');
  const routePolicy = scripts.find((s) => s.file === 'lib/route.server.ts#inlineRoutePolicyScript');
  assert.ok(prePaint && routePolicy);

  const classes = new Set();
  const attrs = new Map();
  const props = new Map();
  const metaAttrs = new Map();
  const rootEl = {
    dataset: {},
    classList: {
      toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)),
    },
    setAttribute: (name, value) => attrs.set(name, String(value)),
    style: { setProperty: (name, value) => props.set(name, String(value)) },
  };
  const metaEl = {
    removeAttribute: (name) => metaAttrs.delete(name),
    setAttribute: (name, value) => metaAttrs.set(name, String(value)),
  };
  vm.runInNewContext(prePaint.code, {
    document: {
      documentElement: rootEl,
      querySelector: () => metaEl,
    },
    localStorage: {
      getItem: (key) => (key === 'darkMode' ? 'true' : key === 'followSystemPrefersColorScheme' ? 'false' : null),
    },
    matchMedia: () => ({ matches: false }),
    navigator: { userAgent: 'Mozilla/5.0 (Windows NT 6.1; Win64; x64) Chrome/109.0.0.0' },
  });
  assert.equal(classes.has('dark'), true);
  assert.equal(rootEl.dataset.palette, 'default');
  assert.equal(rootEl.dataset.os, 'windows');
  assert.equal(rootEl.dataset.festive, undefined);
  assert.equal(metaAttrs.get('content'), '#ffffff');

  // Verify prePaint reconciles `picpony_festive_effects` into `data-festive="off"` and clears it when re-enabled.
  vm.runInNewContext(prePaint.code, {
    document: {
      documentElement: rootEl,
      querySelector: () => metaEl,
    },
    localStorage: {
      getItem: (key) => (key === 'picpony_festive_effects' ? 'false' : null),
    },
    matchMedia: () => ({ matches: false }),
    navigator: { userAgent: 'Mozilla/5.0 Chrome/109.0.0.0' },
  });
  assert.equal(rootEl.dataset.festive, 'off');

  vm.runInNewContext(prePaint.code, {
    document: {
      documentElement: rootEl,
      querySelector: () => metaEl,
    },
    localStorage: {
      getItem: (key) => (key === 'picpony_festive_effects' ? 'true' : null),
    },
    matchMedia: () => ({ matches: false }),
    navigator: { userAgent: 'Mozilla/5.0 Chrome/109.0.0.0' },
  });
  assert.equal(rootEl.dataset.festive, undefined);

  assert.doesNotMatch(routePolicy.code, /<\/script>/i, 'inlineRoutePolicyScript must escape </script>');
  const routeWin = {};
  vm.runInNewContext(routePolicy.code, { window: routeWin });
  assert.equal(routeWin.__picponyRoutePolicy.api, 'auto');
  assert.equal(routeWin.__picponyRoutePolicy.thirdPartyUrl, 'https://example.test/</script>');
});

test('inline prePaint script executes seasonal auto-switch, opt-out, manual enable, apply/restore epochs and sky/custom recovery', async () => {
  const { scripts } = await extractInlineBootScripts();
  const basePrePaint = scripts.find((s) => s.file === 'app/layout.tsx#prePaint').code;
  const runSeasonalPrePaint = ({ storage, barColors, seasonalState, skySchedule }) => {
    const code = basePrePaint.replace(/C=\{.*?\},S=\[\[.*?\]\],ST=\[\]/, () => {
      const c = JSON.stringify(
        barColors ?? {
          default: ['#fdcad3', '#fdaebe'],
          luna: ['#3d489a', '#2c3788'],
          christmas: ['#2c5c3b', '#224a2f'],
        },
      );
      const s = JSON.stringify(skySchedule ?? [[0, 'starlight', 1, '#364f67']]);
      const st = JSON.stringify(seasonalState);
      return `C=${c},S=${s},ST=${st}`;
    });
    const store = new Map(Object.entries(storage));
    const classes = new Set();
    const metaAttrs = new Map();
    const rootEl = {
      dataset: {},
      classList: { toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)) },
      setAttribute: () => {},
      style: { setProperty: () => {} },
    };
    const metaEl = {
      removeAttribute: (name) => metaAttrs.delete(name),
      setAttribute: (name, value) => metaAttrs.set(name, String(value)),
    };
    vm.runInNewContext(code, {
      document: { documentElement: rootEl, querySelector: () => metaEl },
      localStorage: {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, String(v)),
        removeItem: (k) => store.delete(k),
      },
      matchMedia: () => ({ matches: false }),
      navigator: { userAgent: 'Mozilla/5.0 Chrome/109.0.0.0' },
    });
    return { store, rootEl, classes, themeColor: metaAttrs.get('content') };
  };

  // 1. Auto-switch entering window saves beforeLimited and paints christmas bar colour.
  const entered = runSeasonalPrePaint({
    storage: { picpony_palette: 'luna' },
    seasonalState: [['christmas', 1, 1, '2026-12-10', 0, 0]],
  });
  assert.equal(entered.rootEl.dataset.palette, 'christmas');
  assert.equal(entered.store.get('picpony_palette'), 'christmas');
  assert.equal(entered.store.get('picpony_palette_before_limited'), 'luna');
  assert.equal(entered.store.get('picpony_seasonal_seen'), 'christmas=2026-12-10|0|0');
  assert.equal(entered.themeColor, '#2c5c3b');

  // 2. Opt-out remains sticky across reload.
  const optedOut = runSeasonalPrePaint({
    storage: { picpony_palette: 'luna', picpony_seasonal_seen: 'christmas=2026-12-10|0|0' },
    seasonalState: [['christmas', 1, 1, '2026-12-10', 0, 0]],
  });
  assert.equal(optedOut.rootEl.dataset.palette, 'luna');
  assert.equal(optedOut.store.get('picpony_palette'), 'luna');

  // 3. Manual enable (active=1, autoSwitch=0) does not auto-switch, and clears stale prior-season zombies via restoreEpoch.
  const manualNoAuto = runSeasonalPrePaint({
    storage: { picpony_palette: 'luna' },
    seasonalState: [['christmas', 1, 0, '', 0, 1]],
  });
  assert.equal(manualNoAuto.rootEl.dataset.palette, 'luna');
  assert.equal(manualNoAuto.store.get('picpony_seasonal_seen'), 'christmas=|0|1');

  const zombie = runSeasonalPrePaint({
    storage: {
      picpony_palette: 'christmas',
      picpony_palette_before_limited: 'luna',
      picpony_seasonal_seen: 'christmas=2025-12-10|0|0',
    },
    seasonalState: [['christmas', 1, 0, '', 0, 1]],
  });
  assert.equal(zombie.rootEl.dataset.palette, 'luna');
  assert.equal(zombie.store.get('picpony_palette'), 'luna');
  assert.equal(zombie.store.has('picpony_palette_before_limited'), false);
  assert.equal(zombie.store.get('picpony_seasonal_seen'), 'christmas=2025-12-10|0|1');

  // 4. Admin bulk apply bump switches opted-out user and preserves existing beforeLimited when already on christmas.
  const bulkOptedOut = runSeasonalPrePaint({
    storage: { picpony_palette: 'luna', picpony_seasonal_seen: 'christmas=2026-12-10|0|0' },
    seasonalState: [['christmas', 1, 1, '2026-12-10', 1, 0]],
  });
  assert.equal(bulkOptedOut.rootEl.dataset.palette, 'christmas');
  assert.equal(bulkOptedOut.store.get('picpony_palette_before_limited'), 'luna');
  assert.equal(bulkOptedOut.store.get('picpony_seasonal_seen'), 'christmas=2026-12-10|1|0');

  const bulkKeepBefore = runSeasonalPrePaint({
    storage: {
      picpony_palette: 'christmas',
      picpony_palette_before_limited: 'luna',
      picpony_seasonal_seen: 'christmas=2026-12-10|0|0',
    },
    seasonalState: [['christmas', 1, 1, '2026-12-10', 1, 0]],
  });
  assert.equal(bulkKeepBefore.rootEl.dataset.palette, 'christmas');
  assert.equal(bulkKeepBefore.store.get('picpony_palette_before_limited'), 'luna');

  // 5. Inactive restore handles sky (phase + dark + bar), custom (with and without SSR cookie), and missing fallback.
  const skyRestore = runSeasonalPrePaint({
    storage: { picpony_palette: 'christmas', picpony_palette_before_limited: 'sky' },
    seasonalState: [['christmas', 0, 0, '', 0, 1]],
  });
  assert.equal(skyRestore.rootEl.dataset.palette, 'sky');
  assert.equal(skyRestore.rootEl.dataset.skyPhase, 'starlight');
  assert.equal(skyRestore.classes.has('dark'), true);
  assert.equal(skyRestore.themeColor, '#364f67');

  const customWithCookie = runSeasonalPrePaint({
    storage: {
      picpony_palette: 'christmas',
      picpony_palette_before_limited: 'custom',
      picpony_palette_custom: '#2266aa/240',
    },
    barColors: {
      default: ['#fdcad3', '#fdaebe'],
      christmas: ['#2c5c3b', '#224a2f'],
      custom: ['#2266aa', '#114488'],
    },
    seasonalState: [['christmas', 0, 0, '', 0, 1]],
  });
  assert.equal(customWithCookie.rootEl.dataset.palette, 'custom');
  assert.equal(customWithCookie.themeColor, '#2266aa');

  const customWithoutCookie = runSeasonalPrePaint({
    storage: {
      picpony_palette: 'christmas',
      picpony_palette_before_limited: 'custom',
      picpony_palette_custom: '#2266aa/triadic',
    },
    seasonalState: [['christmas', 0, 0, '', 0, 1]],
  });
  assert.equal(customWithoutCookie.store.get('picpony_palette'), 'custom', 'preserves custom for recoverCustomPalette');
  assert.equal(customWithoutCookie.rootEl.dataset.palette, 'default', 'paints default until style sheet is derived');

  const missingFallback = runSeasonalPrePaint({
    storage: { picpony_palette: 'christmas', picpony_palette_before_limited: 'custom', picpony_palette_custom: 'bad' },
    seasonalState: [['christmas', 0, 0, '', 0, 1]],
  });
  assert.equal(missingFallback.rootEl.dataset.palette, 'default');
  assert.equal(missingFallback.store.get('picpony_palette'), 'default');
});

test('compatAudit auditCssText rejects unguarded Chrome 109 / FF 115 / Safari 16.4 CSS and passes guarded equivalents', () => {
  // Negative cases
  const badSubgridBare = auditCssText('.grid-row { grid-template-columns: subgrid; }');
  assert.ok(badSubgridBare.violations.some((v) => v.rule === 'css-unguarded-subgrid'));

  const badSubgridUnguardedContainer = auditCssText(`
    .wrap { container: table / inline-size; }
    @container table (min-width: 42rem) { .row { grid-template-columns: subgrid; } }
  `);
  assert.ok(badSubgridUnguardedContainer.violations.some((v) => v.rule === 'css-unguarded-subgrid'));

  const badNthOf = auditCssText('.m3-row:nth-last-child(1 of .m3-row) { border-radius: 16px; }');
  assert.ok(badNthOf.violations.some((v) => v.rule === 'css-nth-of-s'));

  const badColorMixUnguarded = auditCssText('.x { background-color: color-mix(in oklab, red 35%, transparent); }');
  assert.ok(badColorMixUnguarded.violations.some((v) => v.rule === 'css-unguarded-color-mix'));

  const badColorMixNoBase = auditCssText(`
    @supports (background-color: color-mix(in oklab, red 35%, transparent)) {
      .bbcode-content [data-highlight] { background-color: color-mix(in oklab, var(--rt-highlight) 35%, transparent); }
    }
  `);
  assert.ok(badColorMixNoBase.violations.some((v) => v.rule === 'css-missing-fallback-color-mix'));

  const badMask = auditCssText('.x { mask-image: linear-gradient(black, transparent); }');
  assert.ok(badMask.violations.some((v) => v.rule === 'css-unprefixed-mask'));

  const badNesting = auditCssText('.parent { &.child { color: red; } }');
  assert.ok(badNesting.violations.some((v) => v.rule === 'css-nesting'));

  const badLinear = auditCssText(':root { --ease: linear(0, 0.5, 1); }');
  assert.ok(badLinear.violations.some((v) => v.rule === 'css-unguarded-linear'));

  const badTwProp = auditCssText('@property --tw-ring-inset { syntax: "*"; inherits: false; }');
  assert.ok(badTwProp.violations.some((v) => v.rule === 'css-tw-property-guard'));
  assert.ok(badTwProp.violations.some((v) => v.rule === 'css-layer-properties-order'));
  assert.ok(badTwProp.violations.some((v) => v.rule === 'css-tw-property-reset'));
  assert.ok(badTwProp.violations.some((v) => v.rule === 'css-property-ff115-and-safari-fallback'));

  // Tailwind v4's `(-webkit-hyphens: none) and (not (margin-trim: inline))` evaluates false on Safari 16.4+.
  const badSafariPropertyFallback = auditCssText(`
    @layer properties {
      @supports (((-webkit-hyphens: none)) and (not (margin-trim: inline))) or ((-moz-orient: inline) and (not (color: rgb(from red r g b)))) {
        *, ::before, ::after, ::backdrop { --tw-ring-inset: initial; }
      }
      @supports not (color: color-mix(in srgb, currentColor, transparent)) {
        *, ::before, ::after, ::backdrop { --tw-ring-inset: initial; }
      }
    }
    @supports (color: color-mix(in srgb, currentColor, transparent)) {
      @property --tw-ring-inset { syntax: "*"; inherits: false; }
    }
  `);
  assert.ok(
    badSafariPropertyFallback.violations.some(
      (v) => v.rule === 'css-property-ff115-and-safari-fallback' && v.message.includes('Safari 16.4'),
    ),
    JSON.stringify(badSafariPropertyFallback.violations),
  );

  // Initialized custom @property still requires FF 115–127 coverage in @layer properties.
  const badFfPropertyFallback = auditCssText(`
    @layer properties {}
    @property --motion-spring-scale { syntax: "<number>"; inherits: false; initial-value: 1; }
  `);
  assert.ok(
    badFfPropertyFallback.violations.some(
      (v) => v.rule === 'css-property-ff115-and-safari-fallback' && v.message.includes('Firefox 115'),
    ),
    JSON.stringify(badFfPropertyFallback.violations),
  );

  // Unguarded `:has()` (FF 121+) including forgiving `:is(..., :has(...))` and comma-grouped carets.
  const badHasField = auditCssText('.m3-field:has(> input:not(:placeholder-shown)) > label { top: 0; }');
  assert.ok(badHasField.violations.some((v) => v.rule === 'css-unguarded-has'));

  const badHasForgiving = auditCssText(
    '.group:is(:hover, :focus-visible, :has(:focus-visible)) .hover-reveal { opacity: 1; }',
  );
  assert.ok(badHasForgiving.violations.some((v) => v.rule === 'css-unguarded-has'));

  const badHasCommaGroupedCaret = auditCssText(`
    ._7yqngq_streamingActive > p::after,
    ._7yqngq_streamingActive > :last-child .rich-text-content > :is(ul, ol):last-child > li:last-child:not(:has(> p))::after {
      content: "";
    }
  `);
  assert.ok(badHasCommaGroupedCaret.violations.some((v) => v.rule === 'css-unguarded-has'));

  // Required Safari 16.4 / iOS 16.4 `-webkit-*` sibling prefixes.
  const badSafariPrefixes = auditCssText(`
    .a {
      backdrop-filter: blur(8px);
      user-select: none;
      hyphens: auto;
      background-clip: text;
      box-decoration-break: clone;
      print-color-adjust: exact;
      text-size-adjust: 100%;
      text-decoration-skip-ink: auto;
      background-image: image-set(url("a.png") 1x, url("b.png") 2x);
    }
  `);
  assert.equal(badSafariPrefixes.violations.filter((v) => v.rule === 'css-safari164-prefixes').length, 9);

  // Directional `touch-action` tokens (Chromium-only), `overflow-clip-margin` (Safari), `content-visibility: hidden`.
  const badTouchDir = auditCssText('.detail { touch-action: pan-x pan-down pinch-zoom; }');
  assert.ok(badTouchDir.violations.some((v) => v.rule === 'css-touch-action-directional'));

  const badClipMargin = auditCssText('.collapse { overflow-clip-margin: 4px; }');
  assert.ok(badClipMargin.violations.some((v) => v.rule === 'css-overflow-clip-margin'));

  const badContentVisibility = auditCssText(`
    .concealed { content-visibility: hidden; }
    @supports not (content-visibility: hidden) { .other { display: none; } }
  `);
  assert.ok(badContentVisibility.violations.some((v) => v.rule === 'css-content-visibility-fallback'));

  // `zoom`, `::backdrop` with `var()`, `backdrop-filter: url(#...)`, `@container style(...)`, `scrollbar-gutter`.
  const badCrossEngine = auditCssText(`
    .z { zoom: 1.2; }
    dialog::backdrop { background: var(--md-sys-color-scrim-veil); }
    .svg-blur { -webkit-backdrop-filter: url(#fx); backdrop-filter: url(#fx); }
    @container style(--density: compact) { .item { gap: 4px; } }
    .scroll { scrollbar-gutter: stable; }
  `);
  const crossEngineRules = new Set(badCrossEngine.violations.map((v) => v.rule));
  for (const expected of [
    'css-zoom',
    'css-backdrop-custom-prop',
    'css-backdrop-filter-svg-url',
    'css-container-style-query',
    'css-scrollbar-gutter',
  ]) {
    assert.ok(
      crossEngineRules.has(expected),
      `Expected violation ${expected}, got ${[...crossEngineRules].join(', ')}`,
    );
  }

  const badScrollbar = auditCssText('.tbl { scrollbar-width: thin; scrollbar-color: gray transparent; }');
  assert.equal(badScrollbar.violations.filter((v) => v.rule === 'css-scrollbar-fallback').length, 2);

  const badMisc = auditCssText(`
    @scope (.card) { p { color: red; } }
    .a { transition-behavior: allow-discrete; interpolate-size: allow-keywords; width: calc-size(auto, size); anchor-name: --a; position-anchor: --a; field-sizing: content; }
    .b:popover-open { display: block; }
    @starting-style { .other { opacity: 0; } }
    ::view-transition-old(root) { animation: none; }
  `);
  const miscRules = new Set(badMisc.violations.map((v) => v.rule));
  for (const expected of [
    'css-scope',
    'css-transition-behavior',
    'css-interpolate-size',
    'css-calc-size',
    'css-anchor-positioning',
    'css-field-sizing',
    'css-popover-open',
    'css-starting-style',
    'css-view-transition',
  ]) {
    assert.ok(miscRules.has(expected), `Expected violation ${expected}, got ${[...miscRules].join(', ')}`);
  }

  const badScripting = auditCssText('@media (scripting: none) { .page-chrome[data-page-held] { opacity: 1; } }', {
    hasNoscriptPageHeld: false,
  });
  assert.ok(badScripting.violations.some((v) => v.rule === 'css-media-scripting'));

  // Positive cases (guarded / lowered / allowlisted)
  const goodCss = auditCssText(
    `
    @layer properties {
      @supports (((-webkit-hyphens: none)) and (not (margin-trim: inline))) or ((-moz-orient: inline) and (not (color: rgb(from red r g b)))) {
        *, ::before, ::after, ::backdrop { --tw-ring-inset: initial; --motion-spring-scale: 1; }
      }
      @supports not (color: color-mix(in srgb, currentColor, transparent)) {
        *, ::before, ::after, ::backdrop { --tw-ring-inset: initial; }
      }
      @supports ((-webkit-hyphens:none)) {
        *, ::before, ::after, ::backdrop { --tw-ring-inset: initial; }
      }
    }
    @layer theme {
      :root, :host { --motion-shape-effects: linear(0, 0.5 50%, 1); }
    }
    @supports not (transition-timing-function: linear(0, 1)) {
      :root { --motion-shape-effects: cubic-bezier(0.2, 0, 0, 1); }
    }
    @supports (color: color-mix(in srgb, currentColor, transparent)) {
      @property --tw-ring-inset { syntax: "*"; inherits: false; }
    }
    @property --motion-spring-scale { syntax: "<number>"; inherits: false; initial-value: 1; }
    :root { --accent: #ffdbd7; }
    @supports (color: lab(0% 0 0)) {
      :root { --accent: lab(89% 14 7); }
    }
    .bbcode-content [data-ink] { color: var(--rt-ink); }
    @supports (color: oklch(from red min(l, 0.5) c h)) {
      .bbcode-content [data-ink] { color: oklch(from var(--rt-ink) min(l, 0.55) c h); }
      .dark .bbcode-content [data-ink] { color: oklch(from var(--rt-ink) max(l, 0.72) c h); }
    }
    .bbcode-content [data-highlight] { background-color: var(--rt-highlight-fallback); }
    @supports (background-color: color-mix(in oklab, red 35%, transparent)) {
      .bbcode-content [data-highlight] { background-color: color-mix(in oklab, var(--rt-highlight) 35%, transparent); }
    }
    @supports (grid-template-columns: subgrid) {
      .m3-table-container { container: table / inline-size; }
    }
    @container table (min-width: 42rem) {
      .\\@2xl\\/table\\:grid-cols-subgrid { grid-template-columns: subgrid; }
    }
    .m3-row:nth-last-child(1 of .m3-row) { border-end-start-radius: 16px; }
    @supports not selector(:nth-child(1 of .a)) {
      .m3-row:not(:has(~ .m3-row)) { border-end-start-radius: 16px; }
    }
    @supports selector(:has(*)) {
      .progressive:has(img) { padding: 0; }
      ._7yqngq_streamingActive>:last-child .rich-text-content>:is(ul,ol):last-child>li:last-child:not(:has(>p)):after {
        content: "";
      }
    }
    .\\[\\&_svg\\]\\:block svg { display: block; }
    .scroll-fade-x { -webkit-mask-image: linear-gradient(black, transparent); mask-image: linear-gradient(black, transparent); }
    .prefixed-safari {
      -webkit-backdrop-filter: blur(8px); backdrop-filter: blur(8px);
      -webkit-user-select: none; user-select: none;
      -webkit-hyphens: auto; hyphens: auto;
      -webkit-background-clip: text; background-clip: text;
      -webkit-box-decoration-break: clone; box-decoration-break: clone;
      -webkit-print-color-adjust: exact; print-color-adjust: exact;
      -webkit-text-size-adjust: 100%; text-size-adjust: 100%;
      -webkit-text-decoration-skip-ink: auto; text-decoration-skip-ink: auto;
      background-image: -webkit-image-set(url("a.png") 1x);
      background-image: image-set(url("a.png") 1x);
    }
    .box-clip { background-clip: padding-box; touch-action: pan-y pinch-zoom; }
    @supports (touch-action: pan-down) { .pull { touch-action: pan-x pan-down pinch-zoom; } }
    @supports (overflow-clip-margin: 4px) { .collapse { overflow-clip-margin: 4px; } }
    @supports (zoom: 1) { .z { zoom: 1.2; } }
    @supports (scrollbar-gutter: stable) { .scroll { scrollbar-gutter: stable; } }
    dialog::backdrop { background: rgba(0, 0, 0, 0.32); }
    [data-tab-panel] > [data-tab-pane]:not([data-tab-pane-active]):not([data-tab-pane-prerender]) {
      content-visibility: hidden;
    }
    .masonry-slot { content-visibility: auto; }
    @supports not (content-visibility: hidden) {
      [data-tab-panel] > [data-tab-pane]:not([data-tab-pane-active]) { display: none; }
    }
    .tbl { scrollbar-width: thin; scrollbar-color: gray transparent; }
    @supports not (scrollbar-width: thin) {
      .tbl::-webkit-scrollbar { height: 6px; }
    }
    @starting-style { .m3-tooltip[data-open=true] { opacity: 0; } }
    @starting-style { .m3-collapse[data-collapse-enter][data-open=true] { grid-template-rows: 0fr; opacity: 0; } }
    .\\[field-sizing\\:content\\] { field-sizing: content; }
    html[data-theme-vt]::view-transition-old(root) { animation: none; }
    @media (scripting: none) { .page-chrome[data-page-held] { opacity: 1; } }
    `,
    { hasNoscriptPageHeld: true },
  );
  assert.deepEqual(goodCss.violations, []);
  assert.equal(goodCss.allowlisted.length, 5);

  // Unconditional layer-0 reset in `@layer properties` also satisfies Chrome 109, FF 115, and Safari 16.4.
  const goodUnconditionalLayer0 = auditCssText(`
    @layer properties {
      *, ::before, ::after, ::backdrop { --tw-ring-inset: initial; }
    }
    @supports (color: color-mix(in srgb, currentColor, transparent)) {
      @property --tw-ring-inset { syntax: "*"; inherits: false; }
    }
  `);
  assert.deepEqual(goodUnconditionalLayer0.violations, []);
});

test('compatAudit auditJsText rejects unguarded Chrome 109 / FF 115 / Safari 16.4 JS APIs and passes guarded equivalents', () => {
  const badSamples = [
    ['arr.toSorted()', 'js-chrome110-api'],
    ['arr.toReversed()', 'js-chrome110-api'],
    ['arr.toSpliced(0, 1)', 'js-chrome110-api'],
    ['str.isWellFormed()', 'js-chrome110-api'],
    ['str.toWellFormed()', 'js-chrome110-api'],
    ['Object.groupBy(list, fn)', 'js-chrome110-api'],
    ['Map.groupBy(list, fn)', 'js-chrome110-api'],
    ['Promise.withResolvers()', 'js-chrome110-api'],
    ['Promise.try(fn)', 'js-chrome110-api'],
    ['AbortSignal.any([a, b])', 'js-chrome110-api'],
    ['URL.parse("https://a.test")', 'js-chrome110-api'],
    ['const p = new URLSearchParams(s); return p.size ? "?" + p : "";', 'js-urlsearchparams-size'],
    ['const n = url.searchParams.size;', 'js-urlsearchparams-size'],
    ['setA.intersection(setB)', 'js-set-es2025'],
    ['setA.symmetricDifference(setB)', 'js-set-es2025'],
    ['scheduler.yield()', 'js-chrome110-api'],
    ['scheduler.postTask(fn)', 'js-compat-scheduler-posttask'],
    ['el.showPopover()', 'js-chrome110-api'],
    ['res.bytes()', 'js-chrome110-api'],
    ['Array.fromAsync(gen)', 'js-chrome110-api'],
    ['Iterator.from(gen)', 'js-chrome110-api'],
    ['Error.isError(err)', 'js-chrome110-api'],
    ['new Float16Array(4)', 'js-float16array'],
    ['Uint8Array.fromBase64("AA==")', 'js-chrome110-api'],
    ['const r = /[a-z]/v;', 'js-regex-v-flag'],
    ['const r = new RegExp("a", "gv");', 'js-regex-v-flag'],
    ['const r = /(?i:abc)/;', 'js-regex-modifiers'],
    ['const r = /(?<a>1)|(?<a>2)/;', 'js-regex-duplicate-group'],
    ['using resource = open();', 'js-using-declaration'],
    ['import data from "./x.json" with { type: "json" };', 'js-import-attributes'],
    ['requestIdleCallback(fn);', 'js-safari-idle-callback'],
    ['window.requestIdleCallback(fn);', 'js-safari-idle-callback'],
    ['window.cancelIdleCallback(id);', 'js-safari-idle-callback'],
    ['const ric = window.requestIdleCallback; ric(fn);', 'js-safari-idle-callback'],
    ['if (el.checkVisibility()) show();', 'js-safari-check-visibility'],
    ['video.requestVideoFrameCallback(cb);', 'js-ff-video-frame-callback'],
    ['video.cancelVideoFrameCallback(id);', 'js-ff-video-frame-callback'],
    ['new Intl.Segmenter("zh");', 'js-ff-intl-segmenter'],
    ['const S = Intl.Segmenter; new S("zh");', 'js-ff-intl-segmenter'],
    ['CSS.registerProperty({ name: "--a", syntax: "*", inherits: false });', 'js-ff-register-property'],
    ['new ClipboardItem({ "text/plain": blob });', 'js-ff-clipboard-item'],
    ['navigator.clipboard.write([item]);', 'js-ff-clipboard-item'],
    ['navigator.clipboard.read();', 'js-ff-clipboard-item'],
    ['const w = entry.devicePixelContentBoxSize[0].inlineSize;', 'js-safari-device-pixel-box'],
    ['el.scrollIntoViewIfNeeded(true);', 'js-ff-scroll-into-view-if-needed'],
    ['Document.parseHTMLUnsafe("<p>x</p>");', 'js-compat-html-unsafe'],
    ['el.setHTMLUnsafe("<p>x</p>");', 'js-compat-html-unsafe'],
    ['async function f(res) { for await (const c of res.body) use(c); }', 'js-readable-stream-async-iter'],
    [
      'async function f() { const s = new ReadableStream({}); for await (const c of s) use(c); }',
      'js-readable-stream-async-iter',
    ],
    [
      'async function f(canvas) { return new Promise((r) => canvas.toBlob(r, "image/webp", 0.9)).then((b) => b ?? fallback()); }',
      'js-canvas-toblob-webp',
    ],
    ['const broken = (;', 'js-parse'],
  ];

  for (const [code, expectedRule] of badSamples) {
    const { violations } = auditJsText(code);
    assert.ok(
      violations.some((v) => v.rule === expectedRule),
      `Expected ${expectedRule} for ${JSON.stringify(code)}, got ${JSON.stringify(violations)}`,
    );
  }

  const goodJs = auditJsText(`
    const set = new Set([1, 2]);
    const map = new Map([['a', 1]]);
    const count = set.size + map.size;
    const params = new URLSearchParams('a=1');
    const query = params.toString();
    const slateIntersect = Range.intersection(a, b);
    const zipBytes = writer.u32(0).bytes(chunk);
    const hasGroupBy = typeof Object.groupBy === 'function';
    const okRegex = /(?<id>\\d+)/u;
    const copy = [...items].sort();
    const cloned = structuredClone({ count, query, slateIntersect, zipBytes, hasGroupBy, okRegex, copy });

    function guardedIdle(fn) {
      let id = 0;
      if (typeof window.requestIdleCallback === 'function') {
        id = window.requestIdleCallback(fn, { timeout: 500 });
      }
      const ric = window.requestIdleCallback;
      if (ric) ric.call(window, fn);
      return () => {
        if (id) window.cancelIdleCallback(id);
        window.cancelIdleCallback?.(id);
      };
    }

    function guardedApis(el, video, entry, blob, canvas) {
      if (typeof el.checkVisibility !== 'function' || el.checkVisibility()) {
        if (typeof el.scrollIntoViewIfNeeded === 'function') el.scrollIntoViewIfNeeded();
      }
      let vf = 0;
      if (video.requestVideoFrameCallback) vf = video.requestVideoFrameCallback(() => {});
      if (vf) video.cancelVideoFrameCallback(vf);
      if (typeof Intl.Segmenter === 'function') new Intl.Segmenter('zh');
      if (typeof CSS !== 'undefined' && typeof CSS.registerProperty === 'function') {
        CSS.registerProperty({ name: '--x', syntax: '*', inherits: false });
      }
      if (typeof ClipboardItem === 'function' && navigator.clipboard.write) {
        navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]);
      }
      navigator.clipboard.writeText('ok');
      const px = entry.devicePixelContentBoxSize ? entry.devicePixelContentBoxSize[0].inlineSize : 0;
      if (typeof scheduler !== 'undefined' && typeof scheduler.postTask === 'function') {
        scheduler.postTask(() => px);
      }
      if (typeof Document.parseHTMLUnsafe === 'function') Document.parseHTMLUnsafe('<p>ok</p>');
      if (typeof el.setHTMLUnsafe === 'function') el.setHTMLUnsafe('<p>ok</p>');
      return new Promise((r) => canvas.toBlob(r, 'image/webp', 0.9)).then((b) =>
        b && b.type === 'image/webp' ? b : null,
      );
    }

    async function iterateGenericAsync(asyncIterable, res) {
      for await (const item of asyncIterable) {
        void item;
      }
      const reader = res.body.getReader();
      return reader.read();
    }
  `);
  assert.deepEqual(goodJs.violations, []);
});

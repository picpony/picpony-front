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

test('inline boot scripts (prePaint, motionCustomBootScript, inlineRoutePolicyScript) are Chrome 109 safe', async () => {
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
  assert.equal(metaAttrs.get('content'), '#ffffff');

  assert.doesNotMatch(routePolicy.code, /<\/script>/i, 'inlineRoutePolicyScript must escape </script>');
  const routeWin = {};
  vm.runInNewContext(routePolicy.code, { window: routeWin });
  assert.equal(routeWin.__picponyRoutePolicy.api, 'auto');
  assert.equal(routeWin.__picponyRoutePolicy.thirdPartyUrl, 'https://example.test/</script>');
});

test('compatAudit auditCssText rejects unguarded Chrome 110+ CSS and passes guarded equivalents', () => {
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
      @supports not (color: color-mix(in srgb, currentColor, transparent)) {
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
    :root { --accent: #ffdbd7; }
    @supports (color: lab(0% 0 0)) {
      :root { --accent: lab(89% 14 7); }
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
    .\\[\\&_svg\\]\\:block svg { display: block; }
    .scroll-fade-x { -webkit-mask-image: linear-gradient(black, transparent); mask-image: linear-gradient(black, transparent); }
    .tbl { scrollbar-width: thin; scrollbar-color: gray transparent; }
    @supports not (scrollbar-width: thin) {
      .tbl::-webkit-scrollbar { height: 6px; }
    }
    @starting-style { .m3-tooltip[data-open=true] { opacity: 0; } }
    .\\[field-sizing\\:content\\] { field-sizing: content; }
    html[data-theme-vt]::view-transition-old(root) { animation: none; }
    @media (scripting: none) { .page-chrome[data-page-held] { opacity: 1; } }
    `,
    { hasNoscriptPageHeld: true },
  );
  assert.deepEqual(goodCss.violations, []);
  assert.equal(goodCss.allowlisted.length, 4);
});

test('compatAudit auditJsText rejects Chrome 110+ JS syntax/APIs and passes Chrome 109-safe JS', () => {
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
  `);
  assert.deepEqual(goodJs.violations, []);
});

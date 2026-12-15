/**
 * Seasonal limited-edition theme scheduling, epoch token codec, effective-palette state machine
 * and live `lib/appearance.ts` integration tests.
 */
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { flush, installBrowserEnv } from '../helpers/env.mjs';

requireTypeStripping('seasonalThemes.test');

const env = installBrowserEnv();
after(() => env.restore());

const { COOKIE_KEYS, LS_KEYS } = await import('@/lib/constants.ts');
const seasonal = await import('@/lib/seasonalThemes.ts');
const appearance = await import('@/lib/appearance.ts');

const themeRow = (overrides = {}) => ({
  id: 'christmas',
  mode: 'auto',
  active: false,
  auto_switch: false,
  effective_start: '2026-12-10',
  effective_end: '2027-01-09',
  auto_epoch: null,
  apply_epoch: 0,
  restore_epoch: 0,
  ...overrides,
});

const stateRow = (overrides = {}) => seasonal.parseSeasonalThemePublic(themeRow(overrides));

const tonesFixture = (seed) => ({
  light: { primary: seed, onPrimary: '#ffffff' },
  dark: { primary: seed, onPrimary: '#ffffff' },
  face: {
    light: { page: '#ffffff', pick: seed, accent: seed, monoPage: '#ffffff', monoPick: seed },
    dark: { page: '#111111', pick: seed, accent: seed, monoPage: '#111111', monoPick: seed },
  },
});

beforeEach(() => {
  env.values.clear();
  env.cookies.clear();
  env.styles.clear();
  for (const key of Object.keys(env.root.dataset)) delete env.root.dataset[key];
  env.root.classList.toggle('dark', false);
  delete env.window.__picponyRoutePolicy;
  seasonal.resetSeasonalThemesForTest();
});

test('computeDefaultSeasonalThemes resolves Beijing UTC+8 windows across year boundaries and leap years', () => {
  const at = (iso) => seasonal.computeDefaultSeasonalThemes(Date.parse(iso))[0];

  // Pre-window (2026-12-06 Beijing) picks the upcoming Dec 10 .. Jan 9 window.
  const dec6 = at('2026-12-06T12:00:00+08:00');
  assert.equal(dec6.id, 'christmas');
  assert.equal(dec6.mode, 'auto');
  assert.equal(dec6.active, false);
  assert.equal(dec6.autoSwitch, false);
  assert.equal(dec6.effectiveStart, '2026-12-10');
  assert.equal(dec6.effectiveEnd, '2027-01-09');
  assert.equal(dec6.autoEpoch, null);
  assert.equal(dec6.autoStart, '');

  // One minute before start in Beijing stays inactive; 2026-12-09T16:30:00Z is 2026-12-10 00:30 +08 (active!).
  assert.equal(at('2026-12-09T23:59:00+08:00').active, false);
  const dec10Start = at('2026-12-09T16:30:00Z');
  assert.equal(dec10Start.active, true);
  assert.equal(dec10Start.autoSwitch, true);
  assert.equal(dec10Start.autoEpoch, 'auto:2026-12-10');
  assert.equal(dec10Start.autoStart, '2026-12-10');

  // Christmas day and cross-year early January stay anchored to 2026-12-10..=2027-01-09.
  assert.equal(at('2026-12-25T08:00:00+08:00').active, true);
  const jan5 = at('2027-01-05T10:00:00+08:00');
  assert.equal(jan5.active, true);
  assert.equal(jan5.effectiveStart, '2026-12-10');
  assert.equal(jan5.effectiveEnd, '2027-01-09');
  assert.equal(jan5.autoEpoch, 'auto:2026-12-10');
  assert.equal(at('2027-01-09T23:59:59+08:00').active, true);

  // Day after window expires shifts to the next year's upcoming window.
  const jan10 = at('2027-01-10T00:00:00+08:00');
  assert.equal(jan10.active, false);
  assert.equal(jan10.effectiveStart, '2027-12-10');
  assert.equal(jan10.effectiveEnd, '2028-01-09');

  // Leap year dates stay exact.
  const leap = at('2028-02-29T12:00:00+08:00');
  assert.equal(leap.active, false);
  assert.equal(leap.effectiveStart, '2028-12-10');
  assert.equal(leap.effectiveEnd, '2029-01-09');
  assert.equal(at('2024-12-25T12:00:00+08:00').active, true);
});

test('seasonalSeen codec handles 3-part tokens, legacy 2-part tokens, separators, URL encoding and bounds', () => {
  assert.deepEqual(seasonal.parseSeasonalSeen('christmas=2026-12-10|2|3'), {
    christmas: { auto: '2026-12-10', apply: 2, restore: 3 },
  });
  assert.deepEqual(seasonal.parseSeasonalSeen('christmas=2026-12-10|2'), {
    christmas: { auto: '2026-12-10', apply: 2, restore: 0 },
  });
  assert.deepEqual(seasonal.parseSeasonalSeen(encodeURIComponent('christmas=|1|4')), {
    christmas: { auto: '', apply: 1, restore: 4 },
  });
  // Duplicate entries merge to the maximum date/epoch; unknown ids and invalid dates are dropped.
  assert.deepEqual(
    seasonal.parseSeasonalSeen(
      'unknown=2026-12-10|9|9;christmas=2025-12-10|1|2~christmas=2026-12-10|3|1,christmas=bad|0|5',
    ),
    { christmas: { auto: '2026-12-10', apply: 3, restore: 5 } },
  );
  assert.equal(seasonal.formatSeasonalSeen({ christmas: { auto: '', apply: 0, restore: 0 } }), '');
  assert.equal(
    seasonal.formatSeasonalSeen({ christmas: { auto: '2026-12-10', apply: 1, restore: 2 } }),
    'christmas=2026-12-10|1|2',
  );
  assert.deepEqual(seasonal.parseSeasonalSeen('christmas=2026-02-30|0|0'), {});
  assert.deepEqual(seasonal.parseSeasonalSeen('x'.repeat(600)), {});
});

test('wire parsers default missing restore_epoch to 0 and fall back gracefully when bootstrap omits seasonal_themes', () => {
  const legacy = seasonal.parseSeasonalThemePublic({
    id: 'christmas',
    mode: 'auto',
    active: true,
    auto_switch: true,
    effective_start: '2026-12-10',
    effective_end: '2027-01-09',
    auto_epoch: 'auto:2026-12-10',
    apply_epoch: 2,
  });
  assert.equal(legacy.restoreEpoch, 0);
  assert.equal(legacy.applyEpoch, 2);
  assert.equal(legacy.autoStart, '2026-12-10');

  const inactiveForced = seasonal.parseSeasonalThemePublic(
    themeRow({ active: false, auto_switch: true, auto_epoch: 'auto:2026-12-10' }),
  );
  assert.equal(inactiveForced.autoSwitch, false);
  assert.equal(inactiveForced.autoEpoch, null);
  assert.equal(inactiveForced.autoStart, '');

  const fallback = seasonal.parseBootstrapSeasonalThemes(undefined, Date.parse('2026-12-20T00:00:00+08:00'));
  assert.equal(fallback.length, 1);
  assert.equal(fallback[0].active, true);
  assert.deepEqual(seasonal.parseBootstrapSeasonalThemes([]), []);
  assert.equal(seasonal.parseSeasonalThemesResponse({}), null);
  assert.equal(seasonal.parseSeasonalThemesResponse({ server_date: '2026-12-06', themes: [themeRow()] }).length, 1);
});

test('resolveEffectivePalette covers auto-switch, opt-out stickiness, extending end_date and manual enable', () => {
  const autoActive = [
    stateRow({
      mode: 'auto',
      active: true,
      auto_switch: true,
      auto_epoch: 'auto:2026-12-10',
    }),
  ];

  // Clean visitor during inactive period does not churn storage.
  const idle = seasonal.resolveEffectivePalette({
    storedPalette: null,
    storedBefore: null,
    hasValidCustom: false,
    seen: null,
    themes: [stateRow()],
  });
  assert.equal(idle.palette, 'default');
  assert.equal(idle.beforeLimited, null);
  assert.equal(idle.seenRaw, '');
  assert.equal(idle.changed, false);

  // Entering auto window switches luna -> christmas and remembers luna.
  const entered = seasonal.resolveEffectivePalette({
    storedPalette: 'luna',
    storedBefore: null,
    hasValidCustom: false,
    seen: '',
    themes: autoActive,
  });
  assert.equal(entered.palette, 'christmas');
  assert.equal(entered.beforeLimited, 'luna');
  assert.equal(entered.seenRaw, 'christmas=2026-12-10|0|0');
  assert.equal(entered.changed, true);

  // Opted-out user stays on luna, even when admin extends effective_end mid-window.
  const extended = [
    stateRow({
      mode: 'auto',
      active: true,
      auto_switch: true,
      effective_start: '2026-12-10',
      effective_end: '2027-01-25',
      auto_epoch: 'auto:2026-12-10',
    }),
  ];
  const stayedOut = seasonal.resolveEffectivePalette({
    storedPalette: 'luna',
    storedBefore: null,
    hasValidCustom: false,
    seen: 'christmas=2026-12-10|0|0',
    themes: extended,
  });
  assert.equal(stayedOut.palette, 'luna');
  assert.equal(stayedOut.beforeLimited, null);
  assert.equal(stayedOut.changed, false);

  // Manual enabled mode never auto-switches users.
  const manualEnabled = [stateRow({ mode: 'enabled', active: true, auto_switch: false })];
  const noAuto = seasonal.resolveEffectivePalette({
    storedPalette: 'luna',
    storedBefore: null,
    hasValidCustom: false,
    seen: '',
    themes: manualEnabled,
  });
  assert.equal(noAuto.palette, 'luna');
  assert.equal(noAuto.changed, false);
});

test('resolveEffectivePalette handles restoreEpoch zombie prevention, close->re-enable recovery and applyEpoch preservation', () => {
  // Prior-season zombie: stale christmas (seen.restore = 0) when admin manually enables (restore_epoch = 1).
  const manualAfterPriorSeason = [
    stateRow({ mode: 'enabled', active: true, auto_switch: false, apply_epoch: 0, restore_epoch: 1 }),
  ];
  const cleanedZombie = seasonal.resolveEffectivePalette({
    storedPalette: 'christmas',
    storedBefore: 'luna',
    hasValidCustom: false,
    seen: 'christmas=2025-12-10|0|0',
    themes: manualAfterPriorSeason,
  });
  assert.equal(cleanedZombie.palette, 'luna');
  assert.equal(cleanedZombie.beforeLimited, null);
  assert.equal(cleanedZombie.seenRaw, 'christmas=2025-12-10|0|1');
  assert.equal(cleanedZombie.changed, true);

  // Close (apply=1, restore=1) -> manual re-enable (apply=1, restore=2):
  // 1) Offline guest who had received apply=1 (seen.apply=1, seen.restore=0) reverts cleanly and is NOT re-switched.
  const reopened = [stateRow({ mode: 'enabled', active: true, auto_switch: false, apply_epoch: 1, restore_epoch: 2 })];
  const offlineGuest = seasonal.resolveEffectivePalette({
    storedPalette: 'christmas',
    storedBefore: 'rarity',
    hasValidCustom: false,
    seen: 'christmas=|1|0',
    themes: reopened,
  });
  assert.equal(offlineGuest.palette, 'rarity');
  assert.equal(offlineGuest.beforeLimited, null);
  assert.equal(offlineGuest.seenRaw, 'christmas=|1|2');

  // 2) Visitor seen while disabled advances both restore and closed apply so later manual re-enable stays off.
  const disabled = [
    stateRow({ mode: 'disabled', active: false, auto_switch: false, apply_epoch: 1, restore_epoch: 1 }),
  ];
  const visitedWhileClosed = seasonal.resolveEffectivePalette({
    storedPalette: 'applejack',
    storedBefore: null,
    hasValidCustom: false,
    seen: '',
    themes: disabled,
  });
  assert.equal(visitedWhileClosed.palette, 'applejack');
  assert.equal(visitedWhileClosed.seenRaw, 'christmas=|1|1');
  const afterReopen = seasonal.resolveEffectivePalette({
    storedPalette: visitedWhileClosed.palette,
    storedBefore: visitedWhileClosed.beforeLimited,
    hasValidCustom: false,
    seen: visitedWhileClosed.seenRaw,
    themes: reopened,
  });
  assert.equal(afterReopen.palette, 'applejack');
  assert.equal(afterReopen.seenRaw, 'christmas=|1|2');

  // Admin bulk apply (apply_epoch = 2) switches opted-out user and preserves existing beforeLimited when already on christmas.
  const applied = [stateRow({ mode: 'enabled', active: true, auto_switch: false, apply_epoch: 2, restore_epoch: 2 })];
  const alreadyChristmas = seasonal.resolveEffectivePalette({
    storedPalette: 'christmas',
    storedBefore: 'luna',
    hasValidCustom: false,
    seen: 'christmas=|1|2',
    themes: applied,
  });
  assert.equal(alreadyChristmas.palette, 'christmas');
  assert.equal(alreadyChristmas.beforeLimited, 'luna', 'must never overwrite existing beforeLimited');
  assert.equal(alreadyChristmas.seenRaw, 'christmas=|2|2');

  const optedOutUser = seasonal.resolveEffectivePalette({
    storedPalette: 'twilight',
    storedBefore: null,
    hasValidCustom: false,
    seen: 'christmas=|1|2',
    themes: applied,
  });
  assert.equal(optedOutUser.palette, 'christmas');
  assert.equal(optedOutUser.beforeLimited, 'twilight');
  assert.equal(optedOutUser.seenRaw, 'christmas=|2|2');
});

test('resolveEffectivePalette restores sky, valid custom, and falls back to default for invalid custom or missing beforeLimited', () => {
  const inactive = [stateRow({ mode: 'disabled', active: false, restore_epoch: 1 })];

  const sky = seasonal.resolveEffectivePalette({
    storedPalette: 'christmas',
    storedBefore: 'sky',
    hasValidCustom: false,
    seen: '',
    themes: inactive,
  });
  assert.equal(sky.palette, 'sky');
  assert.equal(sky.beforeLimited, null);

  const customOk = seasonal.resolveEffectivePalette({
    storedPalette: 'christmas',
    storedBefore: 'custom',
    hasValidCustom: true,
    seen: '',
    themes: inactive,
  });
  assert.equal(customOk.palette, 'custom');

  const customBroken = seasonal.resolveEffectivePalette({
    storedPalette: 'christmas',
    storedBefore: 'custom',
    hasValidCustom: false,
    seen: '',
    themes: inactive,
  });
  assert.equal(customBroken.palette, 'default');

  const selfRef = seasonal.resolveEffectivePalette({
    storedPalette: 'christmas',
    storedBefore: 'christmas',
    hasValidCustom: false,
    seen: '',
    themes: inactive,
  });
  assert.equal(selfRef.palette, 'default');
});

test('switching between active editions shares festive effects and preserves the original palette', () => {
  seasonal.installSeasonalThemes(['christmas', 'newyear'].map((id) => themeRow({ id, mode: 'enabled', active: true })));
  appearance.commitPalette('luna');
  appearance.commitPalette('christmas');
  appearance.commitFestiveEffects(false);
  appearance.commitPalette('newyear');
  assert.equal(appearance.currentPalette(), 'newyear');
  assert.equal(env.values.get(LS_KEYS.paletteBeforeLimited), 'luna');
  assert.equal(env.root.dataset.festive, 'off');
  assert.equal(env.cookies.get(COOKIE_KEYS.festiveEffects), 'false');

  appearance.commitFestiveEffects(true);
  assert.equal(env.values.get(LS_KEYS.festiveEffects), 'true');
  assert.equal(env.root.dataset.festive, undefined);
  appearance.applySeasonalThemeSnapshot(themeRow({ id: 'newyear', mode: 'disabled', restore_epoch: 1 }));
  assert.equal(appearance.reconcileSeasonalThemes(), true);
  assert.equal(appearance.currentPalette(), 'luna');
  assert.equal(appearance.currentFestiveEffects(), true);
});

test('live appearance manual sequence luna -> christmas -> christmas -> rarity -> christmas -> disable restores rarity', () => {
  seasonal.installSeasonalThemes([themeRow({ mode: 'disabled', active: false, restore_epoch: 1 })]);
  appearance.commitPalette('luna');
  // Inactive seasonal theme cannot be selected once a server snapshot is installed.
  appearance.commitPalette('christmas');
  assert.equal(appearance.currentPalette(), 'luna');
  assert.equal(env.values.get(LS_KEYS.palette), 'luna');

  // Admin enables manually (restore_epoch = 2).
  appearance.applySeasonalThemeSnapshot(
    themeRow({ mode: 'enabled', active: true, auto_switch: false, restore_epoch: 2 }),
  );
  let silentFlags = [];
  const stop = appearance.subscribeAppearance(() => silentFlags.push(appearance.isSilentAppearanceSync()));

  // Reconcile advances restore epoch silently without changing luna.
  assert.equal(appearance.reconcileSeasonalThemes(), true);
  assert.equal(appearance.currentPalette(), 'luna');
  assert.equal(env.values.get(LS_KEYS.seasonalSeen), 'christmas=|0|2');
  assert.deepEqual(silentFlags, [true]);

  // Manual pick stamps restore_epoch so immediate reconcile/reload never reverts it.
  appearance.commitPalette('christmas');
  assert.equal(appearance.currentPalette(), 'christmas');
  assert.equal(env.values.get(LS_KEYS.paletteBeforeLimited), 'luna');
  assert.equal(env.cookies.get(COOKIE_KEYS.paletteBeforeLimited), 'luna');
  assert.equal(appearance.reconcileSeasonalThemes(), false);

  // Re-selecting christmas keeps beforeLimited = luna.
  appearance.commitPalette('christmas');
  assert.equal(env.values.get(LS_KEYS.paletteBeforeLimited), 'luna');

  // Switching to rarity clears beforeLimited; switching back to christmas stores rarity.
  appearance.commitPalette('rarity');
  assert.equal(env.values.has(LS_KEYS.paletteBeforeLimited), false);
  appearance.commitPalette('christmas');
  assert.equal(env.values.get(LS_KEYS.paletteBeforeLimited), 'rarity');

  // Admin disables -> silent reconcile restores rarity and clears beforeLimited cookie/storage.
  silentFlags = [];
  appearance.applySeasonalThemeSnapshot(themeRow({ mode: 'disabled', active: false, restore_epoch: 3 }));
  assert.equal(appearance.reconcileSeasonalThemes(), true);
  assert.equal(appearance.currentPalette(), 'rarity');
  assert.equal(env.values.get(LS_KEYS.palette), 'rarity');
  assert.equal(env.values.has(LS_KEYS.paletteBeforeLimited), false);
  assert.equal(env.cookies.has(COOKIE_KEYS.paletteBeforeLimited), false);
  assert.equal(env.values.get(LS_KEYS.seasonalSeen), 'christmas=|0|3');
  assert.deepEqual(silentFlags, [true]);
  stop();
});

test('opting out to custom palette stamps seasonalSeen so opt-out sticks, and custom restore recovers missing stylesheet', async () => {
  seasonal.installSeasonalThemes([
    themeRow({
      mode: 'auto',
      active: true,
      auto_switch: true,
      auto_epoch: 'auto:2026-12-10',
      apply_epoch: 1,
      restore_epoch: 0,
    }),
  ]);
  appearance.commitPalette('luna');
  appearance.reconcileSeasonalThemes();
  assert.equal(appearance.currentPalette(), 'christmas');

  // Opt out directly to custom palette.
  appearance.commitCustomPalette({
    seed: '#2266aa',
    accent: 'triadic',
    css: '/* c */',
    tones: tonesFixture('#2266aa'),
  });
  assert.equal(appearance.currentPalette(), 'custom');
  assert.equal(env.values.has(LS_KEYS.paletteBeforeLimited), false);
  assert.equal(env.values.get(LS_KEYS.seasonalSeen), 'christmas=2026-12-10|1|0');
  assert.equal(appearance.reconcileSeasonalThemes(), false, 'opt-out to custom stays sticky');

  // Switch into christmas from custom, simulate lost SSR custom stylesheet, then disable.
  appearance.commitPalette('christmas');
  assert.equal(env.values.get(LS_KEYS.paletteBeforeLimited), 'custom');
  delete env.root.dataset.paletteSeed;
  delete env.root.dataset.paletteAccent;
  delete env.root.dataset.paletteTones;
  env.styles.clear();

  appearance.applySeasonalThemeSnapshot(
    themeRow({ mode: 'disabled', active: false, apply_epoch: 1, restore_epoch: 1 }),
  );
  appearance.reconcileSeasonalThemes();
  assert.equal(env.values.get(LS_KEYS.palette), 'custom', 'storage remembers custom for recovery');
  const lazy = await import('@/lib/paletteLazy.ts');
  await lazy.resolveCustomPalette({ seed: '#2266aa', accent: 'triadic' });
  await flush();
  await flush();
  assert.equal(appearance.currentPalette(), 'custom');
  assert.equal(appearance.currentCustomSeed(), '#2266aa');
});

test('inline window.__picponyRoutePolicy.seasonalThemes yields a stable reference and respects SSR active flag', () => {
  const inline = [themeRow({ active: false })];
  env.window.__picponyRoutePolicy = { api: 'auto', seasonalThemes: inline };
  assert.equal(seasonal.hasSeasonalSnapshot(), true);
  assert.equal(seasonal.isSeasonalThemeActive('christmas'), false);
  assert.equal(seasonal.getSeasonalThemes(), seasonal.getSeasonalThemes(), 'stable reference for useSyncExternalStore');
  assert.equal(seasonal.isSeasonalThemeActive('luna'), true);
  assert.equal(seasonal.isSeasonalThemeActive('christmas', []), false, 'explicit empty SSR list hides limited themes');
});

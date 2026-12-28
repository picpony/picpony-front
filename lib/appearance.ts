'use client';

/**
 * The six appearance preferences, and their only owner — the `LS_KEYS`/`COOKIE_KEYS`
 * mapping lives here: colour scheme, palette, 配色方案 (多色 / 单色), motion tier, motion speed,
 * entrance animations (阻塞 / 不阻塞 / 关闭). One module because they are one concern with one
 * shape: a stored setting that may say "follow the system", a resolved value on `<html>` as an
 * attribute or a class, a cookie so the server puts it there before first paint, and a
 * subscription so the app bar glyph and /settings dropdowns cannot disagree. Three stay on the
 * device — the scheme, the motion tier and the speed describe the device, not the person. The
 * palette follows the account (`theme`), and 配色方案 and the custom palette's 副色相 travel with
 * it — they are part of what "my theme" means: `lib/settingsSync.ts` notices a new stored choice
 * through this module's subscription and writes it, and on sign-in commits the account's through
 * `commitPalette` / `commitCustomPalette` / `commitPaletteHues` — this module stays the only
 * writer of the keys. 入场动画 follows the account too (`introAnimationEnabled` /
 * `introAnimationBlocking`, registered in `lib/mascot/settings.ts`, committing through
 * `commitEntranceMode`).
 * **Read the root, not the store:** `motionTier()`, `currentPalette()`, `entranceMotion()`
 * and `entranceMode()` read the `<html>` attribute, not localStorage — that is what the CSS is
 * keyed on and therefore what is in force; a stored setting may say `system`, an attribute never does.
 */

import { useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';

import { COOKIE_KEYS, LS_KEYS, MEDIA } from './constants';
import {
  MOTION_SPEEDS,
  MOTION_SPEED_SCALE,
  formatMotionCustom,
  motionCustomStyle,
  motionPreset,
  parseMotionCustom,
  type MotionCategory,
  type MotionCustomSpeeds,
  type MotionSpeed,
  MOTION_CATEGORIES,
  isMotionTier,
  motionEffectPreset,
  parseMotionEffects,
  formatMotionEffects,
  motionEffectsAttributes,
  motionEffectsStyle,
  type MotionCustomEffects,
  type MotionMode,
  type MotionTier,
} from './motionPreferences';
export { MOTION_SPEED_SCALE } from './motionPreferences';
export type { MotionSpeed, MotionTier } from './motionPreferences';
import {
  CHRISTMAS_PALETTE,
  CUSTOM_PALETTE,
  DEFAULT_PALETTE,
  DEFAULT_SKY_PHASE,
  PALETTES,
  SKY_LABEL,
  SKY_PALETTE,
  SKY_PHASES,
  isPaletteId,
  isSkyPhaseId,
  type PaletteId,
  type SkyPhaseEntry,
  type SkyPhaseId,
} from './generated/themeColors';
import { skyPhaseAt, skyPhaseEntry } from './skyPalette';
import {
  EMPTY_SEASONAL_THEMES,
  applySeasonalThemeSnapshot,
  formatSeasonalSeen,
  getSeasonalThemes,
  hasSeasonalSnapshot,
  installSeasonalThemes,
  isLimitedPaletteId,
  isSeasonalThemeActive,
  parseSeasonalSeen,
  resolveEffectivePalette,
  subscribeSeasonalThemes,
  validNonLimitedPalette,
  type SeasonalThemeState,
} from './seasonalThemes';
import {
  FESTIVE_ATTRIBUTE,
  formatCustomSpec,
  packTones,
  parseAccent,
  parseCustomSpec,
  sameCustomSpec,
  unpackCustomTones,
  type AccentChoice,
  type CustomSpec,
  type CustomTones,
  type FaceScheme,
  type PaletteHues,
  type PaletteTone,
  type ThemeFace,
} from './paletteSpec';

export {
  CHRISTMAS_PALETTE,
  CUSTOM_PALETTE,
  DEFAULT_PALETTE,
  DEFAULT_SKY_PHASE,
  FESTIVE_ATTRIBUTE,
  PALETTES,
  SKY_LABEL,
  SKY_PALETTE,
  SKY_PHASES,
  applySeasonalThemeSnapshot,
  getSeasonalThemes,
  hasSeasonalSnapshot,
  installSeasonalThemes,
  isSeasonalThemeActive,
  isSkyPhaseId,
  packTones,
  subscribeSeasonalThemes,
  unpackCustomTones,
};
export type {
  AccentChoice,
  CustomSpec,
  CustomTones,
  FaceScheme,
  PaletteHues,
  PaletteId,
  PaletteTone,
  SeasonalThemeState,
  SkyPhaseEntry,
  SkyPhaseId,
  ThemeFace,
};

export type ColorScheme = 'light' | 'dark';
export type SchemeSetting = ColorScheme | 'system';

/** What is actually in force. Never `system` — that is a *setting*, not a tier. */
export type MotionSetting = MotionMode | 'system';

/**
 * 入场动画, three ways. `off` (关闭): the app volunteers no motion of its own. The other two play the
 * entrances, and a cold load opens on the full-screen splash, the mark writing itself on in the
 * middle of the screen (`SplashScreen`); they differ in what ends it. `non-blocking` (不阻塞, the
 * default): the page — the splash leaves as soon as the page has loaded, mid-stroke if need be.
 * `blocking` (阻塞): the mark — the page waits behind the splash until the signature has landed.
 */
export type EntranceMode = 'blocking' | 'non-blocking' | 'off';
export const DEFAULT_ENTRANCE_MODE: EntranceMode = 'non-blocking';

/* `SchemeSetting` needs no validation list — derived from two booleans, not read as a string;
   the other two come straight out of storage. */
const MOTION_SETTINGS: readonly MotionSetting[] = ['off', 'reduced', 'standard', 'system', 'custom'];

/* --- Storage: both halves are wrapped (localStorage throws in a private window in some
   engines; a failed persist must not take the page down). --- */

const COOKIE_MAX_AGE = 365 * 24 * 60 * 60;

function readStored(key: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function removeStored(key: string) {
  try {
    localStorage.removeItem(key);
  } catch {
    /* no-op: the attribute and the cookie still carry this session */
  }
}

function writeCookie(name: string, value: string) {
  try {
    document.cookie = `${name}=${value};path=/;max-age=${COOKIE_MAX_AGE};samesite=lax`;
  } catch {
    /* A sandboxed or opaque-origin frame throws on any cookie write. The attribute and
       storage still carry the preference; only the server's first paint loses it. */
  }
}

function clearCookie(name: string) {
  try {
    document.cookie = `${name}=;path=/;max-age=0;samesite=lax`;
  } catch {
    /* Same sandboxed/opaque-origin guard as `writeCookie`. */
  }
}

function writeSeasonalMeta(beforeLimited: PaletteId | null, seasonalSeen: string) {
  if (beforeLimited) {
    writeStored(LS_KEYS.paletteBeforeLimited, beforeLimited);
    writeCookie(COOKIE_KEYS.paletteBeforeLimited, beforeLimited);
  } else {
    removeStored(LS_KEYS.paletteBeforeLimited);
    clearCookie(COOKIE_KEYS.paletteBeforeLimited);
  }
  if (seasonalSeen) {
    writeStored(LS_KEYS.seasonalSeen, seasonalSeen);
    writeCookie(COOKIE_KEYS.seasonalSeen, seasonalSeen);
  } else {
    removeStored(LS_KEYS.seasonalSeen);
    clearCookie(COOKIE_KEYS.seasonalSeen);
  }
}

/** Read the validated non-limited palette remembered prior to entering a seasonal theme. */
export function readPaletteBeforeLimited(): PaletteId | null {
  const hasValidCustom = parseCustomSpec(readStored(LS_KEYS.paletteCustom)) !== null;
  return validNonLimitedPalette(readStored(LS_KEYS.paletteBeforeLimited), hasValidCustom);
}

/** Read the normalised compact ASCII seasonal epoch token from storage (`''` when empty). */
export function readSeasonalSeen(): string {
  return formatSeasonalSeen(parseSeasonalSeen(readStored(LS_KEYS.seasonalSeen)));
}

/** Align SSR seasonal cookies after `prePaint` transitioned `localStorage` on cold load. */
export function syncSeasonalCookies() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const storedPalette = readStored(LS_KEYS.palette);
  if (isPaletteId(storedPalette)) writeCookie(COOKIE_KEYS.palette, storedPalette);
  const before = readPaletteBeforeLimited();
  if (before) writeCookie(COOKIE_KEYS.paletteBeforeLimited, before);
  else clearCookie(COOKIE_KEYS.paletteBeforeLimited);
  const seen = readSeasonalSeen();
  if (seen) writeCookie(COOKIE_KEYS.seasonalSeen, seen);
  else clearCookie(COOKIE_KEYS.seasonalSeen);
}

const oneOf = <T extends string>(value: string | null, allowed: readonly T[], fallback: T): T =>
  (allowed as readonly string[]).includes(value ?? '') ? (value as T) : fallback;

/* --- The stored settings ------------------------------------------------- */

/**
 * The colour-scheme setting: the two keys the app bar's cycle button has always written (`darkMode` +
 * `followSystemPrefersColorScheme`) collapsed to one three-way value — a single new key would log
 * every existing user out of their own preference.
 */
export function readSchemeSetting(): SchemeSetting {
  const follows = readStored(LS_KEYS.followSystemScheme);
  if (follows === null || follows === 'true') return 'system';
  return readStored(LS_KEYS.darkMode) === 'true' ? 'dark' : 'light';
}

// A failed write can leave an older value readable. Keep the actual choice, not just
// the resolved tier on <html>, so only 'system' continues to follow the OS.
let unsavedMotionSetting: MotionSetting | undefined;
let unsavedMotionSpeed: MotionSpeed | undefined;

export function readMotionSetting(): MotionSetting {
  return unsavedMotionSetting ?? oneOf(readStored(LS_KEYS.motion), MOTION_SETTINGS, 'system');
}

export function readMotionSpeed(): MotionSpeed {
  return unsavedMotionSpeed ?? oneOf(readStored(LS_KEYS.motionSpeed), MOTION_SPEEDS, 'default');
}

/* No `readPalette`/`readEntranceMotion` beside these — deliberate: every reader wants the value in
   force (the `<html>` attribute), and the stored string is read only by the pre-paint script in
   `app/layout.tsx`, which cannot import from here; an uncalled reader drifts. */

/* --- Resolving `system` ------------------------------------------------- */

const matches = (query: string) => typeof window !== 'undefined' && window.matchMedia(query).matches;

export const systemPrefersDark = () => matches(MEDIA.dark);
export const systemPrefersReducedMotion = () => matches(MEDIA.reducedMotion);

export function resolveScheme(setting: SchemeSetting): ColorScheme {
  if (setting !== 'system') return setting;
  return systemPrefersDark() ? 'dark' : 'light';
}

/** `reduce` maps to the **reduced** tier, not `off`: the OS asks for less movement — that is the
 * reduced tier; a user who wants nothing picks `off`. */
export function resolveMotionTier(setting: MotionSetting): MotionMode {
  if (setting !== 'system') return setting;
  return systemPrefersReducedMotion() ? 'reduced' : 'standard';
}

/* --- What is in force — read off `<html>` ------------------------------- */

const root = () => (typeof document === 'undefined' ? null : document.documentElement);

export function currentPalette(): PaletteId {
  const value = root()?.dataset.palette;
  return isPaletteId(value) ? value : DEFAULT_PALETTE;
}

/** Whether light/dark scheme switching is locked by the active palette (`sky` owns its scheme). */
export function isSchemeLocked(palette: PaletteId = currentPalette()): boolean {
  return palette === SKY_PALETTE;
}

/** Active 天空 time-of-day phase on `<html>`, falling back to the local clock when unset. */
export function currentSkyPhase(): SkyPhaseId {
  const value = root()?.dataset.skyPhase;
  return isSkyPhaseId(value) ? value : skyPhaseAt().id;
}

/** The seed behind the custom palette, or null when none is installed — read off `<html>` like
 * `currentPalette`: the attribute is what the injected `<style>` was built from, so it is what is
 * painted. Non-null even while another theme is in force (the custom tile's data). */
export function currentCustomSeed(): string | null {
  return root()?.dataset.paletteSeed ?? null;
}

/** The installed custom palette's 副色相 — `null` for 自动, and while none is installed. A
 * primitive, so it is a stable snapshot for `useSyncExternalStore` as it is. */
export function currentCustomAccent(): AccentChoice {
  return parseAccent(root()?.dataset.paletteAccent) ?? null;
}

/** The installed custom palette's spec — what `recoverCustomPalette` compares storage with. */
export function currentCustomSpec(): CustomSpec | null {
  const seed = currentCustomSeed();
  return seed ? { seed, accent: currentCustomAccent() } : null;
}

/** The custom palette's tile hexes, packed, or null when none is installed. The *string* is the
 * subscribed snapshot, not a parsed object — `useSyncExternalStore` compares by identity, so a
 * fresh object per call would re-render for ever; callers unpack. */
export function currentCustomTonesRaw(): string | null {
  return root()?.dataset.paletteTones ?? null;
}

/** 配色方案 in force: `mono` only while the attribute says so — 多色 is its absence. */
export function currentPaletteHues(): PaletteHues {
  return root()?.dataset.paletteHues === 'mono' ? 'mono' : 'multi';
}

/** 节日装饰与飘雪 in force: disabled only while `data-festive="off"` is present on `<html>`. */
export function currentFestiveEffects(): boolean {
  return root()?.dataset.festive !== 'off';
}

/** Non-reactive convenience for `applyThemeColorMeta`, which is already inside a commit. */
export const currentCustomTones = () => unpackCustomTones(currentCustomTonesRaw());

export function currentScheme(): ColorScheme {
  return root()?.classList.contains('dark') ? 'dark' : 'light';
}

export function motionMode(): MotionMode {
  const value = root()?.dataset.motion;
  return value === 'custom' || isMotionTier(value) ? value : 'standard';
}

export function motionTier(category: MotionCategory = 'feedback'): MotionTier {
  const mode = motionMode();
  return mode === 'custom' ? motionCustomEffects()[category] : mode;
}

export function motionSpeed(): MotionSpeed {
  return oneOf(root()?.dataset.motionSpeed ?? null, MOTION_SPEEDS, 'default');
}

const currentMotionCustomRaw = () => root()?.dataset.motionCustom ?? '';
let customRaw: string | undefined;
let customSpeeds = motionPreset('default');
/** Cache by the root's primitive snapshot: animation reads neither parse storage nor force style. */
export function motionCustomSpeeds(): MotionCustomSpeeds {
  const raw = currentMotionCustomRaw();
  if (raw !== customRaw) {
    customRaw = raw;
    customSpeeds = parseMotionCustom(raw);
  }
  return customSpeeds;
}

const currentMotionEffectsRaw = () => root()?.dataset.motionEffects ?? '';
let effectsRaw: string | undefined;
let customEffects = motionEffectPreset('standard');
export function motionCustomEffects(): MotionCustomEffects {
  const raw = currentMotionEffectsRaw();
  if (raw !== effectsRaw) {
    effectsRaw = raw;
    customEffects = parseMotionEffects(raw);
  }
  return customEffects;
}

/**
 * Whether an entrance may play — false only when `data-entrance` says `off`. Separate from the
 * tier: the tier bounds motion a gesture you asked for may use; this decides whether the app
 * volunteers any (results cascade, `Reveal`, the cold load's signature — motion that happens *to*
 * you). Every reader is a call site, not a token: a `--motion-entrance` multiplier beside
 * `--motion-scale` had to come out — two keyframes serve entrances and gestures at once (see
 * globals.css). Route changes, pane swaps, overlays, status feedback are the tier's business.
 */
export function entranceMotion(): boolean {
  return root()?.dataset.entrance !== 'off';
}

/**
 * Whether a navigation or action glyph may play its gesture. A drawer row drums its glyph on arrival and the
 * app bar's on a press — decoration on top of the state the glyph is already in, so 减弱 and 关闭
 * drop it whole and the glyph simply *is* its row's style. `自定义` plays it only where `feedback`
 * itself says 标准. `useGlyphTrigger` gates clicks and arrivals; a successful action
 * such as downloading, adding to cart or stepping can trigger its own glyph directly.
 */
export function glyphMotion(): boolean {
  return motionTier('feedback') === 'standard';
}

/**
 * Which 入场动画 is in force — the attribute, absent for the default (不阻塞). Only the splash asks
 * this, for what ends it; everything else asks `entranceMotion()`.
 */
export function entranceMode(): EntranceMode {
  const value = root()?.dataset.entrance;
  return value === 'off' || value === 'blocking' ? value : 'non-blocking';
}

/**
 * The multiplier JS applies by hand — CSS gets it free via `calc(<base> * var(--motion-scale))`;
 * WAAPI and GSAP take numbers. `off` returns 0: right for a duration, wrong for a `timeScale`
 * (see `setMotionScaleListener`). `reduced` reads the speed like `standard` does.
 */
export function motionScale(category: MotionCategory = 'feedback'): number {
  if (motionTier(category) === 'off') return 0;
  return motionSpeedScale(category);
}

function motionSpeedScale(category: MotionCategory = 'feedback'): number {
  const speed = motionSpeed();
  return MOTION_SPEED_SCALE[speed === 'custom' ? motionCustomSpeeds()[category] : speed];
}

/** `ms` at the current speed, for a WAAPI `duration` or a GSAP seconds value. */
export const scaledMs = (ms: number, category: MotionCategory = 'feedback') => ms * motionScale(category);

/** GSAP already scales its global clock by feedback; a gesture needs only this relative factor. */
export function motionRatio(category: MotionCategory): number {
  return motionScale(category) / motionSpeedScale();
}

/* --- Applying — DOM only, no persistence: runs inside a View Transition capture, so
   synchronous and must not touch React. --- */

export function applyScheme(scheme: ColorScheme) {
  const el = root();
  if (!el) return;
  el.classList.toggle('dark', scheme === 'dark');
  writeCookie(COOKIE_KEYS.darkMode, String(scheme === 'dark'));
  applyThemeColorMeta(currentPalette(), scheme);
}

export function applyPalette(id: PaletteId) {
  const el = root();
  if (!el) return;
  const wasSky = el.dataset.palette === SKY_PALETTE || 'skyPhase' in el.dataset;
  el.dataset.palette = id;
  writeCookie(COOKIE_KEYS.palette, id);
  if (id === SKY_PALETTE) {
    const phase = skyPhaseAt();
    el.dataset.skyPhase = phase.id;
    el.classList.toggle('dark', phase.scheme === 'dark');
    writeCookie(COOKIE_KEYS.skyPhase, phase.id);
    writeCookie(COOKIE_KEYS.darkMode, String(phase.scheme === 'dark'));
    applyThemeColorMeta(SKY_PALETTE, phase.scheme, phase.id);
    return;
  }
  delete el.dataset.skyPhase;
  if (wasSky) {
    const restored = resolveScheme(readSchemeSetting());
    el.classList.toggle('dark', restored === 'dark');
    writeCookie(COOKIE_KEYS.darkMode, String(restored === 'dark'));
    applyThemeColorMeta(id, restored);
    return;
  }
  applyThemeColorMeta(id, currentScheme());
}

/** Update the active 天空 phase and its locked scheme on `<html>`. No-op outside `sky`. */
export function applySkyPhase(phaseId: SkyPhaseId) {
  const el = root();
  if (!el || currentPalette() !== SKY_PALETTE) return;
  const phase = skyPhaseEntry(phaseId);
  el.dataset.skyPhase = phase.id;
  el.classList.toggle('dark', phase.scheme === 'dark');
  writeCookie(COOKIE_KEYS.skyPhase, phase.id);
  writeCookie(COOKIE_KEYS.darkMode, String(phase.scheme === 'dark'));
  applyThemeColorMeta(SKY_PALETTE, phase.scheme, phase.id);
}

/** Keep SSR sky cookies aligned after the pre-paint script corrected the phase on cold load. */
export function syncSkyPhaseCookies() {
  if (currentPalette() !== SKY_PALETTE) return;
  const phase = skyPhaseEntry(currentSkyPhase());
  writeCookie(COOKIE_KEYS.palette, SKY_PALETTE);
  writeCookie(COOKIE_KEYS.skyPhase, phase.id);
  writeCookie(COOKIE_KEYS.darkMode, String(phase.scheme === 'dark'));
}

/** Notify `useSkyPhase` subscribers across hour boundaries while another palette is active. */
export function notifySkyClock() {
  emit();
}

/**
 * 配色方案. The attribute is present only for 单色, so 多色 — the default — is the absence the
 * CSS needs no selector for; the cookie carries both, so the server renders the one chosen.
 * `primary` is the same in both, so the chrome colour does not move.
 */
export function applyPaletteHues(hues: PaletteHues) {
  const el = root();
  if (!el) return;
  if (hues === 'mono') el.dataset.paletteHues = 'mono';
  else delete el.dataset.paletteHues;
  writeCookie(COOKIE_KEYS.paletteHues, hues);
}

/**
 * 节日装饰与飘雪. The attribute is present only when disabled (`off`), so enabled — the default —
 * needs no attribute on `<html>`; the cookie mirrors both states so SSR renders the chosen one.
 */
export function applyFestiveEffects(enabled: boolean) {
  const el = root();
  if (!el) return;
  if (enabled) delete el.dataset.festive;
  else el.dataset.festive = 'off';
  writeCookie(COOKIE_KEYS.festiveEffects, String(enabled));
}

/** Mirror another tab's festive-effects toggle onto `<html>`, cookie and subscribers without re-writing storage. */
export function syncFestiveEffects(enabled: boolean) {
  if (currentFestiveEffects() === enabled) return;
  applyFestiveEffects(enabled);
  emit();
}

/**
 * The eleventh palette, resolved by `lib/paletteLazy.ts` and installed here without importing the
 * recipe — which keeps HCT out of every route that reads a preference.
 */
export interface CustomPaletteInstall {
  /** The user's hex, normalised. It **is** `primary` in the light scheme. */
  seed: string;
  /** Its 副色相: `null` for 自动. */
  accent: AccentChoice;
  /** The `html[data-palette='custom']` blocks, both 配色方案, ready to be a stylesheet. */
  css: string;
  /**
   * What the chrome colour and the picker's eleventh tile are drawn from, parked on `<html>` as
   * `data-palette-tones` rather than recomputed — `applyThemeColorMeta` runs inside a View
   * Transition capture, where a `getComputedStyle` would force a synchronous style recalc. And the
   * tile must show the user's colour **while another theme is in force**, which no token read can
   * give (reading `--md-sys-color-primary` there paints whichever palette is active, which turned
   * the custom chip blue once); the trap `lib/generated/themeColors.ts` and `themeFaces.ts` avoid
   * for the other ten. Packed by `packTones` (`lib/paletteSpec.ts`), which `app/layout.tsx` uses
   * at SSR too.
   */
  tones: CustomTones;
}

/** Where the injected rules live. The server renders one with the same id at SSR. */
const CUSTOM_STYLE_ID = 'palette-custom';

/**
 * Install the custom palette's rules and remember what they were built from.
 * A single `<style>` appended to `<head>`, **not** inline properties on `<html>`: an inline
 * style beats every selector including `html.dark[data-palette='custom']`, so a scheme flip
 * would silently keep painting the light values and `applyScheme` would have to rewrite all
 * thirty. As a stylesheet the specificity matches the generated file — (0,1,1) and (0,2,1),
 * above `:root` and `.dark` — and `applyScheme` needs no knowledge of it.
 */
export function applyCustomPalette(install: CustomPaletteInstall) {
  const el = root();
  if (!el) return;
  let style = document.getElementById(CUSTOM_STYLE_ID) as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement('style');
    style.id = CUSTOM_STYLE_ID;
    document.head.append(style);
  }
  style.textContent = install.css;
  el.dataset.paletteSeed = install.seed;
  if (install.accent === null) delete el.dataset.paletteAccent;
  else el.dataset.paletteAccent = String(install.accent);
  el.dataset.paletteTones = packTones(install.tones);
  writeCookie(COOKIE_KEYS.paletteCustom, formatCustomSpec(install));
}

export function applyMotion(tier: MotionMode, speed: MotionSpeed) {
  const el = root();
  if (!el) return;
  el.dataset.motion = tier;
  el.dataset.motionSpeed = speed;
  writeCookie(COOKIE_KEYS.motion, tier);
  writeCookie(COOKIE_KEYS.motionSpeed, speed);
  motionScaleListener?.(motionSpeedScale());
}

function applyMotionCustom(speeds: MotionCustomSpeeds) {
  const el = root();
  if (!el) return;
  const raw = formatMotionCustom(speeds);
  el.dataset.motionCustom = raw;
  for (const [name, value] of Object.entries(motionCustomStyle(parseMotionCustom(raw)))) {
    el.style.setProperty(name, String(value));
  }
  writeCookie(COOKIE_KEYS.motionCustom, raw);
  motionScaleListener?.(motionSpeedScale());
}

function applyMotionEffects(effects: MotionCustomEffects) {
  const el = root();
  if (!el) return;
  const raw = formatMotionEffects(effects);
  const valid = parseMotionEffects(raw);
  el.dataset.motionEffects = raw;
  for (const [name, value] of Object.entries(motionEffectsAttributes(valid))) el.setAttribute(name, value);
  for (const [name, value] of Object.entries(motionEffectsStyle(valid))) el.style.setProperty(name, String(value));
  writeCookie(COOKIE_KEYS.motionEffects, raw);
}

export function applyEntranceMode(mode: EntranceMode) {
  const el = root();
  if (!el) return;
  /* Absent for the default, so there is nothing to write on the overwhelmingly common path.
     The cookie carries all three because the server has to know which one to render — under
     `blocking` the splash is in the first byte. */
  if (mode === 'non-blocking') delete el.dataset.entrance;
  else el.dataset.entrance = mode;
  writeCookie(COOKIE_KEYS.entranceMotion, mode);
}

/**
 * The browser's own chrome colour. `<meta name="theme-color">` is read before any stylesheet
 * exists, so it cannot be a `var()`. Rendered by `app/layout.tsx` from the cookies rather than
 * Next's static `viewport.themeColor`: that cannot express ten palettes, and the App Router
 * re-renders metadata on client navigation, which would undo a mutation of Next's tag. It carries
 * no `media`: it reports the scheme the *app* is in, which can differ from the OS's. The custom
 * palette is not in `PALETTES`, so it reads the tones `applyCustomPalette` parked on `<html>`;
 * the `?? PALETTES[0]` fallback guards unknown ids.
 */
export function applyThemeColorMeta(id: PaletteId, scheme: ColorScheme, skyPhase?: SkyPhaseId) {
  const color =
    id === SKY_PALETTE
      ? skyPhaseEntry(skyPhase ?? currentSkyPhase()).primary
      : ((id === CUSTOM_PALETTE ? currentCustomTones()?.[scheme].primary : null) ??
        (PALETTES.find((p) => p.id === id) ?? PALETTES[0])[scheme].primary);
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    meta.removeAttribute('media');
    meta.content = color;
  }
}

/* --- The store: one version counter for all six — a component caring about one re-rendering
   when another moves costs a render and saves six subscriptions. --- */

let version = 0;
let silentSyncDepth = 0;
const listeners = new Set<() => void>();

/** True while `reconcileSeasonalThemes()` emits a schedule/admin transition (not a user edit). */
export function isSilentAppearanceSync(): boolean {
  return silentSyncDepth > 0;
}

function emit() {
  version += 1;
  for (const fn of listeners) fn();
}

/* Memoised, and that is a correctness fix: `window.matchMedia()` returns a **new** object every call,
   so building the pair inside `subscribe` handed `removeEventListener` a different `MediaQueryList`
   than `addEventListener` had — masked today because the app-shell subscriber never unmounts, but a
   count returning to zero would leak a retained query per cycle. */
let mediaCache: MediaQueryList[] | null = null;
const systemMedia = () => (mediaCache ??= [window.matchMedia(MEDIA.dark), window.matchMedia(MEDIA.reducedMotion)]);

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  if (listeners.size === 1) for (const m of systemMedia()) m.addEventListener('change', emit);
  return () => {
    listeners.delete(onChange);
    if (listeners.size === 0) for (const m of systemMedia()) m.removeEventListener('change', emit);
  };
}

/**
 * Re-resolve the motion tier against the OS, for a `system` setting — the counterpart to the colour
 * scheme's own watcher. `subscribe`'s listener only bumps the version, and the hooks then read
 * `motionTier()`, i.e. the attribute — an attribute nobody had rewritten, so with 跟随系统 selected,
 * turning on the OS's reduce-motion changed nothing until a reload. Storage is not rewritten (the
 * stored value is already `system`; what changes is what it resolves to). `AppLayout` mounts it.
 */
export function refreshSystemMotion() {
  if (readMotionSetting() !== 'system') return;
  applyMotion(resolveMotionTier('system'), readMotionSpeed());
  emit();
}

/**
 * A seam rather than an import, like `setHeroBusyCheck`: this module is reached by anything that
 * reads a preference, and `lib/motion` drags GSAP with it. `lib/motion` registers a callback that
 * sets `gsap.globalTimeline.timeScale`. This is the feedback speed before the effect gate:
 * disabling feedback must not freeze a drawer that still animates. Category springs and
 * timelines compensate with `motionRatio`; their call sites decide whether motion plays.
 */
let motionScaleListener: ((scale: number) => void) | null = null;

export function setMotionScaleListener(fn: (scale: number) => void) {
  motionScaleListener = fn;
  fn(motionSpeedScale());
}

/* --- Committing — persist, apply, then tell React. The order is load-bearing twice over.
   `apply` before `emit`: the hooks read the *root* (class list / attribute), so a re-render queued
   before the DOM write would report the value being replaced, not the new one. `flushSync` around
   `emit`: the caller is usually inside `circularReveal`'s `startViewTransition` callback, and both
   the DOM write and React's commit must land in that one synchronous block or the transition
   snapshots a frame where only one has. --- */

export function commitScheme(setting: SchemeSetting) {
  if (isSchemeLocked()) return;
  writeStored(LS_KEYS.followSystemScheme, String(setting === 'system'));
  if (setting !== 'system') writeStored(LS_KEYS.darkMode, String(setting === 'dark'));
  applyScheme(resolveScheme(setting));
  flushSync(emit);
}

function stampSeasonalEntry(
  seenMap: ReturnType<typeof parseSeasonalSeen>,
  themeId: string,
  themes: readonly SeasonalThemeState[],
) {
  const theme = themes.find((entry) => entry.id === themeId);
  if (!theme) return;
  const cur = seenMap[themeId] ?? { auto: '', apply: 0, restore: 0 };
  seenMap[themeId] = {
    auto: theme.autoStart || cur.auto,
    apply: Math.max(cur.apply, theme.applyEpoch),
    restore: Math.max(cur.restore, theme.restoreEpoch),
  };
}

function readStoredPaletteForTransition(hasValidCustom: boolean): PaletteId {
  const stored = readStored(LS_KEYS.palette);
  if (stored === CUSTOM_PALETTE) return hasValidCustom ? CUSTOM_PALETTE : DEFAULT_PALETTE;
  return isPaletteId(stored) ? stored : currentPalette();
}

export function commitPalette(id: PaletteId) {
  if (isLimitedPaletteId(id) && hasSeasonalSnapshot() && !isSeasonalThemeActive(id)) return;
  const themes = getSeasonalThemes();
  const hasValidCustom = parseCustomSpec(readStored(LS_KEYS.paletteCustom)) !== null;
  const prevPalette = readStoredPaletteForTransition(hasValidCustom);
  const prevBeforeRaw = readStored(LS_KEYS.paletteBeforeLimited);
  const prevBefore = validNonLimitedPalette(prevBeforeRaw, hasValidCustom);
  const seenMap = parseSeasonalSeen(readStored(LS_KEYS.seasonalSeen));
  let nextBefore: PaletteId | null = null;
  if (isLimitedPaletteId(id)) {
    nextBefore = isLimitedPaletteId(prevPalette) ? prevBefore : prevPalette;
    stampSeasonalEntry(seenMap, id, themes);
  } else if (isLimitedPaletteId(prevPalette)) {
    stampSeasonalEntry(seenMap, prevPalette, themes);
  }
  const nextSeen = formatSeasonalSeen(seenMap);
  writeStored(LS_KEYS.palette, id);
  if (hasSeasonalSnapshot() || isLimitedPaletteId(id) || prevBeforeRaw !== null || nextSeen !== '') {
    writeSeasonalMeta(nextBefore, nextSeen);
  }
  applyPalette(id);
  flushSync(emit);
}

/**
 * Adopt a resolved cloud palette together with its exact `beforeLimited` and `seasonalSeen`
 * metadata (`lib/settingsSync.ts`), so syncing `christmas` from another device keeps the account's
 * remembered pre-seasonal theme rather than overwriting it with this device's prior palette.
 */
export function adoptPaletteState(next: {
  id: PaletteId;
  beforeLimited: PaletteId | null;
  seasonalSeen: string;
  customSpec?: CustomSpec | null;
}) {
  if (next.beforeLimited === CUSTOM_PALETTE && next.customSpec) {
    const formatted = formatCustomSpec(next.customSpec);
    if (readStored(LS_KEYS.paletteCustom) !== formatted) {
      writeStored(LS_KEYS.paletteCustom, formatted);
      writeCookie(COOKIE_KEYS.paletteCustom, formatted);
    }
  }
  const hasValidCustom = parseCustomSpec(readStored(LS_KEYS.paletteCustom)) !== null;
  const safeBefore = isLimitedPaletteId(next.id) ? validNonLimitedPalette(next.beforeLimited, hasValidCustom) : null;
  const safeSeen = formatSeasonalSeen(parseSeasonalSeen(next.seasonalSeen));
  writeStored(LS_KEYS.palette, next.id);
  writeSeasonalMeta(safeBefore, safeSeen);
  applyPalette(next.id);
  flushSync(emit);
}

export function commitSkyPhase(phaseId: SkyPhaseId) {
  if (currentPalette() !== SKY_PALETTE) return;
  applySkyPhase(phaseId);
  flushSync(emit);
}

/**
 * Switch to the custom palette, or re-derive it from a new seed. The rules go in *before* the
 * attribute, so there is never a frame where `<html>` says `custom` and no stylesheet answers to
 * it — that frame paints the default theme, and inside a View Transition it is the captured one.
 */
export function commitCustomPalette(install: CustomPaletteInstall) {
  const themes = getSeasonalThemes();
  const prevStored = readStored(LS_KEYS.palette);
  const prevPalette = isPaletteId(prevStored) ? prevStored : currentPalette();
  const prevBeforeRaw = readStored(LS_KEYS.paletteBeforeLimited);
  const seenMap = parseSeasonalSeen(readStored(LS_KEYS.seasonalSeen));
  if (isLimitedPaletteId(prevPalette)) {
    stampSeasonalEntry(seenMap, prevPalette, themes);
  }
  const nextSeen = formatSeasonalSeen(seenMap);
  writeStored(LS_KEYS.paletteCustom, formatCustomSpec(install));
  applyCustomPalette(install);
  writeStored(LS_KEYS.palette, CUSTOM_PALETTE);
  if (hasSeasonalSnapshot() || isLimitedPaletteId(prevPalette) || prevBeforeRaw !== null || nextSeen !== '') {
    writeSeasonalMeta(null, nextSeen);
  }
  applyPalette(CUSTOM_PALETTE);
  flushSync(emit);
}

/** Adopt a cloud-resolved custom palette together with its exact `seasonalSeen` metadata. */
export function adoptCustomPaletteState(install: CustomPaletteInstall, seasonalSeen: string) {
  const safeSeen = formatSeasonalSeen(parseSeasonalSeen(seasonalSeen));
  writeStored(LS_KEYS.paletteCustom, formatCustomSpec(install));
  applyCustomPalette(install);
  writeStored(LS_KEYS.palette, CUSTOM_PALETTE);
  writeSeasonalMeta(null, safeSeen);
  applyPalette(CUSTOM_PALETTE);
  flushSync(emit);
}

/**
 * Re-evaluate the active device palette against the live seasonal theme snapshot (after an admin
 * save or bulk apply, or after the client `/seasonal-themes` fallback finishes). Updates storage,
 * cookies, DOM and React subscribers without flagging a manual user write in `lib/settingsSync.ts`.
 */
export function reconcileSeasonalThemes(): boolean {
  if (typeof window === 'undefined' || !hasSeasonalSnapshot()) return false;
  const themes = getSeasonalThemes();
  const storedPalette = readStored(LS_KEYS.palette);
  const storedBefore = readStored(LS_KEYS.paletteBeforeLimited);
  const storedSeen = readStored(LS_KEYS.seasonalSeen);
  const customSpec = parseCustomSpec(readStored(LS_KEYS.paletteCustom));
  const resolved = resolveEffectivePalette({
    storedPalette,
    storedBefore,
    hasValidCustom: customSpec !== null,
    seen: storedSeen,
    themes,
  });
  const domDiffers = currentPalette() !== resolved.palette;
  if (!resolved.changed && !domDiffers) return false;
  if (resolved.changed) {
    if (storedPalette !== null || resolved.palette !== DEFAULT_PALETTE) {
      writeStored(LS_KEYS.palette, resolved.palette);
    }
    writeSeasonalMeta(resolved.beforeLimited, resolved.seenRaw);
  }
  silentSyncDepth += 1;
  try {
    if (resolved.palette === CUSTOM_PALETTE && customSpec && !sameCustomSpec(currentCustomSpec(), customSpec)) {
      if (currentPalette() !== DEFAULT_PALETTE) applyPalette(DEFAULT_PALETTE);
      flushSync(emit);
      recoverCustomPalette();
    } else {
      if (domDiffers) applyPalette(resolved.palette);
      else if (storedPalette !== null || resolved.palette !== DEFAULT_PALETTE) {
        writeCookie(COOKIE_KEYS.palette, resolved.palette);
      }
      flushSync(emit);
    }
  } finally {
    silentSyncDepth -= 1;
  }
  return true;
}

export function commitPaletteHues(hues: PaletteHues) {
  writeStored(LS_KEYS.paletteHues, hues);
  applyPaletteHues(hues);
  flushSync(emit);
}

export function commitFestiveEffects(enabled: boolean) {
  writeStored(LS_KEYS.festiveEffects, String(enabled));
  applyFestiveEffects(enabled);
  flushSync(emit);
}

/**
 * Put the user's own palette back when the request that rendered this document could not.
 *
 * The first paint of a custom palette needs its spec cookie (the server derives the
 * declarations; the pre-paint script cannot). With the cookie gone — expired, cleared, or a
 * browser refusing cookies — the page painted the default brand and *stayed* there, although
 * storage still said `custom` with a seed: the two stores disagreed and /settings showed 默认.
 * The same holds for a cookie that names another spec than storage does. Called once after
 * mount by the shell: derives the palette on the lazy HCT chunk and installs it with no wipe
 * (nothing was asked of the user), which also rewrites both cookies. A no-op — and no chunk —
 * in every other case.
 */
export function recoverCustomPalette(): void {
  if (readStored(LS_KEYS.palette) !== CUSTOM_PALETTE) return;
  const spec = parseCustomSpec(readStored(LS_KEYS.paletteCustom));
  if (!spec) return;
  if (currentPalette() === CUSTOM_PALETTE && sameCustomSpec(currentCustomSpec(), spec)) return;
  void import('./paletteLazy')
    .then(({ resolveCustomPalette }) => resolveCustomPalette(spec))
    .then((install) => {
      /* The user may have picked another palette while the chunk was on its way. */
      if (
        !install ||
        readStored(LS_KEYS.palette) !== CUSTOM_PALETTE ||
        !sameCustomSpec(parseCustomSpec(readStored(LS_KEYS.paletteCustom)), spec)
      )
        return;
      commitCustomPalette(install);
    })
    .catch(() => {
      /* The recipe chunk failed: the default brand stays, as it would have anyway. */
    });
}

export function commitMotion(setting: MotionSetting, speed: MotionSpeed) {
  if (setting === 'custom' && !currentMotionEffectsRaw()) {
    const previous = motionMode();
    const effects = motionEffectPreset(previous === 'custom' ? 'standard' : previous);
    writeStored(LS_KEYS.motionEffects, formatMotionEffects(effects));
    applyMotionEffects(effects);
  }
  /* First custom choice starts from the current preset; subsequent visits keep the edits. */
  if (speed === 'custom' && !currentMotionCustomRaw()) {
    const previous = motionSpeed();
    const speeds = motionPreset(previous === 'custom' ? 'default' : previous);
    writeStored(LS_KEYS.motionCustom, formatMotionCustom(speeds));
    applyMotionCustom(speeds);
  }
  unsavedMotionSetting = writeStored(LS_KEYS.motion, setting) ? undefined : setting;
  unsavedMotionSpeed = writeStored(LS_KEYS.motionSpeed, speed) ? undefined : speed;
  applyMotion(resolveMotionTier(setting), speed);
  flushSync(emit);
}

export function commitMotionCustom(speeds: MotionCustomSpeeds) {
  writeStored(LS_KEYS.motionCustom, formatMotionCustom(speeds));
  applyMotionCustom(speeds);
  flushSync(emit);
}

export function commitMotionEffects(effects: MotionCustomEffects) {
  writeStored(LS_KEYS.motionEffects, formatMotionEffects(effects));
  applyMotionEffects(effects);
  flushSync(emit);
}

export function commitEntranceMode(mode: EntranceMode) {
  writeStored(LS_KEYS.entranceMotion, mode);
  applyEntranceMode(mode);
  flushSync(emit);
}

/* --- Hooks: the server snapshots are the *defaults*, not the cookies — a snapshot function
   cannot read a request, so a page whose cookie says otherwise renders once with the default and
   re-renders after hydration (what `useSyncExternalStore` exists to make safe); nothing visible
   depends on it, since the *paint* comes from the attribute the server put on `<html>`. --- */

function useAppearance<T>(read: () => T, serverValue: T): T {
  return useSyncExternalStore(subscribe, read, () => serverValue);
}

export const useSchemeSetting = () => useAppearance(readSchemeSetting, 'system' as SchemeSetting);
/** `serverValue` is the scheme the server painted, when the caller knows it (the app bar gets it
 *  from the cookie), so a glyph that follows the scheme renders the same on both sides of
 *  hydration instead of correcting itself after it. */
export const useScheme = (serverValue: ColorScheme = 'light') => useAppearance(currentScheme, serverValue);
export const usePalette = (serverValue: PaletteId = DEFAULT_PALETTE) => useAppearance(currentPalette, serverValue);
export const useSkyPhase = (serverValue: SkyPhaseId = DEFAULT_SKY_PHASE) => useAppearance(currentSkyPhase, serverValue);
export const useCustomSeed = () => useAppearance(currentCustomSeed, null as string | null);
export const useCustomAccent = () => useAppearance(currentCustomAccent, null as AccentChoice);
export const useCustomTonesRaw = () => useAppearance(currentCustomTonesRaw, null as string | null);
export const usePaletteHues = () => useAppearance(currentPaletteHues, 'multi' as PaletteHues);
export const useFestiveEffects = (serverValue = true) => useAppearance(currentFestiveEffects, serverValue);
const serverSeasonalThemes = () => EMPTY_SEASONAL_THEMES;
/** Reactive seasonal limited-edition theme snapshot; pass to `isSeasonalThemeActive(id, themes)` so SSR and hydration match. */
export const useSeasonalThemes = (): readonly SeasonalThemeState[] =>
  useSyncExternalStore(subscribeSeasonalThemes, getSeasonalThemes, serverSeasonalThemes);
export const useMotionSetting = () => useAppearance(readMotionSetting, 'system' as MotionSetting);
export const useMotionSpeed = () => useAppearance(motionSpeed, 'default' as MotionSpeed);
export const useMotionCustom = () => parseMotionCustom(useAppearance(currentMotionCustomRaw, ''));
export const useMotionEffects = () => parseMotionEffects(useAppearance(currentMotionEffectsRaw, ''));
export const useMotionMode = () => useAppearance(motionMode, 'standard' as MotionMode);
export const useMotionEnabled = () =>
  useAppearance(() => MOTION_CATEGORIES.some(({ id }) => motionTier(id) !== 'off'), true);
export const useMotionScale = (category: MotionCategory) => useAppearance(() => motionScale(category), 1);
export const useEntranceMotion = () => useAppearance(entranceMotion, true);
export const useEntranceMode = () => useAppearance(entranceMode, DEFAULT_ENTRANCE_MODE);

/**
 * The reactive tier, for the hook that keeps firing all session (`useStaggerGrid` re-runs on every
 * page of results); everything else reads `motionTier()` at the moment it animates — later, so
 * fresher. Server value `standard` matches the CSS, which only opts out under an attribute the
 * server sets, so the first paint cannot disagree.
 */
export const useMotionTier = (category: MotionCategory = 'feedback') =>
  useAppearance(() => motionTier(category), 'standard' as MotionTier);

/** `version` is exported for tests and for a dev-tools panel; nothing in the app reads it. */
export const appearanceVersion = () => version;
export { subscribe as subscribeAppearance };

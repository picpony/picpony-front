/**
 * Pure seasonal limited-edition theme scheduling, epoch token codec, effective-palette state
 * machine and lightweight client snapshot store.
 *
 * Plain module with zero React, HCT or server-only imports: shared by `lib/bootstrap.server.ts`,
 * `app/layout.tsx` (SSR resolution and inline pre-paint tuples), `lib/route.ts` (inline bootstrap
 * adoption), `lib/appearance.ts` (live reconciliation and hooks) and `lib/settingsSync.ts` (cloud
 * sync without ping-pong writes).
 */

import {
  CHRISTMAS_PALETTE,
  CUSTOM_PALETTE,
  DEFAULT_PALETTE,
  PALETTES,
  SKY_PALETTE,
  isPaletteId,
  type PaletteId,
} from './generated/themeColors';
import type { SeasonalThemeMode, SeasonalThemePublic } from './types/site';

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_SEEN_RAW_LENGTH = 512;
const MAX_EPOCH = 999_999_999_999;

/** Holiday anchor rule for deterministic client fallback (matches `src/pg/seasonal_themes.rs`). */
export type HolidayRule = {
  readonly kind: 'gregorian-fixed';
  readonly month: number;
  readonly day: number;
};

export interface SeasonalThemeDef {
  readonly id: PaletteId;
  readonly rule: HolidayRule;
  readonly defaultDaysBefore: number;
  readonly defaultDaysAfter: number;
}

/**
 * Themes with an automatic holiday window, used only when `/api/v1/bootstrap` omits
 * `seasonal_themes`. `newyear` is deliberately absent: the backend registers it without a
 * window and administrators open it manually.
 */
export const SEASONAL_THEME_DEFS: readonly SeasonalThemeDef[] = [
  {
    id: CHRISTMAS_PALETTE,
    rule: { kind: 'gregorian-fixed', month: 12, day: 25 },
    defaultDaysBefore: 15,
    defaultDaysAfter: 15,
  },
];

/** Normalized seasonal theme state consumed on server and client. */
export interface SeasonalThemeState {
  readonly id: string;
  readonly mode: SeasonalThemeMode;
  readonly active: boolean;
  readonly autoSwitch: boolean;
  readonly effectiveStart: string;
  readonly effectiveEnd: string;
  readonly autoEpoch: string | null;
  /** `YYYY-MM-DD` start segment of `autoEpoch` when `autoSwitch` is true, else `''`. */
  readonly autoStart: string;
  readonly applyEpoch: number;
  readonly restoreEpoch: number;
}

/** Compact tuple inlined into `app/layout.tsx`'s ES5 `prePaint` script. */
export type SeasonalPrePaintTuple = readonly [
  id: string,
  active: 0 | 1,
  autoSwitch: 0 | 1,
  autoStart: string,
  applyEpoch: number,
  restoreEpoch: number,
];

export interface SeasonalSeenEntry {
  auto: string;
  apply: number;
  restore: number;
}

export type SeasonalSeenMap = Record<string, SeasonalSeenEntry>;

export const EMPTY_SEASONAL_THEMES: readonly SeasonalThemeState[] = Object.freeze([]);

const LIMITED_IDS: readonly string[] = PALETTES.filter((palette) => 'limited' in palette && palette.limited).map(
  (palette) => palette.id,
);
const LIMITED_SET = new Set<string>(LIMITED_IDS);
const NON_LIMITED_BUILT_IN_SET = new Set<string>([
  ...PALETTES.filter((palette) => !('limited' in palette && palette.limited)).map((palette) => palette.id),
  SKY_PALETTE,
]);

/** Whether `value` is a seasonal limited-edition palette id. */
export function isLimitedPaletteId(value: unknown): value is PaletteId {
  return typeof value === 'string' && LIMITED_SET.has(value);
}

/** Validate a non-limited palette suitable for storing in `paletteBeforeLimited` or restoring to. */
export function validNonLimitedPalette(value: unknown, hasValidCustom: boolean): PaletteId | null {
  if (typeof value !== 'string') return null;
  if (value === CUSTOM_PALETTE) return hasValidCustom ? CUSTOM_PALETTE : null;
  return NON_LIMITED_BUILT_IN_SET.has(value) ? (value as PaletteId) : null;
}

function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = ISO_DATE_PATTERN.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function formatUtcIsoDate(utcMidnightMs: number): string {
  const date = new Date(utcMidnightMs);
  const year = String(date.getUTCFullYear()).padStart(4, '0');
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function parseEpoch(value: unknown): number {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= MAX_EPOCH) return value;
  if (typeof value === 'string' && /^\d{1,12}$/.test(value)) {
    const parsed = Number(value);
    if (Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= MAX_EPOCH) return parsed;
  }
  return 0;
}

function isSeasonalMode(value: unknown): value is SeasonalThemeMode {
  return value === 'auto' || value === 'enabled' || value === 'disabled';
}

function timestampOf(now: number | Date): number {
  return now instanceof Date ? now.getTime() : now;
}

/** Today on the Beijing calendar (UTC+8) as `YYYY-MM-DD`. */
export function beijingDateString(now: number | Date = Date.now()): string {
  const shifted = new Date(timestampOf(now) + BEIJING_OFFSET_MS);
  return formatUtcIsoDate(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()));
}

/**
 * Deterministic Beijing-calendar fallback windows for every known seasonal theme (used only when
 * `/api/v1/bootstrap` is unreachable or an older payload omits `seasonal_themes`).
 * Evaluates anchor years `[y - 1, y, y + 1]` so cross-year windows such as `2026-12-10..=2027-01-09`
 * stay active through early January.
 */
export function computeDefaultSeasonalThemes(now: number | Date = Date.now()): SeasonalThemeState[] {
  const shifted = new Date(timestampOf(now) + BEIJING_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const todayMs = Date.UTC(year, shifted.getUTCMonth(), shifted.getUTCDate());
  return SEASONAL_THEME_DEFS.map((def) => {
    const candidates = [year - 1, year, year + 1].map((anchorYear) => {
      const holidayMs = Date.UTC(anchorYear, def.rule.month - 1, def.rule.day);
      const startMs = holidayMs - def.defaultDaysBefore * MS_PER_DAY;
      const endMs = holidayMs + def.defaultDaysAfter * MS_PER_DAY;
      return { startMs, endMs };
    });
    const matched =
      candidates.find((window) => todayMs >= window.startMs && todayMs <= window.endMs) ??
      candidates.find((window) => window.startMs > todayMs) ??
      candidates[candidates.length - 1]!;
    const active = todayMs >= matched.startMs && todayMs <= matched.endMs;
    const effectiveStart = formatUtcIsoDate(matched.startMs);
    const effectiveEnd = formatUtcIsoDate(matched.endMs);
    const autoEpoch = active ? `auto:${effectiveStart}` : null;
    return {
      id: def.id,
      mode: 'auto',
      active,
      autoSwitch: active,
      effectiveStart,
      effectiveEnd,
      autoEpoch,
      autoStart: active ? effectiveStart : '',
      applyEpoch: 0,
      restoreEpoch: 0,
    };
  });
}

function isNormalizedState(raw: unknown): raw is SeasonalThemeState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const record = raw as Record<string, unknown>;
  return 'autoSwitch' in record && 'effectiveStart' in record && 'effectiveEnd' in record;
}

function extractAutoStart(autoSwitch: boolean, autoEpoch: unknown, effectiveStart: string): string {
  if (!autoSwitch) return '';
  if (typeof autoEpoch === 'string' && autoEpoch.startsWith('auto:')) {
    const candidate = autoEpoch.slice(5);
    if (isValidIsoDate(candidate)) return candidate;
  }
  return effectiveStart;
}

/** Parse one wire `SeasonalThemePublic` (or already-normalized `SeasonalThemeState`) record. */
export function parseSeasonalThemePublic(raw: unknown): SeasonalThemeState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const id = record.id;
  if (!isLimitedPaletteId(id)) return null;
  const mode = record.mode;
  if (!isSeasonalMode(mode)) return null;
  if (typeof record.active !== 'boolean') return null;

  if (isNormalizedState(record)) {
    if (typeof record.autoSwitch !== 'boolean') return null;
    if (!isValidIsoDate(record.effectiveStart) || !isValidIsoDate(record.effectiveEnd)) return null;
    const autoSwitch = record.active && record.autoSwitch;
    const autoStart = extractAutoStart(autoSwitch, record.autoEpoch, record.effectiveStart);
    return {
      id,
      mode,
      active: record.active,
      autoSwitch,
      effectiveStart: record.effectiveStart,
      effectiveEnd: record.effectiveEnd,
      autoEpoch: autoSwitch ? `auto:${autoStart}` : null,
      autoStart,
      applyEpoch: parseEpoch(record.applyEpoch),
      restoreEpoch: parseEpoch(record.restoreEpoch),
    };
  }

  if (typeof record.auto_switch !== 'boolean') return null;
  if (!isValidIsoDate(record.effective_start) || !isValidIsoDate(record.effective_end)) return null;
  const autoSwitch = record.active && record.auto_switch;
  const autoStart = extractAutoStart(autoSwitch, record.auto_epoch, record.effective_start);
  return {
    id,
    mode,
    active: record.active,
    autoSwitch,
    effectiveStart: record.effective_start,
    effectiveEnd: record.effective_end,
    autoEpoch: autoSwitch ? `auto:${autoStart}` : null,
    autoStart,
    applyEpoch: parseEpoch(record.apply_epoch),
    restoreEpoch: parseEpoch(record.restore_epoch),
  };
}

/** Convert normalized `SeasonalThemeState` back into wire `SeasonalThemePublic` for inline SSR payloads. */
export function seasonalThemeStateToPublic(state: SeasonalThemeState): SeasonalThemePublic {
  return {
    id: state.id,
    mode: state.mode,
    active: state.active,
    auto_switch: state.autoSwitch,
    effective_start: state.effectiveStart,
    effective_end: state.effectiveEnd,
    auto_epoch: state.autoEpoch,
    apply_epoch: state.applyEpoch,
    restore_epoch: state.restoreEpoch,
  };
}

function normalizeThemeList(raw: readonly unknown[]): SeasonalThemeState[] {
  const seen = new Set<string>();
  const parsed: SeasonalThemeState[] = [];
  for (const item of raw) {
    const state = parseSeasonalThemePublic(item);
    if (!state || seen.has(state.id)) continue;
    seen.add(state.id);
    parsed.push(state);
  }
  return parsed;
}

/**
 * Parse `GET /api/v1/bootstrap`'s optional `seasonal_themes` field. Falls back to the deterministic
 * Beijing holiday window when omitted (older fixtures or rolling deploys) or wholly malformed.
 */
export function parseBootstrapSeasonalThemes(
  raw: unknown,
  now: number | Date = Date.now(),
): readonly SeasonalThemeState[] {
  if (!Array.isArray(raw)) return computeDefaultSeasonalThemes(now);
  if (raw.length === 0) return EMPTY_SEASONAL_THEMES;
  const parsed = normalizeThemeList(raw);
  return parsed.length > 0 ? parsed : computeDefaultSeasonalThemes(now);
}

/** Parse `GET /api/v1/seasonal-themes` (`{ server_date, themes }`). Returns `null` on invalid bodies. */
export function parseSeasonalThemesResponse(raw: unknown): readonly SeasonalThemeState[] | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const themes = (raw as { themes?: unknown }).themes;
  if (!Array.isArray(themes)) return null;
  if (themes.length === 0) return EMPTY_SEASONAL_THEMES;
  const parsed = normalizeThemeList(themes);
  return parsed.length > 0 ? parsed : null;
}

/**
 * Compact `[id, active, autoSwitch, autoStart, applyEpoch, restoreEpoch]` rows embedded into
 * `app/layout.tsx`'s inline ES5 pre-paint script.
 */
export function seasonalPrePaintState(themes: readonly SeasonalThemeState[]): readonly SeasonalPrePaintTuple[] {
  return themes.map(
    (theme) =>
      [
        theme.id,
        theme.active ? 1 : 0,
        theme.autoSwitch ? 1 : 0,
        theme.autoStart,
        theme.applyEpoch,
        theme.restoreEpoch,
      ] as const,
  );
}

// ---------------------------------------------------------------------------
// Compact ASCII `seasonalSeen` codec (`id=<autoStart>|<apply>|<restore>`)
// ---------------------------------------------------------------------------

function safeDecode(raw: string): string {
  if (!raw.includes('%')) return raw;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * Parse the compact ASCII `seasonalSeen` token (`christmas=2026-12-10|1|0`).
 * Tolerates legacy 2-part tokens (`id=<autoStart>|<applyEpoch>`, defaulting `restore` to `0`)
 * and `,` / `;` / `~` multi-theme separators. Multi-theme formatting uses `~` (RFC 6265 safe
 * unescaped cookie character so `document.cookie` never truncates on `;`).
 */
export function parseSeasonalSeen(raw: unknown): SeasonalSeenMap {
  const result: SeasonalSeenMap = {};
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_SEEN_RAW_LENGTH) return result;
  const decoded = safeDecode(raw.trim());
  if (!decoded || decoded.length > MAX_SEEN_RAW_LENGTH) return result;
  for (const chunk of decoded.split(/[,;~]+/)) {
    if (!chunk) continue;
    const eq = chunk.indexOf('=');
    if (eq <= 0) continue;
    const id = chunk.slice(0, eq).trim();
    if (!isLimitedPaletteId(id)) continue;
    const parts = chunk.slice(eq + 1).split('|');
    if (parts.length < 2 || parts.length > 3) continue;
    const autoRaw = parts[0]!.trim();
    const auto = autoRaw === '' ? '' : isValidIsoDate(autoRaw) ? autoRaw : '';
    const apply = parseEpoch(parts[1]!.trim());
    const restore = parts.length === 3 ? parseEpoch(parts[2]!.trim()) : 0;
    if (!auto && apply === 0 && restore === 0) continue;
    const prev = result[id];
    result[id] = prev
      ? {
          auto: auto && (!prev.auto || auto > prev.auto) ? auto : prev.auto,
          apply: Math.max(prev.apply, apply),
          restore: Math.max(prev.restore, restore),
        }
      : { auto, apply, restore };
  }
  return result;
}

/** Format a `SeasonalSeenMap` deterministically; returns `''` when every entry is zero/empty. */
export function formatSeasonalSeen(map: Readonly<SeasonalSeenMap>): string {
  const parts: string[] = [];
  for (const id of Object.keys(map).sort()) {
    if (!isLimitedPaletteId(id)) continue;
    const entry = map[id];
    if (!entry) continue;
    const auto = isValidIsoDate(entry.auto) ? entry.auto : '';
    const apply = parseEpoch(entry.apply);
    const restore = parseEpoch(entry.restore);
    if (!auto && apply === 0 && restore === 0) continue;
    parts.push(`${id}=${auto}|${apply}|${restore}`);
  }
  return parts.join('~');
}

function cloneSeenMap(input: SeasonalSeenMap | string | null | undefined): SeasonalSeenMap {
  if (typeof input === 'string' || input === null || input === undefined) return parseSeasonalSeen(input);
  const copy: SeasonalSeenMap = {};
  for (const id of Object.keys(input)) {
    if (!isLimitedPaletteId(id)) continue;
    const entry = input[id];
    if (!entry) continue;
    const auto = isValidIsoDate(entry.auto) ? entry.auto : '';
    const apply = parseEpoch(entry.apply);
    const restore = parseEpoch(entry.restore);
    if (!auto && apply === 0 && restore === 0) continue;
    copy[id] = { auto, apply, restore };
  }
  return copy;
}

// ---------------------------------------------------------------------------
// Effective palette state machine (mirrored in ES5 inside `app/layout.tsx`)
// ---------------------------------------------------------------------------

export interface ResolvePaletteInput {
  storedPalette: string | null | undefined;
  storedBefore: string | null | undefined;
  hasValidCustom: boolean;
  seen: SeasonalSeenMap | string | null | undefined;
  themes: readonly SeasonalThemeState[];
}

export interface ResolvePaletteResult {
  palette: PaletteId;
  beforeLimited: PaletteId | null;
  seen: SeasonalSeenMap;
  seenRaw: string;
  /** True when the effective palette, remembered `beforeLimited`, or `seasonalSeen` advanced. */
  changed: boolean;
}

/**
 * Resolve the effective palette against the active seasonal schedule snapshot.
 *
 * 1. Inactive or stale restore (`!active || restoreEpoch > seen.restore`): restore to the saved
 *    non-limited palette (validating `custom` against `hasValidCustom`, fallback `default`), clear
 *    `beforeLimited`, and advance `seen.restore` (plus `seen.apply` while inactive so an older
 *    closed season's bulk apply cannot fire on a later manual enable).
 * 2. Active bulk apply or automatic window switch (`applyEpoch > seen.apply || (autoSwitch &&
 *    autoStart && seen.auto !== autoStart)`): record the current non-limited palette without
 *    overwriting an existing `beforeLimited`, switch to `theme.id`, and advance seen epochs.
 */
export function resolveEffectivePalette({
  storedPalette,
  storedBefore,
  hasValidCustom,
  seen,
  themes,
}: ResolvePaletteInput): ResolvePaletteResult {
  const seenMap = cloneSeenMap(seen);
  const initialSeenRaw = formatSeasonalSeen(seenMap);
  const initialPalette: PaletteId =
    storedPalette === CUSTOM_PALETTE
      ? hasValidCustom
        ? CUSTOM_PALETTE
        : DEFAULT_PALETTE
      : isPaletteId(storedPalette)
        ? storedPalette
        : DEFAULT_PALETTE;
  const initialBefore = validNonLimitedPalette(storedBefore, hasValidCustom);
  let palette: PaletteId = initialPalette;
  let beforeLimited: PaletteId | null = isLimitedPaletteId(palette) ? initialBefore : null;
  const hadRawBefore = typeof storedBefore === 'string' && storedBefore.length > 0;
  let mutated = !isLimitedPaletteId(palette) && hadRawBefore;

  // Step 1: inactive or stale restore, plus tracking latest restore (and closed apply) epochs.
  for (const theme of themes) {
    const cur = seenMap[theme.id] ?? { auto: '', apply: 0, restore: 0 };
    if (palette === theme.id && (!theme.active || theme.restoreEpoch > cur.restore)) {
      palette = beforeLimited ?? DEFAULT_PALETTE;
      beforeLimited = null;
      const nextRestore = Math.max(cur.restore, theme.restoreEpoch);
      const nextApply = theme.active ? cur.apply : Math.max(cur.apply, theme.applyEpoch);
      seenMap[theme.id] = { auto: cur.auto, apply: nextApply, restore: nextRestore };
      mutated = true;
    } else if (palette !== theme.id) {
      const nextRestore = Math.max(cur.restore, theme.restoreEpoch);
      const nextApply = theme.active ? cur.apply : Math.max(cur.apply, theme.applyEpoch);
      if (nextRestore !== cur.restore || nextApply !== cur.apply) {
        seenMap[theme.id] = { auto: cur.auto, apply: nextApply, restore: nextRestore };
        mutated = true;
      }
    }
  }

  // Step 2: bulk apply or automatic holiday window switch (active themes only).
  for (const theme of themes) {
    if (!theme.active) continue;
    const cur = seenMap[theme.id] ?? { auto: '', apply: 0, restore: 0 };
    const shouldApply = theme.applyEpoch > cur.apply;
    const shouldAuto = theme.autoSwitch && theme.autoStart !== '' && cur.auto !== theme.autoStart;
    if (!shouldApply && !shouldAuto) continue;
    if (!isLimitedPaletteId(palette)) {
      beforeLimited = palette;
    }
    palette = theme.id as PaletteId;
    seenMap[theme.id] = {
      auto: theme.autoStart !== '' ? theme.autoStart : cur.auto,
      apply: Math.max(cur.apply, theme.applyEpoch),
      restore: Math.max(cur.restore, theme.restoreEpoch),
    };
    mutated = true;
  }

  if (!isLimitedPaletteId(palette)) beforeLimited = null;
  const seenRaw = formatSeasonalSeen(seenMap);
  const changed =
    mutated ||
    palette !== initialPalette ||
    seenRaw !== initialSeenRaw ||
    (isLimitedPaletteId(palette) && beforeLimited !== (hadRawBefore ? storedBefore : null));
  return { palette, beforeLimited, seen: seenMap, seenRaw, changed };
}

// ---------------------------------------------------------------------------
// Reactive client snapshot store (mirrors `lib/blockFilters.ts`)
// ---------------------------------------------------------------------------

type WindowWithBootstrap = Window & {
  __picponyRoutePolicy?: {
    seasonalThemes?: unknown;
  };
};

let installed: readonly SeasonalThemeState[] | null = null;
let cachedInlineSource: unknown;
let cachedInlineThemes: readonly SeasonalThemeState[] = EMPTY_SEASONAL_THEMES;
const listeners = new Set<() => void>();

function sameThemes(a: readonly SeasonalThemeState[], b: readonly SeasonalThemeState[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!;
    const right = b[i]!;
    if (
      left.id !== right.id ||
      left.mode !== right.mode ||
      left.active !== right.active ||
      left.autoSwitch !== right.autoSwitch ||
      left.effectiveStart !== right.effectiveStart ||
      left.effectiveEnd !== right.effectiveEnd ||
      left.autoEpoch !== right.autoEpoch ||
      left.autoStart !== right.autoStart ||
      left.applyEpoch !== right.applyEpoch ||
      left.restoreEpoch !== right.restoreEpoch
    ) {
      return false;
    }
  }
  return true;
}

function emitSeasonal() {
  for (const listener of listeners) listener();
}

function readInlineRaw(): readonly unknown[] | null {
  if (typeof window === 'undefined') return null;
  const raw = (window as WindowWithBootstrap).__picponyRoutePolicy?.seasonalThemes;
  return Array.isArray(raw) ? raw : null;
}

/** Whether an authoritative server snapshot is installed or inlined on `window.__picponyRoutePolicy`. */
export function hasSeasonalSnapshot(): boolean {
  return installed !== null || readInlineRaw() !== null;
}

/** Current seasonal theme snapshot, returning a stable reference for `useSyncExternalStore`. */
export function getSeasonalThemes(): readonly SeasonalThemeState[] {
  if (installed !== null) return installed;
  const inline = readInlineRaw();
  if (inline === null) return EMPTY_SEASONAL_THEMES;
  if (inline !== cachedInlineSource) {
    cachedInlineSource = inline;
    cachedInlineThemes = inline.length === 0 ? EMPTY_SEASONAL_THEMES : Object.freeze(normalizeThemeList(inline));
  }
  return cachedInlineThemes;
}

/** Look up one seasonal theme entry in the current snapshot (or an explicit `themes` list). */
export function getSeasonalTheme(
  id: string,
  themes: readonly SeasonalThemeState[] = getSeasonalThemes(),
): SeasonalThemeState | undefined {
  return themes.find((theme) => theme.id === id);
}

/**
 * Whether palette `id` is currently active/selectable.
 * Non-limited palettes are always active. When `themes` is passed (for example from
 * `useSeasonalThemes()` during React rendering), strictly checks that list so SSR and hydration
 * agree. Without `themes`, allows limited palettes before any server snapshot is installed so bare
 * Node unit tests remain independent of the calendar date.
 */
export function isSeasonalThemeActive(id: string, themes?: readonly SeasonalThemeState[]): boolean {
  if (!isLimitedPaletteId(id)) return true;
  if (themes !== undefined) return themes.some((theme) => theme.id === id && theme.active);
  if (!hasSeasonalSnapshot()) return true;
  return getSeasonalThemes().some((theme) => theme.id === id && theme.active);
}

/** Replace the live client snapshot (called on inline bootstrap adoption or `/seasonal-themes` fallback). */
export function installSeasonalThemes(raw: readonly (SeasonalThemePublic | SeasonalThemeState)[]): void {
  const next = raw.length === 0 ? EMPTY_SEASONAL_THEMES : Object.freeze(normalizeThemeList(raw));
  if (installed !== null && sameThemes(installed, next)) return;
  const prev = getSeasonalThemes();
  installed = next;
  if (!sameThemes(prev, next)) emitSeasonal();
}

/** Upsert a single seasonal theme snapshot after an admin save or bulk-apply mutation. */
export function applySeasonalThemeSnapshot(raw: SeasonalThemePublic | SeasonalThemeState): void {
  const parsed = parseSeasonalThemePublic(raw);
  if (!parsed) return;
  const current = getSeasonalThemes();
  const index = current.findIndex((theme) => theme.id === parsed.id);
  const next =
    index === -1
      ? Object.freeze([...current, parsed])
      : Object.freeze(current.map((theme, i) => (i === index ? parsed : theme)));
  if (installed !== null && sameThemes(installed, next)) return;
  installed = next;
  emitSeasonal();
}

/** Subscribe to client seasonal snapshot changes. */
export function subscribeSeasonalThemes(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
}

/** Test-only helper to clear any installed snapshot between unit test cases. */
export function resetSeasonalThemesForTest(): void {
  installed = null;
  cachedInlineSource = undefined;
  cachedInlineThemes = EMPTY_SEASONAL_THEMES;
}

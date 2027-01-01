'use client';

import { showToast } from '@/lib/toast';

/**
 * Settings cloud sync: the account's copy of this app's preferences, adopted and written from
 * every screen — not only while /settings is open.
 *
 * ## The contract, as the backend has it
 *
 * `GET /me` carries the account's settings as one object, `user.settings`, with its version,
 * `user.settings_revision`. `PUT /me/preferences { expected_revision, settings }` **replaces** the
 * stored object whole, and only if the version is still the one named (a stale one is a 409
 * `PREFERENCES_CONFLICT`: read again, lay the changes over the new copy, send once more). The
 * answer is what was stored — the backend can adjust a value it does not allow (a content filter
 * the account's age or developer access does not permit becomes `safe`). The backend reads some keys
 * itself: `hideIpLocation` makes the profile's `ip_location` answer 该用户已隐藏 to everybody, the
 * four `show*` close profile tabs to visitors, the two `emailNotif*` drive the account's email
 * notifications.
 *
 * So a write is always the whole object: the last cloud copy — including any keys this app does
 * not manage — with this device's changes laid over it.
 *
 * ## When
 *
 * The engine starts once the app has mounted (`components/SettingsSync.tsx`, in the root layout)
 * and follows the session from then on. The cloud copy is adopted whenever the account is read:
 * `sessionUser`'s fetch calls `adoptCloudSettings`, which covers signing in (`establishSession`),
 * every load (the shell's own read) and every return to a tab left for a minute
 * (`bindResourceRefresh`). A change made here is stored at once and written after a short pause,
 * so a run of toggles costs one request.
 *
 * ## Which copy wins
 *
 * - **A local change the account has not confirmed is newer than any cloud copy.** Until its write
 *   succeeds it is *pending* — persisted, so a change made offline, or in a tab that closed before
 *   its write landed, is still pending on the next load — and a cloud read skips it.
 * - **A read that started before a local change cannot speak for it** (its answer may predate the
 *   change), so it is skipped for that key as well, even once the write has landed.
 * - Otherwise the cloud copy wins: signing in on a new device restores the account's settings, and a
 *   change made on another device arrives with the next read.
 * - Before writing, a cloud copy older than `BASE_MAX_AGE_MS` is read again, so a change another
 *   device made meanwhile is not written back over with the stale copy of it.
 * - A write that fails keeps the local value, says so **once** per run of failures (and the settings
 *   screen shows it in place), and is retried: when the network returns, when the tab comes back, on
 *   the next change or read, and on a backoff.
 *
 * ## Device settings and account settings
 *
 * Most entries describe how this device browses (the content filter, the lines, the sorts, the
 * palette): a device value survives signing out, and one the account has never stored is filled in
 * from the device on the next write. The privacy and email entries describe the **account**: signed
 * out they return to their defaults — a device must not carry one account's privacy choices into the
 * next account's writes — a key the account lacks reads as the backend's default, and they are
 * written only when changed here.
 *
 * ## Adding a setting
 *
 * One entry in `SYNCED_SETTINGS` below — `storedBoolean` / `storedChoice` cover a value kept in
 * `localStorage` — and the screen that shows it reads `useSyncedSetting(id)` and writes
 * `changeSyncedSetting(id, value)` (the palette and 配色方案 are noticed through `lib/appearance`'s
 * subscription instead). Nothing in /settings, the shell or the resource layer changes.
 */

import { useMemo, useSyncExternalStore } from 'react';

import { COOKIE_KEYS, LS_KEYS } from './constants';
import { mascotSettings } from './mascot/settings';
import { readToken, readUserInfo, type StoredUserInfo } from './hooks';
import type { MeUser } from './types/user';
import { updateSettings } from './api/picpony';
import { isAborted, isApiError } from './api/errors';
import { syncLinePrefs } from './route';
import { parseSortField } from './searchQuery';
import { defaultSearchSort } from './searchState';
import { groupIds, quickTags } from './searchShortcuts';
import { parseStoredShortcut, quickTagLayout, type QuickTagLayout } from './quickTagFolders';
import { queueSettingsUpdate } from './settingsUpdates';
import {
  CUSTOM_PALETTE,
  DEFAULT_PALETTE,
  PALETTES,
  SKY_PALETTE,
  adoptCustomPaletteState,
  adoptPaletteState,
  commitFestiveEffects,
  commitPaletteHues,
  getSeasonalThemes,
  hasSeasonalSnapshot,
  isSilentAppearanceSync,
  readPaletteBeforeLimited,
  readSeasonalSeen,
  subscribeAppearance,
  syncFestiveEffects,
  syncSeasonalCookies,
  type PaletteId,
} from './appearance';
import {
  formatSeasonalSeen,
  isLimitedPaletteId,
  parseSeasonalSeen,
  resolveEffectivePalette,
  validNonLimitedPalette,
} from './seasonalThemes';
import { isPaletteHues, parseAccent, parseCustomSpec, type AccentChoice, type PaletteHues } from './paletteSpec';
import {
  DEFAULT_PRIVACY_UNLOCK_SECONDS,
  MAIN_FOLDER_NAME,
  NO_DEFAULT_FOLDER,
  parseUnlockSeconds,
  type DefaultFolder,
} from './favorites';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** What a change needs beyond its own storage: the browsing cookie, or the request lines. */
export type SettingEffect = 'browsing' | 'lines';

type CloudObject = Record<string, unknown>;
type AccountRecord = Partial<
  Pick<MeUser, 'id' | 'username' | 'birthday' | 'settings' | 'settings_revision' | 'developer_access'>
>;

export interface SyncedSetting<T> {
  id: string;
  /** The keys it owns in the account's settings object. */
  cloudKeys: readonly string[];
  /** The value with nothing stored — also every server render's value. */
  fallback: T;
  /**
   * `device`: how this device browses; kept through signing out, filled into the account's copy
   * when the account lacks it. `account`: a fact about the account; reset on signing out, written
   * only when changed here.
   */
  scope: 'device' | 'account';
  read(): T;
  /** Store on this device. No events: the engine publishes once per batch. */
  write(value: T): void;
  /** The account's value, or `undefined` for "the account says nothing usable". */
  fromCloud(settings: CloudObject, account: AccountRecord): T | undefined;
  toCloud(value: T, base: CloudObject): CloudObject;
  equals(a: T, b: T): boolean;
  effects?: readonly SettingEffect[];
  /** A cookie it is mirrored into, for a first paint that depends on it (`StoredOptions.cookie`). */
  cookie?: string;
}

// ---------------------------------------------------------------------------
// Storage helpers
// ---------------------------------------------------------------------------

function readStored(key: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

const COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

/**
 * Mirror a setting for the *next* document, so the server can paint with it; `null` clears it (the
 * fallback needs no cookie). Cookies blocked, only a cold load's first paint falls back.
 */
function mirrorCookie(name: string, value: string | null) {
  if (typeof document === 'undefined') return;
  try {
    document.cookie =
      value === null
        ? `${name}=;path=/;max-age=0;samesite=lax`
        : `${name}=${encodeURIComponent(value)};path=/;max-age=${COOKIE_MAX_AGE};samesite=lax`;
  } catch {
    /* The live setting still governs every render after the first. */
  }
}

function writeStored(key: string, value: string | null) {
  if (typeof window === 'undefined') return;
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* Storage can be disabled: the value holds for this page, and the account keeps its copy. */
  }
}

function cloudBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function same<T>(a: T, b: T): boolean {
  return a === b;
}

interface StoredOptions {
  scope?: 'device' | 'account';
  effects?: readonly SettingEffect[];
  /**
   * A `COOKIE_KEYS` name the value is mirrored into on every install — a change, the account's copy
   * adopted, the reset on signing out — and once when the sync starts, for a device that stored it
   * before the mirror existed: for a server render that has to draw what the screen will show.
   */
  cookie?: string;
}

/** A switch kept in `localStorage` as `"true"` / `"false"`. */
export function storedBoolean(
  id: string,
  storageKey: string,
  fallback: boolean,
  { scope = 'device', effects, cookie }: StoredOptions = {},
): SyncedSetting<boolean> {
  return {
    id,
    cloudKeys: [id],
    fallback,
    scope,
    effects,
    cookie,
    read: () => {
      const raw = readStored(storageKey);
      return raw === 'true' ? true : raw === 'false' ? false : fallback;
    },
    write: (value) => {
      writeStored(storageKey, scope === 'account' && value === fallback ? null : String(value));
      if (cookie) mirrorCookie(cookie, value === fallback ? null : String(value));
    },
    fromCloud: (settings) => {
      const value = cloudBoolean(settings[id]);
      if (value !== undefined) return value;
      /* An account setting the account has never stored is the backend's default, not whatever
         this device last held — which may be another account's. */
      return scope === 'account' ? fallback : undefined;
    },
    toCloud: (value) => ({ [id]: value }),
    equals: same,
  };
}

/** One of a fixed set of strings, normalised the same way on the way in from either side. */
export function storedChoice(
  id: string,
  storageKey: string,
  fallback: string,
  parse: (raw: unknown) => string | undefined,
  { scope = 'device', effects }: StoredOptions = {},
): SyncedSetting<string> {
  return {
    id,
    cloudKeys: [id],
    fallback,
    scope,
    effects,
    read: () => parse(readStored(storageKey)) ?? fallback,
    write: (value) => writeStored(storageKey, value),
    fromCloud: (settings) => parse(settings[id]) ?? (scope === 'account' ? fallback : undefined),
    toCloud: (value) => ({ [id]: value }),
    equals: same,
  };
}

// ---------------------------------------------------------------------------
// The content filter's gate
// ---------------------------------------------------------------------------

/** 中等限制 (spoilers) is for accounts whose saved birthday makes them at least this old. */
export const SPOILERS_MIN_AGE = 16;

const DAY_OFFSET_MS = 8 * 60 * 60 * 1000;

/**
 * Whole years since a `YYYY-MM-DD` birthday, on the Beijing calendar (the one the backend's dates
 * and every date this app prints are on), or `null` when it is not a real date.
 */
export function ageFrom(birthday: unknown, now: number = Date.now()): number | null {
  if (typeof birthday !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(birthday.trim());
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  const today = new Date(now + DAY_OFFSET_MS);
  let age = today.getUTCFullYear() - year;
  const months = today.getUTCMonth() + 1 - month;
  if (months < 0 || (months === 0 && today.getUTCDate() < day)) age -= 1;
  return age;
}

/** Today on the Beijing calendar as `YYYY-MM-DD` — a birthday field's `max`. */
export function todayOnBeijingCalendar(now: number = Date.now()): string {
  return new Date(now + DAY_OFFSET_MS).toISOString().slice(0, 10);
}

/** Whether this device has developer mode on — the one thing that makes 开发者模式 selectable. */
export function developerModeEnabled(): boolean {
  return readStored(LS_KEYS.developer) === 'true';
}

/**
 * Why 中等限制 cannot be chosen right now, or `null` when it can. `account` is the saved record:
 * a birthday typed into the profile editor and not yet saved unlocks nothing.
 */
export function spoilersBlockedBy(account: AccountRecord | null): 'signed-out' | 'no-birthday' | 'too-young' | null {
  if (!account) return 'signed-out';
  const age = ageFrom(account.birthday);
  if (age === null) return 'no-birthday';
  return age < SPOILERS_MIN_AGE ? 'too-young' : null;
}

/**
 * The filter a device may actually use: 中等限制 needs a saved birthday of at least
 * `SPOILERS_MIN_AGE`, and the developer filter needs a signed-in account with active developer
 * access, so a flag left behind by an earlier session can never let a signed-out visitor keep it.
 */
export function gatedContentFilter(
  value: string,
  account: AccountRecord | null,
  developer = developerModeEnabled(),
): string {
  if (value === 'spoilers' && spoilersBlockedBy(account) !== null) return 'safe';
  if (value === 'developer' && (!account || !developer)) return 'safe';
  return value;
}

/** A full account record — a sign-in response carries only tokens until `GET /me` lands. */
const isFullRecord = (account: AccountRecord | null) => !account || 'birthday' in account;

// ---------------------------------------------------------------------------
// The registry
// ---------------------------------------------------------------------------

const BUILT_IN_PALETTES: readonly string[] = [...PALETTES.map((palette) => palette.id), SKY_PALETTE];

interface PaletteChoice {
  id: PaletteId;
  seed: string | null;
  /** The custom palette's 副色相 — `null` for 自动, and for a built-in theme (unless carried for `beforeLimited: 'custom'`). */
  accent: AccentChoice;
  /** Non-limited palette remembered prior to switching into a seasonal limited-edition theme. */
  beforeLimited: PaletteId | null;
  /** Compact ASCII seasonal epoch record (`id=autoStart|apply|restore`, `''` when empty). */
  seasonalSeen: string;
}

function seedOf(value: unknown): string | null {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : null;
}

/**
 * 主题配色 (`theme`): built-in palette ids or `custom` plus `themeCustomSeed`,
 * `themeCustomAccent` (`null` for 自动, written out so an older choice cannot ride through a
 * change back to 自动), and seasonal restoration/epoch metadata (`themeBeforeLimited`,
 * `themeSeasonalSeen`). `cloudKeys` stays `['theme']` so accounts with no seasonal metadata never
 * force redundant palette writes on unrelated toggles.
 *
 * 配色方案 travels beside it (`paletteHuesSetting`), as part of what "my theme" means. The other
 * four appearance preferences stay on the device: they describe the screen (its lighting, its
 * motion budget), not the person.
 */
let paletteVersion = 0;
const paletteSetting: SyncedSetting<PaletteChoice> = {
  id: 'palette',
  cloudKeys: ['theme'],
  fallback: { id: DEFAULT_PALETTE, seed: null, accent: null, beforeLimited: null, seasonalSeen: '' },
  scope: 'device',
  /* The *stored* choice, not the attribute in force: restoring a custom palette whose cookie was
     lost (`recoverCustomPalette`) changes what is painted, not what was chosen, and must not read
     as a change to send. */
  read: () => {
    const stored = readStored(LS_KEYS.palette);
    const spec = parseCustomSpec(readStored(LS_KEYS.paletteCustom));
    const seasonalSeen = readSeasonalSeen();
    if (stored === CUSTOM_PALETTE && spec) {
      return { id: CUSTOM_PALETTE, seed: spec.seed, accent: spec.accent, beforeLimited: null, seasonalSeen };
    }
    const id = stored && BUILT_IN_PALETTES.includes(stored) ? (stored as PaletteId) : DEFAULT_PALETTE;
    const beforeLimited = isLimitedPaletteId(id) ? readPaletteBeforeLimited() : null;
    const carryCustom = beforeLimited === CUSTOM_PALETTE && spec !== null;
    return {
      id,
      seed: carryCustom ? spec.seed : null,
      accent: carryCustom ? spec.accent : null,
      beforeLimited,
      seasonalSeen,
    };
  },
  write: (value) => {
    const version = ++paletteVersion;
    const token = readToken();
    if (value.id !== CUSTOM_PALETTE) {
      adopting(() =>
        adoptPaletteState({
          id: value.id,
          beforeLimited: value.beforeLimited,
          seasonalSeen: value.seasonalSeen,
          customSpec:
            value.beforeLimited === CUSTOM_PALETTE && value.seed ? { seed: value.seed, accent: value.accent } : null,
        }),
      );
      return;
    }
    const seed = value.seed;
    if (!seed) return;
    const asked = Date.now();
    void import('./paletteLazy')
      .then(({ resolveCustomPalette }) => resolveCustomPalette({ seed, accent: value.accent }))
      .then((install) => {
        /* The user picked something else while the recipe was on its way: theirs is newer. */
        if (!install || version !== paletteVersion || readToken() !== token || (changedAt.get('palette') ?? 0) >= asked)
          return;
        adopting(() => adoptCustomPaletteState(install, value.seasonalSeen));
      })
      .catch(() => {
        /* The recipe chunk failed; the palette on screen stays, as it would have anyway. */
      });
  },
  fromCloud: (settings) => {
    const theme = settings.theme;
    const cloudSeed = seedOf(settings.themeCustomSeed);
    const cloudAccent = parseAccent(settings.themeCustomAccent) ?? null;
    const hasValidCustom = cloudSeed !== null;
    if (theme === CUSTOM_PALETTE) {
      if (!hasValidCustom) return undefined;
    } else if (typeof theme !== 'string' || !BUILT_IN_PALETTES.includes(theme)) {
      return undefined;
    }
    const rawBefore = typeof settings.themeBeforeLimited === 'string' ? settings.themeBeforeLimited : null;
    const rawSeen = typeof settings.themeSeasonalSeen === 'string' ? settings.themeSeasonalSeen : null;
    if (hasSeasonalSnapshot()) {
      const resolved = resolveEffectivePalette({
        storedPalette: theme,
        storedBefore: rawBefore,
        hasValidCustom,
        seen: rawSeen,
        themes: getSeasonalThemes(),
      });
      const carryCustom =
        hasValidCustom && (resolved.palette === CUSTOM_PALETTE || resolved.beforeLimited === CUSTOM_PALETTE);
      return {
        id: resolved.palette,
        seed: carryCustom ? cloudSeed : null,
        accent: carryCustom ? cloudAccent : null,
        beforeLimited: resolved.beforeLimited,
        seasonalSeen: resolved.seenRaw,
      };
    }
    const id = theme as PaletteId;
    const beforeLimited = isLimitedPaletteId(id) ? validNonLimitedPalette(rawBefore, hasValidCustom) : null;
    const seasonalSeen = formatSeasonalSeen(parseSeasonalSeen(rawSeen));
    const carryCustom = hasValidCustom && (id === CUSTOM_PALETTE || beforeLimited === CUSTOM_PALETTE);
    return {
      id,
      seed: carryCustom ? cloudSeed : null,
      accent: carryCustom ? cloudAccent : null,
      beforeLimited,
      seasonalSeen,
    };
  },
  toCloud: (value, base) => {
    const out: CloudObject =
      value.id === CUSTOM_PALETTE
        ? {
            theme: CUSTOM_PALETTE,
            themeCustomSeed: value.seed,
            themeCustomAccent: value.accent,
          }
        : { theme: value.id };
    if (value.beforeLimited !== null) {
      out.themeBeforeLimited = value.beforeLimited;
      if (
        value.beforeLimited === CUSTOM_PALETTE &&
        value.seed &&
        (seedOf(base.themeCustomSeed) !== value.seed || (parseAccent(base.themeCustomAccent) ?? null) !== value.accent)
      ) {
        out.themeCustomSeed = value.seed;
        out.themeCustomAccent = value.accent;
      }
    } else if ('themeBeforeLimited' in base) {
      out.themeBeforeLimited = null;
    }
    if (value.seasonalSeen !== '') {
      out.themeSeasonalSeen = value.seasonalSeen;
    } else if ('themeSeasonalSeen' in base) {
      out.themeSeasonalSeen = '';
    }
    return out;
  },
  equals: (a, b) =>
    a.id === b.id &&
    a.beforeLimited === b.beforeLimited &&
    a.seasonalSeen === b.seasonalSeen &&
    ((a.id !== CUSTOM_PALETTE && a.beforeLimited !== CUSTOM_PALETTE) || (a.seed === b.seed && a.accent === b.accent)),
};

/**
 * 配色方案 (`themeHues`): follows the account with the palette as a device value filled into an
 * account that has none.
 */
const paletteHuesSetting: SyncedSetting<PaletteHues> = {
  id: 'paletteHues',
  cloudKeys: ['themeHues'],
  fallback: 'multi',
  scope: 'device',
  read: () => (readStored(LS_KEYS.paletteHues) === 'mono' ? 'mono' : 'multi'),
  write: (value) => adopting(() => commitPaletteHues(value)),
  fromCloud: (settings) => (isPaletteHues(settings.themeHues) ? settings.themeHues : undefined),
  toCloud: (value) => ({ themeHues: value }),
  equals: (a, b) => a === b,
};

/**
 * 节日装饰与飘雪 (`themeFestiveEffects`): follows the account beside the palette and 配色方案 as
 * a device value filled into an account that lacks it. Absent or `true` keeps ornaments and snow
 * enabled; explicit `false` sets `html[data-festive='off']` and mirrors into `COOKIE_KEYS.festiveEffects`.
 */
const festiveEffectsSetting: SyncedSetting<boolean> = {
  id: 'festiveEffects',
  cloudKeys: ['themeFestiveEffects'],
  fallback: true,
  scope: 'device',
  cookie: COOKIE_KEYS.festiveEffects,
  read: () => readStored(LS_KEYS.festiveEffects) !== 'false',
  write: (value) => adopting(() => commitFestiveEffects(value)),
  fromCloud: (settings) => cloudBoolean(settings.themeFestiveEffects),
  toCloud: (value) => ({ themeFestiveEffects: value }),
  equals: same,
};

const contentFilterSetting: SyncedSetting<string> = {
  ...storedChoice(
    'contentFilter',
    LS_KEYS.contentFilter,
    'safe',
    (raw) => (raw === 'safe' || raw === 'spoilers' || raw === 'developer' ? raw : undefined),
    { effects: ['browsing'] },
  ),
  /* Content-filter gate on a restored filter: 中等限制 needs a saved birthday that makes the
     account 16, 开发者模式 needs developer mode on this device. The account's own value is left
     as it is — only a change made here writes the filter back. */
  fromCloud: (settings, account) => {
    const raw = settings.contentFilter;
    if (raw !== 'safe' && raw !== 'spoilers' && raw !== 'developer') return undefined;
    return gatedContentFilter(raw, account);
  },
};

/* Favourites. Every one is the account's: the folders are the account's, and so is the privacy
   space — a device must not carry one account's default folder or privacy switches into the next
   account's writes. */

/** 默认收藏夹 — one entry owning both keys, so the id and the name it was shown under travel together. */
const defaultFaveFolderSetting: SyncedSetting<DefaultFolder> = {
  id: 'defaultFaveFolder',
  cloudKeys: ['defaultFaveFolderId', 'defaultFaveFolderName'],
  fallback: NO_DEFAULT_FOLDER,
  scope: 'account',
  read: () => {
    const id = Number.parseInt(readStored(LS_KEYS.defaultFaveFolderId) ?? '', 10);
    const name = readStored(LS_KEYS.defaultFaveFolderName)?.trim();
    return { id: Number.isSafeInteger(id) && id > 0 ? id : 0, name: name || MAIN_FOLDER_NAME };
  },
  write: (value) => {
    writeStored(LS_KEYS.defaultFaveFolderId, value.id > 0 ? String(value.id) : null);
    writeStored(LS_KEYS.defaultFaveFolderName, value.name && value.name !== MAIN_FOLDER_NAME ? value.name : null);
  },
  fromCloud: (settings) => {
    const named = typeof settings.defaultFaveFolderName === 'string' ? settings.defaultFaveFolderName.trim() : '';
    if (settings.defaultFaveFolderId === undefined && !named) return NO_DEFAULT_FOLDER;
    const id = Number.parseInt(String(settings.defaultFaveFolderId ?? ''), 10);
    return { id: Number.isSafeInteger(id) && id > 0 ? id : 0, name: named || MAIN_FOLDER_NAME };
  },
  toCloud: (value) => ({
    defaultFaveFolderId: value.id,
    defaultFaveFolderName: value.name || MAIN_FOLDER_NAME,
  }),
  equals: (a, b) => a.id === b.id && a.name === b.name,
};

function storedLayout(value: QuickTagLayout) {
  return value.folders.length || value.placement === 'above' || value.groupOffsets || value.categories
    ? JSON.stringify(value)
    : null;
}

/** Unlike the public-folder set, the order of a shortcut list is part of its value. */
function accountList<T extends string | number>(
  id: 'tagGroupOrder' | 'searchGroupIds' | 'searchQuickTags',
  parse: (value: unknown) => T[],
): SyncedSetting<T[]> {
  return {
    id,
    cloudKeys: [id],
    scope: 'account',
    fallback: [],
    read: () => parse(parseStoredShortcut(readStored(LS_KEYS[id]))),
    write: (value) => writeStored(LS_KEYS[id], value.length ? JSON.stringify(value) : null),
    fromCloud: (settings) => parse(settings[id]),
    toCloud: (value) => ({ [id]: value }),
    equals: (a, b) => a.length === b.length && a.every((item, index) => item === b[index]),
  };
}

const searchQuickLayoutSetting: SyncedSetting<QuickTagLayout> = {
  id: 'searchQuickLayout',
  cloudKeys: ['searchQuickLayout'],
  scope: 'account',
  fallback: quickTagLayout(null),
  // Compare the stored references independently so deleting a tag also queues its layout cleanup.
  read: () => quickTagLayout(parseStoredShortcut(readStored(LS_KEYS.searchQuickLayout))),
  write: (value) => writeStored(LS_KEYS.searchQuickLayout, storedLayout(value)),
  fromCloud: (settings) =>
    quickTagLayout(settings.searchQuickLayout, quickTags(settings.searchQuickTags), groupIds(settings.searchGroupIds)),
  toCloud: (value) => ({ searchQuickLayout: value }),
  equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
};

function folderIdsOf(value: unknown): number[] | null | undefined {
  if (value === null) return null;
  if (!Array.isArray(value)) return undefined;
  return [...new Set(value.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0))];
}

/** 在个人主页公开 — the folders a profile lists; `null` is every one. */
const publicFaveFoldersSetting: SyncedSetting<number[] | null> = {
  id: 'publicFaveFolderIds',
  cloudKeys: ['publicFaveFolderIds'],
  fallback: null,
  scope: 'account',
  read: () => {
    try {
      return folderIdsOf(JSON.parse(readStored(LS_KEYS.publicFaveFolderIds) ?? 'null')) ?? null;
    } catch {
      return null;
    }
  },
  write: (value) => writeStored(LS_KEYS.publicFaveFolderIds, value === null ? null : JSON.stringify(value)),
  fromCloud: (settings) => folderIdsOf(settings.publicFaveFolderIds) ?? null,
  toCloud: (value) => ({ publicFaveFolderIds: value }),
  equals: (a, b) => a === b || (a !== null && b !== null && a.length === b.length && a.every((id) => b.includes(id))),
};

/** 解锁时长 — how long the privacy space stays unlocked once left. */
const privacyUnlockSetting: SyncedSetting<number> = {
  id: 'privacyUnlockDurationSeconds',
  cloudKeys: ['privacyUnlockDurationSeconds'],
  fallback: DEFAULT_PRIVACY_UNLOCK_SECONDS,
  scope: 'account',
  read: () => parseUnlockSeconds(readStored(LS_KEYS.privacyUnlockSeconds)) ?? DEFAULT_PRIVACY_UNLOCK_SECONDS,
  write: (value) =>
    writeStored(LS_KEYS.privacyUnlockSeconds, value === DEFAULT_PRIVACY_UNLOCK_SECONDS ? null : String(value)),
  fromCloud: (settings) => parseUnlockSeconds(settings.privacyUnlockDurationSeconds) ?? DEFAULT_PRIVACY_UNLOCK_SECONDS,
  toCloud: (value) => ({ privacyUnlockDurationSeconds: value }),
  equals: same,
};

/** 图片详情页样式: `stacked` (上下布局, default) or `split` (左右分栏). */
export type DetailLayout = 'stacked' | 'split';

export function parseDetailLayout(raw: unknown): DetailLayout | undefined {
  return raw === 'stacked' || raw === 'split' ? raw : undefined;
}

function applyDetailLayoutAttribute(value: DetailLayout) {
  if (typeof document === 'undefined') return;
  if (value === 'split') document.documentElement.dataset.detailLayout = 'split';
  else delete document.documentElement.dataset.detailLayout;
}

/**
 * 图片详情页样式: mirrors into `COOKIE_KEYS.detailLayout` and `html[data-detail-layout]` so
 * direct `/pic/[id]` loads, `HeroStage` and the routed overlay share the exact geometry from
 * first paint with zero hydration mismatch.
 */
const detailLayoutSetting: SyncedSetting<DetailLayout> = {
  id: 'detailLayout',
  cloudKeys: ['detailLayout'],
  fallback: 'stacked',
  scope: 'device',
  cookie: COOKIE_KEYS.detailLayout,
  read: () => parseDetailLayout(readStored(LS_KEYS.detailLayout)) ?? 'stacked',
  write: (value) => {
    writeStored(LS_KEYS.detailLayout, value === 'stacked' ? null : value);
    mirrorCookie(COOKIE_KEYS.detailLayout, value === 'stacked' ? null : value);
    applyDetailLayoutAttribute(value);
  },
  fromCloud: (settings) => parseDetailLayout(settings.detailLayout),
  toCloud: (value) => ({ detailLayout: value }),
  equals: same,
};

function applyDetailMobileStepAttribute(enabled: boolean) {
  if (typeof document === 'undefined') return;
  if (!enabled) document.documentElement.dataset.detailMobileStep = 'off';
  else delete document.documentElement.dataset.detailMobileStep;
}

/**
 * 窄屏详情页左右切换按钮: mirrors into `COOKIE_KEYS.detailMobileStepButtons` and
 * `html[data-detail-mobile-step='off']` so `HeroStage` and the routed overlay share the same
 * shifted-up narrow-screen geometry from first paint with zero hydration mismatch.
 */
const detailMobileStepButtonsSetting: SyncedSetting<boolean> = {
  id: 'detailMobileStepButtons',
  cloudKeys: ['detailMobileStepButtons'],
  fallback: true,
  scope: 'device',
  cookie: COOKIE_KEYS.detailMobileStepButtons,
  read: () => readStored(LS_KEYS.detailMobileStepButtons) !== 'false',
  write: (value) => {
    writeStored(LS_KEYS.detailMobileStepButtons, value ? null : 'false');
    mirrorCookie(COOKIE_KEYS.detailMobileStepButtons, value ? null : 'false');
    applyDetailMobileStepAttribute(value);
  },
  fromCloud: (settings) => cloudBoolean(settings.detailMobileStepButtons),
  toCloud: (value) => ({ detailMobileStepButtons: value }),
  equals: same,
};

// Existing cloud preferences and pending writes use this identifier.
export const API_RELAY_SETTING = 'useHongKongRelay';

/**
 * Every synced setting, including the mascot's device preferences and entrance motion
 * (which uses the entrance-motion store and cookie).
 */
export const SYNCED_SETTINGS: readonly SyncedSetting<unknown>[] = [
  ...mascotSettings,
  contentFilterSetting,
  storedBoolean('showSidebarContentFilter', LS_KEYS.showSidebarContentFilter, true),
  storedBoolean('banAnthro', LS_KEYS.banAnthro, false, { effects: ['browsing'] }),
  storedBoolean('banDiscomfort', LS_KEYS.banDiscomfort, true, { effects: ['browsing'] }),
  storedBoolean('onlyPony', LS_KEYS.onlyPony, false, { effects: ['browsing'] }),
  storedBoolean('showTagCounts', LS_KEYS.showTagCounts, false),
  storedBoolean('showChineseTags', LS_KEYS.showChineseTags, true),
  storedBoolean('semanticSearch', LS_KEYS.semanticSearch, true),
  accountList('tagGroupOrder', groupIds),
  accountList('searchGroupIds', groupIds),
  accountList('searchQuickTags', quickTags),
  searchQuickLayoutSetting,
  detailLayoutSetting,
  storedBoolean('detailMobilePullDismiss', LS_KEYS.detailMobilePullDismiss, true),
  storedBoolean('detailMobileSwipeStep', LS_KEYS.detailMobileSwipeStep, true),
  detailMobileStepButtonsSetting,
  storedChoice(
    'defaultHomeSort',
    LS_KEYS.homeSort,
    'created_at',
    (raw) => (typeof raw === 'string' && raw ? parseSortField(raw) : undefined),
    { effects: ['browsing'] },
  ),
  storedChoice('defaultSearchSort', LS_KEYS.searchSort, 'created_at', (raw) =>
    typeof raw === 'string' && raw ? defaultSearchSort(raw) : undefined,
  ),
  storedBoolean(API_RELAY_SETTING, LS_KEYS.useApiRelay, true, { effects: ['lines'] }),
  paletteSetting,
  paletteHuesSetting,
  festiveEffectsSetting,
  storedBoolean('showUploads', LS_KEYS.showUploads, true, { scope: 'account' }),
  storedBoolean('showFaves', LS_KEYS.showFaves, true, { scope: 'account' }),
  storedBoolean('showPosts', LS_KEYS.showPosts, true, { scope: 'account' }),
  storedBoolean('showComments', LS_KEYS.showComments, true, { scope: 'account' }),
  storedBoolean('hideIpLocation', LS_KEYS.hideIpLocation, false, { scope: 'account' }),
  /* The backend reads these two itself (both default to on, `preferences::save`). */
  storedBoolean('emailNotifMessage', LS_KEYS.emailNotifMessage, true, { scope: 'account' }),
  storedBoolean('emailNotifReply', LS_KEYS.emailNotifReply, true, { scope: 'account' }),
  storedBoolean('defaultFaveToMain', LS_KEYS.defaultFaveToMain, true, { scope: 'account' }),
  defaultFaveFolderSetting,
  publicFaveFoldersSetting,
  storedBoolean('showPrivacyFaves', LS_KEYS.showPrivacyFaves, false, {
    scope: 'account',
    cookie: COOKIE_KEYS.showPrivacyFaves,
  }),
  storedBoolean('autoPrivacyFaves', LS_KEYS.autoPrivacyFaves, true, { scope: 'account' }),
  privacyUnlockSetting,
];

/** The ids `SYNCED_SETTINGS` holds, with the value each one carries. */
export interface SyncedValues {
  contentFilter: string;
  showSidebarContentFilter: boolean;
  banAnthro: boolean;
  banDiscomfort: boolean;
  onlyPony: boolean;
  showTagCounts: boolean;
  showChineseTags: boolean;
  semanticSearch: boolean;
  tagGroupOrder: number[];
  searchGroupIds: number[];
  searchQuickTags: string[];
  searchQuickLayout: QuickTagLayout;
  detailLayout: DetailLayout;
  detailMobilePullDismiss: boolean;
  detailMobileSwipeStep: boolean;
  detailMobileStepButtons: boolean;
  defaultHomeSort: string;
  defaultSearchSort: string;
  [API_RELAY_SETTING]: boolean;
  palette: PaletteChoice;
  paletteHues: PaletteHues;
  festiveEffects: boolean;
  showUploads: boolean;
  showFaves: boolean;
  showPosts: boolean;
  showComments: boolean;
  hideIpLocation: boolean;
  emailNotifMessage: boolean;
  emailNotifReply: boolean;
  defaultFaveToMain: boolean;
  defaultFaveFolder: DefaultFolder;
  publicFaveFolderIds: number[] | null;
  showPrivacyFaves: boolean;
  autoPrivacyFaves: boolean;
  privacyUnlockDurationSeconds: number;
}
export type SyncedId = keyof SyncedValues;

function entryOf<K extends SyncedId>(id: K): SyncedSetting<SyncedValues[K]> {
  const entry = SYNCED_SETTINGS.find((candidate) => candidate.id === id);
  if (!entry) throw new Error(`Unknown synced setting: ${id}`);
  return entry as unknown as SyncedSetting<SyncedValues[K]>;
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

/** How long a debounced write waits for the next toggle. */
const WRITE_DELAY_MS = 600;
/** A cloud copy older than this is read again before it becomes the base of a write. */
const BASE_MAX_AGE_MS = 60_000;
const RETRY_BASE_MS = 15_000;
const RETRY_MAX_MS = 5 * 60_000;

export interface SettingsSyncBridge {
  /** Read the account again, bypassing the cache; `adoptCloudSettings` runs on its answer. */
  refreshSession(token: string): Promise<unknown>;
  /** Our own write landed: the cached account now carries this settings object. */
  writeSession(token: string, settings: CloudObject): void;
  /** The browsing fingerprint's inputs moved: mirror the cookie the server keys its feed on. */
  afterBrowsingChange(): void;
}

let bridge: SettingsSyncBridge | null = null;

/** The session the state below belongs to. */
let session: { token: string; account: string } | null = null;
/** The account's latest cloud copy: its settings, and when the read that produced it started. */
let base: {
  token: string;
  settings: CloudObject;
  revision: number;
  startedAt: number;
  at: number;
} | null = null;
/** A copy from a read sent before this moment predates another tab's change: never fresh. */
let baseStaleBefore = 0;
/** When each setting last changed on this device, confirmed or not. */
const changedAt = new Map<string, number>();
/** Changes the account has not confirmed: id → when it was made. Persisted per account. */
let pending = new Map<string, number>();

export type SettingsSyncState = 'idle' | 'saving' | 'failed';
let state: SettingsSyncState = 'idle';
let failures = 0;
let flushing = false;
let flushAgain = false;
let timer: ReturnType<typeof setTimeout> | null = null;
const stateListeners = new Set<() => void>();

/**
 * The palette and 配色方案 are written by their own module (`changePalette` / `changePaletteHues`,
 * through the theme wipe), so a change made here is seen through `lib/appearance`'s subscription:
 * a stored choice that differs from the last one seen is a change to send — unless this engine is
 * the one adopting it.
 */
const APPEARANCE_ENTRIES = [
  paletteSetting,
  paletteHuesSetting,
  festiveEffectsSetting,
] as readonly SyncedSetting<unknown>[];
const lastSeen = new Map<string, unknown>();
let adoptingAppearance = false;

function rememberAppearance() {
  for (const entry of APPEARANCE_ENTRIES) lastSeen.set(entry.id, entry.read());
}

function adopting(commit: () => void) {
  adoptingAppearance = true;
  try {
    commit();
  } finally {
    adoptingAppearance = false;
    rememberAppearance();
  }
}

function appearanceMaybeChanged() {
  if (adoptingAppearance) return;
  if (isSilentAppearanceSync()) {
    rememberAppearance();
    return;
  }
  for (const entry of APPEARANCE_ENTRIES) {
    const now = entry.read();
    if (lastSeen.has(entry.id) && entry.equals(now, lastSeen.get(entry.id))) continue;
    lastSeen.set(entry.id, now);
    markChanged(entry.id);
  }
}

type Notifier = (message: string) => void;
let notifier: Notifier = (message) => {
  showToast(message, 'warning');
};

/** One notice per run of failures — the settings screen also shows it where the change was made. */
export const SYNC_FAILED_MESSAGE = '设置已保存在本设备，同步到账号失败';

/** For tests, and for a screen that wants to own the notice. */
export function setSettingsSyncNotifier(next: Notifier) {
  notifier = next;
}

function setState(next: SettingsSyncState) {
  if (state === next) return;
  state = next;
  for (const listener of stateListeners) listener();
}

function accountOf(user: StoredUserInfo): string {
  const id = user.id ?? user.username;
  return typeof id === 'string' || typeof id === 'number' ? String(id) : '';
}

function loadPending(account: string): Map<string, number> {
  return parsePending(readStored(LS_KEYS.settingsSyncPending), account);
}

/** A persisted pending record, as the map it holds for `account` (empty for another account's). */
function parsePending(raw: string | null | undefined, account: string): Map<string, number> {
  try {
    const record: unknown = JSON.parse(raw ?? 'null');
    if (!record || typeof record !== 'object') return new Map();
    const { account: owner, pending: entries } = record as { account?: unknown; pending?: unknown };
    if (owner !== account || !entries || typeof entries !== 'object') return new Map();
    const known = new Set(SYNCED_SETTINGS.map((entry) => entry.id));
    return new Map(
      Object.entries(entries as Record<string, unknown>).filter(
        (pair): pair is [string, number] => known.has(pair[0]) && typeof pair[1] === 'number',
      ),
    );
  } catch {
    return new Map();
  }
}

/**
 * Every unconfirmed change this browser holds for the session's account: this tab's, and those
 * another tab persisted. The record is shared by every tab (one `localStorage`), and so are the
 * values it names — a change made in one tab is this tab's stored value too. Each tab used to
 * treat the record as its own: persisting overwrote the other tab's entries, an account read here
 * adopted the cloud's old value over a change the other tab had not written yet, and a write here
 * sent the stale cloud copy of it (review P2-F1). Newest timestamp wins per id.
 */
function allPending(): Map<string, number> {
  const merged = session ? loadPending(session.account) : new Map<string, number>();
  for (const [id, at] of pending) if ((merged.get(id) ?? 0) < at) merged.set(id, at);
  return merged;
}

/**
 * Write the shared record: what is stored, merged with this tab's map, minus `confirmed` — the
 * entries a write just carried, each dropped only if nothing newer replaced it meanwhile.
 */
function persistPending(confirmed?: ReadonlyMap<string, number>) {
  if (!session) {
    writeStored(LS_KEYS.settingsSyncPending, null);
    return;
  }
  const merged = allPending();
  if (confirmed) {
    for (const [id, at] of confirmed) if ((merged.get(id) ?? Number.POSITIVE_INFINITY) <= at) merged.delete(id);
  }
  writeStored(
    LS_KEYS.settingsSyncPending,
    merged.size ? JSON.stringify({ account: session.account, pending: Object.fromEntries(merged) }) : null,
  );
}

/**
 * Another tab changed the shared record: those settings moved under this tab, so an account read
 * that started before now cannot speak for them (the same rule as a change made here), and the
 * cloud copy this tab holds may predate the other tab's write — the next write reads it again.
 */
function pendingChangedElsewhere(oldValue: string | null, newValue: string | null) {
  if (!session) return;
  const before = parsePending(oldValue, session.account);
  const after = parsePending(newValue, session.account);
  const now = Date.now();
  let touched = false;
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    if (before.get(id) === after.get(id)) continue;
    changedAt.set(id, now);
    touched = true;
  }
  if (!touched) return;
  baseStaleBefore = now;
  if (base) base = { ...base, at: 0 };
  /* Review P5-F1: another tab's write carried this tab's change. That tab only drops an entry
     from the shared record once a write that sent it — the stored value at or after its time —
     was acknowledged (`persistPending(sent)`), so an entry that left the record holding this
     tab's timestamp or a newer one is confirmed here too. Kept, it held 有设置尚未同步到账号 on
     screen until the backoff (up to five minutes) ran out, re-sent a confirmed value, and put
     the entry back into the shared record on this tab's next change. Only a record that is gone
     or still names this account counts: a record re-keyed for a renamed or another account says
     nothing about these entries. */
  if (newValue !== null && !recordOwnedBy(newValue, session.account)) return;
  let confirmed = false;
  for (const [id, at] of before) {
    if (after.has(id)) continue;
    const mine = pending.get(id);
    if (mine === undefined || mine > at) continue;
    pending.delete(id);
    confirmed = true;
  }
  if (!confirmed || pending.size > 0) return;
  clearTimer();
  failures = 0;
  if (!flushing) setState('idle');
}

/** Whether a persisted pending record belongs to `account` (an unreadable one does not). */
function recordOwnedBy(raw: string, account: string): boolean {
  try {
    const record: unknown = JSON.parse(raw);
    return Boolean(record && typeof record === 'object' && (record as { account?: unknown }).account === account);
  } catch {
    return false;
  }
}

function clearTimer() {
  if (timer !== null) clearTimeout(timer);
  timer = null;
}

/** Tell every reader once: storage-backed readers listen for this event, the fingerprint too. */
function publish(effects: Iterable<SettingEffect>) {
  const needed = new Set(effects);
  if (needed.has('lines')) syncLinePrefs();
  if (needed.has('browsing')) bridge?.afterBrowsingChange();
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('settings_updated'));
}

/**
 * Put the content filter back inside its gate: signing out drops 中等限制, and so does a saved
 * birthday that no longer allows it. Returns whether anything changed; the caller publishes.
 */
function gateLocalContentFilter(account: AccountRecord | null): boolean {
  if (!isFullRecord(account)) return false;
  const current = contentFilterSetting.read();
  const allowed = gatedContentFilter(current, account);
  if (allowed === current) return false;
  contentFilterSetting.write(allowed);
  return true;
}

/**
 * Re-check the content filter against the saved account — after the profile editor saves a
 * birthday, for one. Publishes when it had to change.
 */
export function enforceContentGate(account: AccountRecord | null = readUserInfo()) {
  if (gateLocalContentFilter(account)) publish(['browsing']);
}

/** The backend's word on developer mode (`developer_access.active`), mirrored locally. */
function mirrorDeveloperState(value: unknown): boolean {
  const on = cloudBoolean(value);
  if (on === undefined || on === developerModeEnabled()) return false;
  writeStored(LS_KEYS.developer, on ? 'true' : null);
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('developer_mode_changed'));
  return true;
}

function developerActiveOf(user: AccountRecord): boolean | undefined {
  const access = user.developer_access;
  if (access && typeof access === 'object' && 'active' in access) {
    return cloudBoolean((access as { active?: unknown }).active);
  }
  return undefined;
}

/** The backend guarantees an object (`users.settings` is JSONB, `{}` for an account that never stored any). */
function parseSettingsObject(value: unknown): CloudObject {
  return value && typeof value === 'object' && !Array.isArray(value) ? { ...(value as CloudObject) } : {};
}

// ---------------------------------------------------------------------------
// The session
// ---------------------------------------------------------------------------

/** Follow the stored session: a new account starts clean; signing out resets account settings. */
function sessionChanged() {
  const user = readUserInfo();
  const next = user ? { token: user.token, account: accountOf(user) } : null;
  if (next?.token === session?.token) {
    /* The same session can change how it names its account: a sign-in response carries no
       `id`, so the account is its username until `GET /me` merges the id in. The pending
       record is keyed by that name, and a reload — which starts from the id — used to drop every
       change still unconfirmed under the username (review P2-F2). Carry them across. */
    if (next && session && next.account !== session.account) {
      const stored = loadPending(session.account);
      session = next;
      for (const [id, at] of stored) if ((pending.get(id) ?? 0) < at) pending.set(id, at);
      persistPending();
    }
    /* Same session, a new record (a profile save, the shell's merge): the gate may have moved. */
    enforceContentGate(user);
    return;
  }
  clearTimer();
  paletteVersion += 1;
  flushAgain = false;
  base = null;
  changedAt.clear();
  failures = 0;
  setState('idle');
  const previous = session;
  session = next;
  if (previous && previous.account !== next?.account) {
    /* The previous account's unconfirmed changes leave with it. */
    pending = new Map();
    writeStored(LS_KEYS.settingsSyncPending, null);
  }
  pending = next ? loadPending(next.account) : new Map();
  const effects = new Set<SettingEffect>();
  if (!next) {
    /* Developer mode is the account's, not the device's: the backend grants it per account
       (`developer_access.active`), and a signed-out visitor is not a developer. The gate below
       then puts the filter back to 完全安全. */
    mirrorDeveloperState(false);
    for (const entry of SYNCED_SETTINGS) {
      if (entry.scope !== 'account' || entry.equals(entry.read(), entry.fallback)) continue;
      entry.write(entry.fallback);
      entry.effects?.forEach((effect) => effects.add(effect));
    }
  }
  const gated = gateLocalContentFilter(user);
  if (gated) effects.add('browsing');
  if (gated || effects.size || !next) publish(effects);
}

/**
 * The account's settings, as a read of it answered. `startedAt` is when that read was *sent* — a
 * change made after it is newer than anything it can say.
 */
export function adoptCloudSettings(token: string, user: AccountRecord, startedAt: number) {
  if (typeof window === 'undefined' || readToken() !== token) return;
  if (session?.token !== token) sessionChanged();
  /* A record with no `settings` field at all says nothing about them — unlike `null`, which is
     an account that has never stored any. Writing on top of "nothing" would erase every key this
     app does not manage, so without a copy there is no base, and a write waits for one. */
  if (!('settings' in user)) return;
  const settings = parseSettingsObject(user.settings);
  const revision = typeof user.settings_revision === 'number' ? user.settings_revision : 0;
  const firstRead = base?.token !== token;
  base = { token, settings, revision, startedAt, at: startedAt < baseStaleBefore ? 0 : Date.now() };
  paletteVersion += 1;
  const effects = new Set<SettingEffect>();
  let changed = mirrorDeveloperState(developerActiveOf(user));
  const unconfirmed = allPending();
  for (const entry of SYNCED_SETTINGS) {
    if (unconfirmed.has(entry.id) || (changedAt.get(entry.id) ?? 0) >= startedAt) continue;
    const next = entry.fromCloud(settings, user);
    if (next === undefined || entry.equals(next, entry.read())) continue;
    entry.write(next);
    changed = true;
    entry.effects?.forEach((effect) => effects.add(effect));
  }
  if (gateLocalContentFilter(user)) {
    changed = true;
    effects.add('browsing');
  }
  if (firstRead || changed) publish(effects);
  if (pending.size) schedule(0);
}

// ---------------------------------------------------------------------------
// Local changes and the write
// ---------------------------------------------------------------------------

function markChanged(id: string) {
  const now = Date.now();
  changedAt.set(id, now);
  if (!session || readToken() !== session.token) return;
  pending.set(id, now);
  persistPending();
  schedule(WRITE_DELAY_MS);
}

/** Read the current value at event time, e.g. after a deletion has been acknowledged. */
export function readSyncedSetting<K extends SyncedId>(id: K): SyncedValues[K] {
  return entryOf(id).read();
}

type ShortcutSetting = 'searchQuickTags' | 'searchGroupIds' | 'searchQuickLayout' | 'tagGroupOrder';

/** Undo completed storage writes on a quota error. Publish and queue only a complete edit. */
export function writeShortcutStorage(entries: [string, string | null][]): boolean {
  const undo: [string, string | null][] = [];
  try {
    for (const [key, value] of entries) {
      const previous = localStorage.getItem(key);
      if (previous === value) continue;
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
      undo.push([key, previous]);
    }
    return true;
  } catch {
    for (const [key, value] of undo.reverse()) writeStored(key, value);
    return false;
  }
}

/** A change from /tag-groups must also remove stale folder references and offsets. */
export function changeShortcutSettings(patch: Partial<Pick<SyncedValues, ShortcutSetting>>): boolean {
  if (patch.searchGroupIds && !patch.searchQuickLayout) {
    const layout = searchQuickLayoutSetting.read();
    if (layout.groupOffsets || layout.folders.some((folder) => folder.groupIds?.length)) {
      const before = new Set(readSyncedSetting('searchGroupIds'));
      const tags = patch.searchQuickTags ?? readSyncedSetting('searchQuickTags');
      if (layout.groupOffsets) {
        for (const pin of patch.searchGroupIds) if (!before.has(pin)) layout.groupOffsets[pin] = tags.length;
      }
      patch = { ...patch, searchQuickLayout: quickTagLayout(layout, tags, patch.searchGroupIds) };
    }
  }
  const dirty: ShortcutSetting[] = [];
  const entries: [string, string | null][] = [];
  for (const id of Object.keys(patch) as ShortcutSetting[]) {
    const value = patch[id];
    if (value === undefined || entryOf(id).equals(value, readSyncedSetting(id))) continue;
    dirty.push(id);
    const encoded = Array.isArray(value) ? (value.length ? JSON.stringify(value) : null) : storedLayout(value);
    entries.push([LS_KEYS[id], encoded]);
  }
  if (!dirty.length) return true;
  if (!writeShortcutStorage(entries)) return false;
  for (const id of dirty) markChanged(id);
  publish([]);
  return true;
}

/** Change a synced setting on this device and queue it for the account. */
export function changeSyncedSetting<K extends SyncedId>(id: K, value: SyncedValues[K]) {
  if (id === 'searchGroupIds') {
    changeShortcutSettings({ searchGroupIds: groupIds(value) });
    return;
  }
  const entry = entryOf(id);
  if (entry.equals(value, entry.read())) return;
  entry.write(value);
  markChanged(id);
  publish(entry.effects ?? []);
}

function schedule(delay: number) {
  if (flushing) {
    flushAgain = true;
    return;
  }
  clearTimer();
  timer = setTimeout(() => {
    timer = null;
    void flush();
  }, delay);
}

/** The object a write sends: the base, the changes made here, and device values the account lacks. */
function composePayload(settings: CloudObject, changed: ReadonlySet<string>): CloudObject {
  const payload: CloudObject = { ...settings };
  for (const entry of SYNCED_SETTINGS) {
    const lacking = entry.scope === 'device' && entry.cloudKeys.some((key) => !(key in settings));
    if (!changed.has(entry.id) && !lacking) continue;
    Object.assign(payload, entry.toCloud(entry.read(), settings));
  }
  return payload;
}

async function flush() {
  const token = session?.token;
  if (!token || readToken() !== token || pending.size === 0) {
    if (pending.size === 0) setState('idle');
    return;
  }
  flushing = true;
  flushAgain = false;
  setState('saving');
  try {
    if (!base || base.token !== token || Date.now() - base.at > BASE_MAX_AGE_MS) {
      await bridge?.refreshSession(token);
    }
    if (readToken() !== token) return;
    const current = base;
    if (!current || current.token !== token) throw new Error('云端设置读取失败');
    /* Another tab's unconfirmed changes ride along: their values are this tab's stored values,
       and leaving them out would send the cloud's older copy over them. */
    const sent = allPending();
    let copy = current;
    const send = (on: NonNullable<typeof base>) =>
      queueSettingsUpdate(token, () =>
        updateSettings(token, {
          settings: composePayload(on.settings, new Set(sent.keys())),
          expected_revision: on.revision,
        }),
      );
    let stored;
    try {
      stored = await send(copy);
    } catch (error) {
      /* Another device wrote meanwhile: read its copy, lay the changes over it, and send once more. */
      if (!isApiError(error) || error.code !== 'PREFERENCES_CONFLICT') throw error;
      await bridge?.refreshSession(token);
      if (readToken() !== token) return;
      if (!base || base.token !== token || base.revision === copy.revision) throw error;
      copy = base;
      stored = await send(copy);
    }
    if (readToken() !== token) return;
    for (const [id, at] of sent) if ((pending.get(id) ?? Number.POSITIVE_INFINITY) <= at) pending.delete(id);
    persistPending(sent);
    base = { ...copy, settings: stored.settings, revision: stored.revision, at: Date.now() };
    bridge?.writeSession(token, stored.settings);
    failures = 0;
    setState(pending.size ? 'saving' : 'idle');
    if (pending.size) flushAgain = true;
  } catch (error) {
    if (readToken() !== token || isAborted(error)) return;
    failures += 1;
    setState('failed');
    if (failures === 1) notifier(SYNC_FAILED_MESSAGE);
    clearTimer();
    timer = setTimeout(
      () => {
        timer = null;
        void flush();
      },
      Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (failures - 1)),
    );
  } finally {
    flushing = false;
    if (flushAgain) {
      flushAgain = false;
      if (session && readToken() === session.token && pending.size) schedule(0);
    }
  }
}

/** Try the unconfirmed changes again now — the settings screen's 重试. */
export function retrySettingsSync() {
  if (pending.size) schedule(0);
}

function retrySoon() {
  if (state === 'failed' && pending.size) schedule(0);
}

/**
 * Connect the engine to the account read (`settingsSyncBridge`, beside `sessionUser`) and start
 * following the session and the network. The shell's `SettingsSync` calls it once it mounts —
 * never a module's evaluation, which the Node suites run under stubbed globals. Returns the unbind.
 */
export function bindSettingsSync(next: SettingsSyncBridge): () => void {
  bridge = next;
  if (typeof window === 'undefined') return () => {};
  const global = globalThis as { __picponySettingsSyncUnbind?: () => void };
  /* A hot reload evaluates this module again: the previous instance's listeners must go. */
  global.__picponySettingsSyncUnbind?.();
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === LS_KEYS.userInfo) sessionChanged();
    if (event.key === LS_KEYS.settingsSyncPending) pendingChangedElsewhere(event.oldValue, event.newValue);
    if (event.key === null || event.key === LS_KEYS.detailLayout) {
      const next = detailLayoutSetting.read();
      applyDetailLayoutAttribute(next);
      mirrorCookie(COOKIE_KEYS.detailLayout, next === 'stacked' ? null : next);
    }
    if (event.key === null || event.key === LS_KEYS.detailMobileStepButtons) {
      const next = detailMobileStepButtonsSetting.read();
      applyDetailMobileStepAttribute(next);
      mirrorCookie(COOKIE_KEYS.detailMobileStepButtons, next ? null : 'false');
    }
    if (event.key === null || event.key === LS_KEYS.festiveEffects) {
      const next = festiveEffectsSetting.read();
      adopting(() => syncFestiveEffects(next));
    }
    if (
      event.key === null ||
      event.key === LS_KEYS.palette ||
      event.key === LS_KEYS.paletteBeforeLimited ||
      event.key === LS_KEYS.seasonalSeen
    ) {
      adopting(() => syncSeasonalCookies());
    }
  };
  const onVisible = () => {
    if (document.visibilityState === 'visible') retrySoon();
  };
  window.addEventListener('user_info_updated', sessionChanged);
  window.addEventListener('storage', onStorage);
  window.addEventListener('online', retrySoon);
  document.addEventListener('visibilitychange', onVisible);
  rememberAppearance();
  applyDetailLayoutAttribute(detailLayoutSetting.read());
  applyDetailMobileStepAttribute(detailMobileStepButtonsSetting.read());
  /* A device that stored a mirrored setting before its cookie existed gets the cookie now. */
  for (const entry of SYNCED_SETTINGS) {
    if (!entry.cookie) continue;
    const value = entry.read();
    mirrorCookie(entry.cookie, entry.equals(value, entry.fallback) ? null : String(value));
  }
  const stopPalette = subscribeAppearance(appearanceMaybeChanged);
  const unbind = () => {
    if (global.__picponySettingsSyncUnbind !== unbind) return;
    global.__picponySettingsSyncUnbind = undefined;
    window.removeEventListener('user_info_updated', sessionChanged);
    window.removeEventListener('storage', onStorage);
    window.removeEventListener('online', retrySoon);
    document.removeEventListener('visibilitychange', onVisible);
    stopPalette();
    clearTimer();
  };
  global.__picponySettingsSyncUnbind = unbind;
  sessionChanged();
  return unbind;
}

// ---------------------------------------------------------------------------
// React
// ---------------------------------------------------------------------------

function subscribeValues(listener: () => void) {
  window.addEventListener('settings_updated', listener);
  window.addEventListener('storage', listener);
  return () => {
    window.removeEventListener('settings_updated', listener);
    window.removeEventListener('storage', listener);
  };
}

/** Hydration only identifies the session. Wait for /me before replacing account lists. */
export function useAccountSettingsReady(token: string | null) {
  return useSyncExternalStore(
    subscribeValues,
    () => !token || base?.token === token,
    () => false,
  );
}

/**
 * A synced setting's value on this device, re-rendering on every change — here, from another
 * tab, or adopted from the account. Server renders see the fallback, and so does the hydration
 * pass; the stored value follows in the next render.
 */
export function useSyncedSetting<K extends SyncedId>(id: K): SyncedValues[K] {
  const entry = entryOf(id);
  const raw = useSyncExternalStore(
    subscribeValues,
    () => JSON.stringify(entry.read()),
    () => JSON.stringify(entry.fallback),
  );
  return useMemo(() => JSON.parse(raw) as SyncedValues[K], [raw]);
}

function subscribeState(listener: () => void) {
  stateListeners.add(listener);
  return () => {
    stateListeners.delete(listener);
  };
}

/** `failed` while a change made here has not reached the account after a failed attempt. */
export function useSettingsSyncState(): SettingsSyncState {
  return useSyncExternalStore(
    subscribeState,
    () => state,
    () => 'idle' as SettingsSyncState,
  );
}

/** For tests: the engine's view, without React. */
export function settingsSyncSnapshot() {
  return {
    state,
    pending: Object.fromEntries(pending),
    base: base ? { ...base.settings } : null,
    account: session?.account ?? null,
  };
}

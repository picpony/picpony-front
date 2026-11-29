import type { SyncedSetting } from '@/lib/settingsSync';
import { commitEntranceMode, type EntranceMode } from '@/lib/appearance';
import { COOKIE_KEYS, LS_KEYS } from '@/lib/constants';

export type MascotSize = 'small' | 'medium' | 'large' | 'xlarge';
export interface MascotSyncedValues {
  showMascot: boolean;
  mascotId: string;
  mascotSizeDesktop: MascotSize;
  mascotSizeMobile: MascotSize;
  introAnimation: EntranceMode;
}

declare module '@/lib/settingsSync' {
  // The interface must merge into the shared registry's public value contract.
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface SyncedValues extends MascotSyncedValues {}
}

export const MASCOT_KEYS = {
  showMascot: LS_KEYS.mascotVisible,
  mascotId: LS_KEYS.mascotId,
  mascotSizeDesktop: LS_KEYS.mascotSizeDesktop,
  mascotSizeMobile: LS_KEYS.mascotSizeMobile,
  collapsed: LS_KEYS.mascotCollapsed,
} as const;

export function readStored(key: string): string | null {
  try {
    return typeof window === 'undefined' ? null : localStorage.getItem(key);
  } catch {
    return null;
  }
}
export function writeStored(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* The account copy can still persist. */
  }
}
function storedBool(value: string | null): boolean | undefined {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return undefined;
}
function cloudBool(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}
/** 入场动画 on this device: the stored `EntranceMode`, else the default (`non-blocking`). */
export function introMode(current: unknown): EntranceMode {
  if (current === 'blocking' || current === 'non-blocking' || current === 'off') return current;
  return 'non-blocking';
}
export function sizeOf(value: unknown): MascotSize | undefined {
  return value === 'small' || value === 'medium' || value === 'large' || value === 'xlarge' ? value : undefined;
}
export function mascotIdOf(value: unknown): string | undefined {
  if (value === 'auto' || value === '') return 'auto';
  const id = typeof value === 'string' || typeof value === 'number' ? Number(value) : NaN;
  return Number.isSafeInteger(id) && id > 0 ? String(id) : undefined;
}

function setting<K extends keyof MascotSyncedValues & keyof typeof MASCOT_KEYS>(
  id: K,
  fallback: MascotSyncedValues[K],
  parseStored: (value: string | null) => MascotSyncedValues[K] | undefined,
  parseCloud: (value: unknown) => MascotSyncedValues[K] | undefined,
): SyncedSetting<MascotSyncedValues[K]> {
  return {
    id,
    cloudKeys: [id],
    fallback,
    scope: 'device',
    read: () => parseStored(readStored(MASCOT_KEYS[id])) ?? fallback,
    write: (value) => writeStored(MASCOT_KEYS[id], String(value)),
    fromCloud: (cloud) => parseCloud(cloud[id]),
    toCloud: (value) => ({ [id]: value }),
    equals: (a, b) => a === b,
  };
}

/**
 * 入场动画, through the entrance-motion store (`commitEntranceMode`, which owns its key, cookie and
 * attribute). Synced in `users.settings` as `{ introAnimationEnabled, introAnimationBlocking }`.
 *
 * `cookie` has the sync engine mirror the mode into the server's cookie from storage every time it
 * starts, not only when it changes: 阻塞 is only in the first byte when the cookie says so, and a
 * cookie written by script lapses on its own (Safari keeps one seven days) while storage stays.
 */
const introAnimationSetting: SyncedSetting<EntranceMode> = {
  id: 'introAnimation',
  cloudKeys: ['introAnimationEnabled', 'introAnimationBlocking'],
  fallback: 'non-blocking',
  scope: 'device',
  cookie: COOKIE_KEYS.entranceMotion,
  read: () => introMode(readStored(LS_KEYS.entranceMotion)),
  write: (value) => {
    commitEntranceMode(value);
  },
  fromCloud: (cloud) => {
    const enabled = cloudBool(cloud.introAnimationEnabled);
    const blocking = cloudBool(cloud.introAnimationBlocking);
    if (enabled === false) return 'off';
    if (enabled === true && blocking !== undefined) return blocking ? 'blocking' : 'non-blocking';
    return undefined;
  },
  toCloud: (value) => ({
    introAnimationEnabled: value !== 'off',
    introAnimationBlocking: value === 'blocking',
  }),
  equals: (a, b) => a === b,
};

export const mascotSettings: readonly SyncedSetting<unknown>[] = [
  setting('showMascot', true, storedBool, cloudBool),
  setting('mascotId', 'auto', mascotIdOf, mascotIdOf),
  setting('mascotSizeDesktop', 'medium', sizeOf, sizeOf),
  setting('mascotSizeMobile', 'medium', sizeOf, sizeOf),
  introAnimationSetting as SyncedSetting<unknown>,
];

export const MASCOT_PIXELS = {
  desktop: { small: 120, medium: 160, large: 240, xlarge: 300 },
  mobile: { small: 90, medium: 120, large: 160, xlarge: 200 },
} as const;

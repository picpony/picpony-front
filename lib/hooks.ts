'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { LS_KEYS, MEDIA } from './constants';
import { getImageHeroRuntime, interruptImageHero } from './hero/runtime';
import type { MeUser } from './types/user';

/**
 * Subscribes to a media query. useSyncExternalStore over useState + an
 * effect: the server snapshot is explicit, so a component branching on width
 * renders the same markup on both sides of hydration.
 */
export function useMediaQuery(query: string, serverValue = false): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const mql = window.matchMedia(query);
      mql.addEventListener('change', onChange);
      return () => mql.removeEventListener('change', onChange);
    },
    () => window.matchMedia(query).matches,
    () => serverValue,
  );
}

interface DisplayInfo {
  /** < 640px — 手机 */
  mobile: boolean;
  /** 640px ~ 1023px — 平板/小屏 */
  tablet: boolean;
  /** >= 1024px — 桌面 */
  desktop: boolean;
}

/**
 * Coarse device class, from media queries rather than a `resize` listener:
 * queries fire only when a threshold is actually crossed, so consumers do not
 * re-render throughout a drag.
 */
export function useDisplay(): DisplayInfo {
  const atLeastSm = useMediaQuery(MEDIA.sm, true);
  const atLeastLg = useMediaQuery(MEDIA.lg, true);
  return { mobile: !atLeastSm, tablet: atLeastSm && !atLeastLg, desktop: atLeastLg };
}

/* Outside the hook: the React Compiler cannot lower a `??` inside a `try`, and with the read
   inline it skipped the whole hook — which the image viewer and the mascot render. */
function readStoredValue(key: string, fallback: string | null): string | null {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

/** A device preference with the same fallback during SSR and denied storage.
 * Both this tab's settings writer and another tab can change the value. */
export function useStoredValue(key: string, fallback: string | null = null): string | null {
  const subscribe = useCallback(
    (listener: () => void) => {
      const onStorage = (event: StorageEvent) => {
        if (event.key === null || event.key === key) listener();
      };
      window.addEventListener('settings_updated', listener);
      window.addEventListener('storage', onStorage);
      return () => {
        window.removeEventListener('settings_updated', listener);
        window.removeEventListener('storage', onStorage);
      };
    },
    [key],
  );

  return useSyncExternalStore(
    subscribe,
    () => readStoredValue(key, fallback),
    () => fallback,
  );
}

export function useStoredBoolean(key: string, fallback = false): boolean {
  const value = useStoredValue(key, String(fallback));
  return value === 'true' ? true : value === 'false' ? false : fallback;
}

/** A device session may initially have only the grant tokens, before /me responds. */
export interface StoredUserInfo extends Partial<Omit<MeUser, 'developer_access'>> {
  token: string;
  /** The session's CSRF token (`csrf_token` from sign-in), sent as `X-CSRF-Token` on every write. */
  csrfToken?: string;
  /** Derived convenience level (`Math.floor(experience / 100) + 1`), kept alongside `experience`. */
  level?: number;
  email_pending?: string;
  email_pending_verification?: string;
}

function readSessionText(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return localStorage.getItem(LS_KEYS.userInfo);
  } catch {
    return null;
  }
}

/** Project both browser data and API responses onto the device session. Do not persist entire
 * account objects: cloud settings and access grants belong to the in-memory /me resource. */
function sessionSnapshot(raw: StoredUserInfo): StoredUserInfo {
  const user: StoredUserInfo = { token: raw.token };
  for (const key of [
    'csrfToken',
    'username',
    'role',
    'bio',
    'gender',
    'race',
    'created_at',
    'email_pending',
    'email_pending_verification',
  ] as const) {
    if (typeof raw[key] === 'string') user[key] = raw[key];
  }
  for (const key of ['avatar', 'banner', 'birthday', 'email'] as const) {
    if (typeof raw[key] === 'string' || raw[key] === null) user[key] = raw[key];
  }
  if (typeof raw.email_verified === 'boolean') user.email_verified = raw.email_verified;
  if (typeof raw.id === 'number' && Number.isSafeInteger(raw.id) && raw.id > 0) user.id = raw.id;
  for (const key of [
    'level',
    'experience',
    'coins',
    'profile_revision',
    'settings_revision',
    'upstream_credential_revision',
    'upstream_binding_revision',
  ] as const) {
    if (Number.isSafeInteger(raw[key])) user[key] = raw[key];
  }

  const status = raw.upstream_credential_status;
  if (status && ['unbound', 'no_activity', 'invalid', 'key_verified', 'verified'].includes(status)) {
    user.upstream_credential_status = status;
  }
  const identity = raw.upstream_identity;
  if (
    status === 'verified' &&
    identity &&
    Number.isSafeInteger(identity.id) &&
    identity.id > 0 &&
    typeof identity.name === 'string'
  ) {
    user.upstream_identity = { id: identity.id, name: identity.name };
  } else if (identity !== undefined) {
    user.upstream_identity = null;
  }
  if (Array.isArray(raw.equipped_badges)) {
    user.equipped_badges = raw.equipped_badges.flatMap((badge) => {
      if (!badge || typeof badge !== 'object') return [];
      const { id, name, color } = badge as Record<string, unknown>;
      return Number.isSafeInteger(id) && typeof name === 'string' && typeof color === 'string'
        ? [{ id, name, color }]
        : [];
    });
  }

  // Only the confirmed visibility snapshot is needed by the favourites invalidation listener.
  if (raw.settings && typeof raw.settings === 'object') {
    const { showFaves, publicFaveFolderIds } = raw.settings;
    user.settings = {};
    if (typeof showFaves === 'boolean') user.settings.showFaves = showFaves;
    if (
      publicFaveFolderIds === null ||
      (Array.isArray(publicFaveFolderIds) && publicFaveFolderIds.every(Number.isSafeInteger))
    ) {
      user.settings.publicFaveFolderIds = publicFaveFolderIds;
    }
  }
  return user;
}

function parseSession(stored: string | null): StoredUserInfo | null {
  if (!stored) return null;
  try {
    const user: unknown = JSON.parse(stored);
    if (!user || typeof user !== 'object' || !('token' in user) || typeof user.token !== 'string' || !user.token.trim())
      return null;
    return sessionSnapshot(user as StoredUserInfo);
  } catch {
    return null;
  }
}

export function readUserInfo(): StoredUserInfo | null {
  return parseSession(readSessionText());
}

/** A late /me response must not undo a newer local credential change. */
export function mergeSessionUser(stored: StoredUserInfo, incoming: MeUser): StoredUserInfo {
  const stale =
    stored.id === incoming.id &&
    (stored.upstream_credential_revision ?? 0) > (incoming.upstream_credential_revision ?? 0);
  const binding = stale ? stored : incoming;
  return sessionSnapshot({
    ...incoming,
    level: Math.floor(incoming.experience / 100) + 1,
    token: stored.token,
    csrfToken: stored.csrfToken,
    email_pending: stored.email_pending,
    email_pending_verification: stored.email_pending_verification,
    upstream_identity: binding.upstream_identity,
    upstream_credential_status: binding.upstream_credential_status,
    upstream_credential_revision: binding.upstream_credential_revision,
    upstream_binding_revision: binding.upstream_binding_revision,
  });
}

function subscribeSession(listener: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === LS_KEYS.userInfo) listener();
  };
  window.addEventListener('user_info_updated', listener);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener('user_info_updated', listener);
    window.removeEventListener('storage', onStorage);
  };
}

const noSession = () => null;
const subscribeHydration = () => () => {};
const hydrated = () => true;
const serverHydrated = () => false;

/** Reactive device session. SSR and hydration both start signed out; the raw string
 * is the stable external-store snapshot, so JSON parsing cannot cause render loops.
 * `ready` distinguishes hydration from a genuinely signed-out visitor. */
export function useSession() {
  const stored = useSyncExternalStore(subscribeSession, readSessionText, noSession);
  const ready = useSyncExternalStore(subscribeHydration, hydrated, serverHydrated);
  const user = useMemo(() => parseSession(stored), [stored]);
  return useMemo(() => ({ user, token: user?.token ?? null, ready }), [user, ready]);
}

/**
 * The sentence a sign-in shows when the browser refuses to store it — private modes, a site
 * setting, a sandboxed frame. The session *is* the stored token, so there is nothing to fall
 * back to; saying so beats a generic network error.
 */
export const SESSION_STORAGE_BLOCKED = '浏览器禁用了本地存储，无法保持登录';

/** Publish a new login before starting account reads.
 * Throws a readable Chinese `Error` when storage is refused, rather than the engine's
 * `SecurityError`. */
export function writeUserInfo(user: StoredUserInfo): void {
  if (typeof user?.token !== 'string' || !user.token.trim()) throw new Error('登录信息无效');
  const serialised = JSON.stringify(sessionSnapshot(user));
  if (clearedToken === user.token) clearedToken = null;
  try {
    localStorage.setItem(LS_KEYS.userInfo, serialised);
  } catch (error) {
    throw new Error(SESSION_STORAGE_BLOCKED, { cause: error });
  }
  window.dispatchEvent(new Event('user_info_updated'));
}

/** Merge a response into the current account only. */
export function updateUserInfo(token: string, patch: Partial<StoredUserInfo>): boolean {
  const current = readUserInfo();
  if (!current || current.token !== token) return false;
  const next = sessionSnapshot({ ...current, ...patch, token });
  const serialised = JSON.stringify(next);
  if (serialised === readSessionText()) return true;
  writeUserInfo(next);
  return true;
}

/**
 * The token this page last cleared. `clearUserInfo` answering `true` is a promise that it is the
 * one call that ended this session — `lib/api/http.ts` shows 「登录已过期」 on it, and several 401s
 * landing together must produce one notice. Storage that refuses the removal leaves the token
 * readable, so without this every later 401 for the same token answered `true` again (review
 * P2-F10). Cleared again by the next sign-in written through `writeUserInfo`.
 */
let clearedToken: string | null = null;

/**
 * End the backend's session too (`DELETE /auth/session`), fire-and-forget: the device is signed out
 * whatever the answer, and a session that has already ended (a 401 that brought us here, a password
 * change) answers 401 harmlessly. A raw `fetch`, not `lib/api/http`'s `apiRequest`, which imports
 * this module and would treat that 401 as a second expiry. `keepalive` lets it outlive a navigation
 * on engines that support it (Firefox < 133 ignores `keepalive`, and `sendBeacon` cannot carry
 * `DELETE` + Bearer/CSRF headers; in-app sign-outs navigate inside the SPA so the fetch completes).
 */
function revokeSession(user: StoredUserInfo) {
  if (typeof fetch !== 'function') return;
  const headers: Record<string, string> = { Authorization: `Bearer ${user.token}` };
  if (typeof user.csrfToken === 'string') headers['X-CSRF-Token'] = user.csrfToken;
  const keepalive = typeof Request !== 'undefined' && 'keepalive' in Request.prototype;
  try {
    void fetch('/api/v1/auth/session', {
      method: 'DELETE',
      headers,
      credentials: 'same-origin',
      ...(keepalive ? { keepalive: true } : {}),
    })
      .then((response) => response.body?.cancel())
      .catch(() => {});
  } catch {
    /* No network to tell: the device is signed out regardless. */
  }
}

/** The expected token protects a new login from an older request's 401. Storage that
 * refuses the removal cannot hold a session either, so the event still goes out — once.
 * `revoke: false` for a session the backend has already ended (a password change). */
export function clearUserInfo(expectedToken: string, { revoke = true }: { revoke?: boolean } = {}): boolean {
  const current = readUserInfo();
  if (clearedToken === expectedToken || current?.token !== expectedToken) return false;
  clearedToken = expectedToken;
  if (revoke) revokeSession(current);
  try {
    localStorage.removeItem(LS_KEYS.userInfo);
  } catch {
    /* Blocked mid-session: nothing further can be stored or removed; tell the app anyway. */
  }
  window.dispatchEvent(new Event('user_info_updated'));
  return true;
}

/** The token alone, which is what most call sites actually wanted. */
export function readToken(): string | null {
  return readUserInfo()?.token || null;
}

/* One shared clock for relative times, ticking on the minute while anything reads it. */
let clockNow = 0;
let clockTimer: ReturnType<typeof setTimeout> | undefined;
const clockListeners = new Set<() => void>();

function scheduleClockTick() {
  clockTimer = setTimeout(
    () => {
      clockNow = Date.now();
      for (const listener of clockListeners) listener();
      scheduleClockTick();
    },
    60_000 - (Date.now() % 60_000) + 50,
  );
}

function subscribeClock(listener: () => void) {
  if (clockListeners.size === 0) {
    /* Stopped while nothing read it: the value it holds is stale by however long that was.
       React compares the snapshot again after subscribing, so this is picked up at once. */
    clockNow = Date.now();
    scheduleClockTick();
  }
  clockListeners.add(listener);
  return () => {
    clockListeners.delete(listener);
    if (clockListeners.size === 0 && clockTimer !== undefined) {
      clearTimeout(clockTimer);
      clockTimer = undefined;
    }
  };
}

const readClock = () => clockNow || (clockNow = Date.now());
const serverClock = () => null;

/**
 * "Now", for relative times (`12 分钟前`), as a value React can hydrate: `null` on the server
 * and in the hydration render, then the current time, re-read once a minute. Text that depends
 * on the moment it is rendered must not be in server HTML — the server and the browser render
 * it seconds apart, and a minute boundary (or the five-minute 在线 window) falling between them
 * is a hydration mismatch. Render an absolute date, or nothing, while this is `null`.
 */
export function useNow(): number | null {
  return useSyncExternalStore(subscribeClock, readClock, serverClock);
}

/**
 * Smooths a loading flag so placeholders never flicker. Nothing is shown until
 * `delay` passes — a skeleton that appears and vanishes within a frame is more
 * distracting than showing nothing — and once shown it stays at least
 * `minDuration`.
 */
export function useDeferredLoading(
  isLoading: boolean,
  { delay = 180, minDuration = 450 }: { delay?: number; minDuration?: number } = {},
): boolean {
  const [visible, setVisible] = useState(false);
  const shownAt = useRef(0);

  useEffect(() => {
    if (isLoading) {
      const timer = setTimeout(() => {
        shownAt.current = performance.now();
        setVisible(true);
      }, delay);
      return () => clearTimeout(timer);
    }

    // Hide immediately if it never appeared; otherwise hold its minimum time on screen.
    let cancelled = false;
    const elapsed = performance.now() - shownAt.current;
    const remaining = Math.max(0, minDuration - elapsed);
    if (remaining === 0) {
      queueMicrotask(() => {
        if (!cancelled) setVisible(false);
      });
      return () => {
        cancelled = true;
      };
    }
    const timer = setTimeout(() => setVisible(false), remaining);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isLoading, delay, minDuration]);

  return visible;
}

/** Input types that take typed text — where Escape belongs to the field, not the screen. */
const TEXT_ENTRY_TYPES = new Set([
  'text',
  'search',
  'email',
  'url',
  'tel',
  'password',
  'number',
  'date',
  'datetime-local',
  'month',
  'time',
  'week',
]);

/**
 * Whether keyboard focus is somewhere the user types: a text input, a textarea, a select, or
 * rich text (`contenteditable`, which is how the forum editor takes input). A checkbox or a
 * button is not — Escape from those still means "leave".
 */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  return target instanceof HTMLInputElement && TEXT_ENTRY_TYPES.has(target.type);
}

/**
 * Whether a key press asks the screen to close — `useEscapeBack`'s whole decision, kept pure so
 * it can be checked without a DOM. Not for an IME's composition-cancel, a press something nearer
 * already handled, or a press while the user types in a field (see `useEscapeBack`).
 */
export function escapeMeansBack(
  event: Pick<KeyboardEvent, 'key' | 'defaultPrevented' | 'isComposing' | 'keyCode' | 'target'>,
): boolean {
  if (event.key !== 'Escape' || event.defaultPrevented) return false;
  if (event.isComposing || event.keyCode === 229) return false;
  const focused = typeof document === 'undefined' ? null : document.activeElement;
  return !isEditableTarget(event.target) && !isEditableTarget(focused);
}

/**
 * Escape closes the screen — every full-screen view's second way out beside its
 * pinned back button. `enabled` stands the screen down while something layered on
 * top (dialog, lightbox, popover, combobox) owns Escape first: one press must not
 * close two levels. `defaultPrevented` covers the same hazard for handlers that
 * call preventDefault rather than being tracked in state, and the listener is
 * on window in the bubble phase so a nearer listener gets first refusal.
 *
 * **Escape inside a field is the field's.** People press it to dismiss an IME's candidate
 * list or to clear what they typed; treating it as "leave" closed a half-written message and
 * navigated away from a half-written reply, discarding both. So a press whose target (or the
 * focused element) takes text is ignored, as is any press during IME composition — a macOS
 * Chinese IME's composition-cancel arrives as `key: 'Escape'` with `isComposing` set, and
 * older engines report it as key code 229. A screen that wants Escape-to-clear handles it
 * inside the field.
 *
 * `onBack` is held in a ref written from an effect: pages rebuild their handler
 * every render, and a render React discards must not mutate it.
 */
const noHashEntityId = () => null;
const mountedHashes = new Map<string, string>();

function parseHashEntityId(hash: string, prefix: string): number | null {
  const head = `#${prefix}`;
  if (!hash.startsWith(head)) return null;
  const digits = hash.slice(head.length);
  if (!/^\d+$/.test(digits)) return null;
  const value = Number(digits);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function readHashEntityId(instanceId: string, prefix: string, pathname?: string): number | null {
  if (typeof window === 'undefined') return null;
  if (pathname !== undefined && window.location.pathname !== pathname) {
    return parseHashEntityId(mountedHashes.get(instanceId) ?? '', prefix);
  }
  const hash = window.location.hash;
  if (pathname !== undefined) mountedHashes.set(instanceId, hash);
  return parseHashEntityId(hash, prefix);
}

/**
 * Reads a positive integer entity id from `window.location.hash` (`#${prefix}${id}`).
 *
 * When `pathname` is supplied, snapshots and notifications ignore locations on other routes:
 * during an async `popstate` back to another page, `window.location` updates before Next.js
 * unmounts the outgoing screen, so holding this mounted instance's last hash on `pathname` keeps
 * targeted highlights and return-transition refs intact until unmount.
 */
export function useHashEntityId(prefix: string, pathname?: string): number | null {
  const instanceId = useId();
  const subscribe = useCallback(
    (onChange: () => void) => {
      const onLocation = () => {
        if (pathname !== undefined && window.location.pathname !== pathname) return;
        if (pathname !== undefined) mountedHashes.set(instanceId, window.location.hash);
        onChange();
      };
      window.addEventListener('hashchange', onLocation);
      window.addEventListener('popstate', onLocation);
      return () => {
        window.removeEventListener('hashchange', onLocation);
        window.removeEventListener('popstate', onLocation);
        mountedHashes.delete(instanceId);
      };
    },
    [instanceId, pathname],
  );
  const getSnapshot = useCallback(() => readHashEntityId(instanceId, prefix, pathname), [instanceId, pathname, prefix]);
  return useSyncExternalStore(subscribe, getSnapshot, noHashEntityId);
}

export function useEscapeBack(onBack: () => void, enabled = true) {
  const latest = useRef(onBack);

  useEffect(() => {
    latest.current = onBack;
  }, [onBack]);

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!escapeMeansBack(event)) return;
      /* **While a picture is in motion Escape is the motion's, never the screen's.** The list
         under an opening (or a reversing, or a closing) picture registered this listener long
         before the Stage did, so it heard the key first: Escape pressed while a fast re-tap was
         still turning around went `back` from the list itself, and the profile closed under the
         picture (stress run: tap, Esc, tap, Esc landed on the previous page). */
      const runtime = getImageHeroRuntime();
      if (runtime.phase !== 'gallery-idle' && runtime.phase !== 'detail-idle') {
        event.preventDefault();
        // The current turn handles Back immediately. A deferred page-level Back can outlive
        // this request and close a later reopen of the same image.
        interruptImageHero();
        return;
      }
      event.preventDefault();
      latest.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enabled]);
}

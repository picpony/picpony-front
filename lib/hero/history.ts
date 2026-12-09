'use client';

import {
  consumeHistoryLayerPop,
  historyLayerBeneath,
  isHistoryLayersIdle,
  registerPriorityPopState,
  setHistoryLayerGate,
  settleHistoryLayers,
} from '@/lib/historyLayers';
import type { ImageHeroBackgroundLocation, ImageHeroSnapshot } from './types';
import { randomId } from '@/lib/utils';

const HISTORY_STATE_KEY = '__picponyImageHero';
/** `lib/historyLayers.ts`'s marker, stripped from anything written here. */
const HISTORY_LAYER_KEY = '__picponyLayer';
const HISTORY_TIMEOUT_MS = 4000;
const LATE_POP_TTL_MS = 12000;
const MAX_MEMORY_RECORDS = 4;
const MAX_PROVISIONAL_KEYS = 16;

type NavigationHistoryEntryLike = {
  key?: string;
  index?: number;
  url?: string | null;
};

type NavigationLike = {
  currentEntry?: NavigationHistoryEntryLike | null;
  entries?: () => NavigationHistoryEntryLike[];
  traverseTo?: (key: string) => {
    committed?: Promise<unknown>;
    finished?: Promise<unknown>;
  };
};

function navigationApi(): NavigationLike | null {
  if (typeof window === 'undefined') return null;
  return (window as unknown as { navigation?: NavigationLike }).navigation ?? null;
}

function currentNavigationKey(): string | null {
  const key = navigationApi()?.currentEntry?.key;
  return typeof key === 'string' && key.length > 0 ? key : null;
}

function findNavigationEntry(key: string | null): { entry: NavigationHistoryEntryLike; delta: number } | null {
  if (!key) return null;
  const nav = navigationApi();
  if (!nav || typeof nav.entries !== 'function') return null;
  const current = nav.currentEntry;
  if (!current || typeof current.index !== 'number' || current.index < 0) return null;
  let list: NavigationHistoryEntryLike[];
  try {
    list = nav.entries();
  } catch {
    return null;
  }
  if (!Array.isArray(list)) return null;
  for (const entry of list) {
    if (entry?.key === key && typeof entry.index === 'number' && entry.index >= 0) {
      return { entry, delta: entry.index - current.index };
    }
  }
  return null;
}

type StableHistoryRole = 'base' | 'guard';
type HistoryRole = 'provisional' | StableHistoryRole;
type HistoryPosition = 'background' | HistoryRole | 'unknown';

/** Normalized v2 Hero history marker stored in `history.state`. */
export type HeroMarker = {
  token: string;
  role: HistoryRole;
  sessionId: number;
  imageId: number;
  detailHref: string;
  background: ImageHeroBackgroundLocation;
  /** History entries between the detail base and the gallery. */
  backgroundDepth: 1 | 2;
  /** Navigation API entry key of the gallery entry beneath this ladder, if known. */
  backgroundKey?: string;
};

export type HeroHistoryRecord = {
  token: string;
  sessionId: number;
  imageId: number;
  detailHref: string;
  background: ImageHeroBackgroundLocation;
  snapshot: ImageHeroSnapshot;
  backgroundDepth: 1 | 2;
  /** Immutable Navigation API entry key of the gallery entry beneath this ladder (`[1]`). */
  backgroundKey: string | null;
  /** Immutable Navigation API entry key of the provisional rung (`[2]`), if claimed. */
  provisionalKey: string | null;
};

export type HeroHistoryNavigation = {
  previous: HistoryPosition;
  position: HistoryPosition;
  marker: HeroMarker | null;
  record: HeroHistoryRecord | null;
  /** This pop was caused by our own `history.go` / `navigation.traverseTo`, not by the user. */
  programmatic: boolean;
  programmaticToken: string | null;
  /** Arrived after its traversal had already timed out. */
  late: boolean;
  href: string;
};

type PopWaiter = {
  accept: (marker: HeroMarker | null, href: string) => boolean;
  /** Optional predicate for an unintended landing (e.g. concurrent-Back overshoot) that should settle immediately. */
  abortOn?: (marker: HeroMarker | null, href: string) => boolean;
  ownerToken: string | null;
  /** `afterDispatch`: settle now, resolve once the popstate dispatch has finished. */
  finish: (matched: boolean, afterDispatch?: boolean) => void;
};

/**
 * Run `task` after the event being dispatched has reached **every** listener.
 *
 * A browser runs a microtask checkpoint after each listener callback, so a promise resolved
 * inside our (capture) popstate listener continues before Next's own `onPopState` has run. A
 * router call made there dispatched `ACTION_NAVIGATE` ahead of the `ACTION_RESTORE` Next was
 * about to dispatch for the same pop — and the router's queue discards whatever is pending when a
 * traversal arrives, so the navigation never committed (R10-001: 上一张 ejected the viewer and
 * parked the app in `recovering` for four seconds). A task posted during the dispatch runs after
 * it, so whatever the continuation does is ordered after the RESTORE, never under it.
 */
let dispatchChannel: MessageChannel | null = null;
const dispatchQueue: Array<() => void> = [];

function afterDispatch(task: () => void) {
  if (typeof MessageChannel === 'undefined') {
    window.setTimeout(task, 0);
    return;
  }
  if (!dispatchChannel) {
    dispatchChannel = new MessageChannel();
    dispatchChannel.port1.onmessage = () => {
      const pending = dispatchQueue.splice(0);
      for (const run of pending) run();
    };
  }
  dispatchQueue.push(task);
  if (dispatchQueue.length === 1) dispatchChannel.port2.postMessage(null);
}

type LatePopWaiter = {
  accept: PopWaiter['accept'];
  ownerToken: string | null;
  expiresAt: number;
};

/** ASCII root-relative path (+ optional non-empty query) without dots, fragments or double slashes. */
const SIMPLE_RELATIVE_HREF = /^\/(?:[A-Za-z0-9_\-~:@!$&'()*+,;=]|\/(?!\/))*(?:\?[A-Za-z0-9_\-~:@!$&'()*+,;=/?-]+)?$/;

function trimTrailingSlashes(pathname: string) {
  return pathname.length > 1 ? pathname.replace(/\/+$/, '') || '/' : pathname;
}

function normalizeHref(href: string) {
  if (
    href.length > 0 &&
    href.charCodeAt(0) === 47 /* '/' */ &&
    href.charCodeAt(1) !== 47 &&
    SIMPLE_RELATIVE_HREF.test(href)
  ) {
    const queryIndex = href.indexOf('?');
    if (queryIndex === -1) return trimTrailingSlashes(href);
    return `${trimTrailingSlashes(href.slice(0, queryIndex))}${href.slice(queryIndex)}`;
  }
  try {
    const url = new URL(href, window.location.href);
    return `${trimTrailingSlashes(url.pathname)}${url.search}`;
  } catch {
    return href;
  }
}

export function currentHeroHref() {
  const { pathname, search } = window.location;
  const trimmed = trimTrailingSlashes(pathname);
  return search ? `${trimmed}${search}` : trimmed;
}

export function normalizeHeroHref(href: string) {
  return normalizeHref(href);
}

function isBackground(value: unknown): value is ImageHeroBackgroundLocation {
  if (!value || typeof value !== 'object') return false;
  const location = value as Partial<ImageHeroBackgroundLocation>;
  return typeof location.pathname === 'string' && typeof location.search === 'string';
}

function isRole(value: unknown): value is HistoryRole {
  return value === 'base' || value === 'guard' || value === 'provisional';
}

export function readHeroHistoryMarker(state: unknown): HeroMarker | null {
  if (!state || typeof state !== 'object') return null;
  const value = (state as Record<string, unknown>)[HISTORY_STATE_KEY];
  if (!value || typeof value !== 'object') return null;
  const marker = value as Record<string, unknown>;

  if (marker.version !== 2) return null;
  if (
    typeof marker.token !== 'string' ||
    !isRole(marker.role) ||
    typeof marker.imageId !== 'number' ||
    typeof marker.detailHref !== 'string' ||
    !isBackground(marker.background) ||
    typeof marker.sessionId !== 'number'
  ) {
    return null;
  }
  return {
    token: marker.token,
    role: marker.role,
    sessionId: marker.sessionId,
    imageId: marker.imageId,
    detailHref: marker.detailHref,
    background: marker.background,
    backgroundDepth: marker.backgroundDepth === 2 ? 2 : 1,
    ...(typeof marker.backgroundKey === 'string' && marker.backgroundKey.length > 0
      ? { backgroundKey: marker.backgroundKey }
      : {}),
  };
}

/**
 * A dialog, sheet or lightbox entry (`lib/historyLayers.ts`) is transparent to this
 * protocol: it stands on a ladder rung and carries that rung's marker aside, so reading
 * through it gives the rung. Pops between the two never reach this driver (the layer
 * module consumes them), and every traversal here starts on the rung itself, because
 * `enqueue` settles the layers first.
 */
function markerOf(state: unknown): HeroMarker | null {
  return readHeroHistoryMarker(state) ?? readHeroHistoryMarker(historyLayerBeneath(state));
}

function positionOf(state: unknown): HistoryPosition {
  return markerOf(state)?.role ?? 'background';
}

function stateWithMarker(marker: HeroMarker) {
  const current = window.history.state;
  const state = current && typeof current === 'object' ? { ...(current as Record<string, unknown>) } : {};
  // A rung is never a layer entry.
  delete state[HISTORY_LAYER_KEY];
  return { ...state, [HISTORY_STATE_KEY]: { version: 2, ...marker } };
}

/**
 * Write the current entry at another URL **through Next's documented native path**.
 *
 * The state handed over carries our marker and nothing of the router's: without `__NA` the App
 * Router's patched `replaceState` copies its own `__NA` and tree into it and dispatches a restore
 * for the new URL, so `usePathname` follows while the tree — and so the mounted detail route —
 * stays exactly where it is (node_modules/next/dist/docs/01-app/01-getting-started/04-linking-and-navigating.md#windowhistoryreplacestate). With `__NA` it would take its internal fast path and never
 * learn the URL, and the next router commit would write the old one back.
 *
 * The router is always mounted in this app, so its patch is always there; the fix-up is for the
 * one way that could fail (a remount restoring the unpatched pair): an entry without `__NA` makes
 * Next reload the page when a later Back lands on it.
 */
function replaceEntryUrl(marker: HeroMarker, href: string) {
  const previous = window.history.state as Record<string, unknown> | null;
  window.history.replaceState({ [HISTORY_STATE_KEY]: { version: 2, ...marker } }, '', href);
  const written = window.history.state as Record<string, unknown> | null;
  if (previous && written && !written.__NA && previous.__NA) {
    window.history.replaceState(
      {
        ...written,
        __NA: previous.__NA,
        __PRIVATE_NEXTJS_INTERNALS_TREE: previous.__PRIVATE_NEXTJS_INTERNALS_TREE,
      },
      '',
      href,
    );
  }
}

function markerFor(record: HeroHistoryRecord, role: HistoryRole): HeroMarker {
  return {
    token: record.token,
    role,
    sessionId: record.sessionId,
    imageId: record.imageId,
    detailHref: record.detailHref,
    background: record.background,
    backgroundDepth: record.backgroundDepth,
    ...(record.backgroundKey ? { backgroundKey: record.backgroundKey } : {}),
  };
}

function createToken(sessionId: number, imageId: number) {
  return `v2:${sessionId}:${imageId}:${randomId()}`;
}

/**
 * Hero's history protocol.
 *
 * An open builds a three-entry ladder above the gallery:
 *
 *     [gallery] → [provisional @gallery] → [base @detail] → [guard @detail]
 *
 * The provisional entry is pushed synchronously at click time so that a Back
 * pressed before the App Router commits still lands on us instead of leaving the
 * site. The guard entry is what makes closing animatable: Back from `guard` to
 * `base` changes nothing visible, which gives the closing flight somewhere to
 * run before the URL actually returns to the gallery.
 *
 * Every traversal is serialized through `enqueue` and confirmed by observing the
 * resulting popstate, because `history.go` is asynchronous and may be coalesced,
 * delayed, or dropped entirely.
 */
class HeroHistoryDriver {
  private initialized = false;
  private listener: ((navigation: HeroHistoryNavigation) => void) | null = null;
  private position: HistoryPosition = 'unknown';
  private lastToken: string | null = null;
  private lastFullHref = '';
  private records = new Map<string, HeroHistoryRecord>();
  private waiters = new Set<PopWaiter>();
  /** Traversals that timed out but may still arrive. */
  private lateWaiters = new Set<LatePopWaiter>();
  private provisionalTokens = new Set<string>();
  /** Known Navigation API provisional entry keys mapped to their underlying gallery `backgroundKey`. */
  private provisionalKeys = new Map<string, string | null>();
  private transaction: Promise<unknown> = Promise.resolve();
  private queuedTransactions = 0;
  private stabilityListeners = new Set<() => void>();
  /** Counts every pop that reaches this driver: a write that waited proves nothing moved since. */
  private popSerial = 0;
  /** True while `handlePopState` is notifying its listener ahead of Next.js's `onPopState`. */
  private dispatchingPopState = false;

  private syncCursor(position: HistoryPosition, token: string | null) {
    this.position = position;
    this.lastToken = token;
    this.lastFullHref = typeof window !== 'undefined' ? window.location.href : '';
  }

  private rememberProvisionalKey(provisionalKey: string, backgroundKey: string | null) {
    this.provisionalKeys.delete(provisionalKey);
    this.provisionalKeys.set(provisionalKey, backgroundKey);
    while (this.provisionalKeys.size > MAX_PROVISIONAL_KEYS) {
      const oldest = this.provisionalKeys.keys().next().value as string | undefined;
      if (!oldest) break;
      this.provisionalKeys.delete(oldest);
    }
  }

  private previousEntryKey(): string | null {
    const nav = navigationApi();
    if (!nav || typeof nav.entries !== 'function') return null;
    const currentIndex = nav.currentEntry?.index;
    if (typeof currentIndex !== 'number' || currentIndex <= 0) return null;
    try {
      const prev = nav.entries()[currentIndex - 1];
      return typeof prev?.key === 'string' && prev.key.length > 0 ? prev.key : null;
    } catch {
      return null;
    }
  }

  /** Keep cursor synchronized after non-Hero client navigations so stale tokens never match a later pop. */
  noteObservedLocation() {
    if (typeof window === 'undefined') return;
    const marker = this.currentMarker();
    this.lastFullHref = window.location.href;
    if (!marker) {
      this.lastToken = null;
      const href = currentHeroHref();
      const currentKey = currentNavigationKey();
      let routedProvisional = false;
      if (this.position === 'provisional') {
        for (const token of this.provisionalTokens) {
          const record = this.records.get(token);
          if (!record) continue;
          if (record.detailHref === href && (!currentKey || currentKey !== record.backgroundKey)) {
            routedProvisional = true;
            break;
          }
        }
      }
      this.position = routedProvisional ? 'provisional' : 'background';
    } else {
      this.lastToken = marker.token;
      this.position = marker.role;
    }
  }

  initialize(listener: (navigation: HeroHistoryNavigation) => void) {
    this.listener = listener;
    if (!this.initialized) {
      this.initialized = true;
      registerPriorityPopState(this.handlePopState);
      const initial = markerOf(window.history.state);
      this.syncCursor(positionOf(window.history.state), initial?.token ?? null);
      // Layer entries are pushed only between this queue's transactions.
      setHistoryLayerGate(() => this.isStableForWrite());
    }
    return () => {
      if (this.listener === listener) this.listener = null;
    };
  }

  /**
   * Run `task` after the current `popstate` dispatch finishes (after Next.js's `onPopState`
   * has run), or immediately when not inside a `popstate` callback. Prevents router writes
   * issued inside our priority `popstate` handler from being discarded by the same pop's
   * trailing `ACTION_RESTORE`.
   */
  runAfterPopDispatch(task: () => void) {
    if (this.dispatchingPopState) {
      afterDispatch(task);
      return;
    }
    task();
  }

  currentMarker() {
    return markerOf(window.history.state);
  }

  currentRole() {
    return this.currentMarker()?.role ?? null;
  }

  recordForToken(token: string) {
    return this.records.get(token) ?? null;
  }

  isGuard(record: HeroHistoryRecord) {
    const marker = this.currentMarker();
    return Boolean(
      marker &&
      marker.token === record.token &&
      marker.role === 'guard' &&
      currentHeroHref() === record.detailHref &&
      !this.hasLateTraversal(),
    );
  }

  findBackgroundEntry(record: HeroHistoryRecord): { entry: NavigationHistoryEntryLike; delta: number } | null {
    return findNavigationEntry(record.backgroundKey);
  }

  overshotBackground(record: HeroHistoryRecord): boolean {
    const bg = this.findBackgroundEntry(record);
    return bg !== null && bg.delta > 0;
  }

  isAtRecordBackground(record: HeroHistoryRecord): boolean {
    const expected = normalizeHref(`${record.background.pathname}${record.background.search}`);
    if (currentHeroHref() !== expected || this.currentMarker() !== null) return false;
    const currentKey = currentNavigationKey();
    if (currentKey) {
      if (this.provisionalKeys.has(currentKey)) return false;
      if (record.backgroundKey) return currentKey === record.backgroundKey;
    }
    return true;
  }

  createRecord(
    snapshot: ImageHeroSnapshot,
    background: ImageHeroBackgroundLocation,
    detailHref: string,
    sessionId: number,
  ): HeroHistoryRecord {
    return {
      token: createToken(sessionId, snapshot.image.id),
      sessionId,
      imageId: snapshot.image.id,
      detailHref: normalizeHref(detailHref),
      background,
      snapshot,
      backgroundDepth: 1,
      backgroundKey: null,
      provisionalKey: null,
    };
  }

  remember(record: HeroHistoryRecord) {
    this.records.set(record.token, record);
    this.trimRecords(record.token);
  }

  forget(record: HeroHistoryRecord) {
    this.records.delete(record.token);
    this.provisionalTokens.delete(record.token);
  }

  /**
   * Push the synchronous Back barrier at the gallery URL, before the router has
   * begun committing the detail route.
   */
  claim(record: HeroHistoryRecord) {
    if (!this.isStableForWrite()) return false;
    if (typeof isHistoryLayersIdle === 'function' && !isHistoryLayersIdle()) return false;
    const expected = normalizeHref(`${record.background.pathname}${record.background.search}`);
    if (currentHeroHref() !== expected) return false;

    const current = this.currentMarker();
    const currentKey = currentNavigationKey();
    const reuseCurrent = current?.role === 'provisional' || Boolean(currentKey && this.provisionalKeys.has(currentKey));
    if (current && !reuseCurrent) return false;

    const prevDepth = record.backgroundDepth;
    const prevBgKey = record.backgroundKey;
    const prevProvKey = record.provisionalKey;

    const backgroundKey = reuseCurrent
      ? (current?.backgroundKey ??
        (current ? (this.recordForToken(current.token)?.backgroundKey ?? null) : null) ??
        (currentKey ? (this.provisionalKeys.get(currentKey) ?? null) : null) ??
        prevBgKey ??
        this.previousEntryKey())
      : currentKey;

    record.backgroundDepth = 2;
    record.backgroundKey = backgroundKey;
    const marker = markerFor(record, 'provisional');
    try {
      if (reuseCurrent) {
        if (current) this.provisionalTokens.delete(current.token);
        window.history.replaceState(stateWithMarker(marker), '', window.location.href);
      } else {
        window.history.pushState(stateWithMarker(marker), '', window.location.href);
      }
    } catch {
      record.backgroundDepth = prevDepth;
      record.backgroundKey = prevBgKey;
      record.provisionalKey = prevProvKey;
      return false;
    }
    const landed = this.currentMarker();
    const afterKey = currentNavigationKey();
    if (
      landed?.token !== record.token ||
      landed.role !== 'provisional' ||
      (!reuseCurrent && currentKey && afterKey === currentKey)
    ) {
      record.backgroundDepth = prevDepth;
      record.backgroundKey = prevBgKey;
      record.provisionalKey = prevProvKey;
      return false;
    }
    record.provisionalKey = afterKey;
    if (afterKey) this.rememberProvisionalKey(afterKey, record.backgroundKey);
    this.records.set(record.token, record);
    this.provisionalTokens.add(record.token);
    this.syncCursor('provisional', record.token);
    this.trimRecords(record.token);
    return true;
  }

  /** Convert the committed detail entry into the base/guard pair. */
  install(record: HeroHistoryRecord) {
    if (!this.isStableForWrite()) return false;
    if (currentHeroHref() !== record.detailHref) return false;
    const current = this.currentMarker();
    if (current && current.token !== record.token) return false;
    if (current?.role === 'guard') return true;
    try {
      window.history.replaceState(stateWithMarker(markerFor(record, 'base')), '', window.location.href);
      window.history.pushState(stateWithMarker(markerFor(record, 'guard')), '', window.location.href);
    } catch {
      return false;
    }
    if (!this.isGuard(record)) return false;
    this.records.set(record.token, record);
    this.provisionalTokens.delete(record.token);
    this.syncCursor('guard', record.token);
    this.trimRecords(record.token);
    return true;
  }

  /** Collapse this record's whole ladder and land back on the gallery. */
  ensureBackground(record: HeroHistoryRecord, current: () => boolean = () => true) {
    return this.enqueue(false, () => this.collapseToBackgroundUnqueued(record, current));
  }

  /**
   * Collapse an outgoing detail ladder (`collapseRecord`) directly onto its provisional gallery
   * rung and replace that rung in place with `nextRecord`'s provisional barrier — keeping zero
   * unguarded exposure of the underlying gallery entry `[1]` and avoiding an unactivated
   * `pushState`. Falls back to landing on `[1]` and claiming `nextRecord` when no provisional
   * rung exists (`backgroundDepth === 1` or already on `[1]`).
   */
  collapseToProvisional(
    collapseRecord: HeroHistoryRecord,
    nextRecord: HeroHistoryRecord,
    current: () => boolean = () => true,
  ) {
    if (!nextRecord.backgroundKey && collapseRecord.backgroundKey) {
      nextRecord.backgroundKey = collapseRecord.backgroundKey;
    }
    return this.enqueue(false, async () => {
      if (!current() || this.hasLateTraversal()) return false;
      const expectedHref = normalizeHref(`${collapseRecord.background.pathname}${collapseRecord.background.search}`);
      const nav = navigationApi();
      const canTraverseTo = Boolean(nav && typeof nav.traverseTo === 'function');

      const writeProvisional = (reuseCurrent: boolean, bgKey: string | null): boolean => {
        if (!current() || currentHeroHref() !== expectedHref) return false;
        if (typeof isHistoryLayersIdle === 'function' && !isHistoryLayersIdle()) return false;
        const prevDepth = nextRecord.backgroundDepth;
        const prevBgKey = nextRecord.backgroundKey;
        const prevProvKey = nextRecord.provisionalKey;
        const beforeKey = currentNavigationKey();
        const existing = this.currentMarker();
        nextRecord.backgroundDepth = 2;
        nextRecord.backgroundKey = bgKey ?? prevBgKey ?? (reuseCurrent ? this.previousEntryKey() : beforeKey);
        const marker = markerFor(nextRecord, 'provisional');
        try {
          if (reuseCurrent) {
            if (existing) this.provisionalTokens.delete(existing.token);
            window.history.replaceState(stateWithMarker(marker), '', window.location.href);
          } else {
            window.history.pushState(stateWithMarker(marker), '', window.location.href);
          }
        } catch {
          nextRecord.backgroundDepth = prevDepth;
          nextRecord.backgroundKey = prevBgKey;
          nextRecord.provisionalKey = prevProvKey;
          return false;
        }
        const landed = this.currentMarker();
        const afterKey = currentNavigationKey();
        if (
          landed?.token !== nextRecord.token ||
          landed.role !== 'provisional' ||
          (!reuseCurrent && beforeKey && afterKey === beforeKey)
        ) {
          nextRecord.backgroundDepth = prevDepth;
          nextRecord.backgroundKey = prevBgKey;
          nextRecord.provisionalKey = prevProvKey;
          return false;
        }
        nextRecord.provisionalKey = afterKey;
        if (afterKey) this.rememberProvisionalKey(afterKey, nextRecord.backgroundKey);
        this.provisionalTokens.delete(collapseRecord.token);
        this.records.set(nextRecord.token, nextRecord);
        this.provisionalTokens.add(nextRecord.token);
        this.syncCursor('provisional', nextRecord.token);
        this.trimRecords(nextRecord.token);
        return true;
      };

      const marker = this.currentMarker();
      const currentHref = currentHeroHref();
      const currentKey = currentNavigationKey();

      // Case 1: Already standing on the gallery entry `[1]`.
      if (this.isAtRecordBackground(collapseRecord)) {
        this.provisionalTokens.delete(collapseRecord.token);
        this.syncCursor('background', null);
        return writeProvisional(false, collapseRecord.backgroundKey ?? currentKey);
      }

      // Case 2: Already standing on `[2: provisional A]` (reuse in place, 0 traversals).
      const onCollapseProvisional =
        currentHref === expectedHref &&
        ((marker?.token === collapseRecord.token && marker.role === 'provisional') ||
          Boolean(currentKey && collapseRecord.provisionalKey && currentKey === collapseRecord.provisionalKey));
      if (onCollapseProvisional) {
        const bgKey =
          collapseRecord.backgroundKey ??
          marker?.backgroundKey ??
          (currentKey ? (this.provisionalKeys.get(currentKey) ?? null) : null);
        return writeProvisional(true, bgKey);
      }

      if (marker && marker.token !== collapseRecord.token) return false;

      // Case 3 (Navigation API): Traverse directly onto `[2: provisional A]` and swap in place.
      const provEntry = canTraverseTo ? findNavigationEntry(collapseRecord.provisionalKey) : null;
      if (collapseRecord.backgroundDepth === 2 && provEntry && provEntry.delta !== 0 && collapseRecord.provisionalKey) {
        const targetProvKey = collapseRecord.provisionalKey;
        if (provEntry.delta < 0) {
          const ownsLadder = Boolean(
            marker?.token === collapseRecord.token ||
            currentHref === collapseRecord.detailHref ||
            (!marker && currentHref === expectedHref && this.provisionalTokens.has(collapseRecord.token)),
          );
          if (!ownsLadder) return false;
        }
        const landedAt = await this.traverseToAndConfirmAt(
          targetProvKey,
          (next, href) =>
            href === expectedHref &&
            (currentNavigationKey() === targetProvKey ||
              (next?.token === collapseRecord.token && next.role === 'provisional')),
          collapseRecord.token,
        );
        if (landedAt === null || !current() || landedAt !== this.popSerial || this.hasLateTraversal()) {
          return false;
        }
        if (currentHeroHref() !== expectedHref || currentNavigationKey() !== targetProvKey) return false;
        return writeProvisional(true, collapseRecord.backgroundKey);
      }

      // Case 3 (Non-Navigation-API fallback): Step directly onto `[2: provisional A]` and swap in place.
      if (!canTraverseTo && collapseRecord.backgroundDepth === 2) {
        const ownsUnmarked =
          !marker &&
          this.position === 'provisional' &&
          this.provisionalTokens.has(collapseRecord.token) &&
          currentHref === collapseRecord.detailHref;
        const role = marker?.role ?? (ownsUnmarked ? 'provisional' : null);
        const steps =
          role === 'guard'
            ? -2
            : role === 'base'
              ? -1
              : role === 'provisional' && currentHref === collapseRecord.detailHref
                ? -1
                : 0;
        if (steps) {
          let landedOnBackground = false;
          let overshot = false;
          const landedAt = await this.goAndConfirmAt(
            steps,
            (next, href) =>
              href === expectedHref && next?.token === collapseRecord.token && next.role === 'provisional',
            collapseRecord.token,
            (next, href) => {
              if (!next && href === expectedHref) {
                landedOnBackground = true;
                return true;
              }
              if (!next && href !== expectedHref && href !== collapseRecord.detailHref) {
                overshot = true;
                return true;
              }
              return false;
            },
          );
          const landedOnOvershoot =
            overshot ||
            (!this.currentMarker() &&
              currentHeroHref() !== expectedHref &&
              currentHeroHref() !== collapseRecord.detailHref);
          if (landedOnOvershoot && !this.currentMarker() && currentHeroHref() !== expectedHref) {
            const recovered = await this.goAndConfirm(
              1,
              (next, href) => href === expectedHref && !next,
              collapseRecord.token,
            );
            if (!recovered || !current() || !this.isAtRecordBackground(collapseRecord)) return false;
            this.provisionalTokens.delete(collapseRecord.token);
            this.syncCursor('background', null);
            return writeProvisional(false, collapseRecord.backgroundKey);
          }
          if (landedOnBackground || (!this.hasLateTraversal() && this.isAtRecordBackground(collapseRecord))) {
            if (!current() || !this.isAtRecordBackground(collapseRecord)) return false;
            this.provisionalTokens.delete(collapseRecord.token);
            this.syncCursor('background', null);
            return writeProvisional(false, collapseRecord.backgroundKey);
          }
          if (landedAt === null || !current() || landedAt !== this.popSerial || this.hasLateTraversal()) {
            return false;
          }
          const landedMarker = this.currentMarker();
          if (
            currentHeroHref() !== expectedHref ||
            landedMarker?.token !== collapseRecord.token ||
            landedMarker.role !== 'provisional'
          ) {
            return false;
          }
          return writeProvisional(true, collapseRecord.backgroundKey ?? landedMarker.backgroundKey ?? null);
        }
      }

      // Case 4: Fallback (`backgroundDepth === 1` or provisional entry missing) — land on `[1]` then push `[2]`.
      const collapsed = await this.collapseToBackgroundUnqueued(collapseRecord, current);
      if (!collapsed || !current() || !this.isAtRecordBackground(collapseRecord)) return false;
      return writeProvisional(false, collapseRecord.backgroundKey ?? currentNavigationKey());
    });
  }

  private async collapseToBackgroundUnqueued(
    record: HeroHistoryRecord,
    current: () => boolean = () => true,
  ): Promise<boolean> {
    if (!current()) return false;
    const expectedHref = normalizeHref(`${record.background.pathname}${record.background.search}`);

    if (this.isAtRecordBackground(record)) {
      this.provisionalTokens.delete(record.token);
      this.syncCursor('background', null);
      return true;
    }
    if (this.hasLateTraversal()) return false;

    const currentHref = currentHeroHref();
    const marker = this.currentMarker();
    if (marker && marker.token !== record.token) return false;

    // Exact absolute traversal via Navigation API when the background entry is addressable.
    const bg = this.findBackgroundEntry(record);
    const nav = navigationApi();
    if (bg && nav && typeof nav.traverseTo === 'function' && record.backgroundKey) {
      if (bg.delta === 0) {
        if (currentHref === expectedHref && !marker) {
          this.provisionalTokens.delete(record.token);
          this.syncCursor('background', null);
          return true;
        }
        return false;
      }
      const currentKey = currentNavigationKey();
      if (bg.delta < 0) {
        const ownsLadder = Boolean(
          marker?.token === record.token ||
          (currentKey && currentKey === record.provisionalKey) ||
          currentHref === record.detailHref ||
          (!marker && currentHref === expectedHref && this.provisionalTokens.has(record.token)),
        );
        if (!ownsLadder) return false;
      }
      // When bg.delta > 0, history already overshot behind `[1: gallery]`: traverseTo steps
      // FORWARD directly onto `record.backgroundKey` — never backward.
      const targetKey = record.backgroundKey;
      const confirmed = await this.traverseToAndConfirm(
        targetKey,
        (next, href) => href === expectedHref && !next && currentNavigationKey() === targetKey,
        record.token,
      );
      const landed = current() && confirmed && this.isAtRecordBackground(record);
      if (landed) {
        this.provisionalTokens.delete(record.token);
        this.syncCursor('background', null);
      }
      return landed;
    }

    // Non-Navigation-API fallback (Firefox 115 ESR / Safari 16.4):
    // `lib/historyLayers.ts` preserves `__picponyImageHero` across same-URL router `replaceState`,
    // so an unmarked provisional entry can only exist once the router pushed `record.detailHref`
    // before `install()` — never on an unmarked `/gallery` entry.
    const ownsUnmarkedProvisional =
      !marker &&
      this.position === 'provisional' &&
      this.provisionalTokens.has(record.token) &&
      currentHref === record.detailHref;

    const role = marker?.role ?? (ownsUnmarkedProvisional ? 'provisional' : null);
    // A provisional entry that already routed sits one level deeper.
    const routedProvisional = role === 'provisional' && currentHref === record.detailHref;
    const steps =
      role === 'guard'
        ? -(record.backgroundDepth + 1)
        : role === 'base'
          ? -record.backgroundDepth
          : role === 'provisional'
            ? routedProvisional
              ? -2
              : -1
            : 0;
    if (!steps) return false;

    let overshot = false;
    const confirmed = await this.goAndConfirm(
      steps,
      (next, href) => href === expectedHref && !next,
      record.token,
      (next, href) => {
        if (!next && href !== expectedHref && href !== record.detailHref) {
          overshot = true;
          return true;
        }
        return false;
      },
    );
    const landedOnOvershoot =
      overshot ||
      (confirmed &&
        !this.currentMarker() &&
        currentHeroHref() !== expectedHref &&
        currentHeroHref() !== record.detailHref);
    if (landedOnOvershoot && current() && !this.currentMarker() && currentHeroHref() !== expectedHref) {
      const recovered = await this.goAndConfirm(1, (next, href) => href === expectedHref && !next, record.token);
      const recoveredLanding = current() && recovered && !this.currentMarker() && currentHeroHref() === expectedHref;
      if (recoveredLanding) {
        this.provisionalTokens.delete(record.token);
        this.syncCursor('background', null);
      }
      return recoveredLanding;
    }
    const landed = current() && confirmed && !this.currentMarker() && currentHeroHref() === expectedHref;
    if (landed) {
      this.provisionalTokens.delete(record.token);
      this.syncCursor('background', null);
    }
    return landed;
  }

  /** Step back off an entry we never managed to mark. */
  returnUnmarkedToBackground(
    background: ImageHeroBackgroundLocation,
    ownerToken: string | null = null,
    current: () => boolean = () => true,
  ) {
    return this.enqueue(false, async () => {
      if (!current()) return false;
      const expected = normalizeHref(`${background.pathname}${background.search}`);
      if (currentHeroHref() === expected) {
        this.syncCursor('background', null);
        return true;
      }
      if (this.hasLateTraversal() || this.currentMarker()) return false;
      const confirmed = await this.goAndConfirm(-1, (marker, href) => !marker && href === expected, ownerToken);
      const landed = current() && confirmed && !this.currentMarker() && currentHeroHref() === expected;
      if (landed) this.syncCursor('background', null);
      return landed;
    });
  }

  /** Back overshot past the gallery entry; step forward onto it. */
  recoverSkippedBackground(record: HeroHistoryRecord) {
    return this.enqueue(false, async () => {
      const expected = normalizeHref(`${record.background.pathname}${record.background.search}`);
      if (this.isAtRecordBackground(record)) {
        this.provisionalTokens.delete(record.token);
        this.syncCursor('background', null);
        return true;
      }
      if (this.hasLateTraversal() || this.currentMarker()) return false;
      const bg = this.findBackgroundEntry(record);
      const nav = navigationApi();
      if (bg && nav && typeof nav.traverseTo === 'function' && record.backgroundKey) {
        if (bg.delta === 0) {
          const landed = this.isAtRecordBackground(record);
          if (landed) {
            this.provisionalTokens.delete(record.token);
            this.syncCursor('background', null);
          }
          return landed;
        }
        const targetKey = record.backgroundKey;
        const confirmed = await this.traverseToAndConfirm(
          targetKey,
          (marker, href) => !marker && href === expected && currentNavigationKey() === targetKey,
          record.token,
        );
        const landed = confirmed && this.isAtRecordBackground(record);
        if (landed) {
          this.provisionalTokens.delete(record.token);
          this.syncCursor('background', null);
        }
        return landed;
      }
      const confirmed = await this.goAndConfirm(1, (marker, href) => !marker && href === expected, record.token);
      if (confirmed) {
        this.provisionalTokens.delete(record.token);
        this.syncCursor('background', null);
      }
      return confirmed;
    });
  }

  /** Put the guard entry back so this detail view is closable again. */
  restoreGuard(record: HeroHistoryRecord, current: () => boolean = () => true) {
    return this.enqueue(false, async () => {
      if (!current() || this.hasLateTraversal()) return false;
      let marker = this.currentMarker();

      if (!marker || marker.token !== record.token) {
        const expectedBackground = normalizeHref(`${record.background.pathname}${record.background.search}`);
        if (currentHeroHref() !== expectedBackground) return false;
        const restoredBase = await this.goAndConfirm(
          record.backgroundDepth,
          (next) => next?.token === record.token && next.role === 'base',
          record.token,
        );
        if (!restoredBase || !current()) return false;
        marker = this.currentMarker();
      }
      if (!marker || marker.token !== record.token) return false;
      if (marker.role === 'provisional') {
        // An opening that never installed a base has no detail rung to traverse forward to.
        if (this.provisionalTokens.has(record.token)) return false;
        const restoredBase = await this.goAndConfirm(
          1,
          (next) => next?.token === record.token && next.role === 'base',
          record.token,
        );
        if (!restoredBase || !current()) return false;
        marker = this.currentMarker();
      }
      if (!marker || marker.token !== record.token) return false;
      if (marker.role === 'guard') {
        this.syncCursor('guard', record.token);
        return true;
      }
      if (marker.role !== 'base') return false;

      if (await this.goAndConfirm(1, (next) => next?.token === record.token && next.role === 'guard', record.token)) {
        if (!current() || !this.isGuard(record)) return false;
        this.syncCursor('guard', record.token);
        return true;
      }

      // A timed-out `history.go(1)` may still arrive; pushing another guard in
      // that window would permanently duplicate the pair.
      if (!current() || this.hasLateTraversal()) return false;

      const stillBase = this.currentMarker();
      if (stillBase?.token !== record.token || stillBase.role !== 'base' || currentHeroHref() !== record.detailHref) {
        return false;
      }
      try {
        window.history.pushState(stateWithMarker(markerFor(record, 'guard')), '', window.location.href);
      } catch {
        return false;
      }
      if (!this.isGuard(record)) return false;
      this.syncCursor('guard', record.token);
      return true;
    });
  }

  /**
   * Point this ladder at another picture, **in place** — 上一张 / 下一张:
   *
   *     [gallery] [provisional] [base A] [guard A]   →   [gallery] [provisional] [base B] [guard B]
   *
   * A step is not a navigation: no entry is added, Back still closes the viewer to the list it
   * was opened from, and the overlay never unmounts. From the guard, step onto the base (nothing
   * visible changes: same URL, same tree — Next's restore of it is a no-op), write the base at
   * the new URL through the router's native path (`replaceEntryUrl`), then push a fresh guard,
   * which also truncates the stale guard ahead of it. The provisional entry keeps its token, and
   * the record keeps it too: one ladder, one token, whose picture changed — so a later Forward
   * onto the provisional replays the picture the ladder now shows.
   *
   * Resolves the rewritten record, or `null` when the ladder was not where it should be (the
   * caller reconciles from the location). The traversal is confirmed only after its dispatch has
   * finished (`afterDispatch`), so nothing here runs under Next's restore of that pop.
   *
   * **The base is written only where this rewrite's own step left the ladder.** A traversal of
   * the user's can land between that step's popstate and the writes: on a busy main thread the
   * Back's commit queues up behind the step's own, and Chromium dispatches both popstates before
   * the continuation posted during the first. Written anyway, the new URL went onto whatever
   * entry the Back had reached — the list's own: the list on screen under `/pic/<id>`, a guard
   * pushed over it, and a reload opening the picture again. So no pop may have landed since the
   * step's, the base must still be current, and the caller must not have abandoned the step
   * (`signal`: the user's traversal overtook it) — otherwise nothing is written, and the
   * traversal that got there first decides what comes next.
   */
  retarget(
    record: HeroHistoryRecord,
    next: Pick<HeroHistoryRecord, 'imageId' | 'detailHref' | 'snapshot'>,
    signal?: AbortSignal,
  ): Promise<HeroHistoryRecord | null> {
    return this.enqueue<HeroHistoryRecord | null>(null, async () => {
      if (signal?.aborted || !this.isGuard(record)) return null;
      const onBase = (marker: HeroMarker | null, href: string) =>
        marker?.token === record.token && marker.role === 'base' && href === record.detailHref;
      const landedAt = await this.goAndConfirmAt(-1, onBase, record.token);
      if (
        landedAt === null ||
        signal?.aborted ||
        landedAt !== this.popSerial ||
        this.hasLateTraversal() ||
        !onBase(this.currentMarker(), currentHeroHref())
      ) {
        return null;
      }
      this.syncCursor('base', record.token);
      const updated: HeroHistoryRecord = {
        ...record,
        imageId: next.imageId,
        detailHref: normalizeHref(next.detailHref),
        snapshot: next.snapshot,
      };
      try {
        replaceEntryUrl(markerFor(updated, 'base'), updated.detailHref);
        window.history.pushState(stateWithMarker(markerFor(updated, 'guard')), '', window.location.href);
      } catch {
        return null;
      }
      if (!this.isGuard(updated)) return null;
      this.records.set(updated.token, updated);
      this.syncCursor('guard', updated.token);
      this.trimRecords(updated.token);
      return updated;
    });
  }

  /**
   * The same step for a detail with no ladder — opened without a flight (the two motion tiers
   * that do not fly), so its entry is the router's own: rewrite it at the new URL. Only while
   * that entry is still current (`fromHref`, the picture the step left) and the step still wanted:
   * a Back that landed first leaves the list's entry current, which is not this write's to take.
   */
  replaceUnownedDetail(detailHref: string, fromHref: string, signal?: AbortSignal) {
    return this.enqueue(false, async () => {
      if (signal?.aborted || this.currentMarker() || currentHeroHref() !== normalizeHref(fromHref)) {
        return false;
      }
      window.history.replaceState(null, '', normalizeHref(detailHref));
      return true;
    });
  }

  /**
   * A marker with no live record — left by a refresh or a BFCache restore.
   * Collapse its ladder as ordinary navigation; never invent an animation.
   */
  collapseOrphanMarker(marker: HeroMarker) {
    return this.enqueue(false, async () => {
      if (this.hasLateTraversal()) return false;
      const expected = normalizeHref(`${marker.background.pathname}${marker.background.search}`);
      const bg = findNavigationEntry(marker.backgroundKey ?? null);
      const nav = navigationApi();
      if (bg && nav && typeof nav.traverseTo === 'function' && marker.backgroundKey) {
        if (bg.delta === 0) {
          const landed = currentHeroHref() === expected && !this.currentMarker();
          if (landed) this.syncCursor('background', null);
          return landed;
        }
        const targetKey = marker.backgroundKey;
        const confirmed = await this.traverseToAndConfirm(
          targetKey,
          (next, href) => href === expected && !next && currentNavigationKey() === targetKey,
          marker.token,
        );
        const landed =
          confirmed && currentHeroHref() === expected && !this.currentMarker() && currentNavigationKey() === targetKey;
        if (landed) this.syncCursor('background', null);
        return landed;
      }
      const steps =
        marker.role === 'guard' ? -(marker.backgroundDepth + 1) : marker.role === 'base' ? -marker.backgroundDepth : -1;
      const confirmed = await this.goAndConfirm(steps, (next, href) => href === expected && !next, marker.token);
      if (confirmed) this.syncCursor('background', null);
      return confirmed;
    });
  }

  reconcileLocation() {
    const marker = this.currentMarker();
    const href = currentHeroHref();
    this.consumeLateTraversal(marker, href);
    this.syncCursor(positionOf(window.history.state), marker?.token ?? null);
    return { marker, position: this.position, href, stable: this.isStableForWrite() };
  }

  /** Resolves when no traversal is in flight, so a write cannot interleave. */
  waitForStable(timeout = HISTORY_TIMEOUT_MS) {
    if (this.isStableForWrite()) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      let timer = 0;
      let settled = false;
      const finish = (value: boolean) => {
        if (settled) return;
        settled = true;
        if (timer) window.clearTimeout(timer);
        this.stabilityListeners.delete(check);
        resolve(value);
      };
      const check = () => {
        if (this.isStableForWrite()) finish(true);
      };
      this.stabilityListeners.add(check);
      timer = window.setTimeout(() => finish(this.isStableForWrite()), timeout);
      check();
    });
  }

  // -------------------------------------------------------------------------

  /**
   * Serialize traversals; two concurrent `history.go` calls are unorderable. `fallback` is what
   * a transaction that threw resolves with.
   */
  private enqueue<T>(fallback: T, work: () => Promise<T>): Promise<T> {
    this.queuedTransactions += 1;
    // Step counts assume a ladder rung is current: unwind any dialog above it first.
    const run = this.transaction
      .then(settleHistoryLayers)
      .then(work, work)
      .catch(() => fallback);
    const observed = run.then(
      (value) => {
        this.queuedTransactions = Math.max(0, this.queuedTransactions - 1);
        this.notifyStability();
        return value;
      },
      () => {
        this.queuedTransactions = Math.max(0, this.queuedTransactions - 1);
        this.notifyStability();
        return fallback;
      },
    );
    this.transaction = observed.then(
      () => undefined,
      () => undefined,
    );
    return observed;
  }

  /** `navigation.traverseTo(key)` plus proof that it actually landed on that exact entry. */
  private traverseToAndConfirm(
    key: string,
    accept: (marker: HeroMarker | null, href: string) => boolean,
    ownerToken: string | null,
  ) {
    return this.traverseToAndConfirmAt(key, accept, ownerToken).then((at) => at !== null);
  }

  private traverseToAndConfirmAt(
    key: string,
    accept: (marker: HeroMarker | null, href: string) => boolean,
    ownerToken: string | null,
  ) {
    const nav = navigationApi();
    const traverseTo = nav?.traverseTo;
    if (!nav || typeof traverseTo !== 'function') return Promise.resolve(null);
    return new Promise<number | null>((resolve) => {
      let timeout = 0;
      let settled = false;
      const waiter: PopWaiter = {
        accept,
        ownerToken,
        finish: (matched, deferred = false) => {
          if (settled) return;
          settled = true;
          if (timeout) window.clearTimeout(timeout);
          this.waiters.delete(waiter);
          const at = matched ? this.popSerial : null;
          if (deferred) afterDispatch(() => resolve(at));
          else resolve(at);
        },
      };
      this.waiters.add(waiter);
      timeout = window.setTimeout(() => {
        const marker = this.currentMarker();
        const href = currentHeroHref();
        const matched = this.accepts(accept, marker, href);
        if (!matched) {
          this.lateWaiters.add({ accept, ownerToken, expiresAt: Date.now() + LATE_POP_TTL_MS });
        }
        waiter.finish(matched);
      }, HISTORY_TIMEOUT_MS);
      try {
        const result = traverseTo.call(nav, key);
        result?.finished?.catch(() => {});
        result?.committed?.then(
          () => {
            if (settled) return;
            // Handle same-entry no-ops (e.g. a concurrent user Back already moved onto `key`
            // right before the browser processed `traverseTo`, so no extra `popstate` fires).
            afterDispatch(() => {
              if (settled) return;
              if (currentNavigationKey() === key && this.accepts(accept, this.currentMarker(), currentHeroHref())) {
                waiter.finish(true);
              }
            });
          },
          () => {
            if (settled) return;
            // `committed` rejected (AbortError / InvalidStateError): this traversal will never land.
            const matched =
              currentNavigationKey() === key && this.accepts(accept, this.currentMarker(), currentHeroHref());
            waiter.finish(matched);
          },
        );
      } catch {
        waiter.finish(false);
      }
    });
  }

  /** `history.go` plus proof that it actually landed where we asked. */
  private goAndConfirm(
    delta: number,
    accept: (marker: HeroMarker | null, href: string) => boolean,
    ownerToken: string | null,
    abortOn?: (marker: HeroMarker | null, href: string) => boolean,
  ) {
    return this.goAndConfirmAt(delta, accept, ownerToken, abortOn).then((at) => at !== null);
  }

  /**
   * `goAndConfirm`, resolving the pop count at which it landed (`null` if it did not): a caller
   * that writes after the confirmation compares it with `popSerial` to prove no traversal has
   * landed in between.
   */
  private goAndConfirmAt(
    delta: number,
    accept: (marker: HeroMarker | null, href: string) => boolean,
    ownerToken: string | null,
    abortOn?: (marker: HeroMarker | null, href: string) => boolean,
  ) {
    return new Promise<number | null>((resolve) => {
      let timeout = 0;
      let settled = false;
      const waiter: PopWaiter = {
        accept,
        abortOn,
        ownerToken,
        finish: (matched, deferred = false) => {
          if (settled) return;
          settled = true;
          if (timeout) window.clearTimeout(timeout);
          this.waiters.delete(waiter);
          const at = matched ? this.popSerial : null;
          if (deferred) afterDispatch(() => resolve(at));
          else resolve(at);
        },
      };
      this.waiters.add(waiter);
      timeout = window.setTimeout(() => {
        const marker = this.currentMarker();
        const href = currentHeroHref();
        const matched = this.accepts(accept, marker, href);
        // Still pending: remember it so a very late arrival is not mistaken for
        // a fresh user gesture.
        if (!matched) {
          this.lateWaiters.add({ accept, ownerToken, expiresAt: Date.now() + LATE_POP_TTL_MS });
        }
        waiter.finish(matched);
      }, HISTORY_TIMEOUT_MS);
      try {
        window.history.go(delta);
      } catch {
        waiter.finish(false);
      }
    });
  }

  private handlePopState = (event: PopStateEvent) => {
    // A pop between a layer entry and the rung beneath it is not a ladder move.
    if (consumeHistoryLayerPop(event)) return;
    this.popSerial += 1;
    const previous = this.position;
    const previousToken = this.lastToken;
    const previousFullHref = this.lastFullHref;
    const marker = markerOf(event.state);
    const href = currentHeroHref();
    const fullHref = typeof window !== 'undefined' ? window.location.href : '';
    this.syncCursor(positionOf(event.state), marker?.token ?? null);

    const late = this.consumeLateTraversal(marker, href);
    let programmatic = late.matched;
    let programmaticToken = late.ownerToken;
    for (const waiter of [...this.waiters]) {
      if (this.accepts(waiter.accept, marker, href)) {
        programmatic = true;
        programmaticToken ??= waiter.ownerToken;
        // Settled now (the pop is ours), resolved after the dispatch — see `afterDispatch`.
        waiter.finish(true, true);
      } else if (waiter.abortOn && this.accepts(waiter.abortOn, marker, href)) {
        programmatic = true;
        programmaticToken ??= waiter.ownerToken;
        waiter.finish(false, true);
      }
    }

    const record = marker ? this.recordForToken(marker.token) : null;
    /* A pop between a live detail's `guard` and `base` keeps the exact same URL, hash, and Next.js
       App Router tree (`stateWithMarker` copied `base`'s `__NA` and tree onto `guard`). Stop
       propagation ahead of Next.js's `onPopState` (mirroring `lib/historyLayers.ts`) so `close-back`
       and `retarget` never run a redundant `ACTION_RESTORE` + React microtask flush on Frame 1. */
    const sameDetailGuardPair = Boolean(
      record &&
      marker &&
      previousToken === record.token &&
      previousFullHref === fullHref &&
      href === record.detailHref &&
      ((previous === 'guard' && this.position === 'base') || (previous === 'base' && this.position === 'guard')),
    );
    if (sameDetailGuardPair && typeof event.stopImmediatePropagation === 'function') {
      event.stopImmediatePropagation();
    }
    this.dispatchingPopState = true;
    try {
      this.listener?.({
        previous,
        position: this.position,
        marker,
        record,
        programmatic,
        programmaticToken,
        late: late.matched,
        href,
      });
    } catch {
      // A route listener is advisory; history bookkeeping must stay usable.
    } finally {
      this.dispatchingPopState = false;
    }
    this.notifyStability();
  };

  private consumeLateTraversal(marker: HeroMarker | null, href: string) {
    const now = Date.now();
    let matched = false;
    let ownerToken: string | null = null;
    for (const waiter of [...this.lateWaiters]) {
      if (waiter.expiresAt <= now) {
        this.lateWaiters.delete(waiter);
        continue;
      }
      if (!this.accepts(waiter.accept, marker, href)) continue;
      this.lateWaiters.delete(waiter);
      matched = true;
      ownerToken ??= waiter.ownerToken;
    }
    return { matched, ownerToken };
  }

  private hasLateTraversal() {
    const now = Date.now();
    for (const waiter of [...this.lateWaiters]) {
      if (waiter.expiresAt <= now) this.lateWaiters.delete(waiter);
    }
    return this.lateWaiters.size > 0;
  }

  private accepts(accept: PopWaiter['accept'], marker: HeroMarker | null, href: string) {
    try {
      return accept(marker, href);
    } catch {
      return false;
    }
  }

  private isStableForWrite() {
    return this.queuedTransactions === 0 && this.waiters.size === 0 && !this.hasLateTraversal();
  }

  private notifyStability() {
    this.stabilityListeners.forEach((listener) => {
      try {
        listener();
      } catch {
        // A stale observer cannot block the serialized history queue.
      }
    });
  }

  /** Bounded memory; the active token is always kept. */
  private trimRecords(preserveToken: string) {
    while (this.records.size > MAX_MEMORY_RECORDS) {
      const oldest = this.records.keys().next().value as string | undefined;
      if (!oldest) break;
      if (oldest === preserveToken) {
        const current = this.records.get(oldest)!;
        this.records.delete(oldest);
        this.records.set(oldest, current);
        continue;
      }
      this.records.delete(oldest);
    }
  }
}

export const imageHeroHistory = new HeroHistoryDriver();

'use client';

/**
 * What a screen was *showing*, for the length of the session.
 *
 * The half of the old page cache that is not a cache: what the server said is shared and keyed
 * by the arguments of the read (lib/resource.ts); which arguments this screen was last
 * using is private to the screen and lives here. Session-scoped on purpose — a reload
 * genuinely reloads, and signing out empties the store.
 */

import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { pageEntryKey, pushPageEntry } from '@/lib/pageHistory';

const store = new Map<string, unknown>();

/**
 * Remembered state, restored on remount: like `useState`, but the initial value is
 * whatever this key was last set to in this session. The key must be unique across the
 * app (prefix it with the screen) and must not identify a record when records share a
 * screen — use `useScreenStateFor` for that.
 */
export function useScreenState<T>(key: string, initial: T): [T, (value: T | ((prev: T) => T)) => void] {
  return useStoredState(key, initial, false);
}

function useStoredState<T>(key: string, initial: T, paged: boolean) {
  const [value, setValue] = useState<T>(() => {
    const entry = paged && currentPageState();
    if (entry && entry.has(key)) return entry.get(key) as T;
    return store.has(key) ? (store.get(key) as T) : initial;
  });

  const set = useCallback(
    (next: T | ((prev: T) => T)) => {
      /* Written here, synchronously, whenever the previous value is known without the state
         updater — always for a plain value, and for a functional one once this key has been set
         this session (the store then holds exactly what the state holds, and is already current
         for a second set in the same tick). An update issued in the render that unmounts the
         screen never runs its updater, so a store written only there kept the stale value
         (measured on /messages: a conversation closed by a navigation from inside its layer). */
      if (typeof next !== 'function' || store.has(key)) {
        const resolved = typeof next === 'function' ? (next as (p: T) => T)(store.get(key) as T) : next;
        store.set(key, resolved);
        setValue(resolved);
        return;
      }
      /* A functional update of a key never set this session: its `prev` exists only here. */
      setValue((prev) => {
        const resolved = (next as (p: T) => T)(prev);
        store.set(key, resolved);
        return resolved;
      });
    },
    [key],
  );

  return [value, set] as [T, typeof set];
}

/**
 * The same thing, scoped to a record — keyed per record because unique is not the same
 * as sufficient: a flat key would carry page 4 of one profile into another (the same
 * leak the per-tab scroll memory had).
 */
export function useScreenStateFor<T>(
  key: string,
  id: string | number | null | undefined,
  initial: T,
): [T, (value: T | ((prev: T) => T)) => void] {
  return useScreenState(`${key}#${id ?? ''}`, initial);
}

// Session-only lists keep their address. Snapshot only mounted paging fields, not drafts,
// contact selections or the rest of the session store. The browser holds no field values.
type PageState = Map<string, unknown>;
const entries = new Map<string, PageState>();
const capture = new Set<(before: PageState, after: PageState) => void>();

function currentPageState() {
  const key = pageEntryKey();
  return key ? entries.get(key) : undefined;
}

/** A page number or a field needed to interpret it (a tab, date or forum filter). */
export function usePageState<T>(key: string, initial: T) {
  const [value, set] = useStoredState(key, initial, true);
  usePageBinding(key, value, set);
  return [value, set] as const;
}

/** Restore a visited entry, but choose a fresh default on a new visit (e.g. the unread inbox tab). */
export function usePageSnapshot<T>(key: string, initial: T | (() => T)) {
  const [value, set] = useState<T>(() => {
    const entry = currentPageState();
    if (entry?.has(key)) return entry.get(key) as T;
    return typeof initial === 'function' ? (initial as () => T)() : initial;
  });
  usePageBinding(key, value, set);
  return [value, set] as const;
}

function usePageBinding<T>(key: string, value: T, set: (next: T) => void) {
  const slot = useRef<PageState | undefined>(undefined);
  useLayoutEffect(() => {
    slot.current = currentPageState();
    const restore = () => {
      const entry = currentPageState();
      if (!entry?.has(key)) return;
      slot.current = entry;
      set(entry.get(key) as T);
    };
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, [key, set]);

  useLayoutEffect(() => {
    // Keep the bound slot even when a picture covers the list: a cross-page reveal updates
    // that list entry, not the picture's, and must survive the pop back onto it.
    // Next may commit the destination URL before our popstate handler rebinds the slot.
    // Neither the outgoing snapshot nor the one about to be restored may be overwritten.
    const entry = currentPageState();
    if (!entry || entry === slot.current) slot.current?.set(key, value);
    const save = (before: PageState, after: PageState) => {
      before.set(key, value);
      after.set(key, value);
      slot.current = after;
    };
    capture.add(save);
    return () => {
      capture.delete(save);
    };
  }, [key, value]);
}

/** Give the pager `turnPage`; corrections, filter resets and image reveals use `setPage`. */
export function useScreenPage(key: string, owner?: string | number | null) {
  const [page, setPage] = usePageState(owner === undefined ? key : `${key}#${owner ?? ''}`, 1);
  const turnPage = useCallback(
    (next: number) => {
      if (next === page || !Number.isSafeInteger(next) || next < 1) return;
      const turn = pushPageEntry();
      if (turn) {
        const before = entries.get(turn.before) ?? new Map();
        const after: PageState = new Map();
        for (const save of capture) save(before, after);
        entries.set(turn.before, before);
        entries.set(turn.after, after);
      }
      setPage(next);
    },
    [page, setPage],
  );
  return { page, setPage, turnPage };
}

/**
 * Empties the store, on sign-out (alongside `clearAllResources()`): a page number
 * surviving is harmless, but a selected contact or open thread id is the previous
 * account's business.
 */
export function clearScreenState() {
  store.clear();
  entries.clear();
}

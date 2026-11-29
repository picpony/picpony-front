'use client';

import {
  finalizeTagSubscriptionSync,
  newSyncToken,
  normaliseTagName,
  syncTagSubscriptions,
  type TagCountUpdate,
  type TagSubscription,
} from '@/lib/api/tagSubscriptions';
import { TAG_COUNT_BATCH } from '@/lib/api/derpi';
import { apiErrorStatus } from '@/lib/api/errors';
import { readToken } from '@/lib/hooks';
import { derpiTagCounts, tagSubscriptions, unreadCounts } from '@/lib/resources';

/**
 * The tag-subscription sync: the only way the backend learns that a subscribed tag gained
 * pictures, and so the source of every tag-subscription update notification.
 *
 * One run: read the list; for each fifty, read their live counts from Derpibooru and report the
 * ones found (`POST /me/tag-subscription-syncs`, all under one `sync_id`); then
 * `POST /me/tag-subscription-syncs/{sync_id}/completion`, which compares, raises each updated
 * subscription's count of new pictures and writes its notification; re-read the list.
 *
 * **When**: once per tab session and account — at load and right after a sign-in — then every ten
 * minutes while the tab is in view, and on returning to it, never twice within a minute. The stamp
 * lives in `sessionStorage` keyed by a non-reversible fingerprint of the bearer token (never the
 * raw token itself), so a reload does not sync again inside the ten minutes.
 *
 * **Never on the critical path, never a storm.** The shell schedules it on an idle callback;
 * Derpibooru's reads are background-priority on its lane (which can never take a screen's last
 * slot); a rate limit ends the run's reads; one failed run waits for the next turn of the
 * schedule rather than retrying; and a run whose account signed out midway stops writing.
 */

/** Canonical `sessionStorage` key prefix for per-session sync timestamps. */
const STAMP_PREFIX = 'picpony_tag_subscription_sync:';
/** Between two runs while the tab is in view. */
export const SYNC_PERIOD_MS = 10 * 60 * 1000;
/** The least time between two attempts for one account, failed ones included. */
export const SYNC_MIN_GAP_MS = 60 * 1000;

/** Non-reversible 64-bit FNV-1a hex fingerprint so raw bearer tokens never appear in `sessionStorage` keys. */
function tokenFingerprint(token: string): string {
  let hi = 0x811c9dc5;
  let lo = 0xcbf29ce4;
  for (let i = 0; i < token.length; i += 1) {
    const code = token.charCodeAt(i);
    hi = Math.imul(hi ^ code, 0x01000193) >>> 0;
    lo = Math.imul(lo ^ (code + i), 0x01000193) >>> 0;
  }
  return `${hi.toString(16).padStart(8, '0')}${lo.toString(16).padStart(8, '0')}`;
}

export function syncStampKey(token: string): string {
  return `${STAMP_PREFIX}${tokenFingerprint(token)}`;
}

/** When the last successful run for `token` finished in this tab session, or `null`. */
export function lastSyncAt(token: string): number | null {
  try {
    const raw = sessionStorage.getItem(syncStampKey(token));
    if (raw === null) return null;
    const at = Number(raw);
    return Number.isFinite(at) && at > 0 ? at : null;
  } catch {
    return null;
  }
}

function stamp(token: string, at: number) {
  try {
    sessionStorage.setItem(syncStampKey(token), String(at));
  } catch {
    /* Storage refused: the next load syncs again, which costs requests, not correctness. */
  }
}

export interface SyncResult {
  ok: boolean;
  /** Subscriptions the backend found new pictures for. */
  updatedTags: number;
}

let running: { token: string; promise: Promise<SyncResult> } | null = null;
const attempts = new Map<string, number>();

/** Whether `token` is still the signed-in account — checked between steps. */
const current = (token: string) => readToken() === token;

async function run(token: string, now: () => number): Promise<SyncResult> {
  const failed: SyncResult = { ok: false, updatedTags: 0 };
  /* The list as the shell already has it — the drawer reads it on every signed-in document. The
     resource joins a read already in flight, answers from a fresh entry and retries a failed one,
     so a list that failed earlier costs this run one read rather than blocking every later run
     for the tab's life (G3-017: the old guard skipped on any error of any age, and the 60-second
     gate below was spent on each skip). Runs are at least `SYNC_MIN_GAP_MS` apart, which bounds
     those retries. */
  let list: TagSubscription[];
  try {
    list = await tagSubscriptions.read({ token }, { priority: 'background' });
  } catch {
    return failed;
  }
  if (!current(token)) return failed;
  if (list.length === 0) {
    stamp(token, now());
    return { ok: true, updatedTags: 0 };
  }

  const syncToken = newSyncToken();
  /* Whether a count this run reports differs from the one the list holds: only then — or when the
     backend found new pictures — does the list read afterwards answer anything new. */
  let moved = false;
  /* Whether any batch's counts were read at all. A run that could read none has nothing to
     report: it is a failed run, not a finished one (review P4-F5) — finalised and stamped, it
     held the next attempt off for ten minutes where a failure waits one. */
  let readAny = false;
  for (let start = 0; start < list.length; start += TAG_COUNT_BATCH) {
    const batch = list.slice(start, start + TAG_COUNT_BATCH);
    let counts: Record<string, number>;
    try {
      counts = await derpiTagCounts.read(
        { tags: batch.map((entry) => normaliseTagName(entry.tagName)) },
        { priority: 'background', force: true },
      );
    } catch (error) {
      /* A rate limit is the caller's: asking for the next fifty would only spend it again. */
      if (apiErrorStatus(error) === 429) break;
      continue;
    }
    if (!current(token)) return failed;
    readAny = true;
    const updates: TagCountUpdate[] = [];
    for (const entry of batch) {
      const count = counts[normaliseTagName(entry.tagName)];
      if (typeof count !== 'number') continue;
      updates.push({ subscription_id: entry.id, image_count: count });
      if (count !== entry.imageCount) moved = true;
    }
    if (updates.length === 0) continue;
    try {
      await syncTagSubscriptions(token, syncToken, updates);
    } catch {
      /* One batch the backend refused: the others still count, as in the original. */
    }
  }
  if (!current(token) || !readAny) return failed;

  let updatedTags: number;
  try {
    ({ updatedTags } = await finalizeTagSubscriptionSync(token, syncToken));
  } catch {
    return failed;
  }
  /* The backend has finished for that account; this tab writes nothing more for it once it has
     signed out (G3-023) — no stamp under its key, no forced re-read, no expired badge. */
  if (!current(token)) return { ok: true, updatedTags };
  stamp(token, now());
  /* The new counts, and — when there are any — the notifications that came with them. A run that
     found every count where the list already had it changed nothing the list shows, and the shell
     has just read it: a second read would only repeat the drawer's. */
  if (updatedTags > 0 || moved)
    void tagSubscriptions.read({ token }, { force: true, priority: 'background' }).catch(() => {});
  if (updatedTags > 0) unreadCounts.expire({ token });
  return { ok: true, updatedTags };
}

/** Run once now, joining a run already going for the same account. */
export function syncTagSubscriptionsNow(token: string, now: () => number = Date.now): Promise<SyncResult> {
  if (running?.token === token) return running.promise;
  attempts.set(token, now());
  const promise = run(token, now).finally(() => {
    if (running?.promise === promise) running = null;
  });
  running = { token, promise };
  return promise;
}

/**
 * One scheduled attempt: a run, its result handed to `onResult` — and nothing else. It never
 * rejects: it is started from a timer in the root layout on every signed-in load, and neither a
 * run nor the handler (a toast) may leave an unhandled rejection behind (G3-016).
 */
export function attemptSync(token: string, onResult: (result: SyncResult) => void): Promise<void> {
  return syncTagSubscriptionsNow(token)
    .then(onResult)
    .catch(() => {});
}

/** The first run of a tab session for this account: due when nothing has run yet. */
export function loadSyncDue(token: string): boolean {
  return lastSyncAt(token) === null;
}

/** A periodic run: due ten minutes after the last one, never within a minute of an attempt. */
export function periodicSyncDue(token: string, at: number = Date.now()): boolean {
  if (running?.token === token) return false;
  const last = lastSyncAt(token);
  if (last !== null && at - last < SYNC_PERIOD_MS) return false;
  const tried = attempts.get(token);
  return tried === undefined || at - tried >= SYNC_MIN_GAP_MS;
}

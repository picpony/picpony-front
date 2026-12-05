'use client';

/**
 * Container transform for opening a forum post, and its reverse.
 *
 * Which post was pressed, and which card was left, cross the navigation here; the transform
 * itself (`lib/forumTransitionPlay.ts`, geometry and clock in `lib/forumContainer.ts`) carries the
 * row into the card and the card back into the row inside one rounded container, the contents
 * never scaled. Deliberately not built on the gallery's `lib/hero/**` flight system, but the same
 * construction in miniature. Composes with the route cross-fade: the outgoing content is taken
 * from its still frame, so the two are registered to the pixel.
 *
 * **The card always flies complete, including on cold opens.** List rows from
 * `GET /forum/posts?summary=1` carry only a truncated summary projection and lack the full body,
 * embeds and height, so `rememberForumOrigin` never caches a summary row into `previews` (and
 * `/forum/[id]/edit` never sees one). Instead, every eligible opening press arms
 * `expectRouteContainer`: `RouteCrossFade` holds the list's still frame past both `app/loading.tsx`
 * and `<ThreadLoading data-route-fallback="" />` (up to `CONTAINER_HOLD_MS`) while the thread read
 * runs in parallel. When the complete thread lands within that window, the row morphs straight into
 * the finished card (or target reply) on the same clock; on slow networks past the bound, the route
 * calmly fades into the loading indicator without launching a fighting container transform.
 */

import { useLayoutEffect, type RefObject } from 'react';
import { getAppScroller, heroOwnsScreen } from '@/lib/appScroller';
import { motionTier } from '@/lib/appearance';
import { expectRouteContainer } from '@/lib/pageTransit';
import { warmRouteCrossFade } from '@/lib/routeCrossFade';
import type { ForumPost } from '@/lib/types/forum';

/** Viewport-space box of the row that was pressed, or of the card/reply that was left. */
export interface ForumOrigin {
  id: string;
  /** Value of the pressed row's `data-forum-row` marker (defaults to `id`; profile comments key per comment). */
  rowKey: string;
  /** Target reply id when opening or returning directly from a reply row (`#reply-{replyId}`). */
  replyId?: number;
  /** Pathname of the list that opened this thread (defaults to `'/'` for direct visits). */
  fromPath?: string;
  left: number;
  top: number;
  width: number;
  height: number;
  at: number;
}

/** How long a remembered rect stays usable — long enough for the navigation (a development
 *  build, or a phone, can spend over a second between the press and the commit), short enough
 *  that a back/forward cannot replay a stale rectangle. */
const ORIGIN_TTL_MS = 3000;
/** A preview outlives the flight: it is what a thread shows while its own read is in flight. */
const PREVIEW_TTL_MS = 5 * 60 * 1000;
const PREVIEW_MAX = 24;
const OPENED_FROM_MAX = 64;

let pending: ForumOrigin | null = null;
let returning: ForumOrigin | null = null;
/** Where each thread was last opened from (its pathname, pressed row marker and optional target reply), for the way back. */
const openedFrom = new Map<string, { pathname: string; rowKey: string; replyId?: number }>();
/** The thread last left, on every tier: its row takes the focus back (`readForumLeft` / `useForumReturn`). */
let left: { id: string; rowKey: string; fromPath: string; at: number } | null = null;
const previews = new Map<string, { post: ForumPost; at: number }>();

function boxOf(
  id: number | string,
  el: HTMLElement,
  rowKey?: string,
  fromPath?: string,
  replyId?: number,
): ForumOrigin {
  const postId = String(id);
  const rect = el.getBoundingClientRect();
  return {
    id: postId,
    rowKey: rowKey || postId,
    ...(replyId !== undefined ? { replyId } : {}),
    fromPath,
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    at: performance.now(),
  };
}

function currentPathname(): string | undefined {
  return typeof window !== 'undefined' && window.location?.pathname ? window.location.pathname : undefined;
}

/** Hands the thread the row's copy of the post, so it opens complete (see the note above). */
export function rememberForumPreview(post: ForumPost) {
  const key = String(post.id);
  previews.delete(key);
  previews.set(key, { post, at: performance.now() });
  while (previews.size > PREVIEW_MAX) previews.delete(previews.keys().next().value as string);
}

/** The post as the list last showed it, while it is fresh enough to stand in for the thread's. */
export function readForumPreview(id: number | string): ForumPost | null {
  const entry = previews.get(String(id));
  if (!entry || performance.now() - entry.at > PREVIEW_TTL_MS) return null;
  return entry.post;
}

/** Pulls the container-transform and cross-fade playback chunks on gesture intent so a first cold open never misses them. */
export function warmForumTransition() {
  if (motionTier('page') !== 'standard') return;
  warmRouteCrossFade();
  ensurePlay();
}

/** Call on the press, before pushing the route. Nothing is recorded under `off`, and the
 *  transform plays under `standard` only (under `reduced` the route's own fade is the whole
 *  transition). Only a complete (non-summary) preview is stored in `previews` so `/edit` and
 *  loading cards never render truncated content; cold opens still arm `expectRouteContainer` so
 *  `RouteCrossFade` holds the list past `<ThreadLoading data-route-fallback="" />` until the full
 *  thread lands within `CONTAINER_HOLD_MS`. Passing `replyId` aims the container transform
 *  directly at `#reply-{replyId}` instead of the post card; `allowFly: false` still records
 *  `openedFrom` for the return while skipping an opening transform (e.g. a known page 2+ reply). */
export function rememberForumOrigin(
  id: number | string,
  row: HTMLElement,
  preview?: ForumPost,
  options?: { replyId?: number; allowFly?: boolean },
) {
  const postId = String(id);
  const rowKey = row.getAttribute?.('data-forum-row') || postId;
  const pathname = currentPathname();
  const replyId = options?.replyId;
  if (pathname) {
    openedFrom.delete(postId);
    openedFrom.set(postId, { pathname, rowKey, ...(replyId !== undefined ? { replyId } : {}) });
    while (openedFrom.size > OPENED_FROM_MAX) openedFrom.delete(openedFrom.keys().next().value as string);
  }
  if (preview && !preview.summary) rememberForumPreview(preview);
  if (motionTier('page') !== 'standard') return;
  /* Warm the playback chunks even when `allowFly: false` skips the opening transform (multi-page
     reply): touch has no hover intent, so deferring `ensurePlay()` until unmount
     (`rememberForumReturn`) leaves `play` unloaded on the return's first frame. */
  warmRouteCrossFade();
  ensurePlay();
  if (options?.allowFly === false) {
    pending = null;
    return;
  }
  pending = boxOf(postId, row, rowKey, pathname, replyId);
  /* Arm the route container hold for both warm and cold opens: warm opens mount the complete card
     immediately; cold opens hold the originating list past `app/loading.tsx` and
     `<ThreadLoading data-route-fallback="" />` so the row morphs straight into the finished card
     once the response lands within `CONTAINER_HOLD_MS`. */
  expectRouteContainer(`/forum/${postId}`, ORIGIN_TTL_MS);
}

function fresh(origin: ForumOrigin | null, id: number | string): ForumOrigin | null {
  if (!origin || origin.id !== String(id)) return null;
  if (performance.now() - origin.at > ORIGIN_TTL_MS) return null;
  if (origin.width === 0 || origin.height === 0) return null;
  /* Stand down while a flight owns the screen: the premise is that the row is still painted
     where it was, and the cross-fade also stands itself down during a flight. */
  if (heroOwnsScreen()) return null;
  return origin;
}

/** Takes the rect if it belongs to this post and is still fresh.
 *
 *  Deliberately not single-use: it is read from a ref callback, which React re-runs on remounts
 *  (StrictMode's dev remount included), so destroying it on first read would leave the second
 *  attach with nothing. The id match and the TTL bound its lifetime instead.
 *
 *  Also an origin with no press behind it: Forward while this post's card or reply was still
 *  closing back into its row, which then turns back out of (`lib/routeContainerPlay.ts`). */
export function readForumOrigin(id: number | string): ForumOrigin | null {
  const postId = String(id);
  const origin = fresh(pending, postId);
  if (origin || !play?.forumReturnInFlight(postId) || heroOwnsScreen()) return origin;
  const source = openedFrom.get(postId);
  return {
    id: postId,
    rowKey: source?.rowKey ?? postId,
    ...(source?.replyId !== undefined ? { replyId: source.replyId } : {}),
    fromPath: source?.pathname,
    left: 0,
    top: 0,
    width: 0,
    height: 0,
    at: performance.now(),
  };
}

/**
 * The card's or targeted reply's rect as the thread is left, for the row to grow back out of
 * (`playForumReturn`). Recorded while still laid out — its ref's detach, which runs before React
 * removes the node — and only while on screen: a row cannot come back from somewhere the reader
 * could not see.
 */
export function rememberForumReturn(id: number | string, card: HTMLElement, options?: { replyId?: number }) {
  const postId = String(id);
  const source = openedFrom.get(postId);
  const fromPath = source?.pathname ?? '/';
  const rowKey = source?.rowKey ?? postId;
  left = { id: postId, rowKey, fromPath, at: performance.now() };
  if (motionTier('page') !== 'standard') return;
  const box = boxOf(postId, card, rowKey, fromPath, options?.replyId);
  const view = typeof getAppScroller === 'function' ? getAppScroller()?.getBoundingClientRect() : null;
  const viewTop = view ? view.top : 0;
  const viewBottom = view ? view.bottom : window.innerHeight;
  if (box.top >= viewBottom || box.top + box.height <= viewTop) {
    if (returning?.id === postId && options?.replyId === undefined) returning = null;
    return;
  }
  ensurePlay();
  returning = box;
  /* Back to the list it was opened from (`/` for the forum pane, `/user/[id]` for a profile's
     posts or comments), so the route fade runs on the container's clock. */
  expectRouteContainer(fromPath, ORIGIN_TTL_MS);
}

/** The card the list was just left from, while it is fresh. Not consumed by reading — the list
 *  reads it from an effect React may run twice — but by `clearForumReturn` once it plays. */
export function readForumReturn(): ForumOrigin | null {
  return returning && fresh(returning, returning.id);
}

export function clearForumReturn() {
  returning = null;
}

/**
 * The row key of the thread the reader has just left for this pathname, on every tier, so the
 * list's row takes focus back (`useForumReturn`; the shell's route landing prefers `data-return-focus`
 * to the page's heading). A moment's grace (`ORIGIN_TTL_MS`), then nothing; not consumed by
 * reading, since the list reads it from an effect React may run twice.
 */
export function readForumLeft(): string | null {
  if (!left || performance.now() - left.at > ORIGIN_TTL_MS) return null;
  const pathname = currentPathname();
  if (pathname && left.fromPath !== pathname) return null;
  return left.rowKey;
}

function forumRowFocusTarget(row: HTMLElement): HTMLElement | null {
  return row.matches('a[href]')
    ? row
    : (row.querySelector<HTMLElement>(':scope > a[href]') ?? row.querySelector<HTMLElement>('a[href]'));
}

/**
 * **The way back**, for any list of rows that open `/forum/[id]` (`ForumPane`, a profile's 帖子
 * and 评论 panes):
 *
 * - marks the row's link with `data-return-focus` on every tier, so the shell's route landing
 *   returns focus to the pressed row instead of the page's heading;
 * - shrinks the thread's card back into that row a frame after the list is laid out, once the
 *   restored scroll offset has landed and the incoming page is still transparent.
 *
 * Pass `active` inside `<TabPanes>` so an inactive tab never consumes a return meant for the
 * active pane, and pass `deps` (such as the current row array) so both effects re-check once rows
 * mount.
 */
export function useForumReturn(
  root: RefObject<HTMLElement | null>,
  { active = true, deps }: { active?: boolean; deps?: unknown } = {},
) {
  useLayoutEffect(() => {
    if (!active) return;
    const rowKey = readForumLeft();
    const row =
      rowKey === null ? null : root.current?.querySelector<HTMLElement>(`[data-forum-row="${CSS.escape(rowKey)}"]`);
    const target = row ? forumRowFocusTarget(row) : null;
    if (!target) return;
    target.setAttribute('data-return-focus', '');
    return () => target.removeAttribute('data-return-focus');
  }, [root, active, deps]);

  useLayoutEffect(() => {
    if (!active) return;
    const origin = readForumReturn();
    if (!origin) return;
    const pathname = currentPathname();
    if (pathname && origin.fromPath && origin.fromPath !== pathname) return;
    let stop: (() => void) | null = null;
    const frame = requestAnimationFrame(() => {
      const rowKey = origin.rowKey || origin.id;
      const row = root.current?.querySelector<HTMLElement>(`[data-forum-row="${CSS.escape(rowKey)}"]`);
      if (!row) return;
      clearForumReturn();
      stop = playForumReturn(row, origin);
    });
    return () => {
      cancelAnimationFrame(frame);
      stop?.();
    };
  }, [root, active, deps]);
}

/**
 * Facade for the container transform, which lives in `lib/forumTransitionPlay.ts` behind a
 * dynamic import. The split keeps it off the app's front door: `rememberForumOrigin` is called
 * by `ForumPostList`, rendered by the home page's forum pane, while the play half is only ever
 * wanted one navigation later.
 *
 * The warm is gesture-driven, not timer-driven: recording an origin *is* a press on a post, and
 * the detail route is a network round trip away, so the chunk is fetched exactly when it is about
 * to be needed. If it loses that race the card simply appears.
 */
let play: typeof import('@/lib/forumTransitionPlay') | null = null;
let playPromise: Promise<typeof import('@/lib/forumTransitionPlay') | null> | null = null;

function ensurePlay() {
  if (play) return Promise.resolve(play);
  if (playPromise) return playPromise;
  playPromise = import('@/lib/forumTransitionPlay').then(
    (module) => {
      play = module;
      return module;
    },
    () => null,
  );
  return playPromise;
}

/** Opening: the pressed row grows into `card`, which has just mounted. If the playback chunk is
 *  still resolving on a fast cold activation (e.g. keyboard Enter before focus warmup), join the
 *  in-flight import and launch if the card is still connected and the route snapshot is still live. */
export function playForumContainerTransform(card: HTMLElement, origin: ForumOrigin): () => void {
  if (play) return play.playForumContainerTransform(card, origin);
  let cancelled = false;
  let stop: (() => void) | null = null;
  void ensurePlay().then((module) => {
    if (cancelled || !module || !card.isConnected) return;
    stop = module.playForumContainerTransform(card, origin);
  });
  return () => {
    cancelled = true;
    stop?.();
  };
}

/** The reverse: the card the thread was left from shrinks back into `row`. */
export function playForumReturn(row: HTMLElement, origin: ForumOrigin): () => void {
  if (!play) return () => {};
  return play.playForumReturn(row, origin);
}

'use client';

/**
 * One owner for the app scroller's vertical position: RouteScrollMemory, mounted once in
 * AppLayout. `<body>` never scrolls — the real scroller is the app's `<main>` — so the
 * browser's own restoration targets a document that never moves, and Next's handler (it
 * scrollIntoViews the route segment) cannot be coordinated with the other writers: it measures
 * the segment against the document viewport, so a start-aligned jump lands off
 * `scrollTop === 0` by the page gutter, it fires after the commit and races the route
 * cross-fade, and it moves focus. So every `router.push`/`replace` and every `<Link>` passes
 * `scroll: false` — a suppression; the position is written explicitly here.
 *
 * A new pathname jumps to 0; back/forward restores the history entry's offset. Pagination
 * and tabs own the initial move. Only traversal between entries in the same paging run
 * restores here without a pathname change. Search waits for its own results instead.
 *
 * The image detail stays owned by the hero subsystem, which captures and restores its own
 * `routeScroll` and keeps two scrollers in lockstep mid-flight. `heroIsMoving()` stands this
 * module down for a gesture; the `/pic/` test covers a cold load where no session exists.
 */

import { usePathname } from 'next/navigation';
import { useEffect, useLayoutEffect, useRef } from 'react';
import { getImageHeroRuntime } from '@/lib/hero/runtime';
import { getAppScroller, heroOwnsScreen } from '@/lib/appScroller';
import { hasPendingContent, PAGE_LOADING_ATTRIBUTES } from '@/lib/pageLoadingHold';
import { cancelScroll, findHashAnchor, scrollAppToElement } from '@/lib/scrollTo';
import { clearTabScroll } from '@/lib/tabScroll';
import { noteInAppNavigation } from '@/lib/backNavigation';
import { observePageTurns, pageEntryKey, samePageRun } from '@/lib/pageHistory';

type NavigationLike = {
  addEventListener?: (type: 'currententrychange', listener: () => void) => void;
  removeEventListener?: (type: 'currententrychange', listener: () => void) => void;
};

/**
 * Offsets by history entry, for the session. Module scope like `lib/screenState.ts`: reload is
 * a legitimate reset.
 */
const offsets = new Map<string, number>();

/** The history entry key of the route currently on screen, for pre-commit scroll capture. */
let activeEntryKey: string | null = null;
/** Active deferred traversal restore (waiting past `data-route-fallback` / `data-page-loading`). */
let cancelPendingRestore: (() => void) | null = null;

/** Maximum wait for a returning dynamic route's fallback/loading boundary to clear. */
const FALLBACK_RESTORE_MS = 1500;
/** Short settle bound once fallback/loading markers are gone yet height is still catching up. */
const SETTLE_RESTORE_MS = 400;

/**
 * The entry a `popstate` landed on, consumed by the next apply. Keyed, not boolean, and that
 * is load-bearing: it is set on *every* traversal, including ones that do not change the
 * pathname (`?page=`/`?tab=` backs, the hero's own history work), while the apply only runs
 * on a pathname change. A boolean survived those and made the *next push* look like a
 * traversal; a push mints a new key, so it never matches what a traversal recorded.
 */
let traversedKey: string | null = null;

/** Use the browser's entry key (or an existing session pager slot), never a private scroll
 * marker in App Router state. Otherwise identical URLs share an offset on older engines. */
function entryKey(pathname: string) {
  return pageEntryKey() ?? `url:${pathname}${window.location.search}`;
}

/**
 * Whether the hero is mid-gesture — narrower than `heroOwnsScreen()`, which is true for as
 * long as a picture is *open*. Using the wider predicate cost the two navigations that leave
 * a detail open (to `/search`, to a profile): neither jump nor restore ran while Next's
 * handler was suppressed, so both inherited the gallery's offset. What must not be fought is
 * the hero *writing* the app scroller, which only happens inside a session (mid-flight and
 * the background restore home) — both non-idle phases. A close is safe: the hero intercepts
 * the pop and the phase is already `closing.flight` by the commit this effect runs in.
 */
function heroIsMoving() {
  const phase = getImageHeroRuntime().phase;
  return phase !== 'gallery-idle' && phase !== 'detail-idle';
}

function mayOwn(pathname: string) {
  return !heroIsMoving() && !pathname.startsWith('/pic/');
}

/**
 * Snapshot the outgoing route's live `scrollTop` right before React mutates the DOM (called from
 * `RouteCrossFade.getSnapshotBeforeUpdate`), so clicking a link while scroll momentum is still
 * settling never loses the user's position before `scrollend` fires.
 */
export function saveCurrentRouteScroll(): void {
  if (typeof window === 'undefined') return;
  const scroller = getAppScroller();
  if (!scroller) return;
  // Only the background pathname changed. Stop the old page’s glide before the next page mounts;
  // the scroller itself survives the commit, and a sidebar press never reaches it.
  cancelScroll(scroller);
  if (!activeEntryKey || cancelPendingRestore !== null || heroOwnsScreen()) return;
  const content = document.querySelector('[data-page-content]');
  if (content?.querySelector('[data-route-fallback]')) return;
  offsets.set(activeEntryKey, scroller.scrollTop);
}

/** Restore as far as the pending content allows, not into the temporary footer. A whole
 * route fallback stays at zero; a long post can restore even while its replies load. */
function applyTraversalOffset(scroller: HTMLElement, content: Element | null, target: number): boolean {
  const pending = target > 0 && content !== null && hasPendingContent(content);
  const limit = pending ? Math.max(0, content.clientHeight - scroller.clientHeight) : target;
  scroller.scrollTop = Math.min(target, limit);
  return pending;
}

/**
 * Keeps re-applying a traversal's saved scroll offset while a dynamic route's fallback
 * (`app/loading.tsx`) or first-load pane placeholder is replaced by its real content, then stops
 * immediately once the offset fits or the user starts scrolling/interacting.
 */
function scheduleTraversalRestore(scroller: HTMLElement, content: Element, target: number): void {
  cancelPendingRestore?.();
  let stopped = false;
  let sawContent = !hasPendingContent(content);
  let timer = 0;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    observer.disconnect();
    resizeObserver?.disconnect();
    window.clearTimeout(timer);
    window.removeEventListener('wheel', stop, true);
    window.removeEventListener('touchstart', stop, true);
    window.removeEventListener('pointerdown', stop, true);
    window.removeEventListener('keydown', stop, true);
    if (cancelPendingRestore === stop) cancelPendingRestore = null;
  };

  const tryApply = () => {
    if (stopped) return;
    if (!scroller.isConnected || !content.isConnected || heroIsMoving()) {
      stop();
      return;
    }
    const waiting = applyTraversalOffset(scroller, content, target);
    if (!waiting && scroller.scrollTop >= target - 1) {
      stop();
      return;
    }
    if (!waiting && !sawContent) {
      sawContent = true;
      window.clearTimeout(timer);
      timer = window.setTimeout(stop, SETTLE_RESTORE_MS);
    }
  };

  const observer = new MutationObserver(tryApply);
  observer.observe(content, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: PAGE_LOADING_ATTRIBUTES,
  });
  const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(tryApply) : null;
  resizeObserver?.observe(content);

  window.addEventListener('wheel', stop, { passive: true, capture: true });
  window.addEventListener('touchstart', stop, { passive: true, capture: true });
  window.addEventListener('pointerdown', stop, { passive: true, capture: true });
  window.addEventListener('keydown', stop, { passive: true, capture: true });

  timer = window.setTimeout(stop, sawContent ? SETTLE_RESTORE_MS : FALLBACK_RESTORE_MS);
  cancelPendingRestore = stop;
}

function useRouteScrollMemory(search: string) {
  const pathname = usePathname();
  /** The pathname the last apply ran for; `null` until the first navigation. */
  const seenRef = useRef<string | null>(null);
  /** The page content the last apply found under the scroller: `[data-page-content]` is keyed on
      the background pathname, so a page an overlay covered is the same node when it closes. */
  const contentRef = useRef<Element | null>(null);

  /* Declarative only: the document scroller never moves, so the browser had nothing to
     restore either way; `manual` keeps that true if `<body>`'s overflow ever changes. */
  useEffect(() => {
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  }, []);

  useEffect(() => {
    let lastPageKey = pageEntryKey();
    const stopObserving = observePageTurns((before, after) => {
      const scroller = getAppScroller();
      if (scroller) offsets.set(before, scroller.scrollTop);
      lastPageKey = activeEntryKey = after;
    });
    const syncSamePathKey = () => {
      if (seenRef.current !== null && window.location.pathname === seenRef.current) {
        activeEntryKey = entryKey(seenRef.current);
      }
    };
    const onPop = () => {
      const path = window.location.pathname;
      const from = lastPageKey;
      const key = entryKey(path);
      lastPageKey = traversedKey = key;
      syncSamePathKey();
      if (!from || !samePageRun(from, key) || path !== seenRef.current || path === '/search') return;
      cancelPendingRestore?.();
      if (!mayOwn(path) || window.location.hash) return;
      const scroller = getAppScroller();
      const content = contentRef.current;
      const target = offsets.get(key) ?? 0;
      if (!scroller) return;
      applyTraversalOffset(scroller, content, target);
      if (content && scroller.scrollTop < target - 1) scheduleTraversalRestore(scroller, content, target);
    };
    const nav = (window as unknown as { navigation?: NavigationLike }).navigation;
    window.addEventListener('popstate', onPop);
    nav?.addEventListener?.('currententrychange', syncSamePathKey);
    return () => {
      stopObserving();
      window.removeEventListener('popstate', onPop);
      nav?.removeEventListener?.('currententrychange', syncSamePathKey);
      cancelPendingRestore?.();
    };
  }, []);

  /* Keep `activeEntryKey` aligned on same-pathname history changes (`?tab=`, `?page=`, `?q=`)
     without running scroll restoration, so `saveCurrentRouteScroll()` snapshots into the live
     history slot rather than an earlier tab or query entry at the same pathname. */
  useLayoutEffect(() => {
    if (seenRef.current === pathname) activeEntryKey = entryKey(pathname);
  }, [pathname, search]);

  /* Saving is continuous and coalesced on rAF during scroll, flushed immediately on `scrollend`
     and `pagehide`. Suppressed while a fallback-clamped traversal restore is still settling so
     `app/loading.tsx` clamping `scrollTop` to 0 never overwrites the remembered offset. */
  useEffect(() => {
    const scroller = getAppScroller();
    if (!scroller) return;
    let frame = 0;
    const remember = () => {
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      if (heroOwnsScreen() || cancelPendingRestore !== null) return;
      if (document.querySelector('[data-page-content] [data-route-fallback]')) return;
      const key = entryKey(window.location.pathname);
      if (window.location.pathname === seenRef.current) activeEntryKey = key;
      offsets.set(key, scroller.scrollTop);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(remember);
    };
    const supportsScrollEnd = 'onscrollend' in window;
    scroller.addEventListener('scroll', onScroll, { passive: true });
    if (supportsScrollEnd) scroller.addEventListener('scrollend', remember, { passive: true });
    window.addEventListener('pagehide', remember);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      scroller.removeEventListener('scroll', onScroll);
      if (supportsScrollEnd) scroller.removeEventListener('scrollend', remember);
      window.removeEventListener('pagehide', remember);
    };
  }, [pathname]);

  /* Layout effect: the offset is in place before the frame the new page paints in. It cannot
     disturb `RouteCrossFade`'s clone — pinned from the *pre-commit* rect, in a layer that is
     a sibling of the scroller, so it does not scroll with the content. This component renders
     as the sibling immediately above that layer, making the ordering stated: an earlier
     sibling's layout effect runs first, and `getSnapshotBeforeUpdate` runs before either. */
  useLayoutEffect(() => {
    const previous = seenRef.current;
    seenRef.current = pathname;
    const content = document.querySelector('[data-page-content]');
    const samePage = content !== null && content === contentRef.current;
    contentRef.current = content;
    const key = entryKey(pathname);
    activeEntryKey = key;
    const wasTraversal = traversedKey !== null && traversedKey === key;
    traversedKey = null;
    // First mount: the browser is already at the top, and a deep link's own anchor is its own.
    if (previous === null || previous === pathname) return;
    cancelPendingRestore?.();
    noteInAppNavigation();
    /* The same rule for the page's tab groups: arriving by a push is a fresh visit, so their
       remembered offsets go; a traversal keeps them (see `lib/tabScroll.ts`). */
    if (!wasTraversal) clearTabScroll(pathname);
    if (!mayOwn(pathname)) return;
    /* A picture's overlay closing back onto the page it covered: that page never left the screen,
       so its offset is its own — and a close that nothing flies may just have moved it on purpose,
       turning the list to the picture last on screen (`revealInImageSequence`). Restoring the
       entry's offset from before the picture opened threw that away under the closing container.
       A page the router remounted (a reload, a Back into a list left for another route) is a new
       node and is restored as before. */
    if (wasTraversal && samePage && previous.startsWith('/pic/')) return;
    const scroller = getAppScroller();
    if (!scroller) return;
    /* Restore immediately when the page is already full height; if a dynamic Server Component
       returns via `app/loading.tsx` (`data-route-fallback`) or a short loading placeholder,
       watch until that boundary clears so the returning page lands at its original offset before
       paint (and before container-return measurements) instead of clamping to 0. On a fresh push
       carrying a `#hash` whose anchor is already mounted (e.g. a warmed forum reply `#reply-123`),
       position comfortably around the upper third before paint so a container transform measures
       and lands on it. */
    if (wasTraversal) {
      const target = offsets.get(key) ?? 0;
      const waiting = applyTraversalOffset(scroller, content, target);
      if (target > 0 && content && (waiting || scroller.scrollTop < target - 1)) {
        scheduleTraversalRestore(scroller, content, target);
      }
      return;
    }
    const anchor = findHashAnchor(scroller);
    if (anchor) {
      scrollAppToElement(anchor, { smooth: false, align: 'comfortable', scroller });
      return;
    }
    scroller.scrollTop = 0;
  }, [pathname]);
}

/** Renders nothing; exists so the hook can be ordered against `RouteCrossFade`. */
export default function RouteScrollMemory({ search = '' }: { search?: string }) {
  useRouteScrollMemory(search);
  return null;
}

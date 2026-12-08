'use client';

import { getImageHeroRuntime, subscribeImageHeroRuntime } from './hero/runtime';

/**
 * **The gallery under an open detail skips its off-screen cards' style work.**
 *
 * `inert` on `<main>` is what keeps the list out of reach while a detail covers it (the overlay
 * lets Tab out to the app bar, see `lib/overlay.ts`), and toggling it restyles the whole subtree:
 * lifting it on a return was 1,818 elements and 176ms of one task at 4× CPU on a phone-sized
 * home page (traced on dev.picpony.top), the largest single cost of a close, and arming it after an
 * open's landing nearly as much. Most of those elements are cards nobody can see.
 *
 * So while a detail covers the gallery (and until a return has fully settled), every masonry slot
 * takes `content-visibility: auto` (`app/globals.css`): a slot far from the viewport is skipped,
 * and the inheritance change `inert` makes waits inside it instead of running in the close. Traced
 * the same way, the lift drops to ~1,000 elements and ~89ms — what is left is the cards the
 * engine still counts as near the viewport, the detail itself and the page chrome.
 *
 * Not permanently: `content-visibility: auto` on the slots was measured slower for scrolling
 * (see the note above `.image-card` in `app/globals.css`), so after the return the slots are let
 * go a few at a time in idle slices — each paying its own deferred restyle, ~3ms — and the
 * gallery is back to plain slots within a second or so.
 */

const COVERED = 'data-gallery-covered';
const LIVE = 'data-gallery-live';
const RELEASE_CHUNK = 4;
/**
 * Frames to wait past `detail-idle` / `gallery-idle` before mutating `data-gallery-covered`
 * (`content-visibility: auto`). Keeps the 50-card DisplayLock + DrawGL spike cleanly off the
 * settle frames while staying well under browser-test idle waits (`covered_release` 150ms).
 */
const SETTLE_DEFER_FRAMES = 4;
/** Ceiling on post-`detail-idle` cover deferral if rAF is throttled in a background/headless tab. */
const COVER_DEFER_FALLBACK_MS = 100;

type Idle = (callback: () => void) => number;
type CancelIdle = (handle: number) => void;

function scheduler(): { schedule: Idle; cancel: CancelIdle } {
  const w = window as Window & {
    requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
    cancelIdleCallback?: (handle: number) => void;
  };
  if (w.requestIdleCallback && w.cancelIdleCallback) {
    return {
      schedule: (callback) => w.requestIdleCallback!(callback, { timeout: 500 }),
      cancel: (handle) => w.cancelIdleCallback!(handle),
    };
  }
  return {
    schedule: (callback) => window.setTimeout(callback, 50),
    cancel: (handle) => window.clearTimeout(handle),
  };
}

type PendingCover = {
  stage: 'waiting-idle' | 'counting-down';
  cancel: () => void;
};

const pendingCovers = new WeakMap<HTMLElement, PendingCover>();

function cancelPendingCover(main: HTMLElement) {
  const entry = pendingCovers.get(main);
  if (!entry) return;
  pendingCovers.delete(main);
  entry.cancel();
}

function applyCover(main: HTMLElement) {
  if (main.isConnected === false) return;
  main.querySelectorAll(`[${LIVE}]`).forEach((slot) => slot.removeAttribute(LIVE));
  if (!main.hasAttribute(COVERED)) main.setAttribute(COVERED, '');
}

function schedulePostSettleCover(main: HTMLElement, requireDetailIdle: boolean) {
  let frame = 0;
  let timer = 0;
  let stop: (() => void) | null = null;
  let remaining = SETTLE_DEFER_FRAMES;

  const isEligible = () => {
    const phase = getImageHeroRuntime().phase;
    if (requireDetailIdle) return phase === 'detail-idle';
    return !phase.startsWith('opening.') && phase !== 'closing.flight' && phase !== 'reversing';
  };

  const cleanup = () => {
    stop?.();
    stop = null;
    if (frame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
    if (timer) window.clearTimeout(timer);
    frame = 0;
    timer = 0;
  };

  const entry: PendingCover = {
    stage: 'counting-down',
    cancel: cleanup,
  };

  const abort = () => {
    cleanup();
    if (pendingCovers.get(main) === entry) pendingCovers.delete(main);
  };

  const commit = () => {
    abort();
    if (isEligible()) applyCover(main);
  };

  stop = subscribeImageHeroRuntime(() => {
    if (!isEligible()) abort();
  });

  const stepFrame = () => {
    frame = 0;
    if (pendingCovers.get(main) !== entry) return;
    if (!isEligible() || main.isConnected === false) {
      abort();
      return;
    }
    remaining -= 1;
    if (remaining > 0 && typeof requestAnimationFrame === 'function') {
      frame = requestAnimationFrame(stepFrame);
      return;
    }
    commit();
  };

  pendingCovers.set(main, entry);
  if (typeof requestAnimationFrame === 'function') {
    frame = requestAnimationFrame(stepFrame);
    timer = window.setTimeout(commit, COVER_DEFER_FALLBACK_MS);
  } else {
    timer = window.setTimeout(commit, 0);
  }
}

/**
 * A detail covers the gallery: skip what is off screen (idempotent).
 *
 * Defers applying `data-gallery-covered` out of opening flights and past the `detail-idle`
 * settle tail so adding `content-visibility: auto` never triggers DisplayLock invalidations or
 * masonry-item repaints during flight or handoff frames.
 */
export function coverGallery(main: HTMLElement) {
  if (main.hasAttribute(COVERED)) {
    cancelPendingCover(main);
    return;
  }
  const phase = getImageHeroRuntime().phase;
  const existing = pendingCovers.get(main);
  // Keep an already-running post-`detail-idle` countdown intact when `AppLayout` re-runs its
  // effect on `gallerySettle` changing to `'detail-idle'`.
  if (existing?.stage === 'counting-down' && phase === 'detail-idle') return;
  cancelPendingCover(main);
  if (phase.startsWith('opening.')) {
    let stop: (() => void) | null = null;
    const cancel = () => {
      stop?.();
      stop = null;
    };
    const entry: PendingCover = { stage: 'waiting-idle', cancel };
    stop = subscribeImageHeroRuntime(() => {
      const nextPhase = getImageHeroRuntime().phase;
      if (nextPhase.startsWith('opening.') || nextPhase === 'recovering') return;
      cancel();
      if (pendingCovers.get(main) === entry) pendingCovers.delete(main);
      if (nextPhase !== 'detail-idle') return;
      schedulePostSettleCover(main, true);
    });
    pendingCovers.set(main, entry);
    return;
  }
  schedulePostSettleCover(main, phase === 'detail-idle');
}

/**
 * The gallery is settled and in front again: wait past the `gallery-idle` settle frames, then
 * give the slots back a few per idle slice and drop the marker. Returns a cancel, for a detail
 * that covers the gallery again meanwhile.
 */
export function uncoverGallery(main: HTMLElement): () => void {
  cancelPendingCover(main);
  if (!main.hasAttribute(COVERED)) return () => {};
  const { schedule, cancel } = scheduler();
  let slots: HTMLElement[] | null = null;
  let index = 0;
  let handle = 0;
  let frame = 0;
  let cancelled = false;
  const step = () => {
    handle = 0;
    if (cancelled || !main.isConnected || !main.hasAttribute(COVERED)) return;
    slots ??= [...main.querySelectorAll<HTMLElement>(`.masonry-item:not([${LIVE}])`)];
    const end = Math.min(slots.length, index + RELEASE_CHUNK);
    for (; index < end; index += 1) slots[index].setAttribute(LIVE, '');
    if (index < slots.length) {
      handle = schedule(step);
      return;
    }
    main.removeAttribute(COVERED);
    main.querySelectorAll(`[${LIVE}]`).forEach((slot) => slot.removeAttribute(LIVE));
  };
  let remaining = SETTLE_DEFER_FRAMES;
  const waitSettle = () => {
    frame = 0;
    if (cancelled || !main.isConnected || !main.hasAttribute(COVERED)) return;
    remaining -= 1;
    if (remaining > 0 && typeof requestAnimationFrame === 'function') {
      frame = requestAnimationFrame(waitSettle);
      return;
    }
    handle = schedule(step);
  };
  if (typeof requestAnimationFrame === 'function') {
    frame = requestAnimationFrame(waitSettle);
  } else {
    handle = schedule(step);
  }
  return () => {
    cancelled = true;
    if (frame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
    if (handle) cancel(handle);
    frame = 0;
    handle = 0;
  };
}

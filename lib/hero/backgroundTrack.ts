'use client';

import { HERO_BACKGROUND_SINK_SCALE, HERO_PROGRESS_SAMPLES } from './constants';
import { animateScalar, isHoldingHeroMotion, type AnimationOwner } from './containerTracks';
import { parseMatrix2D } from './dom';
import type { HeroLeg } from './flight';
import { getHeroBackgroundSinkTransform } from './geometry';
import { sampleProgress } from './progress';
import { sampledTrack } from '@/lib/sampledAnimation';
import { clamp01 } from '@/lib/utils';

/**
 * Only one motion may own the shared gallery background at a time; a superseded
 * session must not reset a transform the new one is driving.
 */
const backgroundOwners = new WeakMap<HTMLElement, symbol>();

/**
 * Track every Hero/pull WAAPI animation created on `[data-image-detail-background-visual]`
 * so `clearInactiveHeroBackground` cancels them in O(1) without calling `element.getAnimations()`,
 * which forces a synchronous style recalc + layout flush on every handoff and teardown.
 */
const backgroundAnimations = new WeakMap<HTMLElement, Set<Animation>>();

export function trackHeroBackgroundAnimation(element: HTMLElement, animation: Animation) {
  let set = backgroundAnimations.get(element);
  if (!set) {
    set = new Set();
    backgroundAnimations.set(element, set);
  }
  set.add(animation);
  const cleanup = () => {
    const active = backgroundAnimations.get(element);
    if (!active) return;
    active.delete(animation);
    if (active.size === 0) backgroundAnimations.delete(element);
  };
  void animation.finished.then(cleanup, cleanup);
}

export function untrackHeroBackgroundAnimation(element: HTMLElement, animation: Animation) {
  const active = backgroundAnimations.get(element);
  if (!active) return;
  active.delete(animation);
  if (active.size === 0) backgroundAnimations.delete(element);
}

/**
 * Frames to wait past `gallery-idle` before dropping `will-change: transform` on
 * `[data-image-detail-background-visual]` (matching `coverGallery`'s settle window).
 * Keeps Blink's 1,168-element stacking-context/containing-block restyle off settle frames
 * while still releasing GPU layer memory cleanly once the gallery is idle.
 */
const BACKGROUND_WILL_CHANGE_DEFER_FRAMES = 4;
const BACKGROUND_WILL_CHANGE_IDLE_TIMEOUT_MS = 150;

/** Pending post-`gallery-idle` `will-change` release cancelers keyed by background element. */
const pendingWillChangeReleases = new WeakMap<HTMLElement, () => void>();

export type ClearHeroBackgroundOptions = {
  /** Retain `will-change: transform` across `detail-idle` so Open settle avoids a 1,168el restyle and Close F1 stays pre-promoted. */
  keepWillChange?: boolean;
  /** Release `will-change: transform` after 4 settle frames + idle slice past `gallery-idle`. */
  deferWillChangeRelease?: boolean;
};

/** Cancel any pending post-`gallery-idle` `will-change` release; returns whether one was active. */
export function cancelDeferredHeroBackgroundRelease(element: HTMLElement | null): boolean {
  if (!element) return false;
  const cancel = pendingWillChangeReleases.get(element);
  if (!cancel) return false;
  pendingWillChangeReleases.delete(element);
  cancel();
  return true;
}

/**
 * Schedule clearing `will-change: transform` on `element` after `gallery-idle` settle frames
 * plus an idle slice. Cancelled immediately if a new Hero flight or armed press takes over.
 */
export function scheduleDeferredHeroBackgroundRelease(element: HTMLElement | null): void {
  if (!element || pendingWillChangeReleases.has(element)) return;
  if (!element.style.willChange || backgroundOwners.has(element)) return;

  let cancelled = false;
  let frame = 0;
  let idleId = 0;
  let timerId = 0;
  let remaining = BACKGROUND_WILL_CHANGE_DEFER_FRAMES;

  const cleanup = () => {
    cancelled = true;
    if (frame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
    if (idleId && typeof window !== 'undefined' && typeof window.cancelIdleCallback === 'function') {
      window.cancelIdleCallback(idleId);
    }
    if (timerId) {
      const clear = typeof window !== 'undefined' ? window.clearTimeout : clearTimeout;
      clear(timerId);
    }
    frame = 0;
    idleId = 0;
    timerId = 0;
  };

  const commit = () => {
    idleId = 0;
    timerId = 0;
    if (cancelled) return;
    if (pendingWillChangeReleases.get(element) === cleanup) pendingWillChangeReleases.delete(element);
    if (backgroundOwners.has(element) || element.isConnected === false) return;
    element.style.willChange = '';
  };

  const scheduleIdle = () => {
    if (cancelled) return;
    if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
      idleId = window.requestIdleCallback(commit, { timeout: BACKGROUND_WILL_CHANGE_IDLE_TIMEOUT_MS });
    } else {
      const schedule = typeof window !== 'undefined' ? window.setTimeout : setTimeout;
      timerId = schedule(commit, 0) as unknown as number;
    }
  };

  const stepFrame = () => {
    frame = 0;
    if (cancelled) return;
    if (backgroundOwners.has(element) || element.isConnected === false) {
      if (pendingWillChangeReleases.get(element) === cleanup) pendingWillChangeReleases.delete(element);
      return;
    }
    remaining -= 1;
    if (remaining > 0 && typeof requestAnimationFrame === 'function') {
      frame = requestAnimationFrame(stepFrame);
      return;
    }
    scheduleIdle();
  };

  pendingWillChangeReleases.set(element, cleanup);
  if (typeof requestAnimationFrame === 'function') {
    frame = requestAnimationFrame(stepFrame);
  } else {
    scheduleIdle();
  }
}

export function claimHeroBackgroundOwner(element: HTMLElement, owner: symbol) {
  cancelDeferredHeroBackgroundRelease(element);
  backgroundOwners.set(element, owner);
}

export function ownsHeroBackground(element: HTMLElement | null, owner: symbol) {
  return Boolean(element && backgroundOwners.get(element) === owner);
}

export function disownHeroBackground(
  element: HTMLElement | null,
  owner: symbol,
  clear: boolean,
  keepWillChange = false,
) {
  if (!element || backgroundOwners.get(element) !== owner) return;
  if (clear) {
    element.style.transform = '';
    if (!keepWillChange) {
      element.style.transformOrigin = '';
      cancelDeferredHeroBackgroundRelease(element);
      element.style.willChange = '';
    }
  }
  backgroundOwners.delete(element);
}

export function clearInactiveHeroBackground(element: HTMLElement | null, options: ClearHeroBackgroundOptions = {}) {
  if (!element || backgroundOwners.has(element)) return false;
  const tracked = backgroundAnimations.get(element);
  if (tracked) {
    backgroundAnimations.delete(element);
    tracked.forEach((animation) => {
      try {
        animation.cancel();
      } catch {
        // A detached animation is already visually inert.
      }
    });
  }
  element.style.transform = '';
  if (options.keepWillChange) {
    cancelDeferredHeroBackgroundRelease(element);
    if (element.style.willChange !== 'transform') element.style.willChange = 'transform';
  } else {
    element.style.transformOrigin = '';
    if (options.deferWillChangeRelease) {
      scheduleDeferredHeroBackgroundRelease(element);
    } else {
      cancelDeferredHeroBackgroundRelease(element);
      element.style.willChange = '';
    }
  }
  return true;
}

/**
 * Refresh a retained idle background visual's `transform-origin` only while it is untransformed
 * and the gallery viewport centre has drifted, avoiding a Close Frame 1 style write.
 */
export function syncIdleHeroBackgroundOrigin(element: HTMLElement | null, pivot: number): void {
  if (!element || backgroundOwners.has(element) || element.style.transform) return;
  if (element.style.willChange !== 'transform' && !element.style.transformOrigin) return;
  const origin = `center ${pivot}px`;
  if (element.style.transformOrigin !== origin) element.style.transformOrigin = origin;
}

export function readBackgroundPivot(element: HTMLElement): number {
  const scroller = element.parentElement;
  return scroller ? scroller.scrollTop + scroller.clientHeight / 2 : 0;
}

export function readHeroBackgroundAmount(element: HTMLElement, precomputedTransform?: string) {
  const transform = precomputedTransform ?? getComputedStyle(element).transform;
  if (!transform || transform === 'none') return 0;
  const parsed = parseMatrix2D(transform);
  if (parsed) {
    /* The cue is a scale now, so the amount comes off `a` rather than off the translation. A
       gesture that hands the sink over mid-flight reads it back through here, so this has to
       invert `getHeroBackgroundSinkTransform` exactly. */
    return clamp01((1 - parsed.a) / (1 - HERO_BACKGROUND_SINK_SCALE));
  }
  try {
    const matrix = new DOMMatrixReadOnly(transform);
    return clamp01((1 - matrix.a) / (1 - HERO_BACKGROUND_SINK_SCALE));
  } catch {
    return 0;
  }
}

export function buildBackgroundAnimation({
  element,
  leg,
  continueFromCurrent,
  prereadAmount,
  prereadPivot,
}: {
  element: HTMLElement;
  leg: HeroLeg;
  continueFromCurrent: boolean;
  prereadAmount?: number;
  prereadPivot?: number;
}): AnimationOwner {
  const { direction, duration } = leg;
  const from = continueFromCurrent
    ? (prereadAmount ?? readHeroBackgroundAmount(element))
    : direction === 'forward'
      ? 0
      : 1;
  const to = direction === 'forward' ? 1 : 0;
  // A scale matrix excludes transform-origin. Moving the pivot while continuing from
  // s<1 moves the grid by (1-s) * pivotDelta even though the scale did not change.
  // Read the scroller pivot only when transformOrigin will actually be written.
  if (!continueFromCurrent || from <= 0.001 || !element.style.transformOrigin) {
    const centre = prereadPivot ?? readBackgroundPivot(element);
    const origin = `center ${centre}px`;
    if (element.style.transformOrigin !== origin) element.style.transformOrigin = origin;
  }
  // Defer promoting the entire gallery layer during `holdHeroMotion` (armed press) so
  // presses that become scrolls never allocate a full-gallery GPU texture; `release()` sets it.
  if (!isHoldingHeroMotion() && element.style.willChange !== 'transform') element.style.willChange = 'transform';
  // Follow the entire spring. Compressing it into an early window spent the depth in ~60ms.
  const owner = animateScalar(
    element,
    sampledTrack(
      sampleProgress(leg.progress, HERO_PROGRESS_SAMPLES),
      (p) => ({ transform: getHeroBackgroundSinkTransform(from + (to - from) * p) }),
      clamp01,
    ),
    duration,
  );
  trackHeroBackgroundAnimation(element, owner.animation);
  return owner;
}

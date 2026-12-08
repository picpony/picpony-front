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

export function claimHeroBackgroundOwner(element: HTMLElement, owner: symbol) {
  backgroundOwners.set(element, owner);
}

export function ownsHeroBackground(element: HTMLElement | null, owner: symbol) {
  return Boolean(element && backgroundOwners.get(element) === owner);
}

export function disownHeroBackground(element: HTMLElement | null, owner: symbol, clear: boolean) {
  if (!element || backgroundOwners.get(element) !== owner) return;
  if (clear) {
    element.style.transform = '';
    element.style.transformOrigin = '';
    element.style.willChange = '';
  }
  backgroundOwners.delete(element);
}

export function clearInactiveHeroBackground(element: HTMLElement | null) {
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
  element.style.transformOrigin = '';
  element.style.willChange = '';
  return true;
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
    element.style.transformOrigin = `center ${centre}px`;
  }
  // Defer promoting the entire gallery layer during `holdHeroMotion` (armed press) so
  // presses that become scrolls never allocate a full-gallery GPU texture; `release()` sets it.
  if (!isHoldingHeroMotion()) element.style.willChange = 'transform';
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

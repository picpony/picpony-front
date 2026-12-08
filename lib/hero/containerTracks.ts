'use client';

import { HERO_CONTAINER_SHAPE, HERO_PROGRESS_SAMPLES } from './constants';
import {
  createHeroRectArc,
  formatHeroContainerCompensator,
  formatHeroTransform,
  getHeroContainerPose,
  lerpHeroRect as lerpRect,
  lerpHeroRectArc,
  type HeroRect,
} from './geometry';
import type { HeroLeg } from './flight';
import { intervalProgress, sampleProgress } from './progress';
import { interpolate } from './spring';
import type { HeroDirection } from './types';
import type { SampledTrack } from '@/lib/sampledAnimation';

export type AnimationOwner = {
  animation: Animation;
  element: HTMLElement;
};

/** The three boxes a container transform needs, measured once at launch. */
export type HeroContainer = {
  /** The gallery card / thumbnail, in screen space. */
  card: HeroRect;
  /** The overlay's own box — what the window grows to or shrinks from. */
  host: HeroRect;
  /** The card's corner radius; a full-bleed overlay's is 0. */
  cardRadius: number;
};

/**
 * One leg of the container transform, with both ends stated rather than derived, so a
 * reversal can rebase it without re-deriving which direction meant what.
 */
export type HeroContainerLeg = {
  clipFrom: HeroRect;
  clipTo: HeroRect;
  radiusFrom: number;
  radiusTo: number;
  host: HeroRect;
  /**
   * The window's own bow, which is **not** the flyer's.
   *
   * It answers containment — the window has to hold the picture — while `HeroLeg.bow` answers
   * the crop budget. They must not be one scalar: sharing it meant the picture paid for the
   * window's aspect excursion by flying a straight line. `solveHeroArcContainBows` has the
   * measurement; `settleBows` is the only place either is set once a leg exists.
   */
  bow: number;
};

export type ContainerKeyframeSet = {
  clip: Keyframe[];
  corner: Keyframe[];
  cornerDelay: number;
  cornerDuration: number;
  counter: Keyframe[];
};

/** Animations created inside `holdMotionTracks`, paused at their first frame. */
let heldAnimations: Animation[] | null = null;

export function isHoldingHeroMotion(): boolean {
  return heldAnimations !== null;
}

/**
 * Build a motion without starting it: every track is created — keyframes parsed, effects
 * attached — and paused at its first frame, so `HeroMotion.release` later only has to `play()`
 * them. A press builds the opening this way inside its still-hidden Stage
 * (`HeroController.armOpen`), which takes the parse and the geometry off the click.
 */
export function holdMotionTracks<T extends { held: Animation[] | null }>(build: () => T): T {
  const previous = heldAnimations;
  heldAnimations = [];
  try {
    const motion = build();
    motion.held = heldAnimations;
    return motion;
  } finally {
    heldAnimations = previous;
  }
}

/**
 * /perf's A/B switch (`data-perf-no-corner` on `<html>`): the corner tracks are the only
 * non-composited properties in a flight, and Gecko repaints the clipped picture on every frame
 * they tick. With the switch on, a borderRadius track becomes an empty animation with the same
 * timing (so ownership, seeking and cancel are unchanged) and the corner is held at its first
 * frame. Diagnostic only; never set outside a perf run.
 */
export function cornerAblation(element: HTMLElement, keyframes: Keyframe[]): Keyframe[] {
  if (
    typeof document === 'undefined' ||
    !document.documentElement.hasAttribute('data-perf-no-corner') ||
    !keyframes.some((frame) => 'borderRadius' in frame)
  ) {
    return keyframes;
  }
  const first = keyframes[0]?.borderRadius;
  if (typeof first === 'string') element.style.borderRadius = first;
  return keyframes.map(({ offset }) => ({ offset }));
}

/**
 * Start an animation **now**, meaning at the next frame the compositor produces — never at a
 * wall-clock instant this code picks. Explicitly setting `animation.startTime` anchors a leg
 * to an instant that has already passed: if the first frame after the press lands 200ms later,
 * 200ms of the leg are already spent and only its tail plays. Let the browser assign the start
 * time; animations created in one task share it anyway.
 */
export function animateAt(
  element: HTMLElement,
  keyframes: Keyframe[],
  timing: KeyframeAnimationOptions,
): AnimationOwner {
  const animation = element.animate(cornerAblation(element, keyframes), {
    ...timing,
    fill: 'both',
  });
  if (heldAnimations) {
    animation.pause();
    animation.currentTime = 0;
    heldAnimations.push(animation);
  }
  return { animation, element };
}

/**
 * A scalar track uses two keyframes and a `linear()` easing where supported. Every
 * scalar track is one number driven through the leg's progress table (an opacity, a translate
 * distance, a scale), and both interpolate that number linearly between the same samples — so
 * the two forms draw the same frames. What differs is the press: Blink parses each keyframe's
 * value on `animate()`, 0.29ms for 49 transform keyframes against 0.04ms for one `linear()`
 * string (1×, measured). `linear()` easings run on the compositor like any other timing function.
 *
 * `sampledTrack` preserves those samples as keyframes on Chrome 109; see
 * docs/motion-system.md#browser-compatibility.
 */
export function animateScalar(element: HTMLElement, track: SampledTrack, duration: number): AnimationOwner {
  return animateAt(element, track.keyframes, { duration, easing: track.easing });
}

export function settle(owners: AnimationOwner[], finish: boolean) {
  owners.forEach(({ animation }) => {
    try {
      if (finish) animation.finish();
      animation.cancel();
    } catch {
      // Already canceled by a superseding session.
    }
  });
}

export function createContainerLeg(container: HeroContainer, direction: HeroDirection): HeroContainerLeg {
  const { card, host, cardRadius } = container;
  /* `bow: 1` is a starting point rather than an answer — `settleBows` overwrites it as soon as the
     flight leg exists, because the containment solve needs the picture's bow as its input. */
  return direction === 'forward'
    ? { clipFrom: card, clipTo: host, radiusFrom: cardRadius, radiusTo: 0, host, bow: 1 }
    : { clipFrom: host, clipTo: card, radiusFrom: 0, radiusTo: cardRadius, host, bow: 1 };
}

/** Evaluate a container leg's interpolated box and corner radius at `progress`. */
export function evaluateContainerLeg(leg: HeroContainerLeg, direction: HeroDirection, progress: number) {
  const shape = HERO_CONTAINER_SHAPE[direction];
  return {
    rect: lerpRect(leg.clipFrom, leg.clipTo, progress, leg.bow),
    radius: interpolate(leg.radiusFrom, leg.radiusTo, intervalProgress(progress, shape.start, shape.end)),
  };
}

/**
 * Turn around from wherever the box currently is, so a reversal never snaps.
 *
 * The bow it re-reads the box at is the *container's* own (`previous.bow`), not the flyer's —
 * reading it off the leg being rebased is what makes sharing one scalar unrepresentable.
 */
export function reverseContainerLeg(
  previous: HeroContainerLeg,
  direction: HeroDirection,
  progress: number,
  destination: HeroRect,
  radius: number,
  host: HeroRect,
): HeroContainerLeg {
  const current = evaluateContainerLeg(previous, direction, progress);
  return {
    ...previous,
    clipFrom: current.rect,
    // A viewport rebuild replaces clipFrom with a mid-flight pose. The endpoint must
    // still be the actual card/host, never that earlier rebase point.
    clipTo: destination,
    radiusFrom: current.radius,
    radiusTo: radius,
    host,
  };
}

/**
 * Build the window's compositor-only keyframe set once per leg so the Stage and any mid-flight
 * mirror share identical keyframe arrays without re-evaluating 48 arc poses on attach.
 *
 * `.image-detail-clip` intentionally keeps a static `0px` corner during flight (`corner: []`):
 * animating non-composited `borderRadius` on a viewport-sized clipped wrapper forced 84–97 GPU
 * tile re-rasterizations and 4–5 RenderPasses per frame on high-DPR mobile WebViews, while the
 * foreground flyer already carries the rounded picture edges. `formatHeroContainerRadius` stays
 * intact in `geometry.ts` for `bun run hero:path` containment invariants.
 */
export function buildContainerKeyframeSet(container: HeroContainerLeg, leg: HeroLeg): ContainerKeyframeSet {
  const frames = sampleProgress(leg.progress, HERO_PROGRESS_SAMPLES);
  const count = frames.length;
  const clipArc = createHeroRectArc(container.clipFrom, container.clipTo, container.bow);
  const clip: Keyframe[] = new Array(count);
  const counter: Keyframe[] = new Array(count);

  for (let index = 0; index < count; index += 1) {
    const { offset, progress } = frames[index];
    const pose = getHeroContainerPose(lerpHeroRectArc(clipArc, progress), container.host);
    clip[index] = { offset, transform: formatHeroTransform(pose) };
    counter[index] = { offset, transform: formatHeroContainerCompensator(pose) };
  }

  return { clip, corner: [], cornerDelay: 0, cornerDuration: 0, counter };
}

/**
 * The window and its counter-scale — one compositor-only group.
 *
 * Held apart from the rest of the overlay's animations because they are the only tracks a
 * mid-flight viewport change invalidates (`HeroMotion.rebuildContainer`).
 */
export function animateContainerKeyframes(
  nodes: { clip: HTMLElement; unclip: HTMLElement },
  set: ContainerKeyframeSet,
  duration: number,
): AnimationOwner[] {
  const timing = { duration, easing: 'linear' } satisfies KeyframeAnimationOptions;
  const owners: AnimationOwner[] = [];
  try {
    if (set.corner.length === 0 && nodes.clip.style.borderRadius && nodes.clip.style.borderRadius !== '0px') {
      nodes.clip.style.borderRadius = '';
    }
    owners.push(animateAt(nodes.clip, set.clip, timing));
    if (set.corner.length > 0) {
      const cornerTiming: KeyframeAnimationOptions =
        set.cornerDelay > 0
          ? { delay: set.cornerDelay, duration: set.cornerDuration, easing: 'linear' }
          : { duration: set.cornerDuration, easing: 'linear' };
      owners.push(animateAt(nodes.clip, set.corner, cornerTiming));
    }
    owners.push(animateAt(nodes.unclip, set.counter, timing));
    return owners;
  } catch (error) {
    settle(owners, false);
    throw error;
  }
}

'use client';

import { HERO_CONTAINER_SHAPE, HERO_PROGRESS_SAMPLES } from './constants';
import {
  createHeroRectArc,
  formatHeroContainerCompensator,
  formatHeroContainerRadius,
  formatHeroTransform,
  getHeroContainerPose,
  lerpHeroRect as lerpRect,
  lerpHeroRectArc,
  type HeroBoxTransform,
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

/** Screen-space radius delta below which trailing `container.corner` frames stop ticking early. */
const CONTAINER_CORNER_TRIM_EPSILON_PX = 0.5;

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
 * Build the window's keyframe set once per leg so the Stage and any mid-flight mirror share
 * identical keyframe arrays without re-evaluating 48 arc poses and 144 CSS strings on attach.
 *
 * When the corner resolves to `0px` early in the leg (e.g. `forward` reaches `0px` at
 * `progress = 0.75`, ~85ms into a 268ms flight), the non-composited `borderRadius` track ends at
 * that exact offset with `fill: 'both'`. On a return leg (`HERO_CONTAINER_SHAPE.back = 0.3..0.9`),
 * leading constant `'0px'` frames become a WAAPI `delay` (`fill: 'both'`) so return frame 1 has
 * zero corner-radius repaint, and trailing sub-0.5px tail samples are trimmed similarly.
 */
export function buildContainerKeyframeSet(container: HeroContainerLeg, leg: HeroLeg): ContainerKeyframeSet {
  const { direction, duration } = leg;
  const shape = HERO_CONTAINER_SHAPE[direction];
  const frames = sampleProgress(leg.progress, HERO_PROGRESS_SAMPLES);
  const count = frames.length;
  const clipArc = createHeroRectArc(container.clipFrom, container.clipTo, container.bow);
  const poses: HeroBoxTransform[] = new Array(count);
  const clip: Keyframe[] = new Array(count);
  const rawCorner: string[] = new Array(count);
  const localCorner: number[] = new Array(count);
  const counter: Keyframe[] = new Array(count);

  for (let index = 0; index < count; index += 1) {
    const { offset, progress } = frames[index];
    const pose = getHeroContainerPose(lerpHeroRectArc(clipArc, progress), container.host);
    poses[index] = pose;
    clip[index] = { offset, transform: formatHeroTransform(pose) };
    const radiusStr = formatHeroContainerRadius(
      pose,
      container.host,
      interpolate(container.radiusFrom, container.radiusTo, intervalProgress(progress, shape.start, shape.end)),
    );
    rawCorner[index] = radiusStr;
    localCorner[index] = radiusStr === '0px' ? 0 : Number.parseFloat(radiusStr) || 0;
    counter[index] = { offset, transform: formatHeroContainerCompensator(pose) };
  }

  let lastNonZero = -1;
  let firstNonZero = -1;
  for (let index = 0; index < count; index += 1) {
    if (rawCorner[index] !== '0px') {
      if (firstNonZero < 0) firstNonZero = index;
      lastNonZero = index;
    }
  }

  let corner: Keyframe[] = [];
  let cornerDelay = 0;
  let cornerDuration = duration;

  if (lastNonZero >= 0) {
    const last = count - 1;
    const startIndex = firstNonZero > 1 ? firstNonZero - 1 : 0;
    const finalCorner = rawCorner[last];
    const finalLocal = localCorner[last];

    let lastOutside = -1;
    for (let index = last - 1; index >= startIndex; index -= 1) {
      if (rawCorner[index] === finalCorner) continue;
      const screenDelta =
        Math.abs(finalLocal - localCorner[index]) * Math.max(poses[index].scaleX, poses[index].scaleY);
      if (screenDelta > CONTAINER_CORNER_TRIM_EPSILON_PX) {
        lastOutside = index;
        break;
      }
    }

    if (lastOutside >= startIndex || rawCorner[startIndex] !== finalCorner) {
      const endIndex = lastOutside < startIndex ? Math.min(last, startIndex + 1) : Math.min(last, lastOutside + 1);
      const startOffset = frames[startIndex].offset;
      const endOffset = frames[endIndex].offset;
      const span = endOffset - startOffset;

      if (span > 0 && (startIndex > 0 || endIndex < last)) {
        const length = endIndex - startIndex + 1;
        corner = new Array(length);
        for (let index = startIndex; index <= endIndex; index += 1) {
          corner[index - startIndex] = {
            offset: index === startIndex ? 0 : index === endIndex ? 1 : (frames[index].offset - startOffset) / span,
            borderRadius: index === endIndex ? finalCorner : rawCorner[index],
          };
        }
        cornerDelay = duration > 0 ? duration * startOffset : 0;
        cornerDuration = duration > 0 ? Math.max(1, duration * span) : 0;
      } else {
        corner = new Array(count);
        for (let index = 0; index < count; index += 1) {
          corner[index] = { offset: frames[index].offset, borderRadius: rawCorner[index] };
        }
      }
    }
  }

  return { clip, corner, cornerDelay, cornerDuration, counter };
}

/**
 * The window, its corner, and the counter-scale — one group.
 *
 * Held apart from the rest of the overlay's animations because they are the only tracks a
 * mid-flight viewport change invalidates (`HeroMotion.rebuildContainer`).
 *
 * **The corner is its own `animate()` call, and that is load-bearing.** The compositor checks
 * the property set for the animation as a whole, so mixing `transform` with `borderRadius`
 * would pull the `transform` off the compositor too. Two animations on one element keep
 * position on the compositor while the corner stays an isolated paint update.
 */
export function animateContainerKeyframes(
  nodes: { clip: HTMLElement; unclip: HTMLElement },
  set: ContainerKeyframeSet,
  duration: number,
): AnimationOwner[] {
  const timing = { duration, easing: 'linear' } satisfies KeyframeAnimationOptions;
  const owners: AnimationOwner[] = [];
  try {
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

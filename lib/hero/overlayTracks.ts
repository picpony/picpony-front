'use client';

import {
  HERO_CONTENT_FADE,
  HERO_PROGRESS_SAMPLES,
  HERO_RETURN_FADE,
  HERO_REVEAL_SELECTOR,
  HERO_SURFACE_SELECTOR,
  HIDE_CONTENT_DURATION_MS,
  HIDE_EASING,
  REVEAL_CONTENT_DURATION_MS,
  REVEAL_EASING,
} from './constants';
import { animateAt, animateScalar, type AnimationOwner } from './containerTracks';
import type { HeroLeg } from './flight';
import { intervalProgress, sampleProgress, type ProgressFrame } from './progress';
import type { HeroChoreography } from './types';
import { scaledMs } from '@/lib/appearance';
import { sampledTrack, type SampledTrack } from '@/lib/sampledAnimation';

/**
 * The detail side of a flight: a container transform, not a fade — one growing, clipping,
 * rounded box over a page that **does not move**. The box is the reveal: the destination is
 * laid out at its final size and position from the first frame (`formatHeroContainerCompensator`
 * is the window's exact inverse), and the growing edge uncovers it — the theme switch's circular
 * reveal, in a rounded rectangle. Grown to the whole navigator rather than the picture's box.
 *
 * One clock, two tracks — the window, and the content's cross-fade — plus the picture, which
 * keeps its own shared-element morph (a cropped thumbnail becoming a contained photo is worth
 * more than a plain cross-fade). The flyer is in screen space: the pair's identity leaves it
 * nothing to counter.
 */
export type OverlayContext = {
  overlay: HTMLElement;
  /** `[data-image-detail-crossfade]` — the full-width block whose contrast the fade carries. */
  content: HTMLElement | null;
  floatingBack: HTMLElement | null;
  choreography: HeroChoreography;
  fromCurrent?: Map<HTMLElement, OverlayPose>;
  /** Live opacities read before the leg writes anything (`readHeroOverlayOpacities`). */
  liveOpacity?: Map<HTMLElement, number>;
};

export type OverlayPose = { opacity: number };

export function numericOpacity(element: HTMLElement) {
  const value = Number.parseFloat(getComputedStyle(element).opacity);
  return Number.isFinite(value) ? value : 1;
}

/**
 * Every live opacity a back or dismiss leg starts from, read in one pass before the leg writes
 * anything. Read lazily inside the builders, each `getComputedStyle` landed right after an
 * `animate()` (the gallery's sink first of all) and forced a style recalc of everything dirtied
 * so far. On the slowest baseline machine (E5-2698 v3 + R5 240) that sat inside the 55–67ms
 * frames on Esc / Back.
 * Opacity is not inherited, so reading one element before another's track exists returns the
 * same value the lazy read did.
 */
export function readHeroOverlayOpacities(
  ctx: Pick<OverlayContext, 'overlay' | 'floatingBack' | 'fromCurrent'> & {
    choreography: HeroChoreography;
  },
  direction: HeroLeg['direction'],
) {
  const reads = new Map<HTMLElement, number>();
  const { overlay, floatingBack, choreography, fromCurrent } = ctx;
  if (choreography === 'dismiss') {
    const surface =
      typeof overlay.querySelector === 'function' ? overlay.querySelector<HTMLElement>(HERO_SURFACE_SELECTOR) : null;
    const targets = new Set<HTMLElement>([
      ...(surface ? [surface] : []),
      ...overlay.querySelectorAll<HTMLElement>(HERO_REVEAL_SELECTOR),
      ...(floatingBack ? [floatingBack] : []),
    ]);
    targets.forEach((element) => {
      if (!fromCurrent?.has(element)) reads.set(element, numericOpacity(element));
    });
  } else if (floatingBack && direction !== 'forward' && !fromCurrent?.get(floatingBack)) {
    reads.set(floatingBack, numericOpacity(floatingBack));
  }
  return reads;
}

/**
 * Read shared presentation before cancelling any track; one reversal, one pose.
 *
 * Non-dismiss container reversals only animate `content` and `floatingBack`, so skipping
 * `querySelectorAll` when `!includeReveal` avoids scanning the overlay subtree on every
 * mid-flight `forward <-> back` turn.
 */
export function readOverlayPoses(
  overlay: HTMLElement | null,
  content: HTMLElement | null,
  floatingBack: HTMLElement | null,
  includeReveal: boolean,
) {
  const poses = new Map<HTMLElement, OverlayPose>();
  if (content) poses.set(content, { opacity: numericOpacity(content) });
  if (floatingBack && !poses.has(floatingBack)) {
    poses.set(floatingBack, { opacity: numericOpacity(floatingBack) });
  }
  if (includeReveal && overlay) {
    const surface =
      typeof overlay.querySelector === 'function' ? overlay.querySelector<HTMLElement>(HERO_SURFACE_SELECTOR) : null;
    if (surface && !poses.has(surface)) poses.set(surface, { opacity: numericOpacity(surface) });
    overlay.querySelectorAll<HTMLElement>(HERO_REVEAL_SELECTOR).forEach((element) => {
      if (!poses.has(element)) poses.set(element, { opacity: numericOpacity(element) });
    });
  }
  return poses;
}

/**
 * An opacity threshold on the leg's **travel**, not on its wall clock —
 * `MaterialContainerTransform` applies `ProgressThresholds` to the animator's interpolated
 * fraction, so "0.60" means "when the box is 60% home". Every fade window must be sampled this
 * way or one gesture is measured on two clocks.
 */
export function fadeTrack(
  frames: readonly ProgressFrame[],
  interval: { start: number; end: number },
  from: number,
  to: number,
): SampledTrack {
  return sampledTrack(
    frames,
    (p) => ({ opacity: from + (to - from) * p }),
    (progress) => intervalProgress(progress, interval.start, interval.end),
  );
}

/**
 * Continue the finger's surface and content fade smoothly to zero while the flyer returns to the card.
 */
export function buildDismissAnimations(
  overlay: HTMLElement,
  floatingBack: HTMLElement | null,
  leg: HeroLeg,
  liveOpacity?: Map<HTMLElement, number>,
  fromCurrent?: Map<HTMLElement, OverlayPose>,
): AnimationOwner[] {
  const owners: AnimationOwner[] = [];
  const surface =
    typeof overlay.querySelector === 'function' ? overlay.querySelector<HTMLElement>(HERO_SURFACE_SELECTOR) : null;
  const targets = new Set<HTMLElement>([
    ...(surface ? [surface] : []),
    ...overlay.querySelectorAll<HTMLElement>(HERO_REVEAL_SELECTOR),
    ...(floatingBack ? [floatingBack] : []),
  ]);
  targets.forEach((element) => {
    owners.push(
      animateAt(
        element,
        [
          {
            opacity: fromCurrent?.get(element)?.opacity ?? liveOpacity?.get(element) ?? numericOpacity(element),
          },
          { opacity: 0 },
        ],
        // The leg's own duration, not the closing constant: an interrupted reverse runs
        // short, and a fade outliving its own flight left the surface visibly settling
        // after the flyer had landed.
        { duration: leg.duration, easing: HIDE_EASING },
      ),
    );
  });
  return owners;
}

export function buildOverlayAnimations(ctx: OverlayContext, leg: HeroLeg): AnimationOwner[] {
  const { overlay, content, floatingBack, choreography, fromCurrent, liveOpacity } = ctx;
  const { direction, duration } = leg;
  const owners: AnimationOwner[] = [];
  if (choreography === 'dismiss') {
    return buildDismissAnimations(overlay, floatingBack, leg, liveOpacity, fromCurrent);
  }
  /* **The window is the reveal; the content only dissolves.** The page behind it is laid out at
     its final size and position and held there — no travel, no scale. The plane never fades in
     (it is the mask's own fill); the content cross-fades over 0.15 → 0.85 forward, following the
     window in as `MaterialContainerTransform`'s children do, and over `HERO_RETURN_FADE`
     (0 → 0.3) back, gone before the window has finished shrinking. A reversal continues from the
     live opacity (`fromCurrent`), which is also what `readOverlayPoses` reads for a mid-leg
     turn. */
  const contentWindow = direction === 'forward' ? HERO_CONTENT_FADE.forward : HERO_RETURN_FADE;
  if (content) {
    owners.push(
      animateScalar(
        content,
        fadeTrack(
          sampleProgress(leg.progress, HERO_PROGRESS_SAMPLES),
          fromCurrent ? { ...contentWindow, start: 0 } : contentWindow,
          fromCurrent?.get(content)?.opacity ?? (direction === 'forward' ? 0 : 1),
          direction === 'forward' ? 1 : 0,
        ),
        duration,
      ),
    );
  }
  // Container returns keep the surface opaque inside the shrinking window; reopening a dismissed
  // surface restores its faded backdrop and reveal blocks from their captured live opacities.
  if (direction === 'forward' && fromCurrent) {
    // A cancelled pull restores layout before this leg. Continue its faded surface and reveal
    // elements from their captured opacity, so resetting the gesture cannot flash them back at
    // full contrast.
    const surface =
      typeof overlay.querySelector === 'function' ? overlay.querySelector<HTMLElement>(HERO_SURFACE_SELECTOR) : null;
    const targets = new Set<HTMLElement>([
      ...(surface ? [surface] : []),
      ...overlay.querySelectorAll<HTMLElement>(HERO_REVEAL_SELECTOR),
    ]);
    for (const element of targets) {
      const current = fromCurrent.get(element);
      if (!current || current.opacity >= 1) continue;
      owners.push(
        animateAt(element, [{ opacity: current.opacity }, { opacity: 1 }], {
          duration: Math.min(duration, scaledMs(REVEAL_CONTENT_DURATION_MS, 'image')),
          easing: REVEAL_EASING,
        }),
      );
    }
  }
  /* The floating back button renders *outside* the overlay, so the mask never reaches it and
     the container's parameter has no claim on it: it keeps the motion table's "small thing
     entering" row. Do not "finish the job" by moving it onto the leg's progress.
     **Opacity only** — the same rule as everything else in this transform: chrome dissolves,
     it does not travel. Its 8px rise was the last element of the old staircase on screen. */
  if (floatingBack) {
    const current = fromCurrent?.get(floatingBack);
    owners.push(
      animateAt(
        floatingBack,
        direction === 'forward'
          ? [{ opacity: current?.opacity ?? 0 }, { opacity: 1 }]
          : [
              {
                opacity: current?.opacity ?? liveOpacity?.get(floatingBack) ?? numericOpacity(floatingBack),
              },
              { opacity: 0 },
            ],
        direction === 'forward'
          ? {
              duration: Math.min(duration, scaledMs(REVEAL_CONTENT_DURATION_MS, 'image')),
              easing: REVEAL_EASING,
            }
          : {
              duration: Math.min(duration, scaledMs(HIDE_CONTENT_DURATION_MS, 'image')),
              easing: HIDE_EASING,
            },
      ),
    );
  }
  return owners;
}

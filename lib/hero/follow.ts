'use client';

/**
 * One scroll position, two surfaces — on the compositor.
 *
 * While a picture opens, the browser delivers the reader's scroll to whichever scroller it
 * latched when the touch or wheel stream began: the Stage's. Once the routed detail is what the
 * reader sees, it has to move with that stream. Mirroring `scrollTop` from the Stage's scroll
 * events does that on the **main thread**, at the event rate, in exactly the window where the
 * main thread is busiest (the route committing, its body publishing, the final image decoding):
 * a 60–200ms task there is 4–12 frames in which the picture under the finger does not move — the
 * "scrolling drops frames until the detail has loaded" of an open.
 *
 * A scroll-driven animation does not need the main thread at all. Its timeline is the Stage
 * scroller's own offset, so the compositor that scrolls the Stage translates the route's content
 * by the same amount in the same frame: `translateY(base − offset)`, with the route scroller
 * itself parked at `base`. Committing (`commit`) folds the translate back into a real scroll
 * position in one task, so there is no frame in which both or neither apply.
 *
 * Where `ScrollTimeline` is missing the caller falls back to the event-rate bridge.
 */

export type HeroScrollFollow = {
  /** Re-read the source's range (or accept a caller-measured range) after scroll height changes. */
  refresh: (knownRange?: number) => void;
  /** Turn the translate into a real scroll position (one task) and stop following. */
  commit: (offsets?: { source: number; target: number }) => void;
  /** Stop following without touching the target's scroll position. */
  release: () => void;
};

/** Measured before the route's reveal changes its styles; see docs/hero.md#rendering-constraints. */
export type HeroScrollFollowStart = { source: number; target: number; range: number };

type ScrollTimelineCtor = new (options: {
  source: Element;
  axis?: 'block' | 'inline' | 'x' | 'y';
}) => AnimationTimeline;

function scrollTimelineCtor(): ScrollTimelineCtor | null {
  if (typeof window === 'undefined') return null;
  const ctor = (window as unknown as { ScrollTimeline?: ScrollTimelineCtor }).ScrollTimeline;
  return typeof ctor === 'function' ? ctor : null;
}

export function canFollowHeroScroll() {
  return scrollTimelineCtor() !== null;
}

export type HeroWindowScroll = {
  /** Screen displacement to fold into a replacement window leg before releasing this one. */
  offset: () => number;
  release: () => void;
};

/**
 * A returning window travels with the gallery plane that carries its flyer. Its scroller gets
 * the inverse translation so the departing content stays stationary inside the moving clip.
 * Independent translate tracks compose with the window's existing transform/counter-transform.
 * See docs/hero.md#window-content-and-interruption.
 */
export function followHeroWindowScroll(
  source: HTMLElement,
  clip: HTMLElement,
  content: HTMLElement,
  initial: { top: number; range: number; currentTop?: number },
): HeroWindowScroll {
  const { top, range, currentTop } = initial;
  const animations: Animation[] = [];
  const original = { clip: clip.style.translate, content: content.style.translate };
  let fallback = false;
  let wroteFallback = false;
  let listening = false;
  let released = false;
  const offset = () => (released ? 0 : top - source.scrollTop);
  const applyDistance = (distance: number) => {
    wroteFallback = true;
    clip.style.translate = `0 ${distance}px`;
    content.style.translate = `0 ${-distance}px`;
  };
  const sync = () => {
    applyDistance(offset());
  };
  const Ctor = scrollTimelineCtor();
  if (Ctor && range > 0) {
    try {
      const timeline = new Ctor({ source, axis: 'block' });
      const timing = { timeline, fill: 'both', easing: 'linear' } as KeyframeAnimationOptions;
      animations.push(clip.animate([{ translate: `0 ${top}px` }, { translate: `0 ${top - range}px` }], timing));
      animations.push(content.animate([{ translate: `0 ${-top}px` }, { translate: `0 ${range - top}px` }], timing));
    } catch {
      animations.forEach((animation) => animation.cancel());
      animations.length = 0;
    }
  }
  if (animations.length === 0) {
    fallback = true;
    // Skip an eager `source.scrollTop` read & no-op `0 0px` write when the caller already knows
    // the scroller is at `top` (normal return launch right after `animate()` calls); remounted
    // mirrors omit `currentTop` so they still adopt scroll that already happened.
    const initialDistance = currentTop !== undefined ? top - currentTop : offset();
    if (initialDistance !== 0) applyDistance(initialDistance);
    if (range > 0 || initialDistance !== 0) {
      listening = true;
      source.addEventListener('scroll', sync, { passive: true });
    }
  }
  return {
    offset,
    release: () => {
      if (released) return;
      released = true;
      animations.forEach((animation) => animation.cancel());
      if (fallback) {
        if (listening) source.removeEventListener('scroll', sync);
        if (wroteFallback) {
          clip.style.translate = original.clip;
          content.style.translate = original.content;
        }
      }
    },
  };
}

/**
 * @param source  The scroller the input is latched to (the Stage's).
 * @param target  The scroller whose content must look scrolled with it (the route's).
 * @param node    What carries the translate: one or more children of `target` with no transform of
 *   their own for the duration (the cross-fade block in the stacked layout, or the scrolling
 *   right-column blocks in the split layout so the sticky media pane stays pinned).
 */
export function followHeroScroll(
  source: HTMLElement,
  target: HTMLElement,
  node: HTMLElement | readonly HTMLElement[],
  initial?: HeroScrollFollowStart,
): HeroScrollFollow | null {
  const Ctor = scrollTimelineCtor();
  if (!Ctor) return null;
  const nodes = Array.isArray(node) ? [...node] : [node];
  if (nodes.length === 0) return null;
  const base = initial?.source ?? source.scrollTop;
  const targetTop = initial?.target ?? target.scrollTop;
  if (targetTop !== base) target.scrollTop = base;
  /* The browser clamps; the translate has to start from where the target really is, or the
     first frame is off by the clamp. */
  const parked = targetTop === base ? targetTop : target.scrollTop;
  let range = -1;
  let animations: Animation[] = [];
  let done = false;

  const keyframes = (max: number): Keyframe[] => [
    { transform: `translate3d(0, ${(parked - 0).toFixed(3)}px, 0)` },
    { transform: `translate3d(0, ${(parked - max).toFixed(3)}px, 0)` },
  ];

  try {
    const timeline = new Ctor({ source, axis: 'block' });
    range = initial?.range ?? Math.max(0, source.scrollHeight - source.clientHeight);
    const frames = keyframes(range);
    const timing = { timeline, fill: 'both', easing: 'linear' } as KeyframeAnimationOptions;
    animations = nodes.map((item) => item.animate(frames, timing));
  } catch {
    animations.forEach((animation) => animation.cancel());
    animations = [];
    target.scrollTop = base;
    return null;
  }

  const stop = () => {
    if (done) return;
    done = true;
    for (const animation of animations) {
      try {
        animation.cancel();
      } catch {
        // Already cancelled with its node.
      }
    }
    animations = [];
  };

  return {
    refresh: (knownRange?: number) => {
      if (done || animations.length === 0) return;
      const next = knownRange ?? Math.max(0, source.scrollHeight - source.clientHeight);
      if (next === range) return;
      range = next;
      const frames = keyframes(next);
      for (const animation of animations) {
        try {
          (animation.effect as KeyframeEffect | null)?.setKeyframes(frames);
        } catch {
          // A detached effect has nothing on screen to keep in step.
        }
      }
    },
    commit: (offsets) => {
      if (done) return;
      const offset = offsets?.source ?? source.scrollTop;
      if ((offsets?.target ?? target.scrollTop) !== offset) target.scrollTop = offset;
      stop();
    },
    release: stop,
  };
}

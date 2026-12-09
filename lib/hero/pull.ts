'use client';

import {
  BACKGROUND_REVEAL_DISTANCE_PX,
  DISMISS_DISTANCE_PX,
  DRAG_RESISTANCE_PX,
  HERO_BACKGROUND_SINK_SCALE,
  HERO_CHROME_SELECTOR,
  HERO_REVEAL_SELECTOR,
  HERO_SURFACE_SELECTOR,
  PULL_RELEASE_DURATION_MS,
  PULL_RELEASE_MIN_DURATION_MS,
  PULL_RELEASE_RESPONSE,
  SURFACE_FADE_DISTANCE_PX,
} from './constants';
import { trackHeroBackgroundAnimation, untrackHeroBackgroundAnimation } from './backgroundTrack';
import { getHeroBackgroundVisual, leaseInlineStyles, type DomLease } from './dom';
import { getHeroBackgroundSinkTransform } from './geometry';
import { progressAt, relaunch, sampleProgress, type HeroProgressModel } from './progress';
/* One reader for the app; see the note in `lib/hero/motion.ts`. Only `off` is checked
   below: a drag release is the finger's own momentum being honoured, not an animation
   played at the user, which is the same line M3 draws when it settles a drawer's drag on
   a spring while closing it on an effects curve. */
import { motionScale, motionTier } from '@/lib/appearance';
import { sampledTrack, type SampledTrack } from '@/lib/sampledAnimation';
import { clamp, clamp01 } from '@/lib/utils';
import { heroProbeMark } from './probe';

const PULL_ATTRIBUTE = 'imageHeroPulling';
const PULL_READY_ATTRIBUTE = 'imageHeroPullReady';
/** Keyframes per pull-settle spring — matches `step.ts`'s `RELEASE_SAMPLES`. */
const PULL_SETTLE_SAMPLES = 24;
const PULL_TARGET_SELECTOR = `.os-detail-slot, .image-detail-overlay-scroll, .image-detail-overlay-content, ${HERO_SURFACE_SELECTOR}, ${HERO_REVEAL_SELECTOR}, ${HERO_CHROME_SELECTOR}`;

type PullStyle = {
  element: HTMLElement;
  property: 'transform' | 'opacity';
  role: 'transform' | 'content' | 'surface';
  original: string;
  rawWritten: string;
};

function leaseBackgroundWillChange(element: HTMLElement): DomLease {
  if (typeof leaseInlineStyles === 'function') {
    return leaseInlineStyles(element, { willChange: 'transform' });
  }
  const previous = element.style.willChange;
  element.style.willChange = 'transform';
  let released = false;
  return {
    release() {
      if (released) return;
      released = true;
      if (element.style.willChange === 'transform') element.style.willChange = previous;
    },
  };
}

type PullSettleState = {
  start: number;
  startRawX: number;
  duration: number;
  startedAt: number;
  model: HeroProgressModel;
  animations: Animation[];
  primary: Animation | null;
  background: { element: HTMLElement; animation: Animation } | null;
  transformTrack: SampledTrack;
  opacityTrack: SampledTrack | null;
  surfaceOpacityTrack: SampledTrack | null;
  resolve: () => void;
};

export type HeroPullSample = {
  /** Downward finger travel past the touch slop, in px. Drives every derived value. */
  raw: number;
  /** Raw horizontal finger travel past the claim point, before rubber-band scaling. */
  rawX: number;
  /** Rubber-banded travel actually applied to the surface. */
  distance: number;
  /** Horizontal travel applied once the drag is claimed, at the vertical band's ratio. */
  x: number;
  opacity: number;
  /** Backdrop opacity for `[data-image-detail-surface]`, locked 1:1 with the gallery scale reveal. */
  surfaceOpacity: number;
  backgroundAmount: number;
};

/** The nodes a dismissible detail surface is made of. */
export type HeroPullNodes = {
  /** Owns the moving pull container, fading surface backdrop, and fading reveal nodes. */
  overlay: HTMLElement;
  /** Rendered outside the overlay; participates in the same veil. */
  floatingBack: HTMLElement | null;
};

export type HeroPullOptions = {
  /**
   * Further surfaces the gesture moves with its own — the routed detail an opening revealed
   * early in the Stage's place (`HeroMotion.attachMirror`). Read when a pull begins and whenever
   * the surface's tree changes, so a mirror that arrives mid-drag is picked up.
   */
  mirrors?: () => readonly HTMLElement[];
  /** Mirror the drag onto an in-flight flyer's compensator. */
  onOffset?: (distance: number, x: number) => void;
  /** Fired once per gesture, after the first pose is ready to take over. */
  onSeize?: () => void;
  /** Held for the duration of the gesture (e.g. the destination thumbnail). */
  acquireLease?: () => DomLease | null;
};

/**
 * Resolve the non-scrolling container that receives the pull `transform`:
 * `.os-detail-slot` on routed detail overlays (outside OverlayScrollbars' viewport so dragging
 * never mutates scrollable overflow bounds or wakes its MutationObserver) or
 * `.image-detail-overlay-scroll` on the Stage, while `[data-image-detail-surface]` stays
 * stationary and fades behind it.
 */
export function resolveHeroPullTarget(surface: HTMLElement): HTMLElement | null {
  const scroller = surface.querySelector<HTMLElement>('.image-detail-overlay-scroll');
  if (scroller) {
    return scroller.closest<HTMLElement>('.os-detail-slot') ?? scroller;
  }
  return surface.querySelector<HTMLElement>('.image-detail-overlay-content');
}

function isRelevantPullNode(node: Node): boolean {
  if (!(node instanceof Element)) return false;
  return node.matches(PULL_TARGET_SELECTOR) || node.querySelector(PULL_TARGET_SELECTOR) !== null;
}

function hasRelevantPullMutation(records: readonly MutationRecord[]): boolean {
  for (let i = 0; i < records.length; i += 1) {
    const { addedNodes, removedNodes } = records[i];
    for (let j = 0; j < addedNodes.length; j += 1) {
      if (isRelevantPullNode(addedNodes[j])) return true;
    }
    for (let j = 0; j < removedNodes.length; j += 1) {
      if (isRelevantPullNode(removedNodes[j])) return true;
    }
  }
  return false;
}

function resistedDistance(raw: number) {
  const positive = Math.max(0, raw);
  // Asymptotic rubber band: the surface never runs away from the finger.
  return positive / (1 + positive / DRAG_RESISTANCE_PX);
}

/* The vertical travel keeps its rubber band (an owner decision: it does not cost the feel). The
   horizontal follow, once the drag is claimed, takes the *same* ratio, so the surface moves
   along the finger's own direction instead of sliding sideways faster than it sinks. */
export function createPullSample(rawDistance: number, x = 0): HeroPullSample {
  const raw = Math.max(0, rawDistance);
  const distance = resistedDistance(raw);
  const backgroundAmount = Math.max(0, 1 - raw / BACKGROUND_REVEAL_DISTANCE_PX);
  return {
    raw,
    rawX: x,
    distance,
    x: raw > 0 ? x * (distance / raw) : 0,
    opacity: Math.max(0, 1 - raw / SURFACE_FADE_DISTANCE_PX),
    surfaceOpacity: backgroundAmount,
    backgroundAmount,
  };
}

export const PULL_REST = createPullSample(0);

function isSamePullSample(a: HeroPullSample, b: HeroPullSample): boolean {
  return (
    a.raw === b.raw &&
    a.rawX === b.rawX &&
    a.distance === b.distance &&
    a.x === b.x &&
    a.opacity === b.opacity &&
    a.surfaceOpacity === b.surfaceOpacity &&
    a.backgroundAmount === b.backgroundAmount
  );
}

/**
 * The dismiss-drag presentation for one detail surface.
 *
 * The Stage (during an opening flight) and the settled route are the same thing
 * being dragged, so they share this one implementation and are therefore
 * identical by construction rather than by two parallel edits.
 *
 * Translates the non-scrolling pull container (`.os-detail-slot` / Stage scroller)
 * rather than `.image-detail-overlay-content`, so dragging never mutates scrollable
 * overflow bounds or wakes OverlayScrollbars per frame, and settles on the compositor
 * through WAAPI `sampledTrack` (`linear()` + Chrome 109 / Safari 16.4 fallback).
 */
export class HeroPullSurface {
  /** Non-scrolling pull container (`.os-detail-slot` on routes, scroller on Stage). */
  readonly pullTarget: HTMLElement;
  private lease: DomLease | null = null;
  private primeBgLease: DomLease | null = null;
  private active = false;
  private disposed = false;
  private settleState: PullSettleState | null = null;
  private latest: HeroPullSample = PULL_REST;
  private styles: PullStyle[] = [];
  private observer: MutationObserver | null = null;
  private observedMirrors = new WeakSet<HTMLElement>();
  private background: HTMLElement | null = null;
  private lastBackgroundTransform: string | null = null;
  /**
   * The flyer's compensator is the pull's until a reversal takes the flyer over: the reverse
   * folds the drag into the leg's start and clears the compensator, so a later write from here —
   * the tree observer re-applying the last pose when the Stage re-renders for the new phase —
   * would offset the flyer a second time (measured: a 149px jump on the first reversed frame).
   */
  private offsetOwned = true;
  /** The mirror overlays this pull marked, so `reset` unmarks exactly those. */
  private markedMirrors: HTMLElement[] = [];

  constructor(
    private readonly nodes: HeroPullNodes,
    private readonly options: HeroPullOptions = {},
  ) {
    this.pullTarget = resolveHeroPullTarget(nodes.overlay) ?? nodes.overlay;
  }

  get isActive() {
    return this.active;
  }

  /** Current applied pull translation while active, or `null` when at rest. */
  getPose(): { x: number; distance: number } | null {
    return this.active ? { x: this.latest.x, distance: this.latest.distance } : null;
  }

  private clearPrime() {
    const { overlay, floatingBack } = this.nodes;
    delete overlay.dataset[PULL_READY_ATTRIBUTE];
    if (floatingBack) delete floatingBack.dataset[PULL_READY_ATTRIBUTE];
    const primeBgLease = this.primeBgLease;
    this.primeBgLease = null;
    primeBgLease?.release();
  }

  /**
   * A finger is moving downward where a pull could start. The pull's layers (including the
   * gallery background visual) are promoted now, before the slop is crossed, so the first dragged
   * frame moves layers instead of creating and rasterizing them. Undone when the candidate ends
   * without a pull.
   */
  prime(ready: boolean) {
    if (!ready) {
      this.clearPrime();
      return;
    }
    if (this.disposed) return;
    const { overlay, floatingBack } = this.nodes;
    overlay.dataset[PULL_READY_ATTRIBUTE] = '';
    if (floatingBack) floatingBack.dataset[PULL_READY_ATTRIBUTE] = '';
    if (!this.primeBgLease && !this.active) {
      const background = getHeroBackgroundVisual();
      // Skip stacking a prime lease when an active flight already holds `will-change: transform`:
      // leasing over it would record `baseline = 'transform'` or risk stripping promotion on cancel.
      if (background && background.style.willChange !== 'transform') {
        this.primeBgLease = leaseBackgroundWillChange(background);
      }
    }
  }

  /** Write a live pose immediately (the recognizer already coalesces via the frame scheduler). */
  applyImmediate(sample: HeroPullSample) {
    if (this.disposed) return;
    // Skip redundant inline-style writes when releasing at the last committed pose, avoiding
    // unnecessary style dirtying right before `beginClosing()` measures rects.
    if (this.active && !this.settleState && isSamePullSample(this.latest, sample)) return;
    if (!this.active) {
      this.begin(sample);
      return;
    }
    this.cancelSettle(false);
    this.latest = sample;
    this.write(sample);
  }

  /** Write the release pose immediately, bypassing the frame queue. */
  commit(sample: HeroPullSample) {
    this.applyImmediate(sample);
  }

  /**
   * Spring home from the release pose, carrying the fling speed, on the compositor via WAAPI
   * `sampledTrack` (`linear()` where supported and explicit keyframes on Chrome 109 / Safari 16.4).
   *
   * Mid-settle re-grabs call `cancelSettle()`, which evaluates the current analytical pose via
   * `progressAt` without forcing layout reads.
   *
   * Always settles, even if the surface is torn down mid-spring, so an awaiting caller can
   * never be stranded.
   */
  settle(sample: HeroPullSample, releaseVelocity = 0) {
    if (this.disposed || !this.active) {
      this.reset(true, true);
      return Promise.resolve();
    }
    const start = Math.max(0, sample.raw);
    // Interpolate raw horizontal travel rather than the already-damped `sample.x`, so `createPullSample`
    // does not apply the rubber-band factor a second time and jump horizontally on frame 1 of release.
    const startRawX = sample.rawX;
    if (start < 0.5 || motionTier('image') === 'off') {
      this.reset(true, true);
      return Promise.resolve();
    }

    const scale = motionScale('image');
    const duration = clamp(
      PULL_RELEASE_DURATION_MS * scale * Math.sqrt(start / DISMISS_DISTANCE_PX),
      PULL_RELEASE_MIN_DURATION_MS * scale,
      PULL_RELEASE_DURATION_MS * scale,
    );
    // Travel runs start → 0, so a finger still moving away is negative progress
    // speed: the surface overshoots slightly before returning, as it should.
    const model = relaunch(PULL_RELEASE_RESPONSE, -releaseVelocity, start, duration);

    this.cancelSettle(false);

    const frames = sampleProgress(model, PULL_SETTLE_SAMPLES);
    const startSample = createPullSample(start, startRawX);
    // Because `x / distance === startRawX / start` is constant along `raw(p)`, both axes share
    // one scalar track driven by `1 - distance(p) / startDistance`.
    const transformTrack = sampledTrack(
      frames,
      (u) => ({
        transform: `translate3d(${startSample.x * (1 - u)}px, ${startSample.distance * (1 - u)}px, 0px)`,
      }),
      (progress) => {
        const sampleAt = createPullSample(start * (1 - progress), startRawX * (1 - progress));
        return startSample.distance > 0 ? 1 - sampleAt.distance / startSample.distance : 1;
      },
    );

    const opacitySpan = 1 - startSample.opacity;
    const opacityTrack =
      opacitySpan > 0.001
        ? sampledTrack(
            frames,
            (v) => ({ opacity: startSample.opacity + opacitySpan * v }),
            (progress) => {
              const rawAt = Math.max(0, start * (1 - progress));
              const opAt = Math.max(0, 1 - rawAt / SURFACE_FADE_DISTANCE_PX);
              return (opAt - startSample.opacity) / opacitySpan;
            },
          )
        : null;

    const surfaceSpan = 1 - startSample.surfaceOpacity;
    const surfaceOpacityTrack =
      surfaceSpan > 0.001
        ? sampledTrack(
            frames,
            (v) => ({ opacity: clamp01(startSample.surfaceOpacity + surfaceSpan * v) }),
            (progress) => {
              const rawAt = Math.max(0, start * (1 - progress));
              const opAt = Math.max(0, 1 - rawAt / BACKGROUND_REVEAL_DISTANCE_PX);
              return (opAt - startSample.surfaceOpacity) / surfaceSpan;
            },
          )
        : null;

    const bgSpan = 1 - startSample.backgroundAmount;
    const backgroundTrack =
      this.background && bgSpan > 0.001
        ? sampledTrack(
            frames,
            (w) => {
              const amount = clamp01(startSample.backgroundAmount + bgSpan * w);
              return { transform: `scale(${1 - (1 - HERO_BACKGROUND_SINK_SCALE) * amount})` };
            },
            (progress) => {
              const rawAt = Math.max(0, start * (1 - progress));
              const bgAt = Math.max(0, 1 - rawAt / BACKGROUND_REVEAL_DISTANCE_PX);
              return (bgAt - startSample.backgroundAmount) / bgSpan;
            },
          )
        : null;

    const animations: Animation[] = [];
    let primary: Animation | null = null;
    let backgroundEntry: { element: HTMLElement; animation: Animation } | null = null;

    try {
      for (const style of this.styles) {
        if (!style.element.isConnected || typeof style.element.animate !== 'function') continue;
        const track =
          style.role === 'transform' ? transformTrack : style.role === 'surface' ? surfaceOpacityTrack : opacityTrack;
        if (!track) continue;
        const animation = style.element.animate(track.keyframes, {
          duration,
          easing: track.easing,
          fill: 'both',
        });
        animations.push(animation);
        if (!primary) primary = animation;
      }

      // In sticky split opening flights the flyer lives in `fixedAnchor` outside `pullTarget`,
      // so animate its compensator in lockstep on the compositor as well.
      if (this.options.onOffset && this.offsetOwned) {
        const surfaces = [this.nodes.overlay, ...this.markedMirrors];
        for (const surface of surfaces) {
          const compensator = surface.querySelector<HTMLElement>('.image-hero-flight-compensator');
          if (!compensator || !compensator.isConnected || typeof compensator.animate !== 'function') continue;
          const surfacePullTarget = surface === this.nodes.overlay ? this.pullTarget : resolveHeroPullTarget(surface);
          if (surfacePullTarget?.contains(compensator)) continue;
          const animation = compensator.animate(transformTrack.keyframes, {
            duration,
            easing: transformTrack.easing,
            fill: 'both',
          });
          animations.push(animation);
        }
      }

      if (this.background && backgroundTrack && typeof this.background.animate === 'function') {
        const bgAnim = this.background.animate(backgroundTrack.keyframes, {
          duration,
          easing: backgroundTrack.easing,
          fill: 'both',
        });
        trackHeroBackgroundAnimation(this.background, bgAnim);
        animations.push(bgAnim);
        backgroundEntry = { element: this.background, animation: bgAnim };
        if (!primary) primary = bgAnim;
      }
    } catch {
      if (backgroundEntry) untrackHeroBackgroundAnimation(backgroundEntry.element, backgroundEntry.animation);
      for (const animation of animations) {
        try {
          animation.cancel();
        } catch {
          // Ignore detached animations.
        }
      }
      this.reset(true, true);
      return Promise.resolve();
    }

    if (animations.length === 0) {
      this.reset(true, true);
      return Promise.resolve();
    }

    const startedAt = performance.now();
    return new Promise<void>((resolve) => {
      const state: PullSettleState = {
        start,
        startRawX,
        duration,
        startedAt,
        model,
        animations,
        primary,
        background: backgroundEntry,
        transformTrack,
        opacityTrack,
        surfaceOpacityTrack,
        resolve,
      };
      this.settleState = state;
      void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
        if (this.settleState !== state || this.disposed) return;
        this.reset(true, true);
      });
    });
  }

  /**
   * Stop an active WAAPI settle, computing its current pose analytically via `progressAt`
   * without forcing a layout read. Resolves any caller awaiting `settle()`.
   */
  cancelSettle(freezePose = false): HeroPullSample | null {
    const state = this.settleState;
    if (!state) return null;
    this.settleState = null;

    const currentTime = state.primary?.currentTime;
    const elapsed =
      typeof currentTime === 'number' && Number.isFinite(currentTime)
        ? clamp(currentTime, 0, state.duration)
        : clamp(performance.now() - state.startedAt, 0, state.duration);
    const progress = state.duration > 0 ? progressAt(state.model, elapsed / state.duration) : 1;
    const sample = createPullSample(state.start * (1 - progress), state.startRawX * (1 - progress));

    if (state.background) {
      untrackHeroBackgroundAnimation(state.background.element, state.background.animation);
    }
    for (const animation of state.animations) {
      try {
        animation.cancel();
      } catch {
        // Already cancelled or detached.
      }
    }
    this.latest = sample;
    if (freezePose && this.active && !this.disposed) {
      this.write(sample);
    }
    state.resolve();
    return sample;
  }

  /**
   * Drop the gesture presentation immediately and hand styling back to CSS.
   *
   * `restoreBackground` is false when a newer session has already taken over the
   * gallery sink — clearing it there would fight the incoming animation.
   */
  reset(restoreBackground = true, keepBackgroundWillChange = false) {
    this.cancelSettle(false);
    this.latest = PULL_REST;
    this.clearPrime();
    if (!this.active) return;
    this.active = false;

    const { overlay, floatingBack } = this.nodes;
    this.observer?.disconnect();
    this.observer = null;
    this.observedMirrors = new WeakSet<HTMLElement>();
    delete overlay.dataset[PULL_ATTRIBUTE];
    if (floatingBack) {
      delete floatingBack.dataset[PULL_ATTRIBUTE];
    }
    this.markedMirrors.forEach((mirror) => delete mirror.dataset[PULL_ATTRIBUTE]);
    this.markedMirrors = [];
    this.styles.forEach(({ element, property, original, rawWritten }) => {
      if (!rawWritten) return;
      const current = element.style[property];
      if (
        current === rawWritten ||
        (property === 'transform' && current.startsWith('translate3d(')) ||
        (property === 'opacity' && Number.isFinite(Number.parseFloat(current)))
      ) {
        element.style[property] = original;
      }
    });
    this.styles = [];

    const background = restoreBackground ? getHeroBackgroundVisual() : null;
    if (background) {
      background.style.transform = '';
      background.style.transformOrigin = '';
      if (!keepBackgroundWillChange) background.style.willChange = '';
    }
    this.background = null;
    this.lastBackgroundTransform = null;
    if (this.offsetOwned) this.options.onOffset?.(0, 0);

    this.lease?.release();
    this.lease = null;
  }

  /** Stop driving the flyer's offset — a reversal now owns it (`offsetOwned`). */
  releaseOffset() {
    this.offsetOwned = false;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.reset();
  }

  /**
   * Claim the surface, writing the first real sample synchronously.
   *
   * The write must land before the caller cancels the flight's WAAPI reveal
   * animations: cancelling first would drop those elements back to full opacity
   * for one frame before the gesture value arrives.
   */
  private begin(sample: HeroPullSample) {
    if (this.active) return;
    this.background = getHeroBackgroundVisual();
    const scroller = this.background?.parentElement;
    // Keep the sink's pivot when taking over from a flight; changing it at s<1
    // translates the gallery even though the user's hand has only moved vertically.
    const origin =
      this.background?.style.transformOrigin ||
      `center ${scroller ? scroller.scrollTop + scroller.clientHeight / 2 : 0}px`;
    // Acquire the thumbnail lease BEFORE mutating detail attributes/styles below:
    // `leaseRouteThumbnail` calls `findImageHeroThumbnail` (`getClientRects`), which
    // otherwise forced a full-document reflow on the very first frame of a pull.
    this.lease = this.options.acquireLease?.() ?? null;
    this.active = true;
    this.refreshTargets();
    // Marking the surfaces themselves — rather than the document — keeps the
    // rules from reaching a Stage that happens to be mounted alongside.
    this.nodes.overlay.dataset[PULL_ATTRIBUTE] = '';
    if (this.nodes.floatingBack) this.nodes.floatingBack.dataset[PULL_ATTRIBUTE] = '';
    this.write(sample);
    this.options.onSeize?.();
    if (this.primeBgLease) {
      const primeBgLease = this.primeBgLease;
      this.primeBgLease = null;
      primeBgLease.release();
    }
    if (this.background) {
      this.background.style.transformOrigin = origin;
      this.background.style.willChange = 'transform';
      // Re-apply after `onSeize` (`motion.releaseShared()`) releases the flight's background owner.
      const bgTransform = getHeroBackgroundSinkTransform(sample.backgroundAmount);
      this.background.style.transform = bgTransform;
      this.lastBackgroundTransform = bgTransform;
    }
    this.observer = new MutationObserver((records) => {
      if (!this.active || this.disposed) return;
      if (!hasRelevantPullMutation(records)) return;
      const added = this.refreshTargets();
      if (added.length === 0) return;
      const settleState = this.settleState;
      if (settleState) {
        this.attachSettlingTargets(settleState, added);
      } else {
        this.write(this.latest);
      }
    });
    this.observer.observe(this.nodes.overlay, { childList: true, subtree: true });
    this.markedMirrors.forEach((mirror) => {
      if (!mirror.isConnected || this.observedMirrors.has(mirror)) return;
      this.observedMirrors.add(mirror);
      this.observer?.observe(mirror, { childList: true, subtree: true });
    });
  }

  private attachSettlingTargets(state: PullSettleState, added: PullStyle[]) {
    for (const style of added) {
      if (!style.element.isConnected || typeof style.element.animate !== 'function') continue;
      const track =
        style.role === 'transform'
          ? state.transformTrack
          : style.role === 'surface'
            ? state.surfaceOpacityTrack
            : state.opacityTrack;
      if (!track) continue;
      try {
        const animation = style.element.animate(track.keyframes, {
          duration: state.duration,
          easing: track.easing,
          fill: 'both',
        });
        if (state.primary) {
          if (state.primary.startTime !== null) animation.startTime = state.primary.startTime;
          else if (state.primary.currentTime !== null) animation.currentTime = state.primary.currentTime;
        }
        state.animations.push(animation);
      } catch {
        // Ignore detached nodes during settle.
      }
    }
  }

  private refreshTargets(): PullStyle[] {
    const { overlay, floatingBack } = this.nodes;
    if (this.styles.length > 0) {
      this.styles = this.styles.filter((style) => style.element.isConnected);
    }
    if (this.markedMirrors.length > 0) {
      this.markedMirrors = this.markedMirrors.filter((mirror) => mirror.isConnected);
    }
    const added: PullStyle[] = [];
    const remember = (element: HTMLElement, property: PullStyle['property'], role: PullStyle['role']) => {
      if (this.styles.some((style) => style.element === element && style.property === property)) return;
      const entry: PullStyle = {
        element,
        property,
        role,
        original: element.style[property],
        rawWritten: '',
      };
      this.styles.push(entry);
      added.push(entry);
    };
    const surfaces = [overlay, ...(this.options.mirrors?.() ?? [])];
    surfaces.forEach((surface) => {
      if (!surface.isConnected) return;
      const target =
        surface === overlay && this.pullTarget.isConnected ? this.pullTarget : resolveHeroPullTarget(surface);
      if (target) remember(target, 'transform', 'transform');
      const detailSurface = surface.querySelector<HTMLElement>(HERO_SURFACE_SELECTOR);
      if (detailSurface) remember(detailSurface, 'opacity', 'surface');
      surface
        .querySelectorAll<HTMLElement>(`${HERO_REVEAL_SELECTOR}, ${HERO_CHROME_SELECTOR}`)
        .forEach((element) => remember(element, 'opacity', 'content'));
      if (surface !== overlay && !this.markedMirrors.includes(surface)) {
        surface.dataset[PULL_ATTRIBUTE] = '';
        this.markedMirrors.push(surface);
        if (this.observer && !this.observedMirrors.has(surface)) {
          this.observedMirrors.add(surface);
          this.observer.observe(surface, { childList: true, subtree: true });
        }
      }
    });
    if (floatingBack?.isConnected) remember(floatingBack, 'opacity', 'content');
    return added;
  }

  private write(sample: HeroPullSample) {
    if (this.disposed) return;
    this.latest = sample;
    const transform = `translate3d(${sample.x}px, ${sample.distance}px, 0px)`;
    const veil = String(sample.opacity);
    const surfaceVeil = String(sample.surfaceOpacity);
    this.styles.forEach((style) => {
      if (!style.element.isConnected) return;
      const value = style.role === 'transform' ? transform : style.role === 'surface' ? surfaceVeil : veil;
      if (style.rawWritten === value) return;
      style.element.style[style.property] = value;
      style.rawWritten = value;
    });

    const background = this.background;
    if (background) {
      const nextTransform = getHeroBackgroundSinkTransform(sample.backgroundAmount);
      if (nextTransform !== this.lastBackgroundTransform) {
        this.lastBackgroundTransform = nextTransform;
        background.style.transform = nextTransform;
      }
    }

    heroProbeMark('hx:pull-write');
    if (this.offsetOwned) this.options.onOffset?.(sample.distance, sample.x);
  }
}

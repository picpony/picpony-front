'use client';

import {
  HERO_CLIP_SELECTOR,
  HERO_CONTENT_SELECTOR,
  HERO_DURATIONS,
  HERO_REVERSE_BASE_RATIO,
  HERO_REVERSE_MIN_DURATION_MS,
  HERO_REVERSE_TRAVEL_RATIO,
  HERO_TARGET_RADIUS_PX,
  HERO_UNCLIP_SELECTOR,
  HIDE_EASING,
  FLIGHT_REBUILD_MIN_MS,
  FLIGHT_RETIRE_MS,
} from './constants';
import { heroRectCenterDistance, solveHeroArcContainBows, type HeroRect } from './geometry';
import {
  applyFlightPose,
  buildFlightKeyframes,
  createHeroLeg,
  evaluateLeg,
  getFlightRadii,
  moveFlightToPlane,
  setFlightRole,
  type FlightClipSwitch,
  type FlightKeyframes,
  type HeroFlight,
  type HeroFlightRole,
  type HeroLeg,
  type HeroPose,
} from './flight';
import {
  planeRectToScreen,
  readPlaneScroll,
  screenRectToPlane,
  type HeroPlaneScroll,
  type HeroScrollPlane,
} from './plane';
import { progressAt } from './progress';
import type { HeroChoreography, HeroDirection } from './types';
/* One reader for the app, and it is the attribute rather than the media query:
   `lib/appearance` resolves "follow the system" once and writes the result onto `<html>`,
   so a mid-session change to either the OS setting or the app's own is already reflected
   here; a private `matchMedia` cannot see the second of those. */
import { motionScale, motionTier, scaledMs } from '@/lib/appearance';
import { clamp01 } from '@/lib/utils';
import { heroProbeMark } from './probe';
import { followHeroWindowScroll, type HeroWindowScroll } from './follow';
import {
  animateAt,
  animateContainerKeyframes,
  buildContainerKeyframeSet,
  createContainerLeg,
  evaluateContainerLeg,
  holdMotionTracks,
  isHoldingHeroMotion,
  reverseContainerLeg,
  settle,
  type AnimationOwner,
  type ContainerKeyframeSet,
  type HeroContainer,
  type HeroContainerLeg,
} from './containerTracks';
import {
  buildOverlayAnimations,
  readHeroOverlayOpacities,
  readOverlayPoses,
  type OverlayContext,
  type OverlayPose,
} from './overlayTracks';
import {
  buildBackgroundAnimation,
  cancelDeferredHeroBackgroundRelease,
  claimHeroBackgroundOwner,
  clearInactiveHeroBackground,
  disownHeroBackground,
  ownsHeroBackground,
  readBackgroundPivot,
  readHeroBackgroundAmount,
  scheduleDeferredHeroBackgroundRelease,
  syncIdleHeroBackgroundOrigin,
  type ClearHeroBackgroundOptions,
} from './backgroundTrack';

export type { ClearHeroBackgroundOptions, ContainerKeyframeSet, HeroContainer };
export {
  cancelDeferredHeroBackgroundRelease,
  clearInactiveHeroBackground,
  readHeroBackgroundAmount,
  readHeroOverlayOpacities,
  scheduleDeferredHeroBackgroundRelease,
  syncIdleHeroBackgroundOrigin,
};

/**
 * Snapshot of the active image-category motion preferences (and diagnostic corner toggle) used
 * to reject a pre-computed idle return plan if settings changed before the close launched.
 */
export function currentHeroMotionKey(): string {
  const noCorner =
    typeof document !== 'undefined' && Boolean(document.documentElement?.hasAttribute?.('data-perf-no-corner'));
  return `${motionTier('image')}|${motionScale('image')}|${noCorner ? '1' : '0'}`;
}

/** Pure in-memory return-flight leg and keyframes prepared during settled `detail-idle`. */
export type PrecomputedReturnTracks = {
  motionKey: string;
  planeHostWidth: number;
  planeHostHeight: number;
  leg: HeroLeg;
  containerLeg: HeroContainerLeg | null;
  containerKeyframes: ContainerKeyframeSet | null;
  flightKeyframes: FlightKeyframes;
  content: HTMLElement | null;
  clip: HTMLElement | null;
  unclip: HTMLElement | null;
  overlayScroller: HTMLElement | null;
};

/**
 * Solve bow geometry and build compositor keyframe arrays for a settled container return without
 * inserting live flight DOM or invoking `Element.prototype.animate()`.
 */
export function precomputeReturnMotionTracks({
  overlay,
  plane,
  from,
  to,
  cardRadius,
  host,
}: {
  overlay: HTMLElement;
  plane: HeroScrollPlane;
  from: HeroRect;
  to: HeroRect;
  cardRadius: number;
  host: HeroRect;
}): PrecomputedReturnTracks {
  const query = typeof overlay.querySelector === 'function' ? overlay.querySelector.bind(overlay) : null;
  const content = query ? query<HTMLElement>(HERO_CONTENT_SELECTOR) : null;
  const clip = query ? query<HTMLElement>(HERO_CLIP_SELECTOR) : null;
  const unclip = query ? query<HTMLElement>(HERO_UNCLIP_SELECTOR) : null;
  const overlayScroller =
    unclip && typeof unclip.querySelector === 'function'
      ? unclip.querySelector<HTMLElement>('.image-detail-overlay-scroll')
      : null;
  const planeScroll: HeroPlaneScroll = { top: plane.scrollTop, left: plane.scrollLeft };
  const planeFrom = screenRectToPlane(from, plane, planeScroll);
  const planeTo = screenRectToPlane(to, plane, planeScroll);
  const baseAspect = planeFrom.height > 0 ? planeFrom.width / planeFrom.height : 1;
  const motionKey = currentHeroMotionKey();
  const duration = Math.round(HERO_DURATIONS.back * motionScale('image'));
  let leg = createHeroLeg({
    from: planeFrom,
    to: planeTo,
    fromRadius: HERO_TARGET_RADIUS_PX,
    toRadius: cardRadius,
    direction: 'back',
    duration,
    startedAt: 0,
    baseAspect,
  });
  let containerLeg: HeroContainerLeg | null = null;
  if (clip && unclip) {
    const baseContainer = createContainerLeg({ card: to, cardRadius, host }, 'back');
    if (typeof clip.contains === 'function' && clip.contains(plane.anchor)) {
      const bows = solveHeroArcContainBows(
        { from: leg.from, to: leg.to, bow: leg.bow },
        {
          from: screenRectToPlane(baseContainer.clipFrom, plane, planeScroll),
          to: screenRectToPlane(baseContainer.clipTo, plane, planeScroll),
        },
        screenRectToPlane(baseContainer.host, plane, planeScroll),
      );
      if (bows.inner !== leg.bow) leg = { ...leg, bow: bows.inner };
      containerLeg = { ...baseContainer, bow: bows.outer };
    } else {
      containerLeg = { ...baseContainer, bow: leg.bow };
    }
  }
  const containerKeyframes =
    containerLeg && motionTier('image') === 'standard' ? buildContainerKeyframeSet(containerLeg, leg) : null;
  const flightKeyframes = buildFlightKeyframes(
    {
      layer: plane.anchor,
      plane,
      base: planeFrom,
      targetRadius: HERO_TARGET_RADIUS_PX,
    } as HeroFlight,
    leg,
  );
  return {
    motionKey,
    planeHostWidth: plane.host.width,
    planeHostHeight: plane.host.height,
    leg,
    containerLeg,
    containerKeyframes,
    flightKeyframes,
    content,
    clip,
    unclip,
    overlayScroller,
  };
}

function readRect(element: HTMLElement): HeroRect {
  const { top, left, width, height } = element.getBoundingClientRect();
  return { top, left, width, height };
}

type Completion = {
  promise: Promise<void>;
  resolve: () => void;
  settled: boolean;
};

type CancelBackgroundMode = 'keep' | 'freeze' | 'clear';

export type HeroReverseInputs = {
  shared: Map<HTMLElement, OverlayPose>;
  host: HeroRect | null;
  windowScroll: number;
  planeScroll?: HeroPlaneScroll;
  backgroundAmount?: number;
  backgroundPivot?: number;
  opacities?: Map<HTMLElement, number>;
};

type HeroMotionOptions = {
  flight: HeroFlight;
  /** Screen-space source box. */
  from: HeroRect;
  /** Screen-space destination box. */
  to: HeroRect;
  direction: HeroDirection;
  background: HTMLElement | null;
  overlay: HTMLElement | null;
  floatingBack: HTMLElement | null;
  /** Continue the background sink from its current depth (parallel handoff). */
  continueBackground?: boolean;
  /** The card box the container transform grows from. Omit to skip it. */
  container?:
    | (Pick<HeroContainer, 'card' | 'cardRadius'> & {
        /** The overlay's box, when the caller read it before its own DOM writes (see `readRect`). */
        host?: HeroRect;
      })
    | null;
  /** `dismiss` continues the gesture's content fade inside the returning window. */
  choreography?: HeroChoreography;
  /**
   * Defer attaching `followHeroWindowScroll` (`ScrollTimeline` on the gallery scroller) until
   * `enableWindowScroll()` (Frame 2's `exposeGallery`) or the first Frame-1 gallery scroll.
   */
  deferWindowScroll?: boolean;
  /**
   * The overlay's live poses when this motion takes a surface over from another one mid-leg
   * (`HeroMotion.handOver`): the cross-fade, chrome and floating back start from them instead of
   * from their resting entrance values.
   */
  sharedFrom?: Map<HTMLElement, OverlayPose>;
  /** px/ms along the travel the leg leaves at (a released drag). Omit to launch from rest. */
  speed?: number;
  /**
   * Layout values the caller read **before** its own DOM writes (creating the flight inserts
   * the flight layer and styles it). Read here instead, each was a forced style + layout pass
   * in the middle of the build — traced at 4× CPU on the press: the plane's live `scrollTop`
   * (first `screenRectToPlane`, ~5ms) and the gallery scroller's `scrollTop`/`clientHeight` for
   * the sink's pivot (~16ms). Same task as the read, so nothing can have scrolled in between.
   */
  preread?: {
    /** The flight plane's scroll offset, as `createPlane` captured it. */
    planeScroll?: HeroPlaneScroll;
    /** The sink's pivot: the background scroller's `scrollTop + clientHeight / 2`. */
    backgroundPivot?: number;
    /** The sink's live amount, for a leg that continues it (`readHeroBackgroundAmount`). */
    backgroundAmount?: number;
    /** Live opacities the shared tracks start from (`readHeroOverlayOpacities`). */
    opacities?: Map<HTMLElement, number>;
  };
  /** Pre-solved return-leg geometry and keyframes built while idle (`precomputeReturnMotionTracks`). */
  precomputed?: PrecomputedReturnTracks | null;
};

/**
 * A second detail surface that wears the opening's shared tracks in lockstep with the Stage.
 *
 * **The early reveal.** The routed detail can be ready while the picture is still flying, and
 * Flutter shows a destination page *during* its route transition rather than after it. The route
 * is laid out exactly like the Stage (the handoff has always depended on that), so the same
 * keyframes drive the same window, counter-transform and content fade on it; every mirror track is
 * pinned to the flyer's own `startTime`, so the two surfaces are one picture on the compositor.
 * The Stage keeps its tracks too: it still hosts the flyer (inside its window) and takes the
 * screen back, in the very pose the mirror was in, if the open is reversed.
 *
 * No background (one sink owns the gallery) and no floating back (the Stage's copy owns the
 * entrance; the route's own takes over at the handoff, as before).
 */
type HeroMirror = {
  overlay: HTMLElement;
  floatingBack: HTMLElement | null;
  content: HTMLElement | null;
  clip: HTMLElement | null;
  unclip: HTMLElement | null;
  tracks: AnimationOwner[];
  windowScroll: HeroWindowScroll | null;
};

function createCompletion(): Completion {
  let resolvePromise!: () => void;
  const completion: Completion = {
    promise: new Promise<void>((resolve) => {
      resolvePromise = resolve;
    }),
    resolve: () => {},
    settled: false,
  };
  completion.resolve = () => {
    if (completion.settled) return;
    completion.settled = true;
    resolvePromise();
  };
  return completion;
}

/**
 * The clock every leg is timed against: **`performance.now()`, not
 * `document.timeline.currentTime`** — a `DocumentTimeline`'s current time is the time of the
 * last rendering update, not the time now. Opening a picture does heavy synchronous work in
 * the press handler, so that gap is routinely 100ms+ on a phone; anchoring a leg's
 * `startTime` to the stale value declared it had *started in the past*, and by the first
 * compositor frame the leg was already partway through — the opening transition appeared to
 * be missing, on slow devices only. `+ 1` at the call sites still means "next frame".
 */
function timelineNow() {
  return performance.now();
}

export function holdHeroMotion(build: () => HeroMotion): HeroMotion {
  return holdMotionTracks(build);
}

/**
 * Owns one hero flight from launch through any number of interruptions.
 *
 * The visual track (the flyer) and the shared track (background sink + detail
 * chrome) settle independently: a pull gesture can take over the shared track
 * while the flyer keeps flying.
 */
export class HeroMotion {
  readonly flight: HeroFlight;
  /** Tracks built by `holdHeroMotion` and not yet released. */
  held: Animation[] | null = null;
  private readonly owner = Symbol('hero-motion');
  private readonly background: HTMLElement | null;
  private readonly overlay: HTMLElement | null;
  private readonly floatingBack: HTMLElement | null;
  private readonly content: HTMLElement | null;
  private choreography: HeroChoreography;
  private containerLeg: HeroContainerLeg | null = null;
  private leg: HeroLeg;
  private visual: AnimationOwner[] = [];
  private shared: AnimationOwner[] = [];
  private readonly clip: HTMLElement | null;
  private readonly unclip: HTMLElement | null;
  /**
   * The window, its corner, the counter-scale and the flight layer's inverse, held apart from
   * `shared` because they are the tracks a mid-flight viewport change invalidates and therefore
   * the ones that have to be replaceable on their own. See `rebuildContainer`.
   */
  private containerTracks: AnimationOwner[] = [];
  private containerKeyframes: ContainerKeyframeSet | null = null;
  private stageTracksPaused = false;
  private windowScroll: HeroWindowScroll | null = null;
  private windowScrollStart: { top: number; range: number } | null = null;
  private deferWindowScroll = false;
  private pendingWindowScroll: {
    source: HTMLElement;
    clip: HTMLElement;
    scroller: HTMLElement;
    top: number;
    range: number;
    onScroll: () => void;
  } | null = null;
  /** Surfaces mirroring the shared tracks — see `HeroMirror`. */
  private mirrors: HeroMirror[] = [];
  private visualRevision = 0;
  private sharedRevision = 0;
  private sharedReleased = false;
  private clipSwitchTimer = 0;
  private pendingClipSwitch: FlightClipSwitch | null = null;
  private clipSwitchApplied = false;
  /**
   * Overlay and container tracks kept un-attached during `holdHeroMotion` (armed press) so
   * `[data-image-detail-crossfade]` stays unclipped at full local opacity inside the `0.001`-opacity
   * armed Stage, letting Chromium pre-rasterize its tiles during finger-down dwell. Attached
   * synchronously from precomputed keyframes inside `release()`.
   */
  private deferredHeldOverlay: {
    overlayCtx: OverlayContext;
    liveOpacity: Map<HTMLElement, number> | undefined;
    pauseStageTracks: boolean;
  } | null = null;
  private pullOffset = 0;
  private pullOffsetX = 0;
  private retired = false;
  private disposed = false;
  private landedCompletion = createCompletion();
  private sharedCompletion = createCompletion();
  /** `HeroMotionOptions.preread`, consumed by the current leg build only. */
  private preread: HeroMotionOptions['preread'] | null = null;
  /** Single-use keyframes and scroller node from `HeroMotionOptions.precomputed`. */
  private precomputedFlightKeyframes: FlightKeyframes | null = null;
  private precomputedContainerKeyframes: ContainerKeyframeSet | null = null;
  private precomputedOverlayScroller: HTMLElement | null = null;

  constructor(options: HeroMotionOptions) {
    this.flight = options.flight;
    this.background = options.background;
    this.overlay = options.overlay;
    this.floatingBack = options.floatingBack;
    this.choreography = options.choreography ?? 'container';
    this.deferWindowScroll = Boolean(options.deferWindowScroll);

    const { direction } = options;
    const continueBackground = options.continueBackground ?? false;
    // Batch every remaining layout/style read BEFORE any `animate()` call below dirties style.
    const planeScroll = options.preread?.planeScroll ?? readPlaneScroll(this.flight.plane);
    const from = screenRectToPlane(options.from, this.flight.plane, planeScroll);
    const to = screenRectToPlane(options.to, this.flight.plane, planeScroll);
    const radii = getFlightRadii(this.flight, direction);
    const pre = options.precomputed;
    const canReusePrecomputed = Boolean(
      pre &&
      direction === 'back' &&
      this.choreography === 'container' &&
      options.speed === undefined &&
      !options.sharedFrom &&
      this.overlay &&
      options.container &&
      pre.motionKey === currentHeroMotionKey() &&
      this.flight.plane.host.width === pre.planeHostWidth &&
      this.flight.plane.host.height === pre.planeHostHeight &&
      this.flight.base.width === pre.leg.from.width &&
      this.flight.base.height === pre.leg.from.height &&
      radii.from === pre.leg.fromRadius &&
      radii.to === pre.leg.toRadius &&
      from.left === pre.leg.from.left &&
      from.top === pre.leg.from.top &&
      from.width === pre.leg.from.width &&
      from.height === pre.leg.from.height &&
      to.left === pre.leg.to.left &&
      to.top === pre.leg.to.top &&
      to.width === pre.leg.to.width &&
      to.height === pre.leg.to.height &&
      (!pre.content || pre.content.isConnected) &&
      (!pre.clip || pre.clip.isConnected) &&
      (!pre.unclip || pre.unclip.isConnected),
    );
    if (canReusePrecomputed && pre) {
      this.content = pre.content;
      this.clip = pre.clip;
      this.unclip = pre.unclip;
    } else {
      this.content = this.overlay?.querySelector<HTMLElement>(HERO_CONTENT_SELECTOR) ?? null;
      this.clip = this.overlay?.querySelector<HTMLElement>(HERO_CLIP_SELECTOR) ?? null;
      this.unclip = this.overlay?.querySelector<HTMLElement>(HERO_UNCLIP_SELECTOR) ?? null;
    }
    const backgroundAmount =
      options.preread?.backgroundAmount ??
      (this.background && continueBackground ? readHeroBackgroundAmount(this.background) : undefined);
    const needPivot =
      Boolean(this.background) &&
      (!continueBackground || (backgroundAmount ?? 0) <= 0.001 || !this.background?.style.transformOrigin);
    const backgroundPivot =
      options.preread?.backgroundPivot ??
      (needPivot && this.background ? readBackgroundPivot(this.background) : undefined);
    const opacities =
      options.preread?.opacities ??
      (this.overlay
        ? readHeroOverlayOpacities(
            {
              overlay: this.overlay,
              floatingBack: this.floatingBack,
              choreography: this.choreography,
              fromCurrent: options.sharedFrom,
            },
            direction,
          )
        : undefined);
    this.preread = { planeScroll, backgroundAmount, backgroundPivot, opacities };

    if (canReusePrecomputed && pre) {
      this.containerLeg = pre.containerLeg;
      this.leg = { ...pre.leg, startedAt: timelineNow() + 1 };
      this.precomputedFlightKeyframes = pre.flightKeyframes;
      this.precomputedContainerKeyframes = pre.containerKeyframes;
      this.precomputedOverlayScroller = pre.overlayScroller;
    } else {
      /* Gated on the two window nodes rather than on the content node, which is the correction to
         what this used to require: the leg no longer measures the content, so a tree without the
         cross-fade block would have lost the whole container transform for nothing. The host is
         read before any track starts, and it is the one box in the chain that is never
         transformed — which is also why `rebuildContainer` can re-read it safely. */
      if (this.overlay && this.clip && this.unclip && options.container) {
        this.containerLeg = createContainerLeg(
          {
            card: options.container.card,
            cardRadius: options.container.cardRadius,
            host: options.container.host ?? readRect(this.overlay),
          },
          direction,
        );
      }
      /* The animation speed reaches the flight here rather than in `constants.ts`, and it must:
         `scripts/gen/heroPath.mjs` imports that file directly and cannot resolve `lib/appearance`
         (it needs `matchMedia`). The scale also has to be applied at all, because the gallery
         card's chrome fade is asserted to stay inside the flight's clock. Sample count stays
         safe across the range (308ms at 缓慢 / 47 intervals = 6.55ms), and the reverse floor is
         scaled with it, so it binds at the same point at every speed. */
      const duration = Math.round(HERO_DURATIONS[direction] * motionScale('image'));
      this.leg = createHeroLeg({
        from,
        to,
        fromRadius: radii.from,
        toRadius: radii.to,
        direction,
        duration,
        startedAt: timelineNow() + 1,
        baseAspect: this.baseAspect,
        speed: options.speed,
      });
      this.settleBows();
    }

    heroProbeMark('hx:t:leg');
    this.startVisual();
    if (!isHoldingHeroMotion()) heroProbeMark(`hx:respond:${direction}`);
    this.startShared(continueBackground, options.sharedFrom);
    /* Only true for the build that read them: anything later (a rebuild, a reversal, a scroll
       since) reads live. */
    this.preread = null;
    this.precomputedFlightKeyframes = null;
    this.precomputedContainerKeyframes = null;
    this.precomputedOverlayScroller = null;
    heroProbeMark('hx:t:shared');
  }

  get landed() {
    return this.landedCompletion.promise;
  }

  get finished() {
    return Promise.all([this.landedCompletion.promise, this.sharedCompletion.promise]).then(() => undefined);
  }

  /** Primary flyer animation reference so callers never need `flight.flyer.getAnimations()`. */
  getPrimaryAnimation(): Animation | null {
    return this.visual[0]?.animation ?? null;
  }

  /** Active leg duration in ms (already scaled by `motionScale('image')`). */
  getLegDuration(): number {
    return this.leg.duration;
  }

  /** Current visual state — sampled from the emitted tracks, with no layout reads. */
  measurePose(): HeroPose {
    const currentTime = this.visual[0]?.animation.currentTime;
    // A pending animation has not presented any travel, even if setup blocked for a whole leg.
    const elapsed =
      typeof currentTime === 'number' ? currentTime : this.landedCompletion.settled ? this.leg.duration : 0;
    return {
      ...evaluateLeg(this.leg, this.leg.startedAt + elapsed),
      pullOffset: this.pullOffset,
      pullOffsetX: this.pullOffsetX,
    };
  }

  /**
   * Settle the two bows against each other: the picture keeps its arc, the window gives way.
   *
   * The one place either bow is decided once both legs exist — the flight leg arrives holding
   * only the crop answer, the container leg a placeholder — and it runs before `startVisual`
   * at every call site because the flyer's keyframes read `leg.bow`. The two arcs live in
   * different spaces, so the window's pair goes through the same `screenRectToPlane` the
   * flyer's did; at capture time the scroll terms cancel and the comparison is exact.
   */
  private settleBows() {
    const container = this.containerLeg;
    if (!container) return;
    if (this.choreography === 'dismiss' || !this.containedFlightLayer()) {
      this.containerLeg = { ...container, bow: this.leg.bow };
      return;
    }
    const scroll = this.preread?.planeScroll;
    const bows = solveHeroArcContainBows(
      { from: this.leg.from, to: this.leg.to, bow: this.leg.bow },
      {
        from: screenRectToPlane(container.clipFrom, this.flight.plane, scroll),
        to: screenRectToPlane(container.clipTo, this.flight.plane, scroll),
      },
      screenRectToPlane(container.host, this.flight.plane, scroll),
    );
    if (bows.inner !== this.leg.bow) this.leg = { ...this.leg, bow: bows.inner };
    this.containerLeg = { ...container, bow: bows.outer };
  }

  /** The canvas's fixed aspect; moving between scroll planes never resizes its base. */
  private get baseAspect() {
    const { width, height } = this.flight.base;
    return height > 0 ? width / height : 1;
  }

  /**
   * Put a second surface on the shared tracks, from wherever the leg is now. Returns the
   * disposer that takes them off again (its nodes then show their resting CSS, so the caller
   * seals or hands over the surface in the same task).
   */
  attachMirror(overlay: HTMLElement, floatingBack: HTMLElement | null = null): (() => void) | null {
    if (this.disposed || this.retired || this.sharedReleased || this.choreography === 'dismiss') {
      return null;
    }
    if (overlay === this.overlay || this.mirrors.some((mirror) => mirror.overlay === overlay)) return null;
    const mirror: HeroMirror = {
      overlay,
      floatingBack,
      content: overlay.querySelector<HTMLElement>(HERO_CONTENT_SELECTOR),
      clip: overlay.querySelector<HTMLElement>(HERO_CLIP_SELECTOR),
      unclip: overlay.querySelector<HTMLElement>(HERO_UNCLIP_SELECTOR),
      tracks: [],
      windowScroll: null,
    };
    this.mirrors.push(mirror);
    /* Only while the shared tracks are running: a mirror attached after they finished has
       nothing to follow — the Stage is at rest in the pose the route's CSS already has. */
    if (!this.sharedCompletion.settled) {
      try {
        mirror.tracks = this.buildMirrorTracks(mirror);
      } catch {
        settle(mirror.tracks, false);
        mirror.tracks = [];
        mirror.windowScroll?.release();
        mirror.windowScroll = null;
        const index = this.mirrors.indexOf(mirror);
        if (index >= 0) this.mirrors.splice(index, 1);
        return null;
      }
      this.syncToFlight(mirror.tracks);
    }
    return () => this.detachMirror(mirror);
  }

  private detachMirror(mirror: HeroMirror) {
    const index = this.mirrors.indexOf(mirror);
    if (index < 0) return;
    this.mirrors.splice(index, 1);
    settle(mirror.tracks, false);
    mirror.tracks = [];
    mirror.windowScroll?.release();
    mirror.windowScroll = null;
  }

  /**
   * Pause (cancel) or resume the Stage's own hidden container tracks (clip transform, non-composited
   * corner `borderRadius`, and counter-transform) once an adopted route owns the visible pixels and
   * flyer. Keeps `this.content`'s single compositor opacity track, `floatingBack`, and the gallery
   * background sink synchronized, and re-binds `sharedCompletion` to the live tracks (including
   * active mirrors) so cancellation never stalls or prematurely settles the leg.
   */
  setStageTracksPaused(paused: boolean) {
    if (this.disposed || this.retired || this.sharedReleased || this.stageTracksPaused === paused) return;
    this.stageTracksPaused = paused;
    if (paused) {
      // Bump revision before cancelling so the previous Promise.allSettled cannot settle early.
      this.sharedRevision += 1;
      settle(this.containerTracks, false);
      this.containerTracks = [];
      if (!this.sharedCompletion.settled) this.watchSharedCompletion();
      return;
    }
    if (this.sharedCompletion.settled || !this.overlay) return;
    if (
      this.containerLeg &&
      this.clip &&
      this.unclip &&
      this.choreography !== 'dismiss' &&
      motionTier('image') === 'standard'
    ) {
      const set = (this.containerKeyframes ??= buildContainerKeyframeSet(this.containerLeg, this.leg));
      this.containerTracks = animateContainerKeyframes(
        { clip: this.clip, unclip: this.unclip },
        set,
        this.leg.duration,
      );
      this.syncToFlight(this.containerTracks);
    }
    this.watchSharedCompletion();
  }

  /** The mirror's overlay and container tracks on the current leg, reusing cached container keyframes. */
  private buildMirrorTracks(mirror: HeroMirror, fromCurrent?: Map<HTMLElement, OverlayPose>) {
    const owners = buildOverlayAnimations(
      {
        overlay: mirror.overlay,
        content: mirror.content,
        floatingBack: mirror.floatingBack,
        choreography: this.choreography,
        fromCurrent,
      },
      this.leg,
    );
    if (
      this.containerLeg &&
      (this.containerTracks.length > 0 || this.stageTracksPaused || this.containerKeyframes !== null) &&
      mirror.clip &&
      mirror.unclip &&
      this.choreography !== 'dismiss' &&
      motionTier('image') === 'standard'
    ) {
      const set = (this.containerKeyframes ??= buildContainerKeyframeSet(this.containerLeg, this.leg));
      owners.push(...animateContainerKeyframes({ clip: mirror.clip, unclip: mirror.unclip }, set, this.leg.duration));
      const scroller = this.windowScrollStart
        ? mirror.unclip.querySelector<HTMLElement>('.image-detail-overlay-scroll')
        : null;
      if (scroller && this.windowScrollStart) {
        mirror.windowScroll = followHeroWindowScroll(
          this.flight.plane.scroller,
          mirror.clip,
          scroller,
          this.windowScrollStart,
        );
      }
    }
    return owners;
  }

  /**
   * Pin tracks created mid-leg to the flyer's clock. A fresh `animate()` would start at its
   * own next frame — i.e. at offset 0, a whole leg behind the Stage it has to match.
   */
  private syncToFlight(owners: AnimationOwner[]) {
    const reference = this.visual[0]?.animation;
    if (!reference || owners.length === 0) return;
    const revision = this.visualRevision;
    const apply = () => {
      if (revision !== this.visualRevision || this.disposed) return;
      const start = reference.startTime;
      owners.forEach(({ animation }) => {
        try {
          if (start !== null) animation.startTime = start;
          else if (reference.currentTime !== null) animation.currentTime = reference.currentTime;
        } catch {
          // A cancelled track is already visually inert.
        }
      });
    };
    apply();
    if (reference.startTime === null) void reference.ready.then(apply, () => {});
  }

  /** Every shared surface's presentation, read before any track is cancelled. */
  private readSharedPoses(includeReveal: boolean) {
    const poses = readOverlayPoses(this.overlay, this.content, this.floatingBack, includeReveal);
    this.mirrors.forEach((mirror) => {
      readOverlayPoses(mirror.overlay, mirror.content, mirror.floatingBack, includeReveal).forEach((pose, element) =>
        poses.set(element, pose),
      );
    });
    return poses;
  }

  setRole(role: HeroFlightRole) {
    setFlightRole(this.flight, role);
  }

  /**
   * Record the live dismiss-drag offset for `measurePose()` and apply it to the compensator
   * only when the flyer sits outside the translated pull container (sticky split `fixedAnchor`).
   * In stacked layout the flyer lives inside `.image-detail-overlay-scroll` / `.os-detail-slot`,
   * so writing `compensator.style.transform` there would double-translate it.
   */
  setPullOffset(distance: number, x = 0, pullTarget?: HTMLElement | null) {
    this.pullOffset = distance;
    this.pullOffsetX = x;
    const layer = this.flight.layer;
    const movedByPullTarget = Boolean(
      pullTarget ? pullTarget.contains(layer) : layer.closest?.('.os-detail-slot, .image-detail-overlay-scroll'),
    );
    if (movedByPullTarget) {
      if (this.flight.compensator.style.transform || this.flight.compensator.style.willChange) {
        this.flight.compensator.style.willChange = '';
        this.flight.compensator.style.transform = '';
      }
      return;
    }
    const active = Boolean(distance || x);
    this.flight.compensator.style.willChange = active ? 'transform' : '';
    this.flight.compensator.style.transform = active ? `translate3d(${x}px, ${distance}px, 0)` : '';
  }

  private clearPendingWindowScroll() {
    const pending = this.pendingWindowScroll;
    if (!pending) return;
    this.pendingWindowScroll = null;
    if (typeof pending.source.removeEventListener === 'function') {
      pending.source.removeEventListener('scroll', pending.onScroll);
    }
  }

  private readWindowScrollOffset(): number {
    if (this.windowScroll) return this.windowScroll.offset();
    if (this.windowScrollStart) return this.windowScrollStart.top - this.flight.plane.scroller.scrollTop;
    return 0;
  }

  /**
   * Attach a deferred return window-scroll follow (`ScrollTimeline` on the gallery scroller).
   * Called on Close Frame 2 (`exposeGallery`) or immediately on the first Frame-1 gallery scroll.
   */
  enableWindowScroll() {
    const pending = this.pendingWindowScroll;
    if (!pending || this.disposed || this.retired || this.sharedReleased) {
      this.clearPendingWindowScroll();
      return;
    }
    this.clearPendingWindowScroll();
    if (!pending.source.isConnected || !pending.clip.isConnected || !pending.scroller.isConnected) return;
    this.windowScroll = followHeroWindowScroll(pending.source, pending.clip, pending.scroller, {
      top: pending.top,
      range: pending.range,
      currentTop: pending.source.scrollTop,
    });
  }

  /**
   * Everything `reverse` reads from the tree, for a caller that has writes of its own to make
   * between deciding to turn round and turning (a phase, a released adoption): read first, on
   * the layout the user is looking at, those writes no longer force a style pass in front of
   * the reversed leg's first frame.
   */
  readReverseInputs(): HeroReverseInputs {
    const willDismiss = this.sharedReleased && this.leg.direction === 'forward';
    const includeReveal = willDismiss || this.choreography === 'dismiss';
    const shared = this.readSharedPoses(includeReveal);
    const host = this.containerLeg && this.overlay?.isConnected ? readRect(this.overlay) : null;
    const windowScroll = this.readWindowScrollOffset();
    const planeScroll = readPlaneScroll(this.flight.plane);
    const backgroundAmount = this.background ? readHeroBackgroundAmount(this.background) : undefined;
    const backgroundPivot =
      this.background && ((backgroundAmount ?? 0) <= 0.001 || !this.background.style.transformOrigin)
        ? readBackgroundPivot(this.background)
        : undefined;
    const opacities =
      willDismiss && this.overlay
        ? readHeroOverlayOpacities(
            { overlay: this.overlay, floatingBack: this.floatingBack, choreography: 'dismiss', fromCurrent: shared },
            'back',
          )
        : undefined;
    return { shared, host, windowScroll, planeScroll, backgroundAmount, backgroundPivot, opacities };
  }

  async reverse(destination?: HeroRect, plane?: HeroScrollPlane, measured?: HeroPose, inputs?: HeroReverseInputs) {
    if (this.disposed || this.retired) return;
    const pose = measured ?? this.measurePose();
    // Batch every layout and computed-style read before any cancel/DOM write dirties the tree.
    const resolved = inputs ?? this.readReverseInputs();
    const { shared: sharedPose, host: hostRect, windowScroll } = resolved;
    const oldPlaneScroll = resolved.planeScroll ?? readPlaneScroll(this.flight.plane);
    // Use the caller's freshly snapshotted plane offsets instead of reading live `scroller.scrollTop`
    // after `releaseAdoption`/`seal` dirtied the DOM tree.
    const newPlaneScroll = plane ? { top: plane.scrollTop, left: plane.scrollLeft } : oldPlaneScroll;
    const willDismiss = this.sharedReleased && this.leg.direction === 'forward';
    const backgroundAmount =
      resolved.backgroundAmount ?? (this.background ? readHeroBackgroundAmount(this.background) : undefined);
    const backgroundPivot =
      resolved.backgroundPivot ??
      (this.background && ((backgroundAmount ?? 0) <= 0.001 || !this.background.style.transformOrigin)
        ? readBackgroundPivot(this.background)
        : undefined);
    const opacities =
      resolved.opacities ??
      (willDismiss && this.overlay
        ? readHeroOverlayOpacities(
            {
              overlay: this.overlay,
              floatingBack: this.floatingBack,
              choreography: 'dismiss',
              fromCurrent: sharedPose,
            },
            'back',
          )
        : undefined);

    this.held = null;
    this.deferredHeldOverlay = null;
    this.clipSwitchApplied = false;
    this.stageTracksPaused = false;
    this.foldWindowScroll(windowScroll);
    // A pull released the window tracks: the visible window is now the full host.
    if (willDismiss) {
      this.choreography = 'dismiss';
      if (this.containerLeg) {
        const host = hostRect ?? this.containerLeg.host;
        this.containerLeg = {
          ...this.containerLeg,
          clipFrom: host,
          clipTo: host,
          radiusFrom: 0,
          radiusTo: 0,
          host,
        };
      }
    }
    this.sharedReleased = false;

    this.landedCompletion.resolve();
    this.sharedCompletion.resolve();
    this.landedCompletion = createCompletion();
    this.sharedCompletion = createCompletion();
    this.cancelVisual(false);
    this.cancelShared('keep', false);

    const previous = this.leg;
    // The drag offset lives outside the flight keyframes: fold it into the starting box and
    // clear any compensator transform so the reverse begins exactly where the flyer visually is.
    const posed: HeroRect =
      pose.pullOffset || pose.pullOffsetX
        ? {
            ...pose.rect,
            top: pose.rect.top + pose.pullOffset,
            left: pose.rect.left + (pose.pullOffsetX ?? 0),
          }
        : pose.rect;
    if (this.pullOffset || this.pullOffsetX) this.setPullOffset(0, 0);

    // Capture screen space before any plane change; plane rects are relative to
    // their own scroller's captured origin and are not comparable across planes.
    const currentScreen = planeRectToScreen(posed, this.flight.plane, oldPlaneScroll);
    const originScreen = planeRectToScreen(previous.from, this.flight.plane, oldPlaneScroll);
    const targetPlane = plane ?? this.flight.plane;
    const from = screenRectToPlane(currentScreen, targetPlane, newPlaneScroll);
    const to = screenRectToPlane(destination ?? originScreen, targetPlane, newPlaneScroll);
    if (plane) {
      moveFlightToPlane(this.flight, plane, from, pose.radius);
    }

    // Shorter trips home get proportionally shorter durations.
    const wasDismiss = this.choreography === 'dismiss';
    const direction: HeroDirection = previous.direction === 'forward' ? 'back' : 'forward';
    if (direction === 'forward') this.choreography = 'container';
    const fullTravel = heroRectCenterDistance(previous.from, previous.to);
    const returnTravel = heroRectCenterDistance(from, to);
    const ratio = fullTravel > 0.5 ? clamp01(returnTravel / fullTravel) : 1;
    const duration = Math.max(
      /* Scaled with the product it floors. Absolute, it stopped flooring the *proportion* of
         the leg and became a wall-clock minimum: at 快速 the shortest reverse is 61ms, so an
         unscaled 90 would make a fast reversal *longer* than the same one at default speed. */
      scaledMs(HERO_REVERSE_MIN_DURATION_MS, 'image'),
      Math.round(
        HERO_DURATIONS[direction] *
          motionScale('image') *
          (HERO_REVERSE_BASE_RATIO + HERO_REVERSE_TRAVEL_RATIO * Math.sqrt(ratio)),
      ),
    );

    // The container turns around from wherever it currently is, on the previous leg's own
    // progress — the same instant the flyer is being caught at. A dismiss kept the window at full
    // host bounds (fading the surface instead of shrinking the clip), so reopening from dismiss
    // holds full-screen host bounds rather than synthesizing a mid-screen clip box.
    if (this.containerLeg) {
      const host = hostRect ?? this.containerLeg.host;
      if (wasDismiss && direction === 'forward') {
        this.containerLeg = {
          ...this.containerLeg,
          clipFrom: host,
          clipTo: host,
          radiusFrom: 0,
          radiusTo: 0,
          host,
        };
      } else {
        const offset = previous.duration > 0 ? pose.elapsed / previous.duration : 1;
        this.containerLeg = reverseContainerLeg(
          this.containerLeg,
          previous.direction,
          progressAt(previous.progress, offset),
          direction === 'forward' ? host : (destination ?? originScreen),
          direction === 'forward' ? 0 : this.flight.sourceRadius,
          host,
        );
      }
    }

    this.preread = {
      planeScroll: newPlaneScroll,
      backgroundAmount,
      backgroundPivot,
      opacities,
    };
    this.leg = createHeroLeg({
      from,
      to,
      fromRadius: pose.radius,
      toRadius: getFlightRadii(this.flight, direction).to,
      direction,
      duration,
      startedAt: timelineNow() + 1,
      baseAspect: this.baseAspect,
      speed: -pose.speed,
    });
    this.settleBows();

    this.startVisual();
    heroProbeMark(`hx:respond:reverse-${direction}`);
    this.startShared(true, sharedPose);
    this.preread = null;
    await this.finished;
  }

  /**
   * Re-aim at a moved destination without restarting the motion. Called when the
   * viewport actually changes size, so the landing box is still correct.
   */
  rebuild(destination: HeroRect, plane?: HeroScrollPlane, measured?: HeroPose) {
    if (this.disposed || this.retired) return;
    const pose = measured ?? this.measurePose();
    const previous = this.leg;
    // Batch all DOM/style reads before cancelling tracks or moving the flight layer.
    const oldPlaneScroll = readPlaneScroll(this.flight.plane);
    const newPlaneScroll = plane ? { top: plane.scrollTop, left: plane.scrollLeft } : oldPlaneScroll;
    const windowScroll = this.readWindowScrollOffset();
    const willRebuildShared = !this.landedCompletion.settled && !this.sharedReleased;
    const sharedPose = willRebuildShared ? this.readSharedPoses(this.choreography === 'dismiss') : undefined;
    const host = willRebuildShared && this.containerLeg && this.overlay?.isConnected ? readRect(this.overlay) : null;
    const backgroundAmount =
      willRebuildShared && this.background ? readHeroBackgroundAmount(this.background) : undefined;
    const backgroundPivot =
      willRebuildShared &&
      this.background &&
      ((backgroundAmount ?? 0) <= 0.001 || !this.background.style.transformOrigin)
        ? readBackgroundPivot(this.background)
        : undefined;

    const preserveStageTracksPaused = this.stageTracksPaused && this.mirrors.length > 0;
    this.held = null;
    this.deferredHeldOverlay = null;
    this.stageTracksPaused = false;
    this.cancelVisual(false);

    const currentScreen = planeRectToScreen(pose.rect, this.flight.plane, oldPlaneScroll);
    const targetPlane = plane ?? this.flight.plane;
    const from = screenRectToPlane(currentScreen, targetPlane, newPlaneScroll);
    const to = screenRectToPlane(destination, targetPlane, newPlaneScroll);
    if (plane) {
      moveFlightToPlane(this.flight, plane, from, pose.radius);
    }

    if (this.landedCompletion.settled) {
      // Already landed: just sit on the corrected destination.
      applyFlightPose(this.flight, to, previous.toRadius, previous.direction === 'back');
      this.leg = { ...previous, from: to, to, duration: 0, startedAt: timelineNow() };
      return;
    }

    // The progress the container is at, read off the leg that is being replaced.
    const containerProgress = progressAt(
      previous.progress,
      previous.duration > 0 ? pose.elapsed / previous.duration : 1,
    );
    this.foldWindowScroll(windowScroll);
    if (!this.sharedReleased) this.cancelShared('keep', false);

    const duration = Math.max(scaledMs(FLIGHT_REBUILD_MIN_MS, 'image'), previous.duration - pose.elapsed);
    this.preread = {
      planeScroll: newPlaneScroll,
      backgroundAmount,
      backgroundPivot,
    };
    this.leg = createHeroLeg({
      from,
      to,
      fromRadius: pose.radius,
      toRadius: previous.toRadius,
      direction: previous.direction,
      duration,
      startedAt: timelineNow() + 1,
      baseAspect: this.baseAspect,
      speed: pose.speed,
    });
    if (!this.sharedReleased) this.rebuildContainer(destination, containerProgress, host);
    this.startVisual();
    if (!this.sharedReleased) this.startShared(true, sharedPose, preserveStageTracksPaused);
    this.preread = null;
  }

  /**
   * Re-aim the window at a freshly measured host, from wherever it is now.
   *
   * Re-reading the host is safe because the overlay is the one node in this chain that never
   * carries a transform. Callers pass a pre-read `hostRect` so no layout runs after cancels.
   */
  private rebuildContainer(destination: HeroRect, progress: number, hostRect: HeroRect | null) {
    const previous = this.containerLeg;
    if (!previous || !this.overlay) return;
    settle(this.containerTracks, false);
    this.containerTracks = [];
    this.containerKeyframes = null;
    if (motionTier('image') !== 'standard') return;

    if (!this.clip || !this.unclip) return;
    const host = hostRect ?? readRect(this.overlay);
    const forward = this.leg.direction === 'forward';
    const current = evaluateContainerLeg(previous, this.leg.direction, progress);
    this.containerLeg = {
      ...previous,
      clipFrom: current.rect,
      clipTo: forward ? host : destination,
      radiusFrom: current.radius,
      host,
    };
    /* The window's endpoints just moved, so its bow is a stale answer to a question about a
       box that no longer exists — and so is the picture's, since the two are solved together. */
    this.settleBows();
  }

  /** Keep a turn or viewport rebuild at the window's presented, already-scrolled position. */
  private foldWindowScroll(offset: number) {
    const leg = this.containerLeg;
    if (!leg || !offset) return;
    this.containerLeg = {
      ...leg,
      clipFrom: { ...leg.clipFrom, top: leg.clipFrom.top + offset },
      clipTo: { ...leg.clipTo, top: leg.clipTo.top + offset },
    };
  }

  /** The flyer's layer when a window clips it — the Stage's, or a mirror's once replanted. */
  private containedFlightLayer(): HTMLElement | null {
    const layer = this.flight.layer;
    if (!layer) return null;
    if (this.clip?.contains(layer)) return layer;
    return this.mirrors.some((mirror) => mirror.clip?.contains(layer)) ? layer : null;
  }

  /**
   * Move the flyer into another scroller's plane **without touching its animations**: the plane
   * passed in must describe the same screen geometry as the current one — the same host box and
   * origin, the new scroller at the old one's offset — so every keyframe already written stays
   * true.
   */
  replant(plane: HeroScrollPlane) {
    if (this.disposed) return;
    const layer = this.flight.layer;
    if (layer.parentElement !== plane.anchor) plane.anchor.appendChild(layer);
    this.flight.plane = plane;
  }

  /** Demote to a background layer that will fade out under a newer flight. */
  retire() {
    if (this.retired || this.disposed) return;
    this.retired = true;
    this.setRole('retiring');
    this.cancelShared('freeze', true);
  }

  private startRetiringFade(duration: number): Animation | null {
    if (this.disposed) return null;
    try {
      return this.flight.layer.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration,
        easing: HIDE_EASING,
        fill: 'forwards',
      });
    } catch {
      return null;
    }
  }

  /** Fade out a superseded flyer and dispose its layer when finished. */
  fadeRetiring(duration = scaledMs(FLIGHT_RETIRE_MS, 'image')) {
    if (this.disposed) return Promise.resolve();
    const fade = this.startRetiringFade(duration);
    if (!fade) {
      this.dispose();
      return Promise.resolve();
    }
    return fade.finished.catch(() => undefined).then(() => this.dispose());
  }

  /**
   * Fade out a superseded flyer without disposing its surface (retaining its card lease
   * until the retiring flight lands underneath the successor).
   */
  fadeOutRetiring(duration = scaledMs(FLIGHT_RETIRE_MS, 'image')) {
    this.startRetiringFade(duration);
  }

  /**
   * Give the surface to a successor opening, mid-leg: the window's live box and corner, and the
   * overlay's live poses, read **before** this motion lets go of them — then this motion retires
   * (its shared tracks frozen where they are, the background sink released) in the same task, so
   * the successor's tracks, built next, start from exactly what is on screen.
   */
  handOver(): {
    window: { rect: HeroRect; radius: number } | null;
    shared: Map<HTMLElement, OverlayPose> | undefined;
  } {
    if (this.disposed) return { window: null, shared: undefined };
    const shared = this.retired
      ? undefined
      : this.readSharedPoses(this.choreography === 'dismiss' || this.sharedReleased);
    this.foldWindowScroll(this.readWindowScrollOffset());
    let window: { rect: HeroRect; radius: number } | null = null;
    const container = this.containerLeg;
    if (container && !this.retired) {
      const running =
        (this.containerTracks.length > 0 ||
          this.stageTracksPaused ||
          this.mirrors.some((mirror) => mirror.tracks.length > 0)) &&
        !this.sharedCompletion.settled;
      if (running) {
        const leg = this.leg;
        const current = this.containerTracks[0]?.animation.currentTime ?? this.visual[0]?.animation.currentTime;
        const elapsed = typeof current === 'number' ? current : this.measurePose().elapsed;
        const offset = leg.duration > 0 ? elapsed / leg.duration : 1;
        const progress = progressAt(leg.progress, clamp01(offset));
        window = evaluateContainerLeg(container, leg.direction, progress);
      } else {
        // At rest where its leg ended: full for an open, the card for a reversal.
        window = { rect: container.clipTo, radius: container.radiusTo };
      }
    }
    this.retire();
    return { window, shared };
  }

  /** Hand the background + chrome tracks to a gesture. */
  releaseShared() {
    this.sharedReleased = true;
    this.cancelShared('clear', true);
  }

  /**
   * Start a motion `holdHeroMotion` built: the leg's analytic clock restarts now and is
   * rebased onto the flyer's real start time the moment the compositor reports it, exactly as
   * for a motion started on construction. Every track resumes from offset 0 in one task, so
   * they share a start time.
   */
  release() {
    const held = this.held;
    if (!held || this.disposed) return;
    this.held = null;
    if (this.background && ownsHeroBackground(this.background, this.owner)) {
      this.background.style.willChange = 'transform';
    }
    this.leg = { ...this.leg, startedAt: timelineNow() + 1 };
    const deferred = this.deferredHeldOverlay;
    this.deferredHeldOverlay = null;
    if (deferred) {
      const overlayOwners: AnimationOwner[] = [];
      try {
        overlayOwners.push(
          ...buildOverlayAnimations({ ...deferred.overlayCtx, liveOpacity: deferred.liveOpacity }, this.leg),
        );
        if (
          this.containerKeyframes &&
          this.clip &&
          this.unclip &&
          !deferred.pauseStageTracks &&
          motionTier('image') === 'standard'
        ) {
          this.containerTracks = animateContainerKeyframes(
            { clip: this.clip, unclip: this.unclip },
            this.containerKeyframes,
            this.leg.duration,
          );
        }
        this.shared.push(...overlayOwners);
      } catch {
        settle(overlayOwners, false);
        settle(this.containerTracks, false);
        this.containerTracks = [];
      }
      this.watchSharedCompletion();
    }
    held.forEach((animation) => {
      if (animation.playState === 'paused') animation.play();
    });
    if (this.pendingClipSwitch && !this.clipSwitchTimer) {
      this.armClipSwitchTimer(this.pendingClipSwitch, this.visualRevision);
    }
    heroProbeMark(`hx:respond:${this.leg.direction}`);
    this.rebaseOnStart(this.visual[0]?.animation, this.visualRevision);
  }

  finish() {
    this.deferredHeldOverlay = null;
    if (this.pendingClipSwitch) {
      const target = this.pendingClipSwitch;
      this.clearClipSwitch();
      this.clipSwitchApplied = true;
      if (this.flight.clip.style.borderRadius !== target.radius) {
        this.flight.clip.style.borderRadius = target.radius;
      }
    } else {
      this.clearClipSwitch();
    }
    settle(this.visual, true);
    settle([...this.shared, ...this.containerTracks, ...this.mirrorTracks()], true);
    this.landedCompletion.resolve();
    this.sharedCompletion.resolve();
  }

  dispose(options?: { keepBackgroundWillChange?: boolean }) {
    if (this.disposed) return;
    this.disposed = true;
    this.held = null;
    this.deferredHeldOverlay = null;
    this.landedCompletion.resolve();
    this.sharedCompletion.resolve();
    this.cancelVisual(false);
    this.cancelShared('clear', false, Boolean(options?.keepBackgroundWillChange));
    this.mirrors = [];
    this.flight.release(true);
  }

  private clearClipSwitch() {
    if (this.clipSwitchTimer) {
      const clear = typeof window !== 'undefined' ? window.clearTimeout : clearTimeout;
      clear(this.clipSwitchTimer);
      this.clipSwitchTimer = 0;
    }
    this.pendingClipSwitch = null;
  }

  private armClipSwitchTimer(clipSwitch: FlightClipSwitch, revision: number) {
    this.pendingClipSwitch = clipSwitch;
    const schedule = typeof window !== 'undefined' ? window.setTimeout : setTimeout;
    this.clipSwitchTimer = schedule(() => {
      this.clipSwitchTimer = 0;
      if (this.disposed || revision !== this.visualRevision) return;
      const target = this.pendingClipSwitch;
      this.pendingClipSwitch = null;
      if (!target) return;
      this.clipSwitchApplied = true;
      if (this.flight.clip.style.borderRadius !== target.radius) {
        this.flight.clip.style.borderRadius = target.radius;
      }
    }, clipSwitch.delayMs) as unknown as number;
  }

  private scheduleClipSwitch(clipSwitch: FlightClipSwitch | null, revision: number) {
    this.clearClipSwitch();
    if (!clipSwitch || this.disposed) return;
    if (typeof document !== 'undefined' && document.documentElement?.hasAttribute?.('data-perf-no-corner')) {
      return;
    }
    if (this.clipSwitchApplied || clipSwitch.delayMs <= 0) {
      this.clipSwitchApplied = true;
      if (this.flight.clip.style.borderRadius !== clipSwitch.radius) {
        this.flight.clip.style.borderRadius = clipSwitch.radius;
      }
      return;
    }
    if (isHoldingHeroMotion()) {
      this.pendingClipSwitch = clipSwitch;
      return;
    }
    this.armClipSwitchTimer(clipSwitch, revision);
  }

  private startVisual() {
    this.clearClipSwitch();
    const precomputed = this.precomputedFlightKeyframes;
    this.precomputedFlightKeyframes = null;
    const owners: AnimationOwner[] = [];
    let clipSwitch: FlightClipSwitch | null = null;
    try {
      const keyframes = precomputed ?? buildFlightKeyframes(this.flight, this.leg);
      clipSwitch = keyframes.clipSwitch;
      const timing = {
        duration: this.leg.duration,
        easing: 'linear',
      } satisfies KeyframeAnimationOptions;
      // Pushed one at a time and settled in the catch: built as one array literal, a throw
      // on the second or third call orphaned the animations the first had created.
      owners.push(animateAt(this.flight.flyer, keyframes.flyer, timing));
      if (keyframes.clip.length > 0) {
        owners.push(
          animateAt(this.flight.clip, keyframes.clip, {
            duration: keyframes.clipDuration,
            easing: 'linear',
          }),
        );
      } else {
        const initialRadius = this.clipSwitchApplied && clipSwitch ? clipSwitch.radius : keyframes.clipStaticRadius;
        if (this.flight.clip.style.borderRadius !== initialRadius) {
          this.flight.clip.style.borderRadius = initialRadius;
        }
      }
      owners.push(animateAt(this.flight.image, keyframes.image, timing));
    } catch {
      settle(owners, false);
      this.visual = [];
      this.landedCompletion.resolve();
      return;
    }
    this.visual = owners;
    const revision = ++this.visualRevision;
    this.scheduleClipSwitch(clipSwitch, revision);
    this.rebaseOnStart(owners[0]?.animation, revision);
    void Promise.allSettled(owners.map(({ animation }) => animation.finished)).then(() => {
      if (revision !== this.visualRevision) return;
      if (this.pendingClipSwitch) {
        const target = this.pendingClipSwitch;
        this.clearClipSwitch();
        this.clipSwitchApplied = true;
        if (this.flight.clip.style.borderRadius !== target.radius) {
          this.flight.clip.style.borderRadius = target.radius;
        }
      }
      this.landedCompletion.resolve();
    });
  }

  private rebaseOnStart(flyer: Animation | undefined, revision: number) {
    void flyer?.ready.then(
      () => {
        // A held track is ready while paused, with no start time: `release` hooks it again.
        if (revision !== this.visualRevision || flyer.startTime === null) return;
        const started = Number(flyer.startTime);
        if (Number.isFinite(started)) this.leg = { ...this.leg, startedAt: started };
      },
      () => {},
    );
  }

  private startShared(
    continueBackground: boolean,
    fromCurrent?: Map<HTMLElement, OverlayPose>,
    pauseStageTracks = false,
  ) {
    const precomputedContainer = this.precomputedContainerKeyframes;
    this.precomputedContainerKeyframes = null;
    const precomputedScroller = this.precomputedOverlayScroller;
    this.precomputedOverlayScroller = null;
    const owners: AnimationOwner[] = [];
    const deferWindowScroll = this.deferWindowScroll;
    this.deferWindowScroll = false;
    this.clearPendingWindowScroll();
    this.windowScroll?.release();
    this.windowScroll = null;
    this.windowScrollStart = null;
    /* Idempotent: every caller reaches here through `cancelShared`, but the container tracks
       live in their own array and are only *assigned* inside the branch below, so a run that
       produces none would otherwise leave the previous pair in the array to be settled twice. */
    settle(this.containerTracks, false);
    this.containerTracks = [];
    this.containerKeyframes = null;
    this.stageTracksPaused = pauseStageTracks;
    this.clearMirrorTracks();
    try {
      const overlayCtx = this.overlay
        ? {
            overlay: this.overlay,
            content: this.content,
            floatingBack: this.floatingBack,
            choreography: this.choreography,
            fromCurrent,
          }
        : null;
      const liveOpacity = overlayCtx
        ? (this.preread?.opacities ?? readHeroOverlayOpacities(overlayCtx, this.leg.direction))
        : undefined;
      if (this.background) {
        claimHeroBackgroundOwner(this.background, this.owner);
        owners.push(
          buildBackgroundAnimation({
            element: this.background,
            leg: this.leg,
            continueFromCurrent: continueBackground,
            prereadAmount: this.preread?.backgroundAmount,
            prereadPivot: this.preread?.backgroundPivot,
          }),
        );
        heroProbeMark('hx:t:s-background');
      }
      if (this.overlay) {
        const deferForPreRaster =
          isHoldingHeroMotion() && this.leg.direction === 'forward' && this.choreography === 'container';
        if (deferForPreRaster) {
          // Precompute container keyframes while armed, but leave `content` at opacity 1 and
          // `clip` unscaled inside the `0.001`-opacity Stage so `TileManager` pre-rasterizes
          // `[data-image-detail-crossfade]` tiles during finger-down dwell instead of Frame 1.
          if (this.containerLeg && this.clip && this.unclip && motionTier('image') === 'standard') {
            this.containerKeyframes = buildContainerKeyframeSet(this.containerLeg, this.leg);
          }
          this.deferredHeldOverlay = {
            overlayCtx: overlayCtx!,
            liveOpacity,
            pauseStageTracks,
          };
          heroProbeMark('hx:t:s-overlay');
        } else {
          owners.push(...buildOverlayAnimations({ ...overlayCtx!, liveOpacity }, this.leg));
          heroProbeMark('hx:t:s-overlay');
          if (
            this.containerLeg &&
            this.clip &&
            this.unclip &&
            this.choreography !== 'dismiss' &&
            motionTier('image') === 'standard'
          ) {
            this.containerKeyframes = precomputedContainer ?? buildContainerKeyframeSet(this.containerLeg, this.leg);
            if (!pauseStageTracks) {
              this.containerTracks = animateContainerKeyframes(
                { clip: this.clip, unclip: this.unclip },
                this.containerKeyframes,
                this.leg.duration,
              );
              if (this.leg.direction === 'back' && !this.containedFlightLayer()) {
                const scroller =
                  precomputedScroller?.isConnected && this.unclip.contains(precomputedScroller)
                    ? precomputedScroller
                    : this.unclip.querySelector<HTMLElement>('.image-detail-overlay-scroll');
                if (scroller) {
                  const plane = this.flight.plane;
                  const startTop = this.preread?.planeScroll?.top ?? plane.scroller.scrollTop;
                  this.windowScrollStart = {
                    top: startTop,
                    range: plane.maxScrollTop,
                  };
                  if (deferWindowScroll) {
                    const onScroll = () => this.enableWindowScroll();
                    this.pendingWindowScroll = {
                      source: plane.scroller,
                      clip: this.clip,
                      scroller,
                      top: startTop,
                      range: plane.maxScrollTop,
                      onScroll,
                    };
                    if (typeof plane.scroller.addEventListener === 'function') {
                      plane.scroller.addEventListener('scroll', onScroll, { passive: true, once: true });
                    }
                  } else {
                    this.windowScroll = followHeroWindowScroll(plane.scroller, this.clip, scroller, {
                      ...this.windowScrollStart,
                      currentTop: startTop,
                    });
                  }
                }
              }
            }
          }
          /* Same task as the Stage's tracks, so the browser gives them one start time. */
          if (this.choreography !== 'dismiss') {
            this.mirrors.forEach((mirror) => {
              mirror.tracks = this.buildMirrorTracks(mirror, fromCurrent);
            });
          }
        }
      }
    } catch {
      this.deferredHeldOverlay = null;
      this.clearPendingWindowScroll();
      this.windowScroll?.release();
      this.windowScroll = null;
      this.windowScrollStart = null;
      this.clearMirrorTracks();
      settle([...owners, ...this.containerTracks], false);
      disownHeroBackground(this.background, this.owner, true);
      this.shared = [];
      this.containerTracks = [];
      this.containerKeyframes = null;
      this.stageTracksPaused = false;
      this.sharedCompletion.resolve();
      return;
    }
    this.shared = owners;
    this.watchSharedCompletion();
  }

  private watchSharedCompletion() {
    if (this.deferredHeldOverlay) return;
    const all = [...this.shared, ...this.containerTracks, ...this.mirrorTracks()];
    const revision = ++this.sharedRevision;
    if (all.length === 0) {
      this.sharedCompletion.resolve();
      return;
    }
    void Promise.allSettled(all.map(({ animation }) => animation.finished)).then(() => {
      if (revision !== this.sharedRevision) return;
      this.sharedCompletion.resolve();
    });
  }

  private mirrorTracks() {
    return this.mirrors.flatMap((mirror) => mirror.tracks);
  }

  private clearMirrorTracks() {
    this.mirrors.forEach((mirror) => {
      settle(mirror.tracks, false);
      mirror.tracks = [];
      mirror.windowScroll?.release();
      mirror.windowScroll = null;
    });
  }

  private cancelVisual(finish: boolean) {
    this.clearClipSwitch();
    this.visualRevision += 1;
    settle(this.visual, finish);
    this.visual = [];
  }

  private cancelShared(
    backgroundMode: CancelBackgroundMode,
    settleCompletion: boolean,
    keepBackgroundWillChange = false,
  ) {
    this.deferredHeldOverlay = null;
    this.sharedRevision += 1;
    this.stageTracksPaused = false;
    this.clearPendingWindowScroll();
    this.windowScroll?.release();
    this.windowScroll = null;
    this.windowScrollStart = null;
    if (backgroundMode === 'freeze' && this.background && ownsHeroBackground(this.background, this.owner)) {
      // Freeze the sink where it is so releasing to a successor/gesture never snaps.
      const transform = getComputedStyle(this.background).transform;
      this.background.style.transform = transform === 'none' ? 'none' : transform;
    }
    settle([...this.shared, ...this.containerTracks], false);
    this.shared = [];
    this.containerTracks = [];
    this.containerKeyframes = null;
    this.clearMirrorTracks();
    if (settleCompletion) this.sharedCompletion.resolve();
    disownHeroBackground(this.background, this.owner, backgroundMode === 'clear', keepBackgroundWillChange);
  }
}

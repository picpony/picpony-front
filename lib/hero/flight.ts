'use client';

import {
  HERO_CONTAINER_SHAPE,
  HERO_FLIGHT_PROGRESS,
  HERO_FLIGHT_RESPONSE,
  HERO_PROGRESS_SAMPLES,
  HERO_TARGET_RADIUS_PX,
} from './constants';
import {
  createHeroRectArc,
  formatHeroClipRadius,
  formatHeroTransform,
  getHeroBoxTransform,
  getHeroCoverTransform,
  heroRectCenterDistance,
  lerpHeroRectArc,
  solveHeroArcBow,
  type HeroHost,
  type HeroRect,
} from './geometry';
import { intervalProgress, progressAt, relaunch, sampleProgress, velocityAt, type HeroProgressModel } from './progress';
import { interpolate } from './spring';
import { screenRectToPlane, sizePlaneLayer, type HeroScrollPlane } from './plane';
import type { FrameAsset, FrameLease } from './frameCache';
import type { HeroDirection } from './types';
import { clamp } from '@/lib/utils';

export type HeroFlightRole = 'foreground' | 'retiring';

/**
 * A flight's complete visual state at one instant. Derived from its shared numeric samples
 * and continuous progress model, never read back from the DOM.
 */
export type HeroPose = {
  /** Plane-space box produced by the flight keyframes alone. */
  rect: HeroRect;
  radius: number;
  /** Signed px/ms along the leg's own travel direction. */
  speed: number;
  elapsed: number;
  /**
   * Dismiss-drag offset, carried by the compensator and therefore *not* included
   * in `rect`. A reverse folds it in and clears the compensator; a rebuild
   * leaves both alone, since the compensator keeps applying it.
   */
  pullOffset: number;
  /** Horizontal drag offset, alongside `pullOffset`. */
  pullOffsetX?: number;
};

/**
 * One continuous leg: everything needed to evaluate it at any time.
 *
 * `progress` is the leg's shape, and which of the two kinds it holds says how the leg began —
 * a curve for a leg that leaves from rest, a spring for one caught mid-air. `createHeroLeg` is
 * the only place that decides.
 */
export type HeroLeg = {
  from: HeroRect;
  to: HeroRect;
  fromRadius: number;
  toRadius: number;
  direction: HeroDirection;
  progress: HeroProgressModel;
  /**
   * How much of the corner arcs' bow the *picture* can afford; see `solveHeroArcBow`. Purely the
   * crop criterion — the window's own bow lives on the container leg and answers containment, so
   * the two are no longer one scalar. `solveHeroArcContainBows` has why.
   */
  bow: number;
  duration: number;
  startedAt: number;
};

type FlightGeometryFrame = {
  offset: number;
  rect: HeroRect;
  radius: number;
};

/** Numeric source for both the WAAPI tracks and interruption poses. */
const geometryFrames = new WeakMap<HeroLeg, readonly FlightGeometryFrame[]>();

function getFlightGeometryFrames(leg: HeroLeg): readonly FlightGeometryFrame[] {
  const cached = geometryFrames.get(leg);
  if (cached) return cached;
  const arc = createHeroRectArc(leg.from, leg.to, leg.bow);
  const frames = sampleProgress(leg.progress, HERO_PROGRESS_SAMPLES).map(({ offset, progress }) => ({
    offset,
    rect: lerpHeroRectArc(arc, progress),
    radius: interpolate(leg.fromRadius, leg.toRadius, radiusProgress(progress, leg.direction)),
  }));
  geometryFrames.set(leg, frames);
  return frames;
}

/**
 * The flyer uses matching translate/scale transform lists, so WAAPI interpolates each
 * component linearly between the emitted offsets. Interpolate those same boxes rather than
 * re-evaluating the curve: the two differ between samples, most of all through a reversal's
 * dip below zero. Catching the analytic box there moved an already visible flyer by several
 * pixels before the replacement animation could start.
 */
function flightRectAt(leg: HeroLeg, offset: number): HeroRect {
  const frames = getFlightGeometryFrames(leg);
  const last = frames.length - 1;
  if (offset <= frames[0].offset) return frames[0].rect;
  if (offset >= frames[last].offset) return frames[last].rect;
  let low = 0;
  let high = last;
  while (high - low > 1) {
    const mid = (low + high) >>> 1;
    if (frames[mid].offset <= offset) low = mid;
    else high = mid;
  }
  const from = frames[low];
  const to = frames[high];
  const amount = (offset - from.offset) / (to.offset - from.offset);
  return {
    left: interpolate(from.rect.left, to.rect.left, amount),
    top: interpolate(from.rect.top, to.rect.top, amount),
    width: interpolate(from.rect.width, to.rect.width, amount),
    height: interpolate(from.rect.height, to.rect.height, amount),
  };
}

export type HeroFlight = {
  layer: HTMLElement;
  compensator: HTMLElement;
  flyer: HTMLElement;
  clip: HTMLElement;
  image: HTMLCanvasElement;
  frameLease: FrameLease;
  plane: HeroScrollPlane;
  /** The box the flyer element is sized to; all transforms are relative to it. */
  base: HeroRect;
  /**
   * Object-oriented, not leg-oriented: `source` is always the gallery card and
   * `target` always the detail, matching `session.sourceRect` / `stage.target`
   * everywhere else. `getFlightRadii` is the one place that maps them onto a
   * leg's `from`/`to`, so the direction swap lives in exactly one function.
   */
  sourceRadius: number;
  targetRadius: number;
  sessionId: number;
  imageId: number;
  role: HeroFlightRole;
  release: (animationsCleared?: boolean) => void;
};

function planeHost(flight: HeroFlight): HeroHost {
  return {
    element: flight.layer,
    top: 0,
    left: 0,
    width: flight.plane.host.width,
    height: flight.plane.host.height,
  };
}

/**
 * The flight path is **Flutter's Hero path** — `MaterialRectArcTween`, two opposite corners
 * on two circular arcs. It interpolates **corners rather than a box**, so each edge is one
 * coordinate of one arc whose sweep is provably under 90°, keeping all four monotone for any
 * pair of boxes while the aspect stays whatever the two corners jointly describe. The
 * derivation and the sweep bound are on `createHeroRectArc` in `geometry.ts`.
 *
 * **Two standing checks, in tension by construction:** per-decile monotonicity of all four
 * rendered edges, *and* an aspect ratio that stays between the two endpoints' aspects.
 */

/**
 * Corner radius resolves ahead of position, so the shape settles first — on the same window
 * the container's mask uses, which is `MaterialContainerTransform`'s `shapeMask` threshold
 * for this direction. Both flyer and mask must read the same row, or a closing flight
 * squares the picture off on the enter window while the mask runs the return one.
 */
function radiusProgress(progress: number, direction: HeroDirection) {
  const shape = HERO_CONTAINER_SHAPE[direction];
  return intervalProgress(progress, shape.start, shape.end);
}

export function getFlightRadii(flight: HeroFlight, direction: HeroDirection) {
  return direction === 'forward'
    ? { from: flight.sourceRadius, to: flight.targetRadius }
    : { from: flight.targetRadius, to: flight.sourceRadius };
}

/**
 * The one place that decides which progress model a leg gets.
 *
 * Passing a `speed` is the whole of the decision: a leg that has to leave at a speed the
 * flyer is already travelling at gets a spring solved for that launch slope, and a leg that
 * starts from a press gets `HERO_FLIGHT_CURVE`. Centralised so no call site re-writes the
 * launch-velocity spread by hand and silently drops the spring shape.
 *
 * The duration stays the caller's: an opening leg takes `HERO_DURATIONS`, a reverse scales it
 * by remaining travel, a rebuild takes whatever is left of the leg it replaces. Only the shape
 * is decided here.
 */
export function createHeroLeg({
  from,
  to,
  fromRadius,
  toRadius,
  direction,
  duration,
  startedAt,
  baseAspect,
  speed,
}: {
  from: HeroRect;
  to: HeroRect;
  fromRadius: number;
  toRadius: number;
  direction: HeroDirection;
  duration: number;
  startedAt: number;
  /** Aspect of the flyer canvas's own box, i.e. `flight.base`. Decides the bow. */
  baseAspect: number;
  /** Signed px/ms along the new leg's travel. Omit for a from-rest launch. */
  speed?: number;
}): HeroLeg {
  return {
    from,
    to,
    fromRadius,
    toRadius,
    direction,
    progress:
      speed === undefined
        ? HERO_FLIGHT_PROGRESS[direction]
        : relaunch(HERO_FLIGHT_RESPONSE[direction], speed, heroRectCenterDistance(from, to), duration),
    bow: solveHeroArcBow(from, to, baseAspect),
    duration,
    startedAt,
  };
}

/**
 * Evaluate a leg at wall-clock `time`.
 *
 * The box comes from the keyframes' numeric table and its between-frame interpolation,
 * matching the composited flyer without a DOM read. Velocity retains the continuous signed
 * model: using the table's piecewise-constant secants would inject a speed step every sample
 * into the spring that takes over an interrupted leg.
 */
export function evaluateLeg(leg: HeroLeg, time: number): HeroPose {
  const elapsed = clamp(time - leg.startedAt, 0, leg.duration);
  const offset = leg.duration > 0 ? elapsed / leg.duration : 1;
  const progress = progressAt(leg.progress, offset);
  const rect = flightRectAt(leg, offset);

  // The same centre + half-size metric createHeroLeg uses to normalize launch speed.
  // Centre alone loses ALL momentum on a centred zoom and part of it on every resize.
  const chord = heroRectCenterDistance(leg.from, leg.to);
  // A filled WAAPI track is stationary after its last keyframe, even though the normalized
  // spring still has a nonzero derivative there. A later reversal must leave that pose at rest.
  const speed =
    leg.duration > 0 && elapsed < leg.duration ? (chord * velocityAt(leg.progress, offset)) / leg.duration : 0;

  return {
    rect,
    radius: interpolate(leg.fromRadius, leg.toRadius, radiusProgress(progress, leg.direction)),
    speed,
    elapsed,
    pullOffset: 0,
  };
}

/** Fraction of return-leg duration at which the single mid-flight corner switch fires (~55ms at standard speed). */
const RETURN_CORNER_SWITCH_RATIO = 0.18;
/** Skip the mid-flight corner switch when takeoff local radius already lands within 1.5px on both axes. */
const RETURN_CORNER_SKIP_EPSILON_PX = 1.5;
/** Prefer circular local radius (`rx === ry`) up to 15% aspect mismatch to keep Skia on its zero-RenderPass shader mask. */
const RETURN_CORNER_CIRCULAR_ASPECT_TOLERANCE = 0.15;

export type FlightClipSwitch = {
  /** Delay from flight start in ms (`Math.round(duration * 0.18)`). */
  delayMs: number;
  /** Target local-space `border-radius` (circular when aspect mismatch <= 15%, elliptical otherwise). */
  radius: string;
};

export type FlightKeyframes = {
  flyer: Keyframe[];
  clip: Keyframe[];
  clipDuration: number;
  clipStaticRadius: string;
  clipSwitch: FlightClipSwitch | null;
  image: Keyframe[];
};

/**
 * Static circular local-space radius for `flight.clip`.
 *
 * `flight.base` is always the detail media box (scale 1 at the detail end, scaled down at the
 * gallery card end), so a single circular radius in `base` coordinates lands on the exact detail
 * corner on forward opens with zero snap and scales smoothly on the GPU without animating
 * non-composited `borderRadius` or forcing per-frame tile re-rasterization on mobile GPUs.
 */
function resolveStaticFlightClipRadius(flight: HeroFlight, fallbackRadius = 0): string {
  const radius = typeof flight.targetRadius === 'number' ? flight.targetRadius : fallbackRadius;
  return radius > 0 ? `${radius}px` : '0px';
}

/**
 * Local-space landing `border-radius` for a return (`back`) leg so `flight.clip` lands at the
 * card's exact screen corner radius (`toRadius`). Uses a circular radius (`rx === ry`) whenever
 * `|endSx - endSy| / max(endSx, endSy) <= 0.15` so Adreno/Viz keeps its zero-RenderPass shader
 * mask, and switches to exact elliptical `rx / ry` only for strongly cropped thumbnails.
 */
export function resolveReturnLandingClipRadius(base: HeroRect, to: HeroRect, toRadius: number): string {
  if (!(toRadius > 0)) return '0px';
  if (!(base.width > 0) || !(base.height > 0) || !(to.width > 0) || !(to.height > 0)) {
    return `${toRadius}px`;
  }
  const endSx = to.width / base.width;
  const endSy = to.height / base.height;
  const minScale = Math.min(endSx, endSy);
  const maxScale = Math.max(endSx, endSy);
  if (!(minScale > 0) || !(maxScale > 0)) return `${toRadius}px`;
  if (Math.abs(endSx - endSy) / maxScale <= RETURN_CORNER_CIRCULAR_ASPECT_TOLERANCE) {
    return `${(toRadius / minScale).toFixed(2)}px`;
  }
  return formatHeroClipRadius(base, to.width, to.height, toRadius);
}

/**
 * Resolve the single peak-velocity mid-flight `borderRadius` switch for return (`back`) legs.
 * Returns `null` on forward legs or when the takeoff local radius already lands within 1.5px.
 */
export function resolveReturnClipSwitch(flight: HeroFlight, leg: HeroLeg): FlightClipSwitch | null {
  if (leg.direction !== 'back') return null;
  const { base } = flight;
  const { to, fromRadius, toRadius, duration } = leg;
  if (!(base.width > 0) || !(base.height > 0) || !(to.width > 0) || !(to.height > 0)) {
    return null;
  }
  const endSx = to.width / base.width;
  const endSy = to.height / base.height;
  if (!(endSx > 0) || !(endSy > 0)) return null;
  const startLocal = Math.max(0, fromRadius);
  const targetScreen = Math.max(0, toRadius);
  if (
    Math.abs(startLocal * endSx - targetScreen) < RETURN_CORNER_SKIP_EPSILON_PX &&
    Math.abs(startLocal * endSy - targetScreen) < RETURN_CORNER_SKIP_EPSILON_PX
  ) {
    return null;
  }
  return {
    delayMs: Math.round(Math.max(0, duration) * RETURN_CORNER_SWITCH_RATIO),
    radius: resolveReturnLandingClipRadius(base, to, targetScreen),
  };
}

/**
 * Build the compositor-only keyframe tracks for a leg.
 *
 * Every value is precomputed here so the compositor runs the flight without any
 * main-thread involvement: the outer box carries translate+scale, the clip child
 * holds a static radius (with at most one peak-velocity mid-flight switch on return
 * legs so landing corners match the card with zero snap), and the canvas carries
 * its own crop morph.
 */
export function buildFlightKeyframes(flight: HeroFlight, leg: HeroLeg): FlightKeyframes {
  const host = planeHost(flight);
  const frames = getFlightGeometryFrames(leg);
  const count = frames.length;
  const flyer: Keyframe[] = new Array(count);
  const image: Keyframe[] = new Array(count);

  for (let index = 0; index < count; index += 1) {
    const { offset, rect: display } = frames[index];
    const outer = getHeroBoxTransform(flight.base, display, host);

    flyer[index] = {
      offset,
      transform: formatHeroTransform(outer),
    };
    image[index] = {
      offset,
      transform: formatHeroTransform(getHeroCoverTransform(flight.base, display, host, outer)),
    };
  }

  const clipStaticRadius =
    leg.direction === 'back'
      ? leg.fromRadius > 0
        ? `${leg.fromRadius}px`
        : '0px'
      : resolveStaticFlightClipRadius(flight, leg.toRadius);

  return {
    flyer,
    clip: [],
    clipDuration: 0,
    clipStaticRadius,
    clipSwitch: resolveReturnClipSwitch(flight, leg),
    image,
  };
}

/** Write a pose directly, for a paused or just-rebased flight. */
export function applyFlightPose(flight: HeroFlight, rect: HeroRect, radius: number, landedBack = false) {
  const host = planeHost(flight);
  const outer = getHeroBoxTransform(flight.base, rect, host);
  flight.flyer.style.transform = formatHeroTransform(outer);
  const staticRadius = landedBack
    ? resolveReturnLandingClipRadius(flight.base, rect, radius)
    : resolveStaticFlightClipRadius(flight, radius);
  if (flight.clip.style.borderRadius !== staticRadius) {
    flight.clip.style.borderRadius = staticRadius;
  }
  flight.image.style.transform = formatHeroTransform(getHeroCoverTransform(flight.base, rect, host, outer));
}

export function moveFlightToPlane(flight: HeroFlight, plane: HeroScrollPlane, rect: HeroRect, radius: number) {
  flight.layer.remove();
  /* The layer is in screen space (the window's pair is the identity, so nothing counters it);
     clearing any stale origin keeps a re-plant from inheriting an earlier window's. */
  flight.layer.style.transformOrigin = '';
  flight.plane = plane;
  // Style while detached so the single append lands with final geometry and pose.
  sizePlaneLayer(flight.layer, plane);
  applyFlightPose(flight, rect, radius);
  plane.anchor.appendChild(flight.layer);
}

export function setFlightRole(flight: HeroFlight, role: HeroFlightRole) {
  flight.role = role;
  flight.layer.dataset.imageHeroRole = role;
}

export function createHeroFlight({
  asset,
  treatment,
  plane,
  from,
  to,
  direction,
  sessionId,
  imageId,
  treatmentRadius,
}: {
  asset: FrameAsset;
  treatment: HTMLElement;
  plane: HeroScrollPlane;
  /** Screen-space source box. */
  from: HeroRect;
  /** Screen-space destination box. */
  to: HeroRect;
  direction: HeroDirection;
  sessionId: number;
  imageId: number;
  /** The treatment's corner, when the caller already read it at a clean point. */
  treatmentRadius?: number;
}): HeroFlight {
  /* Read before the first DOM write below: inserting the layer dirties style, and a
     `getComputedStyle` after it forced a full style recalculation inside the very task that
     launches the flight (on every open, close and retarget). */
  const cardRadius = treatmentRadius ?? (Number.parseFloat(getComputedStyle(treatment).borderRadius) || 0);
  const layer = document.createElement('div');
  layer.className = 'image-hero-flight-layer';
  layer.setAttribute('aria-hidden', 'true');
  layer.dataset.imageHeroSession = String(sessionId);
  layer.dataset.imageHeroImage = String(imageId);
  layer.dataset.imageHeroRole = 'foreground';

  const compensator = document.createElement('div');
  compensator.className = 'image-hero-flight-compensator';
  const flyer = document.createElement('div');
  flyer.className = 'image-hero-flyer';
  const clip = document.createElement('div');
  clip.className = 'image-hero-flyer-clip';
  const frameLease = asset.acquire();
  let constructed = false;

  try {
    const image = frameLease.canvas;
    image.className = 'image-hero-flyer-image';
    image.setAttribute('aria-hidden', 'true');
    /* **A picture with transparency carries its surface home.** Its alpha composites over
       whatever is behind it, and on a return that is the list — through the hole of a ring,
       chips and cards sliding under the page the picture just left (reported from the app:
       带透明的图片，透明部分在关闭时会显示元素). On the detail it sat on `surface`, so in
       flight it sits on `surface` too, as a card of its own. A forward leg needs none: the
       window's plane is already behind it, and at take-off that plane is exactly the card. */
    if (direction === 'back') clip.style.backgroundColor = 'var(--md-sys-color-surface)';
    clip.appendChild(image);
    flyer.appendChild(clip);
    compensator.appendChild(flyer);
    layer.appendChild(compensator);
    // Size and pose the detached layer using the plane's pre-read scroll offset before a
    // single appendChild, avoiding two forced layouts from live scrollTop/scrollLeft reads.
    sizePlaneLayer(layer, plane);
    const initialScroll = { top: plane.scrollTop, left: plane.scrollLeft };

    // Size the flyer to its destination box once; everything after is transform
    // only, so the flight never triggers layout.
    const base = screenRectToPlane(direction === 'forward' ? to : from, plane, initialScroll);
    flyer.style.width = `${base.width}px`;
    flyer.style.height = `${base.height}px`;
    image.style.position = 'absolute';
    image.style.inset = '0 auto auto 0';
    image.style.display = 'block';
    image.style.width = `${base.width}px`;
    image.style.height = `${base.height}px`;
    image.style.transformOrigin = 'top left';
    image.style.willChange = 'transform';

    const flight: HeroFlight = {
      layer,
      compensator,
      flyer,
      clip,
      image,
      frameLease,
      plane,
      base,
      sourceRadius: cardRadius,
      targetRadius: HERO_TARGET_RADIUS_PX,
      sessionId,
      imageId,
      role: 'foreground',
      release: (animationsCleared = false) => {
        layer.remove();
        frameLease.release(animationsCleared);
      },
    };

    // Establish the exact source pose synchronously before inserting into the live tree.
    // Relying on WAAPI backwards fill for the first paint can expose the untransformed base
    // box while a slower compositor promotes and rasterizes the new canvas layer.
    applyFlightPose(flight, screenRectToPlane(from, plane, initialScroll), getFlightRadii(flight, direction).from);
    plane.anchor.appendChild(layer);

    let released = false;
    flight.release = (animationsCleared = false) => {
      if (released) return;
      released = true;
      layer.remove();
      frameLease.release(animationsCleared);
    };
    constructed = true;
    return flight;
  } finally {
    if (!constructed) {
      layer.remove();
      frameLease.release();
    }
  }
}

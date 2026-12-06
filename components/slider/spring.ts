import { sampleEasing, type ProgressSample } from '@/lib/sampledAnimation';
import { SETTLE_THRESHOLD, SHAPE_SPEC, SPRING_DURATION, SPRINGS, springRate } from '@/lib/spring';
import { clamp, clamp01 } from '@/lib/utils';

export type SliderMotionTier = 'standard' | 'reduced';
export type SliderLegMode = 'spring' | 'glide';

export interface SliderHandleInput {
  from: number;
  v0: number;
  target: number;
}

export interface SliderLeg {
  readonly from: number;
  readonly target: number;
  readonly v0: number;
  readonly lo: number;
  readonly hi: number;
  readonly durationSec: number;
  readonly durationMs: number;
  readonly damping: number;
  readonly omega: number;
  readonly samples: readonly ProgressSample[];
  /** Analytic physical position and velocity (fraction/s) at `tSec` in `[0, durationSec]`. */
  at(tSec: number): { x: number; v: number };
  /** Exact piecewise-linear painted position matching the CSS `linear()` / sampled keyframes. */
  paintedAt(tSec: number): number;
}

/**
 * Slider click vs drag motion primitives:
 * - Track clicks (`mode = 'spring'`): canonical M3 Expressive `fastSpatial` (`ζ = 0.6, k = 800`,
 *   ~348 ms settle) with a tight C² rubber-band overhang past outer rail ends (`0` / `1`).
 * - Discrete node drags (`mode = 'glide'`): critically damped `defaultEffects` (`ζ = 1, k = 1600`,
 *   ~212 ms settle) — smooth non-bouncing glide between stops with zero overshoot or overhang.
 * - Continuous drags (`stepDragFollow`): 1-frame refresh-rate-independent rAF smoothing (`τ = 16 ms`).
 */
const FAST_DAMPING = SPRINGS.fastSpatial.damping;
const FAST_OMEGA = Math.sqrt(SPRINGS.fastSpatial.stiffness);
const FAST_SETTLE_SEC = SPRING_DURATION.fastSpatial;
const GLIDE_OMEGA = Math.sqrt(SPRINGS.defaultEffects.stiffness);
const GLIDE_SETTLE_SEC = SPRING_DURATION.defaultEffects;
const CRIT_SETTLE_RATE = springRate(SHAPE_SPEC.effects);

const POSITION_EPS = 1e-6;
const VELOCITY_EPS = 1e-4;
const SAMPLE_TOL = 0.00025;

/** Time constant (`16 ms` at default speed) for smooth 1-frame rAF following during continuous drags. */
export const CONTINUOUS_DRAG_TAU_SEC = 0.016;

/** Step size threshold above which dragging uses discrete non-bouncing stop glides instead of rAF follow. */
export const DISCRETE_STEP_FRACTION = 0.05;

/** Fallback rail-edge elastic overhang fraction when rail pixel width is unavailable. */
export const DEFAULT_EDGE_OVERHANG = 0.02;

/** Evaluate the closed-form 2nd-order harmonic oscillator `y'' + 2ζω y' + ω² y = 0`. */
function evalOscillator(t: number, y0: number, v0: number, omega: number, damping: number): { y: number; v: number } {
  if (damping >= 1 - 1e-9) {
    const exp = Math.exp(-omega * t);
    const slope = v0 + omega * y0;
    return {
      y: exp * (y0 + slope * t),
      v: exp * (v0 - omega * slope * t),
    };
  }
  const decay = damping * omega;
  const wd = omega * Math.sqrt(1 - damping * damping);
  const exp = Math.exp(-decay * t);
  const sinCoeff = (v0 + decay * y0) / wd;
  const cos = Math.cos(wd * t);
  const sin = Math.sin(wd * t);
  return {
    y: exp * (y0 * cos + sinCoeff * sin),
    v: exp * (v0 * cos - (decay * sinCoeff + wd * y0) * sin),
  };
}

/** Closed-form settle time for critically damped motion (`ratio = |v0| / (ω|y0|) ∈ [0, 1]`). */
function computeCritSettleSec(ratio: number, omega: number): number {
  let u = Math.log(1 / SETTLE_THRESHOLD);
  const factor = 1 - ratio;
  for (let i = 0; i < 8; i += 1) {
    u = Math.log((1 + factor * u) / SETTLE_THRESHOLD);
  }
  return Math.max(0.016, u / omega);
}

/** Settle time where the oscillator stays within `SETTLE_THRESHOLD` of launch amplitude. */
function computeSettleSec(y0: number, v0: number, omega: number, damping: number): number {
  if (damping >= 1 - 1e-9) {
    const distance = Math.abs(y0);
    const ratio = distance > POSITION_EPS ? clamp01(Math.abs(v0) / (omega * distance)) : 0;
    return computeCritSettleSec(ratio, omega);
  }
  const amp = Math.max(Math.abs(y0), Math.abs(v0) / omega, 1e-6);
  const threshold = amp * SETTLE_THRESHOLD;
  const bound = Math.min(
    4,
    (1.25 * Math.log(1 / (Math.sqrt(1 - damping * damping) * SETTLE_THRESHOLD))) / (damping * omega),
  );
  const steps = 500;
  const dt = bound / steps;
  for (let i = steps; i >= 1; i -= 1) {
    const t = i * dt;
    if (Math.abs(evalOscillator(t, y0, v0, omega, damping).y) > threshold) {
      return Math.max(0.016, Math.min(bound, t + dt));
    }
  }
  return Math.max(0.016, dt);
}

/**
 * C²-smooth rubber-band compression outside `[lo, hi]`:
 * - Identity (`scale = 1`) inside `[lo, hi]`.
 * - Asymptotically bounded within `[lo - loOverhang, hi + hiOverhang]` via `M * tanh(δ / M)`
 *   so velocity and acceleration stay continuous across `0` and `1` without detaching from the track.
 */
function softClamp(
  value: number,
  lo: number,
  hi: number,
  loOverhang: number,
  hiOverhang: number,
): { x: number; scale: number } {
  if (value < lo) {
    if (loOverhang <= 0) return { x: lo, scale: 0 };
    const th = Math.tanh((lo - value) / loOverhang);
    return { x: lo - loOverhang * th, scale: 1 - th * th };
  }
  if (value > hi) {
    if (hiOverhang <= 0) return { x: hi, scale: 0 };
    const th = Math.tanh((value - hi) / hiOverhang);
    return { x: hi + hiOverhang * th, scale: 1 - th * th };
  }
  return { x: value, scale: 1 };
}

/** Evaluate a piecewise-linear `ProgressSample[]` polyline at normalized offset `u` in `[0, 1]`. */
export function evaluateSamples(samples: readonly ProgressSample[], offset: number): number {
  if (samples.length === 0) return 0;
  const u = clamp01(offset);
  if (u <= samples[0]!.offset) return samples[0]!.progress;
  const last = samples[samples.length - 1]!;
  if (u >= last.offset) return last.progress;
  let lo = 0;
  let hi = samples.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (samples[mid]!.offset <= u) lo = mid;
    else hi = mid;
  }
  const a = samples[lo]!;
  const b = samples[hi]!;
  const span = b.offset - a.offset;
  if (span <= 0) return b.progress;
  return a.progress + ((b.progress - a.progress) * (u - a.offset)) / span;
}

/**
 * Refresh-rate-independent exponential smoothing step for high-frequency continuous pointer drags.
 * Strictly convex (never overshoots `target`, boundaries `[0, 1]`, or sibling handles) and reverses
 * on the first frame with zero opposing momentum.
 */
export function stepDragFollow(current: number, target: number, dtSec: number, scale: number): number {
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const dt = clamp(dtSec, 0, 0.05);
  if (dt <= 0) return current;
  const tau = CONTINUOUS_DRAG_TAU_SEC * safeScale;
  const alpha = 1 - Math.exp(-dt / tau);
  return current + (target - current) * alpha;
}

/**
 * Solve one slider handle's WAAPI trajectory across `[lo, hi]`:
 * - `mode = 'spring'` (track clicks): canonical `fastSpatial` (`ζ = 0.6, k = 800`) with tight
 *   elastic rail-end overhang (`edgeOverhang`); `reduced` removes overshoot over the same settle clock.
 * - `mode = 'glide'` (discrete drags): critically damped `defaultEffects` (`ζ = 1, k = 1600`) with
 *   zero bounce or overhang while keeping smooth handoffs from any live position.
 *
 * See docs/design/layout.md#slider and docs/motion.md#controls-and-feedback.
 */
export function solveSliderLeg({
  from,
  v0,
  target,
  lo,
  hi,
  tier,
  scale,
  mode = 'spring',
  edgeOverhang = DEFAULT_EDGE_OVERHANG,
}: SliderHandleInput & {
  lo: number;
  hi: number;
  tier: SliderMotionTier;
  scale: number;
  mode?: SliderLegMode;
  /** Safe rubber-band overhang fraction past outer rail ends `0` and `1` (used only in `spring` + `standard`). */
  edgeOverhang?: number;
}): SliderLeg | null {
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const low = clamp01(Math.min(lo, hi));
  const high = clamp01(Math.max(lo, hi));
  const glide = mode === 'glide';
  const monotone = glide || tier === 'reduced';
  const rawOverhang = Number.isFinite(edgeOverhang) && edgeOverhang > 0 ? edgeOverhang : 0;
  const loAllow = low <= POSITION_EPS ? rawOverhang : 0;
  const hiAllow = high >= 1 - POSITION_EPS ? rawOverhang : 0;
  const loEdgeOverhang = monotone ? 0 : loAllow;
  const hiEdgeOverhang = monotone ? 0 : hiAllow;

  // Preserve live painted position even when handing off mid-overhang from a click into a drag.
  const x0 = clamp(from, low - loAllow, high + hiAllow);
  const dest = clamp(target, low, high);
  const y0 = x0 - dest;
  const distance = Math.abs(y0);
  if (distance < POSITION_EPS) return null;

  // Preserve forward momentum across multi-stop sweeps; zero opposing velocity for instant reversals.
  const rawV = Number.isFinite(v0) ? v0 : 0;
  const launchV = rawV * (dest - x0) > 0 ? rawV : 0;
  const fromRest = Math.abs(launchV) < VELOCITY_EPS;

  const damping = monotone ? 1 : FAST_DAMPING;
  const baseOmega = glide
    ? GLIDE_OMEGA / safeScale
    : monotone
      ? CRIT_SETTLE_RATE / (FAST_SETTLE_SEC * safeScale)
      : FAST_OMEGA / safeScale;
  const omega = monotone ? Math.max(baseOmega, Math.abs(launchV) / distance) : baseOmega;
  const baseSettleSec = glide ? GLIDE_SETTLE_SEC : FAST_SETTLE_SEC;
  const durationSec = fromRest ? baseSettleSec * safeScale : computeSettleSec(y0, launchV, omega, damping);
  const durationMs = durationSec * 1000;
  const endY = evalOscillator(durationSec, y0, launchV, omega, damping).y;

  // Keep `at(0).x === x0` exact even when retargeting mid-overhang outside `[0, 1]`.
  const boundLo = monotone ? Math.min(x0, dest) : Math.min(low, x0);
  const boundHi = monotone ? Math.max(x0, dest) : Math.max(high, x0);
  const remLo = monotone ? 0 : Math.max(0, boundLo - (low - loEdgeOverhang));
  const remHi = monotone ? 0 : Math.max(0, high + hiEdgeOverhang - boundHi);

  const at = (tSec: number): { x: number; v: number } => {
    if (tSec <= 0) return { x: x0, v: launchV };
    if (tSec >= durationSec) return { x: dest, v: 0 };
    const u = tSec / durationSec;
    const raw = evalOscillator(tSec, y0, launchV, omega, damping);
    const smooth = u * u * (3 - 2 * u);
    const dSmooth = (6 * u * (1 - u)) / durationSec;
    const unclamped = dest + raw.y - endY * smooth;
    const rawVel = raw.v - endY * dSmooth;
    const mapped = softClamp(unclamped, boundLo, boundHi, remLo, remHi);
    return { x: mapped.x, v: rawVel * mapped.scale };
  };

  const samples = sampleEasing((u) => at(u * durationSec).x, SAMPLE_TOL);
  const paintedAt = (tSec: number) => {
    if (tSec <= 0) return x0;
    if (tSec >= durationSec) return dest;
    return evaluateSamples(samples, tSec / durationSec);
  };

  return {
    from: x0,
    target: dest,
    v0: launchV,
    lo: monotone ? boundLo : low - loEdgeOverhang,
    hi: monotone ? boundHi : high + hiEdgeOverhang,
    durationSec,
    durationMs,
    damping,
    omega,
    samples,
    at,
    paintedAt,
  };
}

/**
 * Solve coordinated start/end handle trajectories for `RangeSlider`, allowing outer rail ends
 * (`0` / `1`) to overhang elastically on clicks while keeping drags non-bouncing, non-crossing
 * handles ordered (`start <= end`) and the stationary handle motionless during crossings.
 */
export function solveRangeLegs({
  start,
  end,
  tier,
  scale,
  mode = 'spring',
  crossed = false,
  edgeOverhang = DEFAULT_EDGE_OVERHANG,
}: {
  start: SliderHandleInput;
  end: SliderHandleInput;
  tier: SliderMotionTier;
  scale: number;
  mode?: SliderLegMode;
  /** True when the dragged handle just swapped start/end roles across the stationary handle. */
  crossed?: boolean;
  edgeOverhang?: number;
}): { start: SliderLeg | null; end: SliderLeg | null } {
  const safeOverhang = Math.max(0, edgeOverhang);
  const startFrom = clamp(start.from, -safeOverhang, 1 + safeOverhang);
  const endFrom = crossed
    ? clamp(end.from, -safeOverhang, 1 + safeOverhang)
    : clamp(end.from, startFrom, 1 + safeOverhang);
  const startTarget = clamp01(start.target);
  const endTarget = clamp(end.target, startTarget, 1);

  const startMoves = Math.abs(startFrom - startTarget) >= POSITION_EPS;
  const endMoves = Math.abs(endFrom - endTarget) >= POSITION_EPS;

  if (!startMoves && !endMoves) return { start: null, end: null };

  if (startMoves && !endMoves) {
    // When crossing over a stationary `end`, let `start` travel freely across `endTarget` without clamping to it.
    const crossesSibling = crossed && startFrom > endTarget;
    return {
      start: solveSliderLeg({
        from: startFrom,
        v0: start.v0,
        target: startTarget,
        lo: 0,
        hi: crossesSibling ? 1 : endTarget,
        tier,
        scale,
        mode,
        edgeOverhang,
      }),
      end: null,
    };
  }

  if (!startMoves && endMoves) {
    const crossesSibling = crossed && endFrom < startTarget;
    return {
      start: null,
      end: solveSliderLeg({
        from: endFrom,
        v0: end.v0,
        target: endTarget,
        lo: crossesSibling ? 0 : startTarget,
        hi: 1,
        tier,
        scale,
        mode,
        edgeOverhang,
      }),
    };
  }

  const startUpper = Math.max(startFrom, startTarget);
  const endLower = Math.min(endFrom, endTarget);
  if (startUpper <= endLower) {
    const wall = (startUpper + endLower) / 2;
    return {
      start: solveSliderLeg({
        from: startFrom,
        v0: start.v0,
        target: startTarget,
        lo: 0,
        hi: wall,
        tier,
        scale,
        mode,
        edgeOverhang,
      }),
      end: solveSliderLeg({
        from: endFrom,
        v0: end.v0,
        target: endTarget,
        lo: wall,
        hi: 1,
        tier,
        scale,
        mode,
        edgeOverhang,
      }),
    };
  }

  let startLeg = solveSliderLeg({
    from: startFrom,
    v0: start.v0,
    target: startTarget,
    lo: 0,
    hi: 1,
    tier: 'reduced',
    scale,
    mode,
    edgeOverhang: 0,
  });
  let endLeg = solveSliderLeg({
    from: endFrom,
    v0: end.v0,
    target: endTarget,
    lo: 0,
    hi: 1,
    tier: 'reduced',
    scale,
    mode,
    edgeOverhang: 0,
  });
  if (startLeg && endLeg) {
    const maxSec = Math.max(startLeg.durationSec, endLeg.durationSec);
    let overlaps = false;
    for (let i = 1; i < 32; i += 1) {
      const t = (i / 32) * maxSec;
      if (startLeg.at(t).x > endLeg.at(t).x + POSITION_EPS) {
        overlaps = true;
        break;
      }
    }
    if (overlaps) {
      startLeg = solveSliderLeg({
        from: startFrom,
        v0: 0,
        target: startTarget,
        lo: 0,
        hi: 1,
        tier: 'reduced',
        scale,
        mode,
        edgeOverhang: 0,
      });
      endLeg = solveSliderLeg({
        from: endFrom,
        v0: 0,
        target: endTarget,
        lo: 0,
        hi: 1,
        tier: 'reduced',
        scale,
        mode,
        edgeOverhang: 0,
      });
    }
  }
  return { start: startLeg, end: endLeg };
}

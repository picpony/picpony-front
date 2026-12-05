import { sampleEasing, type ProgressSample } from '@/lib/sampledAnimation';
import { SETTLE_THRESHOLD, SHAPE_SPEC, SPRING_MS, SPRINGS, springRate } from '@/lib/spring';
import { clamp, clamp01 } from '@/lib/utils';

export type SliderMotionTier = 'standard' | 'reduced';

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

const FAST_SPATIAL = SPRINGS.fastSpatial;
const FAST_SPATIAL_SEC = SPRING_MS.fastSpatial / 1000;
const CRIT_SETTLE_RATE = springRate(SHAPE_SPEC.effects);
const POSITION_EPS = 1e-6;
const VELOCITY_EPS = 1e-4;
const BOUND_TOL = 1e-7;
const SAMPLE_TOL = 0.00025;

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

/** Exact global extrema of `target + y(t)` over `t >= 0` from the first stationary points. */
function oscillatorExtrema(
  target: number,
  y0: number,
  v0: number,
  omega: number,
  damping: number,
): { min: number; max: number } {
  let min = Math.min(target + y0, target);
  let max = Math.max(target + y0, target);
  if (damping >= 1 - 1e-9) {
    const denom = omega * (v0 + omega * y0);
    if (Math.abs(denom) > 1e-12) {
      const tStar = v0 / denom;
      if (tStar > 0) {
        const x = target + evalOscillator(tStar, y0, v0, omega, damping).y;
        if (x < min) min = x;
        if (x > max) max = x;
      }
    }
    return { min, max };
  }
  const decay = damping * omega;
  const wd = omega * Math.sqrt(1 - damping * damping);
  const sinCoeff = (v0 + decay * y0) / wd;
  let t0 = Math.atan2(v0, decay * sinCoeff + wd * y0) / wd;
  const halfPeriod = Math.PI / wd;
  while (t0 <= 1e-9) t0 += halfPeriod;
  // Amplitude decays exponentially each half-period, so the first three extrema bound the curve.
  for (let k = 0; k < 3; k += 1) {
    const x = target + evalOscillator(t0 + k * halfPeriod, y0, v0, omega, damping).y;
    if (x < min) min = x;
    if (x > max) max = x;
  }
  return { min, max };
}

/** Last time the oscillator sits further than `SETTLE_THRESHOLD` of its launch amplitude from 0. */
function computeSettleSec(y0: number, v0: number, omega: number, damping: number): number {
  const fromRest = Math.abs(v0) < VELOCITY_EPS;
  if (fromRest && damping >= 1 - 1e-9) {
    return Math.max(0.016, CRIT_SETTLE_RATE / omega);
  }
  const amp = Math.max(Math.abs(y0), Math.abs(v0) / omega, 1e-6);
  const threshold = amp * SETTLE_THRESHOLD;
  const bound =
    damping >= 1 - 1e-9
      ? Math.min(4, (1.35 * CRIT_SETTLE_RATE) / omega)
      : Math.min(4, (1.25 * Math.log(1 / (Math.sqrt(1 - damping * damping) * SETTLE_THRESHOLD))) / (damping * omega));
  const steps = 600;
  const dt = bound / steps;
  for (let i = steps; i >= 1; i -= 1) {
    const t = i * dt;
    if (Math.abs(evalOscillator(t, y0, v0, omega, damping).y) > threshold) {
      return Math.max(0.016, Math.min(bound, t + dt));
    }
  }
  return Math.max(0.016, dt);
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
 * Solve one slider handle's boundary-safe, velocity-continuous spring trajectory.
 *
 * Uses `fastSpatial` (`lib/spring.ts`) in the interior, raises damping continuously up to critical
 * damping (`ζ = 1`) as headroom to a boundary shrinks so endpoint clicks and stops glide cleanly
 * to rest without wall collisions or backward recoil, and preserves launch velocity `v0` across
 * mid-flight retargets and continuous/discrete drags.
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
}: SliderHandleInput & {
  lo: number;
  hi: number;
  tier: SliderMotionTier;
  scale: number;
}): SliderLeg | null {
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const low = clamp01(Math.min(lo, hi));
  const high = clamp01(Math.max(lo, hi));
  const x0 = clamp(from, low, high);
  const dest = clamp(target, low, high);
  const reduced = tier === 'reduced';

  // Reduced motion forbids overshooting past `dest` on its far side, while keeping reversals free to turn.
  const effLo = reduced && dest < x0 ? Math.max(low, dest) : low;
  const effHi = reduced && dest > x0 ? Math.min(high, dest) : high;

  // Never launch outward across an already-touched boundary.
  let launchV = Number.isFinite(v0) ? v0 : 0;
  if (x0 <= effLo + POSITION_EPS && launchV < 0) launchV = 0;
  if (x0 >= effHi - POSITION_EPS && launchV > 0) launchV = 0;

  const y0 = x0 - dest;
  if (Math.abs(y0) < POSITION_EPS && (reduced || Math.abs(launchV) < VELOCITY_EPS)) return null;

  const omegaBase = reduced
    ? CRIT_SETTLE_RATE / (FAST_SPATIAL_SEC * safeScale)
    : Math.sqrt(FAST_SPATIAL.stiffness) / safeScale;
  let omega = omegaBase;
  let damping = reduced ? 1 : FAST_SPATIAL.damping;

  // Any target resting directly on an effective boundary cannot overshoot, so use critical damping immediately.
  if (dest <= effLo + POSITION_EPS || dest >= effHi - POSITION_EPS) {
    damping = 1;
  }

  const fits = (w: number, z: number) => {
    const { min, max } = oscillatorExtrema(dest, y0, launchV, w, z);
    return min >= effLo - BOUND_TOL && max <= effHi + BOUND_TOL;
  };

  if (!fits(omega, damping)) {
    if (damping < 1 && fits(omega, 1)) {
      let a = damping;
      let b = 1;
      for (let i = 0; i < 14; i += 1) {
        const mid = (a + b) / 2;
        if (fits(omega, mid)) b = mid;
        else a = mid;
      }
      damping = b;
    } else {
      damping = 1;
      if (!fits(omega, 1)) {
        // Fast fling into a boundary: stiffen critically damped omega so `v0` cushions cleanly to the edge.
        let a = omega;
        let b = omega * 2;
        const cap = omega * 1024;
        while (b < cap && !fits(b, 1)) b *= 2;
        for (let i = 0; i < 18; i += 1) {
          const mid = (a + b) / 2;
          if (fits(mid, 1)) b = mid;
          else a = mid;
        }
        omega = b;
      }
    }
  }

  const unmodifiedFromRest =
    Math.abs(launchV) < VELOCITY_EPS && omega === omegaBase && (reduced || damping === FAST_SPATIAL.damping);
  const durationSec = unmodifiedFromRest ? FAST_SPATIAL_SEC * safeScale : computeSettleSec(y0, launchV, omega, damping);
  const durationMs = durationSec * 1000;
  const endY = evalOscillator(durationSec, y0, launchV, omega, damping).y;

  const at = (tSec: number): { x: number; v: number } => {
    if (tSec <= 0) return { x: x0, v: launchV };
    if (tSec >= durationSec) return { x: dest, v: 0 };
    const u = tSec / durationSec;
    const raw = evalOscillator(tSec, y0, launchV, omega, damping);
    // Smoothstep removes the tiny (<1/512) residual at `t = T` with zero slope change at `t = 0` and `t = T`.
    const smooth = u * u * (3 - 2 * u);
    const dSmooth = (6 * u * (1 - u)) / durationSec;
    return {
      x: clamp(dest + raw.y - endY * smooth, effLo, effHi),
      v: raw.v - endY * dSmooth,
    };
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
    lo: effLo,
    hi: effHi,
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
 * Solve coordinated start/end handle trajectories for `RangeSlider` while preserving
 * `0 <= start(t) <= end(t) <= 1` at every instant without hard-clamp wall rebound.
 */
export function solveRangeLegs({
  start,
  end,
  tier,
  scale,
}: {
  start: SliderHandleInput;
  end: SliderHandleInput;
  tier: SliderMotionTier;
  scale: number;
}): { start: SliderLeg | null; end: SliderLeg | null } {
  const startFrom = clamp01(start.from);
  const endFrom = clamp(end.from, startFrom, 1);
  const startTarget = clamp01(start.target);
  const endTarget = clamp(end.target, startTarget, 1);

  const startMoves = Math.abs(startFrom - startTarget) >= POSITION_EPS || Math.abs(start.v0) >= VELOCITY_EPS;
  const endMoves = Math.abs(endFrom - endTarget) >= POSITION_EPS || Math.abs(end.v0) >= VELOCITY_EPS;

  if (!startMoves && !endMoves) return { start: null, end: null };

  if (startMoves && !endMoves) {
    return {
      start: solveSliderLeg({
        from: startFrom,
        v0: start.v0,
        target: startTarget,
        lo: 0,
        hi: endTarget,
        tier,
        scale,
      }),
      end: null,
    };
  }

  if (!startMoves && endMoves) {
    return {
      start: null,
      end: solveSliderLeg({
        from: endFrom,
        v0: end.v0,
        target: endTarget,
        lo: startTarget,
        hi: 1,
        tier,
        scale,
      }),
    };
  }

  // Both handles move simultaneously (interrupted jump on the sibling handle, or a handle crossing).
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
      }),
      end: solveSliderLeg({
        from: endFrom,
        v0: end.v0,
        target: endTarget,
        lo: wall,
        hi: 1,
        tier,
        scale,
      }),
    };
  }

  // Both shifted far in the same direction so their travel spans overlap; fall back to monotone critical damping.
  let startLeg = solveSliderLeg({
    from: startFrom,
    v0: start.v0,
    target: startTarget,
    lo: 0,
    hi: 1,
    tier: 'reduced',
    scale,
  });
  let endLeg = solveSliderLeg({
    from: endFrom,
    v0: end.v0,
    target: endTarget,
    lo: 0,
    hi: 1,
    tier: 'reduced',
    scale,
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
      // Drop conflicting launch velocities so both share the same critically damped curve and remain ordered.
      startLeg = solveSliderLeg({
        from: startFrom,
        v0: 0,
        target: startTarget,
        lo: 0,
        hi: 1,
        tier: 'reduced',
        scale,
      });
      endLeg = solveSliderLeg({
        from: endFrom,
        v0: 0,
        target: endTarget,
        lo: 0,
        hi: 1,
        tier: 'reduced',
        scale,
      });
    }
  }
  return { start: startLeg, end: endLeg };
}

import { sampleEasing, type ProgressSample } from '@/lib/sampledAnimation';
import { SETTLE_THRESHOLD, SPRING_MS, SPRINGS } from '@/lib/spring';
import { clamp, clamp01 } from '@/lib/utils';

export interface SliderHandleInput {
  from: number;
  v0: number;
  target: number;
}

export interface SliderLeg {
  readonly from: number;
  readonly target: number;
  readonly v0: number;
  readonly durationSec: number;
  readonly durationMs: number;
  readonly omega: number;
  readonly samples: readonly ProgressSample[];
  /** Analytic physical position and velocity (fraction/s) at `tSec` in `[0, durationSec]`. */
  at(tSec: number): { x: number; v: number };
  /** Exact piecewise-linear painted position matching the CSS `linear()` / sampled keyframes. */
  paintedAt(tSec: number): number;
}

/**
 * Unified critically damped control spring (`SPRINGS.defaultEffects`: `ζ = 1`, `k = 1600`,
 * `212 ms` settle) used across the entire slider rail — interior, near-edge, endpoints and range
 * sibling arrivals share one consistent crisp feel with zero bounce-vs-brake split or edge recoil.
 */
const SLIDER_SPRING = SPRINGS.defaultEffects;
const SLIDER_SPRING_SEC = SPRING_MS.defaultEffects / 1000;
const BASE_OMEGA = Math.sqrt(SLIDER_SPRING.stiffness);
const POSITION_EPS = 1e-6;
const VELOCITY_EPS = 1e-4;
const SAMPLE_TOL = 0.00025;

/** Time constant (`16 ms` at default speed) for smooth 1-frame rAF following during continuous drags. */
export const CONTINUOUS_DRAG_TAU_SEC = 0.016;

/** Step size threshold above which dragging animates discrete node jumps instead of continuous rAF follow. */
export const DISCRETE_STEP_FRACTION = 0.05;

/** Evaluate the closed-form critically damped oscillator `y'' + 2ω y' + ω² y = 0`. */
function evalCrit(t: number, y0: number, v0: number, omega: number): { y: number; v: number } {
  const exp = Math.exp(-omega * t);
  const slope = v0 + omega * y0;
  return {
    y: exp * (y0 + slope * t),
    v: exp * (v0 - omega * slope * t),
  };
}

/** Closed-form settle time of `e^(-ωt) · (1 + (1 - ratio)·ωt) = SETTLE_THRESHOLD`, `ratio ∈ [0, 1]`. */
function computeCritSettleSec(ratio: number, omega: number): number {
  let u = Math.log(1 / SETTLE_THRESHOLD);
  const factor = 1 - ratio;
  for (let i = 0; i < 8; i += 1) {
    u = Math.log((1 + factor * u) / SETTLE_THRESHOLD);
  }
  return Math.max(0.016, u / omega);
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
 * Solve one slider handle's unified critically damped trajectory (`ζ = 1`, `k = 1600`).
 *
 * Every destination (`0`, interior, `1`, or sibling handle) shares the exact same crisp curve:
 * strictly monotonic with zero overshoot and zero edge recoil. Same-direction mid-flight sweeps
 * preserve launch velocity `v0` (raising `ω` smoothly if needed so fast flings cushion into the
 * target without crossing it); opposite-direction reversals pivot immediately from `v0 = 0`.
 *
 * See docs/design/layout.md#slider and docs/motion.md#controls-and-feedback.
 */
export function solveSliderLeg({
  from,
  v0,
  target,
  scale,
}: SliderHandleInput & {
  scale: number;
}): SliderLeg | null {
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const x0 = clamp01(from);
  const dest = clamp01(target);
  const y0 = x0 - dest;
  const distance = Math.abs(y0);
  if (distance < POSITION_EPS) return null;

  // Preserve forward momentum across multi-stop sweeps; zero opposing velocity for instant reversals.
  const rawV = Number.isFinite(v0) ? v0 : 0;
  const launchV = rawV * (dest - x0) > 0 ? rawV : 0;
  const omegaBase = BASE_OMEGA / safeScale;
  const omega = Math.max(omegaBase, Math.abs(launchV) / distance);
  const ratio = clamp01(Math.abs(launchV) / (omega * distance));

  const fromRest = Math.abs(launchV) < VELOCITY_EPS;
  const durationSec = fromRest ? SLIDER_SPRING_SEC * safeScale : computeCritSettleSec(ratio, omega);
  const durationMs = durationSec * 1000;
  const endY = evalCrit(durationSec, y0, launchV, omega).y;
  const minX = Math.min(x0, dest);
  const maxX = Math.max(x0, dest);

  const at = (tSec: number): { x: number; v: number } => {
    if (tSec <= 0) return { x: x0, v: launchV };
    if (tSec >= durationSec) return { x: dest, v: 0 };
    const u = tSec / durationSec;
    const raw = evalCrit(tSec, y0, launchV, omega);
    const smooth = u * u * (3 - 2 * u);
    const dSmooth = (6 * u * (1 - u)) / durationSec;
    return {
      x: clamp(dest + raw.y - endY * smooth, minX, maxX),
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
    durationSec,
    durationMs,
    omega,
    samples,
    at,
    paintedAt,
  };
}

/**
 * Solve coordinated start/end handle trajectories for `RangeSlider` on the same unified critically
 * damped spring, guaranteeing `0 <= start(t) <= end(t) <= 1` throughout without edge or sibling recoil.
 */
export function solveRangeLegs({
  start,
  end,
  scale,
}: {
  start: SliderHandleInput;
  end: SliderHandleInput;
  scale: number;
}): { start: SliderLeg | null; end: SliderLeg | null } {
  const startFrom = clamp01(start.from);
  const endFrom = clamp(end.from, startFrom, 1);
  const startTarget = clamp01(start.target);
  const endTarget = clamp(end.target, startTarget, 1);

  let startLeg = solveSliderLeg({ from: startFrom, v0: start.v0, target: startTarget, scale });
  let endLeg = solveSliderLeg({ from: endFrom, v0: end.v0, target: endTarget, scale });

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
      // Drop conflicting launch velocities so both follow the identical critically damped curve in lockstep.
      startLeg = solveSliderLeg({ from: startFrom, v0: 0, target: startTarget, scale });
      endLeg = solveSliderLeg({ from: endFrom, v0: 0, target: endTarget, scale });
    }
  }

  return { start: startLeg, end: endLeg };
}

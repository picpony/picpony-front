import type { SpringSpec } from '@/lib/spring';

/** Half a 60 Hz frame. A fresh strike should already be moving on its first painted frame,
 * even if its first rAF timestamp predates the click. */
export const FIRST_FRAME_LEAD_MS = 8;

/**
 * The launch velocity (in units per second) a spring-mounted glyph starting from rest needs for
 * its first excursion to crest at `peak`.
 */
export function strikeSpeed(spec: SpringSpec, peak: number): number {
  const omega = Math.sqrt(spec.stiffness);
  // Critically damped: v·t·e^(−ωt) crests at t = 1/ω, one e-th of the way up.
  if (spec.damping >= 1) return peak * omega * Math.E;
  const decay = spec.damping * omega;
  const damped = omega * Math.sqrt(1 - spec.damping * spec.damping);
  const crest = Math.atan(damped / decay) / damped;
  return (peak * damped) / (Math.exp(-decay * crest) * Math.sin(damped * crest));
}

/**
 * Displacement of a damped harmonic oscillator anchored at `0`, `seconds` after being left at
 * `from` with initial velocity `launch` (units per second).
 */
export function swingAt(spec: SpringSpec, from: number, launch: number, seconds: number): number {
  const omega = Math.sqrt(spec.stiffness);
  if (spec.damping >= 1) return Math.exp(-omega * seconds) * (from + (launch + omega * from) * seconds);
  const decay = spec.damping * omega;
  const damped = omega * Math.sqrt(1 - spec.damping * spec.damping);
  return (
    Math.exp(-decay * seconds) *
    (from * Math.cos(damped * seconds) + ((launch + decay * from) / damped) * Math.sin(damped * seconds))
  );
}

/**
 * Time in seconds until the oscillator's displacement stays within `threshold` of rest (`0`).
 * Underdamped springs use the exact analytic amplitude envelope; critically damped springs solve
 * the monotone tail bound past the peak.
 */
export function impulseSettle(spec: SpringSpec, from: number, launch: number, threshold: number): number {
  if (threshold <= 0) return 0;
  const omega = Math.sqrt(spec.stiffness);
  if (spec.damping >= 1) {
    const a = Math.abs(from);
    const c = Math.abs(launch + omega * from) / omega;
    const peak = c > a ? c * Math.exp(a / c - 1) : a;
    if (peak <= threshold) return 0;
    const crest = c > a ? 1 - a / c : 0;
    let x = Math.max(crest + 1, Math.log((a + c) / threshold));
    for (let i = 0; i < 8; i += 1) {
      x = Math.log((a + c * x) / threshold);
    }
    return Math.max(0, x / omega);
  }
  const decay = spec.damping * omega;
  const damped = omega * Math.sqrt(1 - spec.damping * spec.damping);
  const amplitude = Math.hypot(from, (launch + decay * from) / damped);
  if (amplitude <= threshold) return 0;
  return Math.log(amplitude / threshold) / decay;
}

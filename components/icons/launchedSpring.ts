import { SPRINGS, springDuration, type SpringSpec } from '@/lib/spring';

/**
 * A spring stepping to 1 while it leaves at `launch` — travel per second — as progress against its
 * own settle time, normalised so the last frame is exactly 1 as `springEase`'s is. Released from
 * rest a spring gathers speed before it can spend it; launched, it starts at speed and only slows,
 * which is what a turn wants: fast, then slow.
 */
export function launchedEase(spec: SpringSpec, launch: number) {
  const omega = Math.sqrt(spec.stiffness);
  const { damping } = spec;
  const settle = springDuration(spec);
  const raw = (seconds: number) => {
    if (Math.abs(damping - 1) < 1e-9) {
      return 1 - Math.exp(-omega * seconds) * (1 + (omega - launch) * seconds);
    }
    const damped = omega * Math.sqrt(1 - damping * damping);
    return (
      1 -
      Math.exp(-damping * omega * seconds) *
        (Math.cos(damped * seconds) + ((damping * omega - launch) / damped) * Math.sin(damped * seconds))
    );
  };
  const end = raw(settle);
  return (progress: number) => (progress <= 0 ? 0 : progress >= 1 ? 1 : raw(progress * settle) / end);
}

/** The launch at which the spring stops accelerating: it leaves at its top speed, so the speed only
 *  falls from the first frame. Any less and it would gather speed before it spent it; any more and
 *  it would arrive with a lunge. */
export function launchFor(spec: SpringSpec) {
  return Math.sqrt(spec.stiffness) / (2 * spec.damping);
}

/** End on the next visually identical pose. Round to the nearest rest so a few degrees
 * of overshoot cannot buy a second revolution. The angular launch speed stays the same
 * even when a re-strike has a shorter or longer arc to travel. */
export function glyphTurn(from: number, degrees: number) {
  const to = (Math.round(from / degrees) + 1) * degrees;
  const travel = to - from;
  const spec = SPRINGS.slowSpatial;
  const ease = launchedEase(spec, launchFor(spec) * (degrees / travel));
  return (progress: number) => from + travel * ease(progress);
}

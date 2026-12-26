import { TRAVEL_PX } from '@/lib/motionTokens';
import { sampledTrack, sampleEasing } from '@/lib/sampledAnimation';
import { COMPONENT_SPRINGS, SPRINGS, springEase } from '@/lib/spring';
import { clamp } from '@/lib/utils';

/** Revealed fraction of the panel height. Speed is in those units per ms. */
export function listReveal(from: number, to: 0 | 1, speed: number, height: number, duration: number) {
  const distance = to - from;
  // Do not turn subpixel corrections into high-velocity launches.
  const launch = Math.abs(distance * height) < 1 ? 0 : clamp((speed * duration) / distance, -3, 6);
  const ease = springEase(to ? COMPONENT_SPRINGS.optionList : SPRINGS.defaultEffects, launch);
  const at = (t: number) => {
    const scale = from + distance * ease(t);
    // Preserve the natural arc; only bound high-energy reversals near the
    // viewport edge. The limiter has unit slope and zero curvature at rest.
    const excess = scale - Math.max(1, from);
    if (excess <= 0) return Math.max(0, scale);
    return scale - excess + excess / Math.hypot(1, (height * excess) / TRAVEL_PX.small);
  };
  return {
    at,
    velocity(ms: number) {
      if (ms <= 0 || ms >= duration) return 0;
      const dt = Math.min(ms, duration - ms, 1);
      return (at((ms + dt) / duration) - at((ms - dt) / duration)) / (2 * dt);
    },
  };
}

/** The moving end and shadow translate at full size. Only the rows counter-slide. */
export function listTracks(motion: ReturnType<typeof listReveal>, up: boolean, inset: number) {
  const samples = sampleEasing(motion.at);
  const direction = up ? 1 : -1;
  const surface = sampledTrack(samples, (p) => ({ transform: `translateY(${direction * (1 - p) * 100}%)` }));
  // A transform and an animated clip-path can land a frame apart. Translate
  // a fixed mask instead. Equal and opposite motion keeps type and the thumb
  // stationary; the percentage follows live changes to the list height.
  const slide = (sign: number) =>
    sampledTrack(samples, (p) => {
      const delta = (1 - p) * sign;
      return { transform: `translateY(calc(${delta * 100}% + ${delta * 2 * inset}px))` };
    });
  // Finish forming the joint early and release it late. The overshoot
  // belongs to the moving edge, never to the corners or shadow opacity.
  const joint = (radius: number, paired: boolean) =>
    sampledTrack(
      samples,
      (p) => {
        const r = `${radius + (4 - radius) * p}px`;
        const other = paired ? '4px' : r;
        return up
          ? { borderTopLeftRadius: r, borderTopRightRadius: other }
          : { borderBottomLeftRadius: r, borderBottomRightRadius: other };
      },
      (p) => 1 - (1 - clamp(p, 0, 1)) ** 3,
    );
  const visibility = sampledTrack(
    samples,
    (p) => ({ opacity: p }),
    (p) => clamp(p * 4, 0, 1),
  );
  return { surface, mask: slide(direction), rows: slide(-direction), joint, visibility };
}

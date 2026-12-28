import { TRAVEL_PX } from '@/lib/motionTokens';
import { sampledTrack, sampleEasing } from '@/lib/sampledAnimation';
import { SPRINGS, springEase } from '@/lib/spring';
import { clamp } from '@/lib/utils';

/** Same launch as a command menu; dock without bouncing through the field. */
export const LIST_SPRING = { 0: 'defaultEffects', 1: 'fastSpatial' } as const;

// Round the ends of the long reveal without changing the spring clock. The
// smooth part stops at the target; the spatial part keeps a smaller rebound.
function settled(p: number) {
  const t = clamp(p, 0, 1);
  return t * t * (3 - 2 * t);
}

const turn = (p: number) => (p + settled(p)) / 2;

/** Keep the raw pose between legs so a reversal retraces every layer. */
export function listReveal(from: number, to: 0 | 1, speed: number, height: number, duration: number) {
  const distance = to - from;
  // Do not turn subpixel corrections into high-velocity launches.
  const launch = Math.abs(distance * height) < 1 ? 0 : clamp((speed * duration) / distance, -3, 6);
  const ease = springEase(SPRINGS[LIST_SPRING[to]], launch);
  const at = (t: number) => Math.max(0, from + distance * ease(t));
  return {
    at,
    // Soft-stop at one small step, without a hard change in velocity at contact.
    edge(p: number) {
      const position = turn(p);
      if (position <= 1) return position;
      const over = position - 1;
      return 1 + over / Math.hypot(1, (height * over) / TRAVEL_PX.small);
    },
    height,
    velocity(ms: number) {
      if (ms <= 0 || ms >= duration) return 0;
      const dt = Math.min(ms, duration - ms, 1);
      return (at((ms + dt) / duration) - at((ms - dt) / duration)) / (2 * dt);
    },
  };
}

/** Field lists and suggestions share one reversible pose, independent of their row count. */
export function listTracks(motion: ReturnType<typeof listReveal>, up: boolean, inset: number) {
  const samples = sampleEasing(motion.at);
  const direction = up ? 1 : -1;
  const surface = sampledTrack(
    samples,
    (p) => ({ transform: `translateY(${direction * (1 - p) * 100}%)` }),
    motion.edge,
  );
  // Cancel the clip’s travel without stretching the type or staggering rows.
  const slide = (sign: number) =>
    sampledTrack(
      samples,
      (p) => {
        const delta = (1 - p) * sign;
        return { transform: `translateY(calc(${delta * 100}% + ${delta * 2 * inset}px))` };
      },
      motion.edge,
    );
  // Keep the type on the spring itself: no late catch-up or amplified rebound.
  const follow = sampledTrack(samples, (p) => ({ translate: `0 ${direction * (1 - p) * TRAVEL_PX.standard}px` }));
  const contact = (p: number) => 1 - (1 - clamp(p, 0, 1)) ** 2;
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
      contact,
    );
  // Fade the last sliver of the plate before it turns into an empty ledge.
  const visibility = sampledTrack(
    samples,
    (p) => ({ opacity: p }),
    (p) => clamp((motion.edge(p) * motion.height) / (2 * TRAVEL_PX.standard), 0, 1),
  );
  const ink = sampledTrack(
    samples,
    (p) => ({ opacity: p }),
    (p) => (contact(p) + settled(p)) / 2,
  );
  const arrow = sampledTrack(samples, (p) => ({ rotate: `${180 * p}deg` }), turn);
  return {
    surface,
    mask: slide(direction),
    rows: slide(-direction),
    follow,
    arrow,
    joint,
    visibility,
    ink,
  };
}

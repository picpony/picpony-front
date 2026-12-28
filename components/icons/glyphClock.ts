import { glyphMotion, motionScale } from '@/lib/appearance';
import { FIRST_FRAME_LEAD_MS } from './impulseSpring';

/** Unscaled milliseconds for a single SVG gesture. A slow commit must not eat its first swing,
 * and a speed change must not rewind it. Infinity tells each track to paint its normal ending
 * on the next frame if feedback drops below standard. See docs/motion.md#controls-and-feedback. */
export function createGlyphClock() {
  let last: number | undefined;
  let elapsed = 0;
  return {
    start(continuing = false) {
      last = continuing ? performance.now() : undefined;
      elapsed = continuing ? 0 : FIRST_FRAME_LEAD_MS / motionScale('feedback');
    },
    read(now: number) {
      if (!glyphMotion()) return Infinity;
      if (last !== undefined) elapsed += Math.max(0, now - last) / motionScale('feedback');
      last = now;
      return elapsed;
    },
  };
}

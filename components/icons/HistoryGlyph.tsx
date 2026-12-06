'use client';

import { useEffect, useRef } from 'react';
import { motionTier, scaledMs } from '@/lib/appearance';
import { SHAPE_SPEC, SPRING_MS } from '@/lib/spring';
import { shapeFor } from '@/lib/springTiming';
import { clamp01 } from '@/lib/utils';
import { launchedEase, launchFor } from './launchedSpring';
import { useGlyphTrigger } from './rowGlyph';
import { SvgIcon, type IconProps } from './SvgIcon';

/**
 * Material's `history`, as the parts the gesture moves: the ring the arrow closes, and the hands
 * both of its styles share. The hands are the second subpath of the original glyph, written from
 * its own start rather than as the relative move that followed the ring.
 */
const RING =
  'M13 3a9 9 0 0 0-9 9H1l3.89 3.89.07.14L9 12H6c0-3.87 3.13-7 7-7s7 3.13 7 7-3.13 7-7 7c-1.93 0-3.68-.79-4.94-2.06l-1.42 1.42A8.95 8.95 0 0 0 13 21a9 9 0 0 0 0-18z';
const HANDS = 'M12 8v5l4.28 2.54.72-1.21-3.5-2.08V8z';

/** The ring's own centre: what it turns about, so the circle stays where it is and only the arrow
 *  and the gap in it travel. */
const CENTRE = { x: 13, y: 12 };

/** One full turn, in degrees. The arrow sits at nine o'clock pointing down, so the ring turns the
 *  negative way — the way its own arrow points. */
const TURN = 360;

/**
 * The drawer's 浏览历史 glyph. The row's arrival turns the ring a full circle the way its own arrow
 * points — about the ring's centre, so the circle stays where it is and only the arrow and the gap in
 * it travel — on `slowSpatial`, launched at the rate where that spring stops accelerating, so the
 * ring leaves at its top speed and only slows into place, over a longer clock than the other
 * glyphs' moves take. The hands keep their time throughout: it is the rewind mark that goes
 * round, not the clock.
 *
 * An arrival landing mid-gesture carries on round from the angle the ring is at, so a second arrival
 * never snaps it back to rest. Reduced motion keeps the turn and drops its overshoot; the off tier
 * does not move the glyph at all.
 */
export function HistoryGlyph(props: IconProps) {
  const ring = useRef<SVGPathElement>(null);
  const strikeRef = useRef<() => void>(() => {});
  useGlyphTrigger(strikeRef, ring);

  useEffect(() => {
    const node = ring.current;
    if (!node) return;

    let frame = 0;
    let struckAt = 0;
    let stepMs = 0;
    let ease: (progress: number) => number = (progress) => progress;
    /* The angle the gesture started from, the one it ends on, and the last one written. */
    let from = 0;
    let to = 0;
    let angle = 0;

    const write = (next: number) => {
      angle = next;
      node.setAttribute('transform', `rotate(${next.toFixed(3)} ${CENTRE.x} ${CENTRE.y})`);
    };

    const tick = (now: number) => {
      frame = 0;
      const elapsed = now - struckAt;
      if (elapsed < stepMs) {
        write(from + (to - from) * ease(clamp01(elapsed / stepMs)));
        frame = requestAnimationFrame(tick);
        return;
      }
      /* The turn is over and a whole number of turns is the pose the markup draws: hand it back. */
      node.removeAttribute('transform');
      angle = 0;
    };

    const strike = () => {
      // Tier and speed are read here, at the moment the motion starts, not when the glyph mounts.
      if (motionTier('feedback') === 'off') return;
      const shape = SHAPE_SPEC[shapeFor('slowSpatial', 'feedback')];
      ease = launchedEase(shape, launchFor(shape));
      stepMs = scaledMs(SPRING_MS.slowSpatial, 'feedback');
      from = angle;
      /* A full turn from wherever the ring is, ending on a pose it rests at — a press that lands
         mid-turn carries on round instead of snapping back. */
      to = -(Math.ceil(-from / TURN) * TURN + TURN);
      struckAt = performance.now();
      if (!frame) frame = requestAnimationFrame(tick);
    };

    strikeRef.current = strike;
    return () => {
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <SvgIcon {...props}>
      <path ref={ring} d={RING} />
      <path d={HANDS} />
    </SvgIcon>
  );
}

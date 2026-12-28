'use client';

import { useEffect, useRef } from 'react';
import { SPRING_MS } from '@/lib/spring';
import { createGlyphClock } from './glyphClock';
import { glyphTurn } from './launchedSpring';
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
 * never snaps it back to rest. 减弱 and 关闭 play nothing: the glyph takes its row's style as it is.
 */
export function HistoryGlyph(props: IconProps) {
  const ring = useRef<SVGPathElement>(null);
  const strikeRef = useRef<() => void>(() => {});
  useGlyphTrigger(strikeRef, ring);

  useEffect(() => {
    const node = ring.current;
    if (!node) return;

    let frame = 0;
    const clock = createGlyphClock();
    let turnAt = glyphTurn(0, -TURN);
    let angle = 0;

    const write = (next: number) => {
      angle = next;
      node.setAttribute('transform', `rotate(${next.toFixed(3)} ${CENTRE.x} ${CENTRE.y})`);
    };

    const tick = (now: number) => {
      frame = 0;
      const elapsed = clock.read(now);
      if (elapsed < SPRING_MS.slowSpatial) {
        write(turnAt(elapsed / SPRING_MS.slowSpatial));
        frame = requestAnimationFrame(tick);
        return;
      }
      /* The turn is over and a whole number of turns is the pose the markup draws: hand it back. */
      node.removeAttribute('transform');
      angle = 0;
    };

    const strike = () => {
      turnAt = glyphTurn(angle, -TURN);
      clock.start(Boolean(frame));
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

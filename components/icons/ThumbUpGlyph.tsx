'use client';

import { useEffect, useRef } from 'react';
import { glyphMotion, scaledMs } from '@/lib/appearance';
import { SHAPE_SPEC, SPRING_MS, springEase } from '@/lib/spring';
import { shapeFor } from '@/lib/springTiming';
import { cn } from '@/lib/utils';
import { useGlyphTrigger } from './rowGlyph';
import { SvgIcon, type IconProps } from './SvgIcon';

/** Material's `thumb_up`, in the two styles a like button asks for. */
const OUTLINE =
  'M9 21h9c.83 0 1.54-.5 1.84-1.22l3.02-7.05c.09-.23.14-.47.14-.73v-2c0-1.1-.9-2-2-2h-6.31l.95-4.57.03-.32c0-.41-.17-.79-.44-1.06L14.17 1 7.58 7.59C7.22 7.95 7 8.45 7 9v10c0 1.1.9 2 2 2M9 9l4.34-4.34L12 10h9v2l-3 7H9zM1 9h4v12H1z';
const SOLID =
  'M1 21h4V9H1zm22-11c0-1.1-.9-2-2-2h-6.31l.95-4.57.03-.32c0-.41-.17-.79-.44-1.06L14.17 1 7.59 7.59C7.22 7.95 7 8.45 7 9v10c0 1.1.9 2 2 2h9c.83 0 1.54-.5 1.84-1.22l3.02-7.05c.09-.23.14-.47.14-.73z';

/** The thumb's bottom-left corner — the cuff's own corner, where a hand would hold it: what the
 *  lift turns about. */
const PIVOT = { x: 1, y: 21 };

/** How far the thumb lifts, in degrees. The rest of the glyph lies up and to the right of the
 *  pivot, so it is a counter-clockwise turn about that corner that raises the thumb. */
const LIFT = -14;

/** How far into the first leg the second one begins, as a fraction of that leg's duration. */
const FOLLOW_OVERLAP = 0.85;

const clamp01 = (value: number) => (value < 0 ? 0 : value > 1 ? 1 : value);

/**
 * The like button's thumb. A press lifts it: it turns about its bottom-left corner, so the thumb
 * rises as if a hand tipped it up, and then settles back — two moves on `fastSpatial`, the second
 * starting just before the first has settled so the gesture reads as one. This is the search
 * glyph's lift, on the same clock.
 *
 * A strike landing mid-gesture continues from the angle the glyph is at, so a second one never
 * snaps it back to rest. 减弱 and 关闭 play nothing: the button takes its style as it is.
 */
export function ThumbUpGlyph({ filled = false, ...props }: IconProps & { filled?: boolean }) {
  const glyph = useRef<SVGGElement>(null);
  const strikeRef = useRef<() => void>(() => {});
  useGlyphTrigger(strikeRef, glyph);

  useEffect(() => {
    const node = glyph.current;
    if (!node) return;

    let frame = 0;
    let struckAt = 0;
    let stepMs = 0;
    let ease: (progress: number) => number = (progress) => progress;
    /* The angle the gesture started from, and the last one written. */
    let from = 0;
    let angle = 0;

    const write = (next: number) => {
      angle = next;
      node.setAttribute('transform', `rotate(${next.toFixed(3)} ${PIVOT.x} ${PIVOT.y})`);
    };

    const tick = (now: number) => {
      frame = 0;
      const elapsed = now - struckAt;
      const followAt = stepMs * FOLLOW_OVERLAP;
      if (elapsed < followAt + stepMs) {
        const lead = ease(clamp01(elapsed / stepMs));
        const follow = ease(clamp01((elapsed - followAt) / stepMs));
        write(from + (LIFT - from) * lead - LIFT * follow);
        frame = requestAnimationFrame(tick);
        return;
      }
      /* Both legs are over: hand the glyph back exactly as the markup draws it. */
      node.removeAttribute('transform');
      angle = 0;
    };

    const strike = () => {
      // Tier and speed are read here, at the moment the motion starts, not when the glyph mounts.
      if (!glyphMotion()) return;
      ease = springEase(SHAPE_SPEC[shapeFor('fastSpatial', 'feedback')]);
      stepMs = scaledMs(SPRING_MS.fastSpatial, 'feedback');
      from = angle;
      struckAt = performance.now();
      if (!frame) frame = requestAnimationFrame(tick);
    };

    strikeRef.current = strike;
    return () => {
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  return (
    /* The thumb's tip sits at the top of the box, so a lift would otherwise be clipped there. */
    <SvgIcon {...props} className={cn('overflow-visible', props.className)}>
      <g ref={glyph}>
        <path d={filled ? SOLID : OUTLINE} />
      </g>
    </SvgIcon>
  );
}

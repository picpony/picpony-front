'use client';

import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { glyphMotion, scaledMs } from '@/lib/appearance';
import { SHAPE_SPEC, SPRING_MS, springEase } from '@/lib/spring';
import { shapeFor } from '@/lib/springTiming';
import { clamp01 } from '@/lib/utils';
import { SvgIcon, type IconProps } from './SvgIcon';

/** How far the glyph is shoved, in units of the 24 box: enough for the eye to catch the jump and
 *  small enough that the arrow never leaves its own button. */
const NUDGE = 3;

/** What the control that owns the glyph asks of it. */
export interface StepGlyphHandle {
  /** Play the nudge now. The control calls this from its own press; the glyph does not listen
   *  for the press itself. */
  strike: () => void;
}

/**
 * A paging glyph — 上一张 / 下一张, 第一页 / 上一页 / 下一页 / 最后一页 — as the arrow that is shoved and
 * glides home.
 *
 * `strike` jumps the glyph `NUDGE` units the way it points, in the frame it is asked and with no
 * clock of its own, and then lets it travel back to rest on `slowSpatial`: the jump is instant and
 * the return is the slow half, so a press reads as the arrow having pushed the page away. A strike
 * landing mid-return jumps again from rest. 减弱 and 关闭 play nothing.
 */
export const StepGlyph = forwardRef<StepGlyphHandle, IconProps & { d: string; direction: -1 | 1 }>(function StepGlyph(
  { d, direction, ...props },
  ref,
) {
  const glyph = useRef<SVGGElement>(null);
  const strikeRef = useRef<() => void>(() => {});
  /* A strike asked for while this glyph's effects were still being mounted. React's dev
       double-invoke of a fresh mount cancels the frame such a strike scheduled, so the mount that
       follows it starts the gesture instead. */
  const wanted = useRef(false);

  useImperativeHandle(ref, () => ({ strike: () => strikeRef.current() }), []);

  useEffect(() => {
    const node = glyph.current;
    if (!node) return;

    let frame = 0;
    let struckAt = 0;
    let returnMs = 0;
    let ease: (progress: number) => number = (progress) => progress;

    const write = (offset: number) => {
      node.setAttribute('transform', `translate(${offset.toFixed(3)} 0)`);
    };

    const tick = (now: number) => {
      frame = 0;
      const elapsed = now - struckAt;
      if (elapsed < returnMs) {
        write(direction * NUDGE * (1 - ease(clamp01(elapsed / returnMs))));
        frame = requestAnimationFrame(tick);
        return;
      }
      /* The arrow is back where the markup draws it: hand it back. */
      node.removeAttribute('transform');
    };

    const start = () => {
      // Tier and speed are read here, at the moment the motion starts, not when the glyph mounts.
      if (!glyphMotion()) return;
      ease = springEase(SHAPE_SPEC[shapeFor('slowSpatial', 'feedback')]);
      returnMs = scaledMs(SPRING_MS.slowSpatial, 'feedback');
      struckAt = performance.now();
      /* The jump is the gesture's first frame, not a move with a clock of its own. */
      write(direction * NUDGE);
      if (!frame) frame = requestAnimationFrame(tick);
    };

    const strike = () => {
      wanted.current = true;
      start();
    };

    strikeRef.current = strike;
    if (wanted.current) {
      wanted.current = false;
      start();
    }
    return () => {
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
    };
  }, [direction]);

  return (
    <SvgIcon {...props}>
      <g ref={glyph}>
        <path d={d} />
      </g>
    </SvgIcon>
  );
});

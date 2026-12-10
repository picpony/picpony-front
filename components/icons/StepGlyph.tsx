'use client';

import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { glyphMotion, motionScale } from '@/lib/appearance';
import { SETTLE_THRESHOLD, SPRINGS } from '@/lib/spring';
import { impulseSettle, strikeSpeed, swingAt } from './impulseSpring';
import { SvgIcon, type IconProps } from './SvgIcon';

/** How far a single strike from rest nudges the glyph, in units of the 24×24 box: enough for the
 *  eye to catch cleanly while keeping chevrons and first/last-page bars well inside their frame. */
const NUDGE = 3;

/** Soft displacement ceiling for rapid consecutive strikes so repeated clicks stay responsive
 *  without pushing the glyph past its 24×24 box. */
const MAX_NUDGE = 4.5;

/** Half a 60 Hz frame, in ms: when a click lands inside the current frame after vsync, the first
 *  `rAF` callback receives a timestamp earlier than `performance.now()`. Leading a fresh launch
 *  from rest by this amount ensures the very first painted frame already shows smooth movement
 *  instead of holding at `0` for an extra frame. */
const FIRST_FRAME_LEAD_MS = 8;

const STEP_SPRING = SPRINGS.fastSpatial;
const BASE_LAUNCH = strikeSpeed(STEP_SPRING, NUDGE);

/** What the control that owns the glyph asks of it. */
export interface StepGlyphHandle {
  /** Play the directional impulse now. The control calls this when its press activates; the glyph
   *  does not attach its own click listener. */
  strike: () => void;
}

/**
 * A paging glyph — 上一张 / 下一张, 第一页 / 上一页 / 下一页 / 最后一页 — mounted on `fastSpatial`.
 *
 * `strike` delivers an immediate velocity impulse in `direction` rather than teleporting the icon:
 * the glyph launches at peak velocity from its current pose (so Frame 1 already reads as movement),
 * crests smoothly at `NUDGE`, and springs back to rest on `fastSpatial`. A strike landing
 * mid-gesture continues from the last painted pose with headroom-bounded impulse, so rapid clicks
 * never snap or clip. 减弱 and 关闭 play nothing.
 */
export const StepGlyph = forwardRef<StepGlyphHandle, IconProps & { d: string; direction: -1 | 1 }>(function StepGlyph(
  { d, direction, ...props },
  ref,
) {
  const glyph = useRef<SVGGElement>(null);
  const strikeRef = useRef<(() => void) | null>(null);
  /* A strike asked for before this glyph's effect finished mounting (for example on the commit
     where a loading spinner hands the arrow back) or during React dev's double-invoke of a fresh
     mount. Cleared once a frame ticks or motion is gated off. */
  const wanted = useRef(false);

  useImperativeHandle(
    ref,
    () => ({
      strike: () => {
        wanted.current = true;
        strikeRef.current?.();
      },
    }),
    [],
  );

  useEffect(() => {
    const node = glyph.current;
    if (!node) return;

    let frame = 0;
    let struckAt = 0;
    let scale = 1;
    let settle = 0;
    let from = 0;
    let launch = 0;
    let needsFirstFrameLead = false;
    /* Last offset written on screen, so a rapid re-strike continues smoothly from it. */
    let pose = 0;

    const tick = (now: number) => {
      frame = 0;
      wanted.current = false;
      if (needsFirstFrameLead) {
        needsFirstFrameLead = false;
        if (now - struckAt < FIRST_FRAME_LEAD_MS) {
          struckAt = now - FIRST_FRAME_LEAD_MS;
        }
      }
      const seconds = Math.max(0, (now - struckAt) / (1000 * scale));
      if (seconds < settle) {
        pose = swingAt(STEP_SPRING, from, launch, seconds);
        node.setAttribute('transform', `translate(${pose.toFixed(3)} 0)`);
        frame = requestAnimationFrame(tick);
        return;
      }
      /* The arrow is back where the markup draws it: hand it back. */
      pose = 0;
      node.removeAttribute('transform');
    };

    const start = () => {
      // Tier and speed are read here, at the moment the motion starts, not when the glyph mounts.
      if (!glyphMotion()) {
        wanted.current = false;
        return;
      }
      const nextScale = motionScale('feedback');
      if (nextScale <= 0) {
        wanted.current = false;
        return;
      }
      scale = nextScale;
      from = frame ? pose : 0;
      needsFirstFrameLead = from === 0;
      const headroom = Math.max(0, 1 - Math.max(0, from * direction) / MAX_NUDGE);
      launch = direction * BASE_LAUNCH * headroom;
      settle = impulseSettle(STEP_SPRING, from, launch, NUDGE * SETTLE_THRESHOLD);
      struckAt = performance.now();
      if (!frame) frame = requestAnimationFrame(tick);
    };

    strikeRef.current = start;
    if (wanted.current) start();
    return () => {
      strikeRef.current = null;
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      node.removeAttribute('transform');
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

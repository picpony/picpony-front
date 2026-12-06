'use client';

import { useEffect, useId, useRef } from 'react';
import { motionTier, scaledMs } from '@/lib/appearance';
import { SHAPE_SPEC, SPRING_MS, springEase } from '@/lib/spring';
import { shapeFor } from '@/lib/springTiming';
import { clamp01 } from '@/lib/utils';
import { SvgIcon, type IconProps } from './SvgIcon';
import { useGlyphTrigger } from './rowGlyph';
import { useSolidStyle } from './useSolidStyle';

/**
 * Material's `forum`, as the parts the fill tells apart: the front bubble (the one that is hollow in
 * the outlined glyph) and the band the bubble behind it shows around it.
 */
const FRONT = 'M17 12V3c0-.55-.45-1-1-1H3c-.55 0-1 .45-1 1v14l4-4h10c.55 0 1-.45 1-1z';
const FRONT_HOLLOW = 'M15 4v7H5.17L4 12.17V4z';
const FRONT_OUTLINE = FRONT + FRONT_HOLLOW;
const BACK = 'M20 6h-2v9H6v2c0 .55.45 1 1 1h11l4 4V7c0-.55-.45-1-1-1z';

/** The fill's circle: it opens from the middle of the front bubble's underside. */
const FILL = { x: 12, y: 13, radius: 15 };

/**
 * The drawer's 论坛 glyph. The row's arrival fills the hollow front bubble: a circle opens from the
 * middle of its underside and spreads on `slowSpatial` until the whole bubble is the filled glyph's.
 * The bubbles themselves keep still — the fill is the whole gesture.
 *
 * `filled` is the style the row asks for: outlined until the row is lit, solid from then on, and
 * fading back to the outline when the row is left — after the fill has finished, if one is still
 * spreading. An arrival landing mid-fill carries on from where the circle is, so a second arrival
 * never snaps the glyph back to rest. Reduced motion keeps the spread and drops its overshoot; the
 * off tier does not move the glyph at all.
 */
export function ForumGlyph({ filled = false, ...props }: IconProps & { filled?: boolean }) {
  const outlined = useRef<SVGGElement>(null);
  const solidLayer = useRef<SVGGElement>(null);
  const fill = useRef<SVGCircleElement>(null);
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const filling = useRef(false);
  const strikeRef = useRef<() => void>(() => {});
  const { solid, solidNow, wanted, begin, markSolid, settle } = useSolidStyle(filled, outlined, solidLayer);
  useGlyphTrigger(strikeRef, fill);

  useEffect(() => {
    const fillNode = fill.current;
    if (!fillNode) return;

    let frame = 0;
    let struckAt = 0;
    let fillMs = 0;
    let spread: (progress: number) => number = (progress) => progress;
    /* How far the fill has spread, and where this gesture started. */
    let spreadNow = 0;
    let spreadFrom = 0;

    const write = () => {
      fillNode.setAttribute('r', (FILL.radius * spreadNow).toFixed(3));
    };

    const tick = (now: number) => {
      frame = 0;
      const elapsed = now - struckAt;
      if (elapsed < fillMs) {
        spreadNow = spreadFrom + (1 - spreadFrom) * spread(clamp01(elapsed / fillMs));
        write();
        frame = requestAnimationFrame(tick);
        return;
      }
      /* The circle has covered the bubble: the row's state — which may have changed while it spread
         — decides whether the solid stays, and a solid the row has left fades out. */
      filling.current = false;
      spreadNow = wanted.current || spreadNow >= 1 ? 1 : 0;
      write();
      markSolid();
      settle();
    };

    const strike = () => {
      // Tier and speed are read here, at the moment the motion starts, not when the glyph mounts.
      if (motionTier('feedback') === 'off') return;
      begin();
      /* The fill is the whole gesture, so it takes the slowest spatial role: long enough to read as
         a spread rather than a blink. */
      spread = springEase(SHAPE_SPEC[shapeFor('slowSpatial', 'feedback')]);
      fillMs = scaledMs(SPRING_MS.slowSpatial, 'feedback');
      /* An idle glyph is whatever its markup shows — the row may have changed style since the last
         gesture — so the cached spread is only trusted while a gesture is still running. */
      if (!frame) spreadNow = solidNow.current ? 1 : 0;
      spreadFrom = spreadNow;
      if (spreadNow < 1) filling.current = true;
      struckAt = performance.now();
      if (!frame) frame = requestAnimationFrame(tick);
    };

    strikeRef.current = strike;
    return () => {
      if (frame) cancelAnimationFrame(frame);
    };
  }, [begin, markSolid, settle, solidNow, wanted]);

  const radius = solid ? FILL.radius : 0;

  return (
    <SvgIcon {...props}>
      <defs>
        <clipPath id={`forum-glyph-fill-${id}`}>
          <circle ref={fill} cx={FILL.x} cy={FILL.y} r={radius} />
        </clipPath>
      </defs>
      <path d={BACK} />
      <g ref={outlined}>
        <path d={FRONT_OUTLINE} />
      </g>
      <g ref={solidLayer}>
        <path d={FRONT} clipPath={`url(#forum-glyph-fill-${id})`} />
      </g>
    </SvgIcon>
  );
}

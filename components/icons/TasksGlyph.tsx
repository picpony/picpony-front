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
 * Material's `emoji_events`, as the two styles the row asks for: the outlined trophy, which leaves
 * the inside of the cup hollow, and the solid one, which fills it. Both keep the handles' own holes,
 * so the cup's hollow is the only thing that changes between them.
 */
const OUTLINE =
  'M19 5h-2V3H7v2H5c-1.1 0-2 .9-2 2v1c0 2.55 1.92 4.63 4.39 4.94A5.01 5.01 0 0 0 11 15.9V19H7v2h10v-2h-4v-3.1a5.01 5.01 0 0 0 3.61-2.96C19.08 12.63 21 10.55 21 8V7c0-1.1-.9-2-2-2M5 8V7h2v3.82C5.84 10.4 5 9.3 5 8m7 6c-1.65 0-3-1.35-3-3V5h6v6c0 1.65-1.35 3-3 3m7-6c0 1.3-.84 2.4-2 2.82V7h2z';
const SOLID =
  'M19 5h-2V3H7v2H5c-1.1 0-2 .9-2 2v1c0 2.55 1.92 4.63 4.39 4.94A5.01 5.01 0 0 0 11 15.9V19H7v2h10v-2h-4v-3.1a5.01 5.01 0 0 0 3.61-2.96C19.08 12.63 21 10.55 21 8V7c0-1.1-.9-2-2-2M5 8V7h2v3.82C5.84 10.4 5 9.3 5 8m14 0c0 1.3-.84 2.4-2 2.82V7h2z';

/** The fill's circle: it opens from the bottom of the hollow the outlined glyph leaves in the cup —
 *  the hollow's own lower point — and reaches the whole silhouette from there, the far corner of
 *  the rim being the last thing it takes in. */
const FILL = { x: 12, y: 14, radius: 14 };

/**
 * The drawer's 任务 glyph. The row's arrival fills the trophy: a circle opens from the bottom of the
 * hollow the outlined glyph leaves in the cup and spreads over the whole silhouette on
 * `defaultSpatial`, until the glyph is the solid one. That is the whole gesture — the trophy itself
 * does not move.
 *
 * `filled` is the style the row asks for: outlined until the row is the page on screen, solid from
 * then on, and fading back to the outline when the row is left — after the fill has finished, if one
 * is still spreading. A solid glyph has nothing left to fill. Reduced motion keeps the spread and
 * drops its overshoot; the off tier does not move the glyph at all.
 */
export function TasksGlyph({ filled = false, ...props }: IconProps & { filled?: boolean }) {
  const outlined = useRef<SVGGElement>(null);
  const solidLayer = useRef<SVGGElement>(null);
  const spread = useRef<SVGCircleElement>(null);
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const filling = useRef(false);
  const strikeRef = useRef<() => void>(() => {});
  const { solid, solidNow, wanted, begin, markSolid, settle } = useSolidStyle(filled, outlined, solidLayer);
  useGlyphTrigger(strikeRef, spread);

  useEffect(() => {
    const spreadNode = spread.current;
    if (!spreadNode) return;

    let frame = 0;
    let struckAt = 0;
    let fillMs = 0;
    let fill: (progress: number) => number = (progress) => progress;
    /* How far the fill has spread, and where this gesture started. */
    let spreadNow = 0;
    let spreadFrom = 0;

    const write = () => {
      spreadNode.setAttribute('r', (FILL.radius * spreadNow).toFixed(3));
    };

    const tick = (now: number) => {
      frame = 0;
      const elapsed = now - struckAt;
      if (elapsed < fillMs) {
        spreadNow = spreadFrom + (1 - spreadFrom) * fill(clamp01(elapsed / fillMs));
        write();
        frame = requestAnimationFrame(tick);
        return;
      }
      /* The circle has covered the glyph: the row's state — which may have changed while it spread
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
      fill = springEase(SHAPE_SPEC[shapeFor('defaultSpatial', 'feedback')]);
      fillMs = scaledMs(SPRING_MS.defaultSpatial, 'feedback');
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
        <clipPath id={`tasks-glyph-fill-${id}`}>
          <circle ref={spread} cx={FILL.x} cy={FILL.y} r={radius} />
        </clipPath>
      </defs>
      <g ref={outlined}>
        <path d={OUTLINE} />
      </g>
      <g ref={solidLayer}>
        <path d={SOLID} clipPath={`url(#tasks-glyph-fill-${id})`} />
      </g>
    </SvgIcon>
  );
}

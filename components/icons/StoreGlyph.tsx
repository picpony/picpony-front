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
 * Material's `store`, as the two styles the row asks for: the outlined shopfront, which leaves the
 * awning's band hollow, and the solid one, which inks that band in. The door stays a hole in both —
 * it is the one hollow the fill has nothing to say about.
 */
const OUTLINE = 'm18.36 9 .6 3H5.04l.6-3zM20 4H4v2h16zm0 3H4l-1 5v2h1v6h10v-6h4v6h2v-6h1v-2zM6 18v-4h6v4z';
const SOLID = 'M20 4H4v2h16zm1 10v-2l-1-5H4l-1 5v2h1v6h10v-6h4v6h2v-6zm-9 4H6v-4h6z';

/** The fill's circle: it opens from the left end of the awning's hollow — the middle of that end's
 *  own slanted edge — and spreads rightward. Its radius reaches the whole glyph, not only the
 *  hollow, so the solid layer is never left clipped anywhere the two styles share. */
const FILL = { x: 5.34, y: 10.5, radius: 18 };

/**
 * The drawer's 金币商店 glyph. The row's arrival fills the awning's hollow: a circle opens from its
 * left end and spreads along the band on `defaultSpatial` until the hollow is the solid one. That
 * is the whole gesture — the shopfront itself does not move.
 *
 * `filled` is the style the row asks for: outlined until the row is the page on screen, solid from
 * then on, and fading back to the outline when the row is left — after the fill has finished, when
 * one is still spreading. An arrival landing mid-fill carries on from where the circle is, so a
 * second arrival never snaps the glyph back to rest. Reduced motion keeps the spread and drops its
 * overshoot; the off tier does not move the glyph at all.
 */
export function StoreGlyph({ filled = false, ...props }: IconProps & { filled?: boolean }) {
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
      /* The circle has covered the hollow: the row's state — which may have changed while it spread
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
        <clipPath id={`store-glyph-fill-${id}`}>
          <circle ref={spread} cx={FILL.x} cy={FILL.y} r={radius} />
        </clipPath>
      </defs>
      <g ref={outlined}>
        <path d={OUTLINE} />
      </g>
      <g ref={solidLayer}>
        <path d={SOLID} clipPath={`url(#store-glyph-fill-${id})`} />
      </g>
    </SvgIcon>
  );
}

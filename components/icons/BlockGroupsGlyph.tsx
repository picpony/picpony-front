'use client';

import { useEffect, useId, useRef } from 'react';
import { glyphMotion, scaledMs } from '@/lib/appearance';
import { SHAPE_SPEC, SPRING_MS, springEase } from '@/lib/spring';
import { shapeFor } from '@/lib/springTiming';
import { clamp01 } from '@/lib/utils';
import { SvgIcon, type IconProps } from './SvgIcon';
import { useGlyphTrigger } from './rowGlyph';
import { useSolidStyle } from './useSolidStyle';

/**
 * Material's `shield`, as the two styles the row asks for: the outlined shield, which leaves its
 * inside hollow, and the solid one, which is that same silhouette filled. Material draws its own
 * solid shield a unit larger all round; the row's two styles share one silhouette instead, so
 * switching between them never grows the glyph.
 */
const SILHOUETTE = 'M12 2 4 5v6.09c0 5.05 3.41 9.76 8 10.91 4.59-1.15 8-5.86 8-10.91V5z';
const OUTLINE = SILHOUETTE + 'm6 9.09c0 4-2.55 7.7-6 8.83-3.45-1.13-6-4.82-6-8.83v-4.7l6-2.25 6 2.25z';
const SOLID = SILHOUETTE;

/** The fill's circle: it opens from the shield's point at the bottom and reaches the whole
 *  silhouette from there, so the solid climbs the shield from its tip. */
const FILL = { x: 12, y: 22, radius: 22 };

/**
 * The drawer's 屏蔽组 glyph. The row's arrival fills the shield: a circle opens from its point at
 * the bottom and spreads upward on `defaultSpatial` until the glyph is the solid one. That is the
 * whole gesture — the shield itself does not move.
 *
 * `filled` is the style the row asks for: outlined until the row is the page on screen, solid from
 * then on, and fading back to the outline when the row is left — after the fill has finished, if
 * one is still spreading. An arrival landing mid-fill carries on from where the circle is, so a
 * second arrival never snaps the glyph back to rest. 减弱 and 关闭 play nothing: the glyph takes
 * its row's style as it is.
 */
export function BlockGroupsGlyph({ filled = false, ...props }: IconProps & { filled?: boolean }) {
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
      /* The circle has covered the shield: the row's state — which may have changed while it spread
         — decides whether the solid stays, and a solid the row has left fades out. */
      filling.current = false;
      spreadNow = wanted.current || spreadNow >= 1 ? 1 : 0;
      write();
      markSolid();
      settle();
    };

    const strike = () => {
      // Tier and speed are read here, at the moment the motion starts, not when the glyph mounts.
      if (!glyphMotion()) return;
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
        <clipPath id={`block-groups-glyph-fill-${id}`}>
          <circle ref={spread} cx={FILL.x} cy={FILL.y} r={radius} />
        </clipPath>
      </defs>
      <g ref={outlined}>
        <path d={OUTLINE} />
      </g>
      <g ref={solidLayer}>
        <path d={SOLID} clipPath={`url(#block-groups-glyph-fill-${id})`} />
      </g>
    </SvgIcon>
  );
}

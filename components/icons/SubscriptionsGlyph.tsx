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
 * Material's `subscriptions`, as the parts the fill tells apart: the two bars on top, which both
 * styles share, and the box under them in each style. Material ships one path for both styles, so
 * the solid one is drawn here: the box filled, with the play mark cut out of it instead of inked
 * on it. The mark's winding is what does that — the same triangle, walked the other way round.
 */
const BARS = 'M4 6h16v2H4zM6 2h12v2H6z';
const BOX = 'M20 10H4c-1.1 0-2 .9-2 2v8c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2v-8c0-1.1-.9-2-2-2z';
const BOX_OUTLINE = BOX + 'M20 20H4v-8h16zM10 12.73v6.53L16 16z';
const BOX_SOLID = BOX + 'M10 12.73L16 16L10 19.26z';

/** The fill's circle: it opens from the top of the box's inside, under the bars. */
const FILL = { x: 12, y: 12, radius: 15 };

/** What the fill has not reached, as an even-odd path: the whole box minus the fill's circle. */
function restPath(radius: number) {
  const r = radius.toFixed(3);
  const span = (radius * 2).toFixed(3);
  return `M0 0h24v24H0zM${(FILL.x - radius).toFixed(3)} ${FILL.y}a${r} ${r} 0 1 0 ${span} 0a${r} ${r} 0 1 0 -${span} 0z`;
}

/**
 * The drawer's 标签订阅 glyph. The row's arrival fills the box: a circle opens from the top of its
 * inside and spreads on `defaultSpatial` until the box is the solid one. That is the whole gesture
 * — the two bars on top keep still. The play mark is ink where the fill has not reached and a hole
 * where it has, so the two styles are one mark the whole way.
 *
 * `filled` is the style the row asks for: outlined until the row is the page on screen, solid from
 * then on, and fading back to the outline when the row is left — after the fill has finished, if
 * one is still spreading. An arrival landing mid-fill carries on from where the circle is, so a
 * second arrival never snaps the glyph back to rest. Reduced motion keeps the spread and drops its
 * overshoot; the off tier does not move the glyph at all.
 */
export function SubscriptionsGlyph({ filled = false, ...props }: IconProps & { filled?: boolean }) {
  const outlined = useRef<SVGGElement>(null);
  const solidLayer = useRef<SVGGElement>(null);
  const spread = useRef<SVGCircleElement>(null);
  const rest = useRef<SVGPathElement>(null);
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const filling = useRef(false);
  const strikeRef = useRef<() => void>(() => {});
  const { solid, solidNow, wanted, begin, markSolid, settle } = useSolidStyle(filled, outlined, solidLayer, (open) =>
    rest.current?.setAttribute('d', restPath(open ? 0 : FILL.radius)),
  );
  useGlyphTrigger(strikeRef, spread);

  useEffect(() => {
    const spreadNode = spread.current;
    const restNode = rest.current;
    if (!spreadNode || !restNode) return;

    let frame = 0;
    let struckAt = 0;
    let fillMs = 0;
    let fill: (progress: number) => number = (progress) => progress;
    /* How far the fill has spread, and where this gesture started. */
    let spreadNow = 0;
    let spreadFrom = 0;

    const write = () => {
      const radius = FILL.radius * spreadNow;
      spreadNode.setAttribute('r', radius.toFixed(3));
      restNode.setAttribute('d', restPath(radius));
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
      /* The circle has covered the box: the row's state — which may have changed while it spread —
         decides whether the solid stays, and a solid the row has left fades out. */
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
        <clipPath id={`subscriptions-glyph-fill-${id}`}>
          <circle ref={spread} cx={FILL.x} cy={FILL.y} r={radius} />
        </clipPath>
        <clipPath id={`subscriptions-glyph-rest-${id}`}>
          <path ref={rest} clipRule="evenodd" d={restPath(radius)} />
        </clipPath>
      </defs>
      <path d={BARS} />
      <g ref={outlined}>
        <path d={BOX_OUTLINE} clipPath={`url(#subscriptions-glyph-rest-${id})`} />
      </g>
      <g ref={solidLayer}>
        <path d={BOX_SOLID} clipPath={`url(#subscriptions-glyph-fill-${id})`} />
      </g>
    </SvgIcon>
  );
}

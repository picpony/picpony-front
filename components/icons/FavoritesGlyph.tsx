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
 * Material's `collections_bookmark`, as the parts the gesture moves: the edge of the sheet behind,
 * which both styles share, and the card in front of it in each style.
 */
const CARD_OUTLINE =
  'M20 2H8c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2m-3 2v5l-1-.75L15 9V4zm3 12H8V4h5v9l3-2.25L19 13V4h1z';
const CARD_SOLID =
  'M20 2H8c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2m0 10-2.5-1.5L15 12V4h5z';

/** The edge of the sheet behind, at a given thickness: its inner boundary stays where it is and the
 *  outer one follows — the corner's arc with it — so the line thins toward the upper right, away
 *  from the corner it stands on. */
function sheetEdge(thick: number) {
  const outer = (4 - thick).toFixed(3);
  const rise = (0.55 * thick).toFixed(3);
  const run = (0.45 * thick).toFixed(3);
  const t = thick.toFixed(3);
  return `M4 6H${outer}v14c0 ${rise} ${run} ${t} ${t} ${t}h14v${(-thick).toFixed(3)}H4z`;
}

/** The line's thickness at rest, and what it thins to. */
const THICKNESS = { rest: 2, thin: 1.2 };

/** How far the glyph leans toward the corner its lines stand on. */
const LEAN = { x: -1.2, y: 1.2 };

/** The fill's circle: it opens from the card's lower-left corner. */
const FILL = { x: 6, y: 18, radius: 23 };

/** How far into the lean the glyph comes back, as a fraction of that move's duration. */
const FOLLOW_OVERLAP = 0.85;

/** What the fill has not reached, as an even-odd path: the whole box minus the fill's circle. */
function restPath(radius: number) {
  const r = radius.toFixed(3);
  const span = (radius * 2).toFixed(3);
  return `M0 0h24v24H0zM${(FILL.x - radius).toFixed(3)} ${FILL.y}a${r} ${r} 0 1 0 ${span} 0a${r} ${r} 0 1 0 -${span} 0z`;
}

/**
 * The drawer's 我的收藏 glyph. The row's arrival thins the edge of the sheet behind — the lines on
 * the lower left, which lose their outer side and thin toward the upper right — and leans the whole
 * glyph to the lower left, then puts both back, two moves on `fastSpatial`, the second starting just
 * before the first has settled. While it leans, the card in front fills in a circle opening from its
 * lower-left corner, a spread on `defaultSpatial`.
 *
 * `filled` is the style the row asks for: outlined until the row is the page on screen, solid from
 * then on, and fading back to the outline when the row is left — after the gesture has finished, if
 * one is still running. An arrival landing mid-gesture continues from where the lines and the fill
 * are, so a second arrival never snaps the glyph back to rest. Reduced motion keeps every move and
 * drops their overshoot; the off tier does not move the glyph at all.
 */
export function FavoritesGlyph({ filled = false, ...props }: IconProps & { filled?: boolean }) {
  const glyph = useRef<SVGGElement>(null);
  const edge = useRef<SVGPathElement>(null);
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
  useGlyphTrigger(strikeRef, glyph);

  useEffect(() => {
    const glyphNode = glyph.current;
    const edgeNode = edge.current;
    const spreadNode = spread.current;
    const restNode = rest.current;
    if (!glyphNode || !edgeNode || !spreadNode || !restNode) return;

    let frame = 0;
    let struckAt = 0;
    let leanMs = 0;
    let fillMs = 0;
    let leanEase: (progress: number) => number = (progress) => progress;
    let fillEase: (progress: number) => number = (progress) => progress;
    /* How far the lines are thinned and the glyph leaned, and where this gesture started. */
    let lean = 0;
    let leanFrom = 0;
    /* How far the fill has spread, and where this gesture started. */
    let spreadNow = 0;
    let spreadFrom = 0;

    const write = () => {
      edgeNode.setAttribute('d', sheetEdge(THICKNESS.rest + (THICKNESS.thin - THICKNESS.rest) * lean));
      glyphNode.setAttribute('transform', `translate(${(LEAN.x * lean).toFixed(3)} ${(LEAN.y * lean).toFixed(3)})`);
      const radius = FILL.radius * spreadNow;
      spreadNode.setAttribute('r', radius.toFixed(3));
      restNode.setAttribute('d', restPath(radius));
    };

    const tick = (now: number) => {
      frame = 0;
      const elapsed = now - struckAt;
      const followAt = leanMs * FOLLOW_OVERLAP;
      let running = false;
      if (elapsed < followAt + leanMs) {
        const lead = leanEase(clamp01(elapsed / leanMs));
        const follow = leanEase(clamp01((elapsed - followAt) / leanMs));
        lean = leanFrom + (1 - leanFrom) * lead - follow;
        running = true;
      } else {
        lean = 0;
      }
      if (elapsed < fillMs) {
        spreadNow = spreadFrom + (1 - spreadFrom) * fillEase(clamp01(elapsed / fillMs));
        running = true;
      } else {
        spreadNow = 1;
        if (filling.current) {
          filling.current = false;
          markSolid();
        }
      }
      if (running) {
        write();
        frame = requestAnimationFrame(tick);
        return;
      }
      /* Everything is over: the glyph goes back to the pose its markup draws — the filled one where
         the fill arrived — and the row's state, which may have changed while the gesture ran,
         decides whether it stays: a solid the row has left fades out rather than cutting. */
      filling.current = false;
      lean = 0;
      spreadNow = wanted.current || spreadNow >= 1 ? 1 : 0;
      write();
      settle();
    };

    const strike = () => {
      // Tier and speed are read here, at the moment the motion starts, not when the glyph mounts.
      if (motionTier('feedback') === 'off') return;
      begin();
      leanEase = springEase(SHAPE_SPEC[shapeFor('fastSpatial', 'feedback')]);
      fillEase = springEase(SHAPE_SPEC[shapeFor('defaultSpatial', 'feedback')]);
      leanMs = scaledMs(SPRING_MS.fastSpatial, 'feedback');
      fillMs = scaledMs(SPRING_MS.defaultSpatial, 'feedback');
      /* An idle glyph is whatever its markup shows — the row may have changed style since the last
         gesture — so the cached pose is only trusted while a gesture is still running. */
      if (!frame) {
        lean = 0;
        spreadNow = solidNow.current ? 1 : 0;
      }
      leanFrom = lean;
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
        <clipPath id={`favorites-glyph-fill-${id}`}>
          <circle ref={spread} cx={FILL.x} cy={FILL.y} r={radius} />
        </clipPath>
        <clipPath id={`favorites-glyph-rest-${id}`}>
          <path ref={rest} clipRule="evenodd" d={restPath(radius)} />
        </clipPath>
      </defs>
      <g ref={glyph}>
        <path ref={edge} d={sheetEdge(THICKNESS.rest)} />
        <g ref={outlined}>
          <path d={CARD_OUTLINE} clipPath={`url(#favorites-glyph-rest-${id})`} />
        </g>
        <g ref={solidLayer}>
          <path d={CARD_SOLID} clipPath={`url(#favorites-glyph-fill-${id})`} />
        </g>
      </g>
    </SvgIcon>
  );
}

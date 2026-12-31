'use client';

import { useEffect, useId, useRef } from 'react';
import { SPRING_MS, SPRINGS, springEase } from '@/lib/spring';
import { HANDOFF_MS } from '@/lib/motionTokens';
import { createGlyphClock } from './glyphClock';
import { useGlyphTrigger } from './rowGlyph';
import { useSolidStyle } from './useSolidStyle';
import { outsideCircle } from './useRadialGlyph';
import { SvgIcon, type IconProps } from './SvgIcon';

const leanEase = springEase(SPRINGS.fastSpatial);
const spreadEase = springEase(SPRINGS.defaultSpatial);
const returnAt = 2 * HANDOFF_MS;

const CARD = 'M20 2H8c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2';

// Keep the inner corner fixed as the outer edge of the back sheet thins.
function sheetEdge(thick: number) {
  const outer = (4 - thick).toFixed(3);
  const rise = (0.55 * thick).toFixed(3);
  const run = (0.45 * thick).toFixed(3);
  const t = thick.toFixed(3);
  return `M4 6H${outer}v14c0 ${rise} ${run} ${t} ${t} ${t}h14v${(-thick).toFixed(3)}H4z`;
}

/** Material library icons share the card and its lower-left contact point. */
export function librarySheet({ outline, solid }: { outline: string; solid: string }) {
  return {
    outline: CARD + outline,
    front: CARD + solid,
    edge: sheetEdge,
    origin: { x: 6, y: 18, radius: 23 },
    direction: -1,
  };
}

/** Compress the exposed edge as the front sheet leans onto it,
 * then spring both home while a solid reveal fans out from the point of contact. */
export function StackGlyph({
  filled = false,
  holdOutline = false,
  sheet,
  ...props
}: IconProps & {
  filled?: boolean;
  holdOutline?: boolean;
  sheet: {
    front: string;
    outline: string;
    edge: (thickness: number) => string;
    origin: { x: number; y: number; radius: number };
    direction: number;
  };
}) {
  const { front, outline, edge, origin, direction } = sheet;
  const stack = useRef<SVGGElement>(null);
  const back = useRef<SVGPathElement>(null);
  const spread = useRef<SVGCircleElement>(null);
  const rest = useRef<SVGPathElement>(null);
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const strike = useRef<() => void>(() => {});
  const { outlined, solidLayer, solid, solidNow, begin, markSolid, settle } = useSolidStyle(
    filled,
    () => spread.current?.setAttribute('r', '0'),
    (open) => rest.current?.setAttribute('d', outsideCircle(origin, open ? 0 : origin.radius)),
    undefined,
    holdOutline,
  );
  useGlyphTrigger(strike, stack);

  useEffect(() => {
    const group = stack.current;
    const behind = back.current;
    const circle = spread.current;
    const outside = rest.current;
    if (!group || !behind || !circle || !outside) return;
    const clock = createGlyphClock();
    let frame = 0;
    let lean = 0;
    let from = 0;
    let fill = 0;
    let fillFrom = 0;

    const tick = (now: number) => {
      const elapsed = clock.read(now);
      const press = leanEase(elapsed / SPRING_MS.fastSpatial);
      const release = leanEase((elapsed - returnAt) / SPRING_MS.fastSpatial);
      lean = from + (1 - from) * press - release;
      fill = fillFrom + (1 - fillFrom) * spreadEase(elapsed / SPRING_MS.defaultSpatial);
      const x = direction * 1.2 * lean;
      behind.setAttribute('d', edge(2 - 0.8 * lean));
      circle.setAttribute('r', (origin.radius * fill).toFixed(3));
      outside.setAttribute('d', outsideCircle(origin, origin.radius * fill));
      if (elapsed < returnAt + SPRING_MS.fastSpatial) {
        group.setAttribute('transform', `translate(${x.toFixed(3)} ${(-x).toFixed(3)})`);
        frame = requestAnimationFrame(tick);
        return;
      }
      group.removeAttribute('transform');
      frame = 0;
      markSolid();
      settle();
    };
    strike.current = () => {
      if (!begin()) return;
      from = lean;
      fillFrom = frame ? fill : Number(solidNow.current);
      clock.start(Boolean(frame));
      if (!frame) frame = requestAnimationFrame(tick);
    };
    return () => {
      if (frame) cancelAnimationFrame(frame);
    };
  }, [begin, direction, edge, markSolid, origin, settle, solidNow]);

  const radius = solid ? origin.radius : 0;
  return (
    <SvgIcon {...props}>
      <defs>
        <clipPath id={`stack-fill-${id}`}>
          <circle ref={spread} cx={origin.x} cy={origin.y} r={radius} />
        </clipPath>
        <clipPath id={`stack-rest-${id}`}>
          <path ref={rest} clipRule="evenodd" d={outsideCircle(origin, radius)} />
        </clipPath>
      </defs>
      <g ref={stack}>
        <path ref={back} d={edge(2)} />
        <g ref={outlined}>
          <path d={outline} clipPath={`url(#stack-rest-${id})`} />
        </g>
        <g ref={solidLayer}>
          <path d={front} clipPath={`url(#stack-fill-${id})`} />
        </g>
      </g>
    </SvgIcon>
  );
}

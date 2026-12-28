'use client';

import { useEffect, useRef, type RefObject } from 'react';
import { SPRINGS, SPRING_MS, springEase } from '@/lib/spring';
import { createGlyphClock } from './glyphClock';
import { glyphTurn } from './launchedSpring';
import { useGlyphTrigger } from './rowGlyph';
import { useSolidStyle } from './useSolidStyle';

type Point = { x: number; y: number };
type Turn = {
  center: Point;
  degrees: number;
  mark: RefObject<SVGGraphicsElement | null>;
  hole?: RefObject<SVGPathElement | null>;
};

/** The styles need complementary clips when their outlines differ or ink turns into a hole. */
export function outsideCircle(center: Point, radius: number) {
  const r = radius.toFixed(3);
  const span = (radius * 2).toFixed(3);
  return `M0 0h24v24H0zM${(center.x - radius).toFixed(3)} ${center.y}a${r} ${r} 0 1 0 ${span} 0a${r} ${r} 0 1 0 -${span} 0z`;
}

/** A circular reveal and, optionally, a rotating mark. Its cutout and its ink always share
 * the same pose. The landing never depends on which side of the overshoot was sampled. */
export function useRadialGlyph(
  filled: boolean,
  origin: Point & { radius: number },
  role: 'defaultSpatial' | 'slowSpatial',
  turn?: Turn,
) {
  const { center, degrees = 0, mark, hole } = turn ?? {};
  const spread = useRef<SVGCircleElement>(null);
  const rest = useRef<SVGPathElement>(null);
  const strike = useRef<() => void>(() => {});
  const { outlined, solidLayer, solid, solidNow, begin, markSolid, settle } = useSolidStyle(
    filled,
    () => spread.current?.setAttribute('r', '0'),
    (open) => rest.current?.setAttribute('d', outsideCircle(origin, open ? 0 : origin.radius)),
  );
  useGlyphTrigger(strike, spread);

  useEffect(() => {
    const circle = spread.current;
    if (!circle) return;
    const outside = rest.current;
    const rotor = mark?.current;
    const cutout = hole?.current;
    const clock = createGlyphClock();
    const ease = springEase(SPRINGS[role]);
    let frame = 0;
    let fill = 0;
    let start = 0;
    let angle = 0;
    let turnAt: ((progress: number) => number) | undefined;

    const tick = (now: number) => {
      const elapsed = clock.read(now);
      if (start < 1) {
        fill = start + (1 - start) * ease(elapsed / SPRING_MS[role]);
        const radius = fill * origin.radius;
        circle.setAttribute('r', radius.toFixed(3));
        outside?.setAttribute('d', outsideCircle(origin, radius));
        if (elapsed >= SPRING_MS[role]) {
          start = 1;
          markSolid();
        }
      }
      if (center && turnAt) {
        if (elapsed < SPRING_MS.slowSpatial) {
          angle = turnAt(elapsed / SPRING_MS.slowSpatial);
          const pose = `rotate(${angle.toFixed(3)} ${center.x} ${center.y})`;
          rotor?.setAttribute('transform', pose);
          cutout?.setAttribute('transform', pose);
        } else {
          rotor?.removeAttribute('transform');
          cutout?.removeAttribute('transform');
          turnAt = undefined;
          angle = 0;
        }
      }
      if (start < 1 || turnAt) frame = requestAnimationFrame(tick);
      else {
        frame = 0;
        settle();
      }
    };

    strike.current = () => {
      if (!begin()) return;
      start = frame ? Math.min(1, fill) : Number(solidNow.current);
      fill = start;
      if (start === 1 && !solidNow.current) markSolid();
      if (degrees) turnAt = glyphTurn(angle, degrees);
      if (!turnAt && start === 1) {
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        settle();
        return;
      }
      clock.start(Boolean(frame));
      if (!frame) frame = requestAnimationFrame(tick);
    };
    return () => {
      if (frame) cancelAnimationFrame(frame);
    };
  }, [begin, center, degrees, hole, mark, markSolid, origin, role, settle, solidNow]);

  return { outlined, solidLayer, spread, rest, radius: solid ? origin.radius : 0 };
}

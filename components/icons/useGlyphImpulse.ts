'use client';

import { useEffect, useRef, type RefObject } from 'react';
import { glyphMotion } from '@/lib/appearance';
import { HANDOFF_MS } from '@/lib/motionTokens';
import { SETTLE_THRESHOLD, SPRINGS } from '@/lib/spring';
import { createGlyphClock } from './glyphClock';
import { impulseSettle, strikeSpeed, swingAt } from './impulseSpring';
import { useGlyphTrigger } from './rowGlyph';

const SPRING = SPRINGS.fastSpatial;
const LAUNCH = strikeSpeed(SPRING, 1);

/** Direct children are moving parts. Keep fixed ink outside and the transform function stable
 * so opening a menu or changing a label cannot interrupt a strike. */
export function useGlyphImpulse(
  transform: (amount: number, index: number) => string,
  stagger = false,
  manualRef?: RefObject<(() => void) | null>,
) {
  const group = useRef<SVGGElement>(null);
  const strike = useRef<() => void>(() => {});
  useGlyphTrigger(strike, manualRef ? null : group);

  useEffect(() => {
    if (!group.current) return;
    const parts = Array.from(group.current.children, (node, index) => ({
      node,
      delay: stagger ? index * HANDOFF_MS : 0,
      pending: Infinity,
      start: -Infinity,
      pose: 0,
      from: 0,
      launch: 0,
      settle: 0,
    }));
    const clock = createGlyphClock();
    let frame = 0;
    let elapsed = 0;

    const reset = () => {
      for (const part of parts) {
        part.pose = 0;
        part.start = -Infinity;
        part.pending = Infinity;
        part.node.removeAttribute('transform');
      }
    };

    const tick = (now: number) => {
      frame = 0;
      elapsed = clock.read(now);
      if (!Number.isFinite(elapsed)) {
        reset();
        return;
      }
      let running = false;
      parts.forEach((part, index) => {
        // Keep an earlier swing running right up to this part’s own handoff. Freezing the
        // whole group on a second click would leave the last dot suspended for two beats.
        if (elapsed >= part.pending) {
          part.start = part.pending;
          part.pending = Infinity;
          part.from = part.pose;
          part.launch = LAUNCH * (1 - Math.max(0, part.from));
          part.settle = impulseSettle(SPRING, part.from, part.launch, SETTLE_THRESHOLD);
        } else if (Number.isFinite(part.pending)) running = true;
        const seconds = (elapsed - part.start) / 1000;
        if (seconds >= part.settle) {
          if (Number.isFinite(part.start)) {
            part.start = -Infinity;
            part.pose = 0;
            part.node.removeAttribute('transform');
          }
          return;
        }
        part.pose = swingAt(SPRING, part.from, part.launch, seconds);
        part.node.setAttribute('transform', transform(part.pose, index));
        running = true;
      });
      if (running) frame = requestAnimationFrame(tick);
    };

    strike.current = () => {
      if (!frame) {
        elapsed = 0;
        clock.start();
        frame = requestAnimationFrame(tick);
      }
      for (const part of parts) part.pending = Math.min(part.pending, elapsed + part.delay);
    };
    if (manualRef)
      manualRef.current = () => {
        if (glyphMotion()) strike.current();
      };
    return () => {
      if (manualRef) manualRef.current = null;
      if (frame) cancelAnimationFrame(frame);
      reset();
    };
  }, [manualRef, transform, stagger]);

  return group;
}

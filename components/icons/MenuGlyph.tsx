'use client';

import { useEffect, useRef } from 'react';
import { createGlyphClock } from './glyphClock';
import { SPRINGS, SPRING_MS, springEase } from '@/lib/spring';
import { HANDOFF_MS } from '@/lib/motionTokens';
import { useGlyphTrigger } from './rowGlyph';
import { SvgIcon, type IconProps } from './SvgIcon';

/** Material's `menu` as its three bars, top to bottom: each 18 wide and 2 tall, centred on x = 12. */
const BAR = { x: 3, width: 18, height: 2 };
const BARS = [{ y: 6 }, { y: 11 }, { y: 16 }];

/** How far each bar contracts: a little over half its length, about the glyph's centre. */
const CONTRACTED = 0.55;

const contract = springEase(SPRINGS.fastSpatial);
const expand = springEase(SPRINGS.defaultSpatial);
const followAt = 2 * HANDOFF_MS;

/**
 * The app bar's sidebar toggle. A click folds the three bars: each one contracts to a little over
 * half its length about the glyph's centre and then unfolds again, the top bar first and the other
 * two following it by the hand-off, so the fold runs down the icon instead of moving as one block.
 *
 * The two moves ride deliberately different clocks — the contraction is quick (`fastSpatial`) and
 * the unfolding slower (`defaultSpatial`), following two handoffs behind. Each bar keeps
 * moving through the others’ strikes rather than waiting at its interrupted length.
 */
export function MenuGlyph(props: IconProps) {
  const glyph = useRef<SVGGElement>(null);
  const strike = useRef<() => void>(() => {});
  useGlyphTrigger(strike, glyph);

  useEffect(() => {
    const node = glyph.current;
    if (!node) return;
    const bars = Array.from(node.children, (bar, index) => ({
      bar,
      delay: index * HANDOFF_MS,
      pending: Infinity,
      start: -Infinity,
      from: 1,
      length: 1,
    }));
    const clock = createGlyphClock();
    let frame = 0;
    let elapsed = 0;

    const tick = (now: number) => {
      frame = 0;
      elapsed = clock.read(now);
      let running = false;
      for (const part of bars) {
        if (Number.isFinite(elapsed) && elapsed >= part.pending) {
          part.start = part.pending;
          part.from = part.length;
          part.pending = Infinity;
        }
        const at = elapsed - part.start;
        if (at >= followAt + SPRING_MS.defaultSpatial) {
          if (Number.isFinite(part.start)) part.bar.removeAttribute('transform');
          part.start = -Infinity;
          if (!Number.isFinite(elapsed)) part.pending = Infinity;
          part.length = 1;
          if (Number.isFinite(elapsed) && Number.isFinite(part.pending)) running = true;
          continue;
        }
        const lead = contract(at / SPRING_MS.fastSpatial);
        const follow = expand((at - followAt) / SPRING_MS.defaultSpatial);
        part.length = part.from + (CONTRACTED - part.from) * lead + (1 - CONTRACTED) * follow;
        part.bar.setAttribute('transform', `translate(12 0) scale(${part.length.toFixed(4)} 1) translate(-12 0)`);
        running = true;
      }
      if (running) frame = requestAnimationFrame(tick);
    };

    strike.current = () => {
      if (!frame) {
        elapsed = 0;
        clock.start();
        frame = requestAnimationFrame(tick);
      }
      for (const part of bars) part.pending = Math.min(part.pending, elapsed + part.delay);
    };
    return () => {
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <SvgIcon {...props}>
      <g ref={glyph}>
        {BARS.map(({ y }) => (
          <rect key={y} x={BAR.x} y={y} width={BAR.width} height={BAR.height} />
        ))}
      </g>
    </SvgIcon>
  );
}

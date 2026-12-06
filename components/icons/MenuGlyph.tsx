'use client';

import { useEffect, useRef } from 'react';
import { glyphMotion, scaledMs } from '@/lib/appearance';
import { SHAPE_SPEC, SPRING_MS, springEase } from '@/lib/spring';
import { shapeFor } from '@/lib/springTiming';
import { HANDOFF_MS } from '@/lib/motionTokens';
import { SvgIcon, type IconProps } from './SvgIcon';

/** Material's `menu` as its three bars, top to bottom: each 18 wide and 2 tall, centred on x = 12. */
const BAR = { x: 3, width: 18, height: 2 };
const BARS = [{ y: 6 }, { y: 11 }, { y: 16 }];

/** How far each bar contracts: a little over half its length, about the glyph's centre. */
const CONTRACTED = 0.55;

/** How far into the contraction the unfolding begins, as a fraction of that move's duration. */
const FOLLOW_OVERLAP = 0.85;

const clamp01 = (value: number) => (value < 0 ? 0 : value > 1 ? 1 : value);

/**
 * The app bar's sidebar toggle. A click folds the three bars: each one contracts to a little over
 * half its length about the glyph's centre and then unfolds again, the top bar first and the other
 * two following it by the hand-off, so the fold runs down the icon instead of moving as one block.
 *
 * The two moves ride deliberately different clocks — the contraction is quick (`fastSpatial`) and
 * the unfolding slower (`defaultSpatial`), the second starting just before the first has settled,
 * which is what makes it read as a snap shut and a relaxed open without a dead beat between them.
 * A click landing mid-gesture continues from the length each bar is at, so a second press never
 * snaps the glyph back to rest. `glyphMotion()` — the gate this glyph asks directly, since it
 * wires its own listener rather than going through `useGlyphTrigger` — keeps 减弱 and 关闭 from
 * playing the fold at all.
 */
export function MenuGlyph(props: IconProps) {
  const glyph = useRef<SVGGElement>(null);

  useEffect(() => {
    const node = glyph.current;
    const control = node?.closest('a, button');
    if (!node || !control) return;
    const bars = Array.from(node.children) as SVGRectElement[];

    let frame = 0;
    let struckAt = 0;
    let handoff = 0;
    let contractMs = 0;
    let followAt = 0;
    let expandMs = 0;
    let contract: (progress: number) => number = (progress) => progress;
    let expand: (progress: number) => number = (progress) => progress;
    /* The length each bar started the gesture from, and the last one written. */
    const from = bars.map(() => 1);
    const scale = bars.map(() => 1);

    const write = (index: number, next: number) => {
      scale[index] = next;
      const bar = bars[index];
      bar.setAttribute('x', (BAR.x + (BAR.width * (1 - next)) / 2).toFixed(3));
      bar.setAttribute('width', (BAR.width * next).toFixed(3));
    };

    const tick = (now: number) => {
      frame = 0;
      const elapsed = now - struckAt;
      let running = false;
      bars.forEach((_, index) => {
        const at = elapsed - index * handoff;
        if (at < 0) {
          running = true;
          return;
        }
        if (at >= followAt + expandMs) {
          write(index, 1);
          return;
        }
        const lead = contract(clamp01(at / contractMs));
        const follow = expand(clamp01((at - followAt) / expandMs));
        write(index, from[index] + (CONTRACTED - from[index]) * lead + (1 - CONTRACTED) * follow);
        running = true;
      });
      if (running) frame = requestAnimationFrame(tick);
    };

    const strike = () => {
      // Tier and speed are read here, at the moment the motion starts, not when the glyph mounts.
      if (!glyphMotion()) return;
      contract = springEase(SHAPE_SPEC[shapeFor('fastSpatial', 'feedback')]);
      expand = springEase(SHAPE_SPEC[shapeFor('defaultSpatial', 'feedback')]);
      contractMs = scaledMs(SPRING_MS.fastSpatial, 'feedback');
      followAt = contractMs * FOLLOW_OVERLAP;
      expandMs = scaledMs(SPRING_MS.defaultSpatial, 'feedback');
      handoff = scaledMs(HANDOFF_MS, 'feedback');
      bars.forEach((_, index) => {
        from[index] = scale[index];
      });
      struckAt = performance.now();
      if (!frame) frame = requestAnimationFrame(tick);
    };

    control.addEventListener('click', strike);
    return () => {
      control.removeEventListener('click', strike);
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

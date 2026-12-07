'use client';

import { useEffect, useId, useRef } from 'react';
import { glyphMotion, scaledMs } from '@/lib/appearance';
import { sweepEase } from '@/lib/motionTokens';
import { SPRING_MS } from '@/lib/spring';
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

/**
 * The two sweeps, drawn upright in a frame turned about the glyph's centre so they cross the
 * shield on a diagonal. A bar's left edge runs from `START` to `END`: the shield fills the turned
 * frame from 0.5 to 23.5, so a bar parked at either end is clear of it.
 */
const SWEEP = { thin: 2.5, thick: 7, length: 44, angle: 25, start: -21, end: 38 };

/** Where the fill's window starts — far enough left that none of the shield is in it until the
 *  first sweep has crossed. */
const FILL_ORIGIN = -100;

/** Each sweep's pass, as fractions of the gesture's clock: the first sets off at once and leaves
 *  the solid behind it, the second follows and crosses what the first has filled. */
const PASS = { firstAt: 0, firstMs: 0.62, secondAt: 0.3, secondMs: 0.7 };

const leftAt = (progress: number) => SWEEP.start + (SWEEP.end - SWEEP.start) * progress;

/**
 * The drawer's 屏蔽组 glyph. The row's arrival sweeps the shield twice, both on a diagonal over the
 * gesture's `slowSpatial` clock: the first bar sweeps the shield solid, leaving the fill behind it
 * as it passes, and the second bar crosses what the first has filled as a hollow band — a hole in
 * the solid, never ink. The first bar is ink over the hollow where the fill has not reached, so it
 * reads as light across the whole glyph and inverts where it meets the fill. The shield itself does
 * not move.
 *
 * `filled` is the style the row asks for: outlined until the row is the page on screen, solid from
 * then on, and fading back to the outline when the row is left — after the sweeps have finished,
 * if they are still crossing. An arrival landing mid-gesture sends the bars again from the start
 * while the fill stays where it stands, so a second arrival never unfills the shield. 减弱 and
 * 关闭 play nothing: the glyph takes its row's style as it is.
 */
export function BlockGroupsGlyph({ filled = false, ...props }: IconProps & { filled?: boolean }) {
  const outlined = useRef<SVGGElement>(null);
  const solidLayer = useRef<SVGGElement>(null);
  const fill = useRef<SVGRectElement>(null);
  const rest = useRef<SVGRectElement>(null);
  const first = useRef<SVGRectElement>(null);
  const second = useRef<SVGRectElement>(null);
  const ink = useRef<SVGRectElement>(null);
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const strikeRef = useRef<() => void>(() => {});
  const { solid, solidNow, wanted, begin, markSolid, settle } = useSolidStyle(filled, outlined, solidLayer);
  useGlyphTrigger(strikeRef, outlined);

  useEffect(() => {
    const fillNode = fill.current;
    const restNode = rest.current;
    const firstNode = first.current;
    const secondNode = second.current;
    const inkNode = ink.current;
    if (!fillNode || !restNode || !firstNode || !secondNode || !inkNode) return;

    let frame = 0;
    let struckAt = 0;
    let passMs = 0;
    let firstProgress = 0;
    let secondProgress = 0;
    /* Where the fill's edge stands in the turned frame, and where this gesture picked it up. */
    let edge = SWEEP.start;
    let edgeFrom = SWEEP.start;

    const write = () => {
      const firstLeft = leftAt(firstProgress).toFixed(3);
      const secondLeft = leftAt(secondProgress).toFixed(3);
      firstNode.setAttribute('x', firstLeft);
      inkNode.setAttribute('x', firstLeft);
      secondNode.setAttribute('x', secondLeft);
      /* The fill ends at the first bar's trailing edge, and that bar's ink is hidden wherever the
         fill has reached — the same window twice. */
      const width = (edge - FILL_ORIGIN).toFixed(3);
      fillNode.setAttribute('width', width);
      restNode.setAttribute('width', width);
    };

    const tick = (now: number) => {
      frame = 0;
      const elapsed = now - struckAt;
      if (elapsed < passMs) {
        const clock = elapsed / passMs;
        firstProgress = sweepEase(clamp01((clock - PASS.firstAt) / PASS.firstMs));
        secondProgress = sweepEase(clamp01((clock - PASS.secondAt) / PASS.secondMs));
        /* The fill never retreats: a second arrival sends the bars again from the start, and the
           fill waits for the first one to catch up with where it already stands. */
        edge = Math.max(edgeFrom, leftAt(firstProgress));
        write();
        frame = requestAnimationFrame(tick);
        return;
      }
      /* Both bars have crossed and the fill has reached the far side: the row's state — which may
         have changed while they crossed — decides whether the solid stays. */
      firstProgress = 1;
      secondProgress = 1;
      edge = SWEEP.end;
      write();
      markSolid();
      settle();
    };

    const strike = () => {
      // Tier and speed are read here, at the moment the motion starts, not when the glyph mounts.
      if (!glyphMotion()) return;
      begin();
      passMs = scaledMs(SPRING_MS.slowSpatial, 'feedback');
      /* An idle glyph is whatever its markup shows — the row may have changed style since the last
         gesture — so the cached edge is only trusted while a gesture is still running. */
      if (!frame) edge = solidNow.current ? SWEEP.end : SWEEP.start;
      edgeFrom = edge;
      struckAt = performance.now();
      if (!frame) frame = requestAnimationFrame(tick);
    };

    strikeRef.current = strike;
    return () => {
      if (frame) cancelAnimationFrame(frame);
    };
  }, [begin, markSolid, settle, solidNow, wanted]);

  /* A solid glyph is filled across; an outlined one has no fill, and both bars rest off the
     shield. */
  const filledWidth = solid ? SWEEP.end - FILL_ORIGIN : 0;
  const turn = `rotate(${SWEEP.angle} 12 12)`;
  const bar = { y: 12 - SWEEP.length / 2, height: SWEEP.length, transform: turn };
  const window = { ...bar, x: FILL_ORIGIN, width: filledWidth };

  return (
    <SvgIcon {...props}>
      <defs>
        <clipPath id={`block-groups-glyph-fill-${id}`}>
          <rect ref={fill} {...window} />
        </clipPath>
        <clipPath id={`block-groups-glyph-shield-${id}`}>
          <path d={SILHOUETTE} />
        </clipPath>
        {/* Where a sweep passes, the solid is taken away: the bar is a hole in it. The second bar
            is never anything else — it crosses what the first has already filled. */}
        <mask id={`block-groups-glyph-hole-${id}`} maskUnits="userSpaceOnUse" x={0} y={0} width={24} height={24}>
          <rect width={24} height={24} fill="#fff" />
          <rect ref={first} {...bar} x={SWEEP.start} width={SWEEP.thin} fill="#000" />
          <rect ref={second} {...bar} x={SWEEP.start} width={SWEEP.thick} fill="#000" />
        </mask>
        {/* Where the solid has not reached, the first bar is ink: a solid face over the hollow. */}
        <mask id={`block-groups-glyph-rest-${id}`} maskUnits="userSpaceOnUse" x={0} y={0} width={24} height={24}>
          <rect width={24} height={24} fill="#fff" />
          <rect ref={rest} {...window} fill="#000" />
        </mask>
      </defs>
      <g ref={outlined}>
        <path d={OUTLINE} />
      </g>
      <g ref={solidLayer}>
        <path d={SOLID} clipPath={`url(#block-groups-glyph-fill-${id})`} mask={`url(#block-groups-glyph-hole-${id})`} />
      </g>
      <g clipPath={`url(#block-groups-glyph-shield-${id})`} mask={`url(#block-groups-glyph-rest-${id})`}>
        <rect ref={ink} {...bar} x={SWEEP.start} width={SWEEP.thin} />
      </g>
    </SvgIcon>
  );
}

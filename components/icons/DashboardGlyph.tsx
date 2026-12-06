'use client';

import { useEffect, useRef } from 'react';
import { motionTier, scaledMs } from '@/lib/appearance';
import { SHAPE_SPEC, SPRING_MS, springEase } from '@/lib/spring';
import { shapeFor } from '@/lib/springTiming';
import { clamp01 } from '@/lib/utils';
import { SvgIcon, type IconProps } from './SvgIcon';
import { useGlyphTrigger } from './rowGlyph';
import { useSolidStyle } from './useSolidStyle';

/**
 * Material's `dashboard`, as the two styles the row asks for: the outlined one, which draws each of
 * its four blocks as a frame with the window inside it left hollow, and the solid one, which is the
 * same four rectangles filled in.
 */
const OUTLINE =
  'M19 5v2h-4V5zM9 5v6H5V5zm10 8v6h-4v-6zM9 17v2H5v-2zM21 3h-8v6h8zM11 3H3v10h8zm10 8h-8v10h8zm-10 4H3v6h8z';
const SOLID = 'M3 13h8V3H3zm0 8h8v-6H3zm10 0h8V11h-8zm0-18v6h8V3z';

/** How thick a block's walls are: its window is the block inset by this much on every side. */
const WALL = 2;

/**
 * The four blocks: the column's fixed left and right edges, the block's own top and bottom at rest,
 * the edge the gesture moves and how far it travels (negative is up), and the way the block's inner
 * plane extends — the way that edge moves. Both blocks of a column move together, so the seam
 * between them keeps its width and the glyph keeps its bounds: only the heights trade.
 */
const BLOCKS = [
  { x0: 3, x1: 11, top: 3, bottom: 13, moves: 'bottom', travel: -4, extend: -1 },
  { x0: 13, x1: 21, top: 3, bottom: 9, moves: 'bottom', travel: 4, extend: 1 },
  { x0: 3, x1: 11, top: 15, bottom: 21, moves: 'top', travel: -4, extend: -1 },
  { x0: 13, x1: 21, top: 11, bottom: 21, moves: 'top', travel: 4, extend: 1 },
] as const;

/** How far into the swap the blocks come back, as a fraction of that move's duration. */
const FOLLOW_OVERLAP = 0.85;

const n = (value: number) => value.toFixed(3);

/** A block's top and bottom once the gesture has travelled `shift` of the way to the trade. */
function bounds(block: (typeof BLOCKS)[number], shift: number) {
  const travel = block.travel * shift;
  return {
    top: block.moves === 'top' ? block.top + travel : block.top,
    bottom: block.moves === 'bottom' ? block.bottom + travel : block.bottom,
  };
}

/** The outlined style at a shift: each block's rectangle wound one way and its window the other, as
 *  the original path does, so the nonzero fill leaves the window hollow. */
function framesPath(shift: number) {
  return BLOCKS.map((block) => {
    const { top, bottom } = bounds(block, shift);
    const windowTop = top + WALL;
    const windowBottom = bottom - WALL;
    return (
      `M${n(block.x1)} ${n(top)}H${n(block.x0)}V${n(bottom)}H${n(block.x1)}z` +
      `M${n(block.x1 - WALL)} ${n(windowTop)}V${n(windowBottom)}H${n(block.x0 + WALL)}V${n(windowTop)}z`
    );
  }).join('');
}

/** The solid style at a shift, with the fill `fill` of the way across: each block's inner plane
 *  starts on the wall it comes from and extends the way the block's own edge moves — across the
 *  window and on to the far wall — until the block is solid. A plane never leaves its block, so the
 *  spread's overshoot is taken off. */
function planesPath(shift: number, fill: number) {
  const amount = clamp01(fill);
  return BLOCKS.map((block) => {
    const { top, bottom } = bounds(block, shift);
    const from = block.extend < 0 ? bottom - WALL : top + WALL;
    const to = block.extend < 0 ? top : bottom;
    const lead = from + (to - from) * amount;
    const y0 = block.extend < 0 ? lead : top;
    const y1 = block.extend < 0 ? bottom : lead;
    return `M${n(block.x0)} ${n(y0)}H${n(block.x1)}V${n(y1)}H${n(block.x0)}z`;
  }).join('');
}

/**
 * The drawer's 管理面板 glyph. The row's arrival trades the blocks' heights: the two short ones —
 * upper right and lower left — lengthen, the two long ones — upper left and lower right — shorten,
 * each column's seam sliding as one so the gaps and the glyph's own bounds keep still, and both come
 * back, two moves on `fastSpatial`, the second starting just before the first has settled. While
 * they trade, each block's inner plane extends the way its own edge moves, from the wall it stands
 * on across its window until the block is the solid one, a spread on `defaultSpatial`.
 *
 * `filled` is the style the row asks for: outlined until the row is the page on screen, solid from
 * then on, and fading back to the outline when the row is left — after the gesture has finished, if
 * one is still running. An arrival landing mid-gesture continues from where the blocks and the fill
 * are, so a second arrival never snaps the glyph back to rest; a solid glyph only replays the trade.
 * Reduced motion keeps every move and drops their overshoot; the off tier does not move the glyph
 * at all.
 */
export function DashboardGlyph({ filled = false, ...props }: IconProps & { filled?: boolean }) {
  const frames = useRef<SVGPathElement>(null);
  const blocks = useRef<SVGPathElement>(null);
  const outlined = useRef<SVGGElement>(null);
  const solidLayer = useRef<SVGGElement>(null);
  const strikeRef = useRef<() => void>(() => {});
  const { solid, solidNow, wanted, begin, markSolid, settle } = useSolidStyle(filled, outlined, solidLayer);
  useGlyphTrigger(strikeRef, frames);

  useEffect(() => {
    const framesNode = frames.current;
    const blocksNode = blocks.current;
    if (!framesNode || !blocksNode) return;

    let frame = 0;
    let struckAt = 0;
    let swapMs = 0;
    let fillMs = 0;
    let swapEase: (progress: number) => number = (progress) => progress;
    let fillEase: (progress: number) => number = (progress) => progress;
    /* How far the heights have traded, and where this gesture started. */
    let shift = 0;
    let shiftFrom = 0;
    /* How far the inner planes have spread, and where this gesture started. */
    let fillNow = 0;
    let fillFrom = 0;

    const write = () => {
      framesNode.setAttribute('d', framesPath(shift));
      blocksNode.setAttribute('d', planesPath(shift, fillNow));
    };

    const tick = (now: number) => {
      frame = 0;
      const elapsed = now - struckAt;
      const followAt = swapMs * FOLLOW_OVERLAP;
      let running = false;
      if (elapsed < followAt + swapMs) {
        const lead = swapEase(clamp01(elapsed / swapMs));
        const follow = swapEase(clamp01((elapsed - followAt) / swapMs));
        shift = shiftFrom + (1 - shiftFrom) * lead - follow;
        running = true;
      } else {
        shift = 0;
      }
      if (elapsed < fillMs) {
        fillNow = fillFrom + (1 - fillFrom) * fillEase(clamp01(elapsed / fillMs));
        running = true;
      } else {
        fillNow = 1;
      }
      if (running) {
        write();
        frame = requestAnimationFrame(tick);
        return;
      }
      /* Everything is over: the blocks are back on the heights their markup draws and the planes
         have covered them, and the row's state — which may have changed while the gesture ran —
         decides whether the solid stays. A solid the row has left fades out rather than cutting. */
      shift = 0;
      fillNow = 1;
      write();
      markSolid();
      settle();
    };

    const strike = () => {
      // Tier and speed are read here, at the moment the motion starts, not when the glyph mounts.
      if (motionTier('feedback') === 'off') return;
      begin();
      swapEase = springEase(SHAPE_SPEC[shapeFor('fastSpatial', 'feedback')]);
      fillEase = springEase(SHAPE_SPEC[shapeFor('defaultSpatial', 'feedback')]);
      swapMs = scaledMs(SPRING_MS.fastSpatial, 'feedback');
      fillMs = scaledMs(SPRING_MS.defaultSpatial, 'feedback');
      /* An idle glyph is whatever its markup shows — the row may have changed style since the last
         gesture — so the cached pose is only trusted while a gesture is still running. */
      if (!frame) {
        shift = 0;
        fillNow = solidNow.current ? 1 : 0;
      }
      shiftFrom = shift;
      fillFrom = fillNow;
      struckAt = performance.now();
      if (!frame) frame = requestAnimationFrame(tick);
    };

    strikeRef.current = strike;
    return () => {
      if (frame) cancelAnimationFrame(frame);
    };
  }, [begin, markSolid, settle, solidNow, wanted]);

  return (
    <SvgIcon {...props}>
      <g ref={outlined}>
        <path ref={frames} d={OUTLINE} />
      </g>
      <g ref={solidLayer}>
        <path ref={blocks} d={solid ? SOLID : ''} />
      </g>
    </SvgIcon>
  );
}

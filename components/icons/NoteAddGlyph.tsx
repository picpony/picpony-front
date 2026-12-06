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
 * Material's `note_add`, as the parts the gesture moves: the page, the hollow the outlined glyph
 * leaves in it, the plus both glyphs share, and the folded corner the filled one leaves empty.
 */
const SILHOUETTE = 'M14 2H6c-1.1 0-2 .9-2 2v16c0 1.1.89 2 1.99 2H18c1.1 0 2-.9 2-2V8z';
const HOLLOW = 'M18 20H6V4h7v5h5z';
const PLUS = 'M13 11h-2v3H8v2h3v3h2v-3h3v-2h-3z';
const FOLD = 'M13 3.5V9h5.5z';

/** The plus's own centre: what it grows and turns about. */
const PLUS_CENTRE = { x: 12, y: 15 };

/** How far the plus has to grow before its arms cover the whole page. */
const COVERING = 14;

/** The quarter turn the plus inside arrives through; a plus looks the same every quarter, so the
 *  gesture can start a quarter out without a visible jump. */
const TURN = -90;

/** How far into the growth the plus inside begins, as a fraction of that move's duration. */
const FOLLOW_OVERLAP = 0.6;

function plusPose(scale: number, angle: number) {
  return `translate(${PLUS_CENTRE.x} ${PLUS_CENTRE.y}) rotate(${angle.toFixed(2)}) scale(${scale.toFixed(4)}) translate(${-PLUS_CENTRE.x} ${-PLUS_CENTRE.y})`;
}

/**
 * The drawer's 发布帖子 glyph. The row's arrival makes the plus grow until its arms cover the whole
 * page — the icon is solid for a moment — and then a plus opens inside it from nothing, turning a
 * quarter as it grows into the hole the filled glyph has. Both moves ride `defaultSpatial`, the
 * second starting while the first is still settling: a faster role covers the page in three frames,
 * which reads as a blink rather than as a plus growing.
 *
 * `filled` is the style the row asks for: outlined until the row is the page on screen, solid from
 * then on, and fading back to the outline when the row is left — after the gesture has finished, if
 * one is still running. A solid glyph has nothing left to fill, so an arrival on it replays only the
 * turn. An arrival landing mid-gesture continues from where the plus and its turn are, so a second
 * arrival never snaps the glyph back to rest. Reduced motion keeps every move and drops their
 * overshoot; the off tier does not move the glyph at all.
 */
export function NoteAddGlyph({ filled = false, ...props }: IconProps & { filled?: boolean }) {
  const fillPlus = useRef<SVGPathElement>(null);
  const restPlus = useRef<SVGPathElement>(null);
  const holePlus = useRef<SVGPathElement>(null);
  const outlined = useRef<SVGGElement>(null);
  const solidLayer = useRef<SVGGElement>(null);
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const filling = useRef(false);
  const strikeRef = useRef<() => void>(() => {});
  const { solid, solidNow, wanted, begin, markSolid, settle } = useSolidStyle(filled, outlined, solidLayer, (open) =>
    restPlus.current?.setAttribute('transform', plusPose(open ? 1 : COVERING, 0)),
  );
  useGlyphTrigger(strikeRef, fillPlus);

  useEffect(() => {
    const fillNode = fillPlus.current;
    const restNode = restPlus.current;
    const holeNode = holePlus.current;
    if (!fillNode || !restNode || !holeNode) return;

    let frame = 0;
    let struckAt = 0;
    let growMs = 0;
    let holeAt = 0;
    let holeMs = 0;
    let grow: (progress: number) => number = (progress) => progress;
    let open: (progress: number) => number = (progress) => progress;
    /* How far the plus has grown over the page, how far the plus inside has come, and how much of
       its turn is left — and where each started this gesture from. */
    let covered = wanted.current ? 1 : 0;
    let coveredFrom = 0;
    let hole = wanted.current ? 1 : 0;
    let holeFrom = 0;
    let turn = 1;

    const write = () => {
      const pose = plusPose(1 + (COVERING - 1) * covered, 0);
      fillNode.setAttribute('transform', pose);
      restNode.setAttribute('transform', pose);
      holeNode.setAttribute('transform', plusPose(hole, TURN * (1 - turn)));
    };

    const tick = (now: number) => {
      frame = 0;
      const elapsed = now - struckAt;
      let running = false;
      if (elapsed < growMs) {
        covered = coveredFrom + (1 - coveredFrom) * grow(clamp01(elapsed / growMs));
        running = true;
      } else {
        covered = 1;
      }
      if (now < holeAt + holeMs) {
        const progress = open(clamp01((now - holeAt) / holeMs));
        hole = holeFrom + (1 - holeFrom) * progress;
        turn = progress;
        running = true;
      } else {
        hole = 1;
        turn = 1;
      }
      if (filling.current && covered >= 1 && hole >= 1 && turn >= 1) {
        filling.current = false;
        markSolid();
      }
      if (running) {
        write();
        frame = requestAnimationFrame(tick);
        return;
      }
      /* Everything is over: the glyph goes back to the pose its markup draws — the filled one where
         the fill arrived — and the row's state, which may have changed while the gesture ran,
         decides whether it stays: a solid the row has left fades out rather than cutting. */
      const full = wanted.current || covered >= 1;
      covered = full ? 1 : 0;
      hole = full ? 1 : 0;
      turn = 1;
      write();
      settle();
    };

    const strike = () => {
      // Tier and speed are read here, at the moment the motion starts, not when the glyph mounts.
      if (motionTier('feedback') === 'off') return;
      begin();
      grow = springEase(SHAPE_SPEC[shapeFor('defaultSpatial', 'feedback')]);
      open = springEase(SHAPE_SPEC[shapeFor('defaultSpatial', 'feedback')]);
      growMs = scaledMs(SPRING_MS.defaultSpatial, 'feedback');
      holeMs = scaledMs(SPRING_MS.defaultSpatial, 'feedback');
      /* An idle glyph is whatever its markup shows — the row may have changed style since the last
         gesture — so the cached pose is only trusted while a gesture is still running. */
      if (!frame) {
        covered = solidNow.current ? 1 : 0;
        hole = solidNow.current ? 1 : 0;
        turn = 1;
      }
      coveredFrom = covered;
      holeFrom = hole;
      struckAt = performance.now();
      /* The plus inside opens while the plus over the page is still growing; a solid glyph has
         nothing to cover, so it only turns. */
      if (covered < 1 || hole < 1) {
        holeAt = struckAt + growMs * FOLLOW_OVERLAP;
        filling.current = true;
      } else {
        holeAt = struckAt;
      }
      if (!frame) frame = requestAnimationFrame(tick);
    };

    strikeRef.current = strike;
    return () => {
      if (frame) cancelAnimationFrame(frame);
    };
  }, [begin, markSolid, settle, solidNow, wanted]);

  const fillPose = plusPose(solid ? COVERING : 1, 0);
  const holePose = plusPose(solid ? 1 : 0, solid ? 0 : TURN);

  return (
    <SvgIcon {...props}>
      <defs>
        {/* What the fill is: the plus grown over the page, less the plus inside it and the corner. */}
        <mask id={`note-add-fill-${id}`} maskUnits="userSpaceOnUse" x={0} y={0} width={24} height={24}>
          <path ref={fillPlus} d={PLUS} fill="#fff" transform={fillPose} />
          <path ref={holePlus} d={PLUS} fill="#000" transform={holePose} />
          <path d={FOLD} fill="#000" />
        </mask>
        {/* What the fill has not reached: the page's own outline stays until the plus covers it. */}
        <mask id={`note-add-rest-${id}`} maskUnits="userSpaceOnUse" x={0} y={0} width={24} height={24}>
          <rect width={24} height={24} fill="#fff" />
          <path ref={restPlus} d={PLUS} fill="#000" transform={fillPose} />
        </mask>
      </defs>
      <g ref={outlined}>
        <g mask={`url(#note-add-rest-${id})`}>
          <path d={SILHOUETTE + HOLLOW} />
        </g>
      </g>
      <g ref={solidLayer}>
        <path d={SILHOUETTE} mask={`url(#note-add-fill-${id})`} />
      </g>
    </SvgIcon>
  );
}

'use client';

import { useEffect, useId, useRef } from 'react';
import { glyphMotion, scaledMs } from '@/lib/appearance';
import { SHAPE_SPEC, SPRING_MS, springEase } from '@/lib/spring';
import { shapeFor } from '@/lib/springTiming';
import { clamp01 } from '@/lib/utils';
import { launchedEase, launchFor } from './launchedSpring';
import { SvgIcon, type IconProps } from './SvgIcon';
import { useGlyphTrigger } from './rowGlyph';
import { useSolidStyle } from './useSolidStyle';

/**
 * Material's `note_add`, as the two styles the row asks for: the outlined page, which draws its own
 * outline and leaves the inside hollow with the plus in ink, and the solid one, which fills the page
 * and leaves the plus a hole and the folded corner empty.
 */
const SILHOUETTE = 'M14 2H6c-1.1 0-2 .9-2 2v16c0 1.1.89 2 1.99 2H18c1.1 0 2-.9 2-2V8z';
const HOLLOW = 'M18 20H6V4h7v5h5z';
const PLUS = 'M13 11h-2v3H8v2h3v3h2v-3h3v-2h-3z';
const FOLD = 'M13 3.5V9h5.5z';

/** The plus's own centre: what it turns about, in both styles — ink in one, a hole in the other. */
const PLUS_CENTRE = { x: 12, y: 15 };

/** One full turn, in degrees, clockwise. */
const TURN = 360;

/** The fill's circle: it opens from the floor of the hollow the outlined glyph leaves in the page
 *  and reaches the whole silhouette from there, the far top corner being the last thing it takes
 *  in. */
const FILL = { x: 12, y: 20, radius: 20 };

/** What the fill has not reached, as an even-odd path: the whole box minus the fill's circle. */
function restPath(radius: number) {
  const r = radius.toFixed(3);
  const span = (radius * 2).toFixed(3);
  return `M0 0h24v24H0zM${(FILL.x - radius).toFixed(3)} ${FILL.y}a${r} ${r} 0 1 0 ${span} 0a${r} ${r} 0 1 0 -${span} 0z`;
}

/**
 * The drawer's 发布帖子 glyph. The row's arrival turns the plus a full circle about its own centre on
 * `slowSpatial`, launched at the rate where that spring stops accelerating — the same turn the
 * history ring and the gear make — and while it turns the page fills: a circle opens from the floor
 * of the hollow the outlined glyph leaves in it and spreads on `defaultSpatial` until the glyph is
 * the solid one. The page itself keeps still; the plus is ink where the fill has not reached and a
 * hole where it has.
 *
 * `filled` is the style the row asks for: outlined until the row is the page on screen, solid from
 * then on, and fading back to the outline when the row is left — after the gesture has finished, if
 * one is still running. A solid glyph has nothing left to fill, so an arrival on it replays only the
 * turn. An arrival landing mid-gesture carries on round from the angle the plus is at and from where
 * the fill is. 减弱 and 关闭 play nothing: the glyph takes its row's style as it is.
 */
export function NoteAddGlyph({ filled = false, ...props }: IconProps & { filled?: boolean }) {
  const plus = useRef<SVGPathElement>(null);
  const hole = useRef<SVGPathElement>(null);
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
  useGlyphTrigger(strikeRef, plus);

  useEffect(() => {
    const plusNode = plus.current;
    const holeNode = hole.current;
    const spreadNode = spread.current;
    const restNode = rest.current;
    if (!plusNode || !holeNode || !spreadNode || !restNode) return;

    let frame = 0;
    let struckAt = 0;
    let turnMs = 0;
    let fillMs = 0;
    let turn: (progress: number) => number = (progress) => progress;
    let fill: (progress: number) => number = (progress) => progress;
    /* The angle the gesture started from, the one it ends on, and the last one written. */
    let from = 0;
    let to = 0;
    let angle = 0;
    /* How far the fill has spread, and where this gesture started. */
    let spreadNow = 0;
    let spreadFrom = 0;

    const write = () => {
      const pose = `rotate(${angle.toFixed(3)} ${PLUS_CENTRE.x} ${PLUS_CENTRE.y})`;
      plusNode.setAttribute('transform', pose);
      holeNode.setAttribute('transform', pose);
      const radius = FILL.radius * spreadNow;
      spreadNode.setAttribute('r', radius.toFixed(3));
      restNode.setAttribute('d', restPath(radius));
    };

    const tick = (now: number) => {
      frame = 0;
      const elapsed = now - struckAt;
      let running = false;
      if (elapsed < turnMs) {
        angle = from + (to - from) * turn(clamp01(elapsed / turnMs));
        running = true;
      } else {
        angle = to;
      }
      if (elapsed < fillMs) {
        spreadNow = spreadFrom + (1 - spreadFrom) * fill(clamp01(elapsed / fillMs));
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
      /* Everything is over: the plus is back on a whole turn, which is the pose the markup draws,
         and the row's state — which may have changed while the gesture ran — decides whether the
         solid stays. A solid the row has left fades out rather than cutting. */
      filling.current = false;
      angle = 0;
      spreadNow = wanted.current || spreadNow >= 1 ? 1 : 0;
      write();
      settle();
    };

    const strike = () => {
      // Tier and speed are read here, at the moment the motion starts, not when the glyph mounts.
      if (!glyphMotion()) return;
      begin();
      const shape = SHAPE_SPEC[shapeFor('slowSpatial', 'feedback')];
      turn = launchedEase(shape, launchFor(shape));
      turnMs = scaledMs(SPRING_MS.slowSpatial, 'feedback');
      fill = springEase(SHAPE_SPEC[shapeFor('defaultSpatial', 'feedback')]);
      fillMs = scaledMs(SPRING_MS.defaultSpatial, 'feedback');
      /* An idle glyph is whatever its markup shows — the row may have changed style since the last
         gesture — so the cached pose is only trusted while a gesture is still running. */
      if (!frame) {
        angle = 0;
        spreadNow = solidNow.current ? 1 : 0;
      }
      from = angle;
      /* A full turn from wherever the plus is, ending on a pose it rests at — an arrival that lands
         mid-turn carries on round instead of snapping back. */
      to = Math.ceil(from / TURN) * TURN + TURN;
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
        <clipPath id={`note-add-fill-${id}`}>
          <circle ref={spread} cx={FILL.x} cy={FILL.y} r={radius} />
        </clipPath>
        <clipPath id={`note-add-rest-${id}`}>
          <path ref={rest} clipRule="evenodd" d={restPath(radius)} />
        </clipPath>
        {/* What the solid glyph is: the page, less the plus it leaves a hole for and the folded corner. */}
        <mask id={`note-add-solid-${id}`} maskUnits="userSpaceOnUse" x={0} y={0} width={24} height={24}>
          <rect width={24} height={24} fill="#fff" />
          <path ref={hole} d={PLUS} fill="#000" />
          <path d={FOLD} fill="#000" />
        </mask>
      </defs>
      <g ref={outlined} clipPath={`url(#note-add-rest-${id})`}>
        <path d={SILHOUETTE + HOLLOW} />
        <path ref={plus} d={PLUS} />
      </g>
      <g ref={solidLayer}>
        <path d={SILHOUETTE} mask={`url(#note-add-solid-${id})`} clipPath={`url(#note-add-fill-${id})`} />
      </g>
    </SvgIcon>
  );
}

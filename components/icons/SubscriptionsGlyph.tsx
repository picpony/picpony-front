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
 * Material's `subscriptions`, as the parts the fill tells apart: the two bars on top, which both
 * styles share, and the box under them in each style. Material ships one path for both styles, so
 * the solid one is drawn here: the box filled, with the play mark cut out of it instead of inked
 * on it.
 */
const BARS = 'M4 6h16v2H4zM6 2h12v2H6z';
const BOX = 'M20 10H4c-1.1 0-2 .9-2 2v8c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2v-8c0-1.1-.9-2-2-2z';
const BOX_FRAME = BOX + 'M20 20H4v-8h16z';
const PLAY = 'M10 12.73v6.53L16 16z';

/** The play mark's own centre: what it turns about, in both styles — ink in one, a hole in the other. */
const PLAY_CENTRE = { x: 12, y: 16 };

/** One full turn, in degrees, clockwise. */
const TURN = 360;

/** The fill's circle: it opens from the top of the box's inside, under the bars. */
const FILL = { x: 12, y: 12, radius: 15 };

/** What the fill has not reached, as an even-odd path: the whole box minus the fill's circle. */
function restPath(radius: number) {
  const r = radius.toFixed(3);
  const span = (radius * 2).toFixed(3);
  return `M0 0h24v24H0zM${(FILL.x - radius).toFixed(3)} ${FILL.y}a${r} ${r} 0 1 0 ${span} 0a${r} ${r} 0 1 0 -${span} 0z`;
}

/**
 * The drawer's 标签订阅 glyph. The row's arrival turns the play mark a full circle about its own
 * centre on `slowSpatial`, launched at the rate where that spring stops accelerating — the same
 * turn the publish plus, the history ring and the gear make — and while it turns the box fills: a
 * circle opens from the top of its inside and spreads on `defaultSpatial` until the box is the
 * solid one. The box and the two bars on top keep still; the play mark is ink where the fill has
 * not reached and a hole where it has, so the two styles are one mark the whole way.
 *
 * `filled` is the style the row asks for: outlined until the row is the page on screen, solid from
 * then on, and fading back to the outline when the row is left — after the gesture has finished, if
 * one is still running. A solid glyph has nothing left to fill, so an arrival on it replays only the
 * turn. An arrival landing mid-gesture carries on round from the angle the mark is at and from
 * where the fill is. 减弱 and 关闭 play nothing: the glyph takes its row's style as it is.
 */
export function SubscriptionsGlyph({ filled = false, ...props }: IconProps & { filled?: boolean }) {
  const play = useRef<SVGPathElement>(null);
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
  useGlyphTrigger(strikeRef, play);

  useEffect(() => {
    const playNode = play.current;
    const holeNode = hole.current;
    const spreadNode = spread.current;
    const restNode = rest.current;
    if (!playNode || !holeNode || !spreadNode || !restNode) return;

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
      const pose = `rotate(${angle.toFixed(3)} ${PLAY_CENTRE.x} ${PLAY_CENTRE.y})`;
      playNode.setAttribute('transform', pose);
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
      /* Everything is over: the mark is back on a whole turn, which is the pose the markup draws,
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
      /* A full turn from wherever the mark is, ending on a pose it rests at — an arrival that lands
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
        <clipPath id={`subscriptions-glyph-fill-${id}`}>
          <circle ref={spread} cx={FILL.x} cy={FILL.y} r={radius} />
        </clipPath>
        <clipPath id={`subscriptions-glyph-rest-${id}`}>
          <path ref={rest} clipRule="evenodd" d={restPath(radius)} />
        </clipPath>
        {/* What the solid glyph is: the box, less the play mark it leaves a hole for. */}
        <mask id={`subscriptions-glyph-solid-${id}`} maskUnits="userSpaceOnUse" x={0} y={0} width={24} height={24}>
          <rect width={24} height={24} fill="#fff" />
          <path ref={hole} d={PLAY} fill="#000" />
        </mask>
      </defs>
      <path d={BARS} />
      <g ref={outlined} clipPath={`url(#subscriptions-glyph-rest-${id})`}>
        <path d={BOX_FRAME} />
        <path ref={play} d={PLAY} />
      </g>
      <g ref={solidLayer}>
        <path
          d={BOX}
          mask={`url(#subscriptions-glyph-solid-${id})`}
          clipPath={`url(#subscriptions-glyph-fill-${id})`}
        />
      </g>
    </SvgIcon>
  );
}

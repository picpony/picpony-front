'use client';

import { useEffect, useId, useRef } from 'react';
import { motionTier, scaledMs } from '@/lib/appearance';
import { SHAPE_SPEC, SPRING_MS, springEase } from '@/lib/spring';
import { shapeFor } from '@/lib/springTiming';
import { clamp01 } from '@/lib/utils';
import { launchedEase, launchFor } from './launchedSpring';
import { SvgIcon, type IconProps } from './SvgIcon';
import { useGlyphTrigger } from './rowGlyph';
import { useSolidStyle } from './useSolidStyle';

/**
 * Material's `settings`, as the two styles the row asks for: the outlined gear, which draws its own
 * rim and leaves a ring hollow at the hub, and the solid one, which is a plainer body with the hub
 * left open. Both are the original paths, so the two styles differ in more than the fill.
 */
const OUTLINE =
  'M19.43 12.98c.04-.32.07-.64.07-.98s-.03-.66-.07-.98l2.11-1.65c.19-.15.24-.42.12-.64l-2-3.46a.5.5 0 0 0-.61-.22l-2.49 1c-.52-.4-1.08-.73-1.69-.98l-.38-2.65A.49.49 0 0 0 14 2h-4c-.25 0-.46.18-.49.42l-.38 2.65c-.61.25-1.17.59-1.69.98l-2.49-1a.6.6 0 0 0-.18-.03c-.17 0-.34.09-.43.25l-2 3.46c-.13.22-.07.49.12.64l2.11 1.65c-.04.32-.07.65-.07.98s.03.66.07.98l-2.11 1.65c-.19.15-.24.42-.12.64l2 3.46a.5.5 0 0 0 .61.22l2.49-1c.52.4 1.08.73 1.69.98l.38 2.65c.03.24.24.42.49.42h4c.25 0 .46-.18.49-.42l.38-2.65c.61-.25 1.17-.59 1.69-.98l2.49 1q.09.03.18.03c.17 0 .34-.09.43-.25l2-3.46c.12-.22.07-.49-.12-.64zm-1.98-1.71c.04.31.05.52.05.73s-.02.43-.05.73l-.14 1.13.89.7 1.08.84-.7 1.21-1.27-.51-1.04-.42-.9.68c-.43.32-.84.56-1.25.73l-1.06.43-.16 1.13-.2 1.35h-1.4l-.19-1.35-.16-1.13-1.06-.43c-.43-.18-.83-.41-1.23-.71l-.91-.7-1.06.43-1.27.51-.7-1.21 1.08-.84.89-.7-.14-1.13c-.03-.31-.05-.54-.05-.74s.02-.43.05-.73l.14-1.13-.89-.7-1.08-.84.7-1.21 1.27.51 1.04.42.9-.68c.43-.32.84-.56 1.25-.73l1.06-.43.16-1.13.2-1.35h1.39l.19 1.35.16 1.13 1.06.43c.43.18.83.41 1.23.71l.91.7 1.06-.43 1.27-.51.7 1.21-1.07.85-.89.7zM12 8c-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4-1.79-4-4-4m0 6c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2';
const SOLID =
  'M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.49.49 0 0 0-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54a.484.484 0 0 0-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6';

/** The gear's own centre: what it turns about, and where the fill opens from. */
const CENTRE = { x: 12, y: 12 };

/** One full turn, in degrees, clockwise. */
const TURN = 360;

/** The fill's circle: it opens from the hub and reaches the whole gear from there. */
const FILL = { x: 12, y: 12, radius: 11 };

/** What the fill has not reached, as an even-odd path: the whole box minus the fill's circle. */
function restPath(radius: number) {
  const r = radius.toFixed(3);
  const span = (radius * 2).toFixed(3);
  return `M0 0h24v24H0zM${(FILL.x - radius).toFixed(3)} ${FILL.y}a${r} ${r} 0 1 0 ${span} 0a${r} ${r} 0 1 0 -${span} 0z`;
}

/**
 * The drawer's 设置 glyph. The row's arrival turns the gear a full circle on `slowSpatial`, launched
 * at the rate where that spring stops accelerating — the same turn the history ring makes, so the
 * two glyphs keep one clock — and while it turns the hub fills: a circle opens from the middle of the
 * gear and spreads on `defaultSpatial` until the glyph is the solid one.
 *
 * `filled` is the style the row asks for: outlined until the row is the page on screen, solid from
 * then on, and fading back to the outline when the row is left — after the gesture has finished, if
 * one is still running. An arrival landing mid-gesture carries on round from the angle the gear is
 * at and from where the fill is. Reduced motion keeps the turn and the spread and drops their
 * overshoot; the off tier does not move the glyph at all.
 */
export function SettingsGlyph({ filled = false, ...props }: IconProps & { filled?: boolean }) {
  const gear = useRef<SVGGElement>(null);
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
  useGlyphTrigger(strikeRef, gear);

  useEffect(() => {
    const gearNode = gear.current;
    const spreadNode = spread.current;
    const restNode = rest.current;
    if (!gearNode || !spreadNode || !restNode) return;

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
      gearNode.setAttribute('transform', `rotate(${angle.toFixed(3)} ${CENTRE.x} ${CENTRE.y})`);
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
      /* Everything is over: the gear is back on a whole turn, which is the pose the markup draws,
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
      if (motionTier('feedback') === 'off') return;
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
      /* A full turn from wherever the gear is, ending on a pose it rests at — a press that lands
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
        <clipPath id={`settings-glyph-fill-${id}`}>
          <circle ref={spread} cx={FILL.x} cy={FILL.y} r={radius} />
        </clipPath>
        <clipPath id={`settings-glyph-rest-${id}`}>
          <path ref={rest} clipRule="evenodd" d={restPath(radius)} />
        </clipPath>
      </defs>
      <g ref={gear}>
        <g ref={outlined}>
          <path d={OUTLINE} clipPath={`url(#settings-glyph-rest-${id})`} />
        </g>
        <g ref={solidLayer}>
          <path d={SOLID} clipPath={`url(#settings-glyph-fill-${id})`} />
        </g>
      </g>
    </SvgIcon>
  );
}

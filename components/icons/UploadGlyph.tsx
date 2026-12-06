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
 * Material's `cloud_upload`, as the parts the gesture moves: the cloud, the hollow the outlined
 * glyph leaves in it, and the arrow — ink inside the hollow cloud, a hole in the solid one.
 */
const CLOUD =
  'M19.35 10.04A7.49 7.49 0 0 0 12 4C9.11 4 6.6 5.64 5.35 8.04A5.994 5.994 0 0 0 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96';
const HOLLOW =
  'M19 18H6c-2.21 0-4-1.79-4-4 0-2.05 1.53-3.76 3.56-3.97l1.07-.11.5-.95A5.47 5.47 0 0 1 12 6c2.62 0 4.88 1.86 5.39 4.43l.3 1.5 1.53.11A2.98 2.98 0 0 1 22 15c0 1.65-1.35 3-3 3';
const ARROW = 'M8 13h2.55v3h2.9v-3H16l-4-4z';

/** The arrow's own pose: how far it has travelled and how large it is, about its head's base. */
const ARROW_PIVOT = { x: 12, y: 13 };
/** The filled glyph draws the arrow larger; this is that size, as a scale about the pivot. */
const FILLED_SCALE = 1.25;
/** Far enough up to leave the cloud's top, and far enough down to come back in under its floor. */
const FLY_OUT = 14;
const FLY_BACK = 14;

/** The fill's circle: it opens from the middle of the cloud's floor. */
const FILL = { x: 12, y: 20, radius: 17 };

/** How far into the flight out the arrow comes back, as a fraction of that move's duration. The
 *  arrow is out of the cloud by a quarter of it, so the return does not wait out the spring's tail. */
const FOLLOW_OVERLAP = 0.6;

/** The arrow's transform for a travel and a size. */
function arrowPose(offset: number, scale: number) {
  return `translate(0 ${offset.toFixed(3)}) translate(${ARROW_PIVOT.x} ${ARROW_PIVOT.y}) scale(${scale.toFixed(4)}) translate(${-ARROW_PIVOT.x} ${-ARROW_PIVOT.y})`;
}

/** What the fill has not reached, as an even-odd path: the whole box minus the fill's circle. */
function hollowPath(radius: number) {
  const r = radius.toFixed(3);
  const span = (radius * 2).toFixed(3);
  return `M0 0h24v24H0zM${(FILL.x - radius).toFixed(3)} ${FILL.y}a${r} ${r} 0 1 0 ${span} 0a${r} ${r} 0 1 0 -${span} 0z`;
}

/**
 * The drawer's 发布图片 glyph. The row's arrival sends the arrow up and out — the cloud is its mask,
 * so it leaves through the cloud's own top edge rather than off the icon — and then brings it back
 * in from below, growing to the size the filled glyph draws it, while the cloud fills from its floor
 * outward in a circle. The arrow is ink wherever the cloud is still hollow and a hole wherever the
 * fill has reached, so the two states are one arrow the whole way.
 *
 * `filled` is the style the row asks for: outlined until the row is the page on screen, solid from
 * then on, and fading back to the outline when the row is left — after the gesture has finished, if
 * one is still running. An arrival landing mid-gesture continues from where the arrow and the fill
 * are, so a second arrival never snaps the glyph back to rest. Reduced motion keeps every move and
 * drops their overshoot; the off tier does not move the glyph at all.
 */
export function UploadGlyph({ filled = false, ...props }: IconProps & { filled?: boolean }) {
  const ink = useRef<SVGPathElement>(null);
  const hole = useRef<SVGPathElement>(null);
  const fill = useRef<SVGCircleElement>(null);
  const hollow = useRef<SVGPathElement>(null);
  const outlined = useRef<SVGGElement>(null);
  const solidLayer = useRef<SVGGElement>(null);
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const filling = useRef(false);
  const strikeRef = useRef<() => void>(() => {});
  const { solid, solidNow, wanted, begin, markSolid, settle } = useSolidStyle(
    filled,
    outlined,
    solidLayer,
    (open) => hollow.current?.setAttribute('d', hollowPath(open ? 0 : FILL.radius)),
    /* The arrow is drawn larger in the filled glyph, so it comes back down with the fade rather
       than snapping when the markup takes the outline's pose. */
    (amount) => {
      const pose = arrowPose(0, 1 + (FILLED_SCALE - 1) * amount);
      ink.current?.setAttribute('transform', pose);
      hole.current?.setAttribute('transform', pose);
    },
  );
  useGlyphTrigger(strikeRef, ink);

  useEffect(() => {
    const inkNode = ink.current;
    const holeNode = hole.current;
    const fillNode = fill.current;
    const hollowNode = hollow.current;
    if (!inkNode || !holeNode || !fillNode || !hollowNode) return;

    let frame = 0;
    let struckAt = 0;
    let flyMs = 0;
    let backAt = 0;
    let backMs = 0;
    let fly: (progress: number) => number = (progress) => progress;
    let back: (progress: number) => number = (progress) => progress;
    /* What the markup is showing: a solid cloud carries the larger arrow and a full spread. */
    const solidDom = Number(fillNode.getAttribute('r')) > 0;
    /* Where the arrow is and how large, and where this gesture started from. */
    let offset = 0;
    let from = 0;
    let scale = solidDom ? FILLED_SCALE : 1;
    let scaleFrom = scale;
    /* How far the fill has spread, and where this gesture started. */
    let spread = solidDom ? 1 : 0;
    let spreadFrom = 0;
    let fillAt = 0;
    let fillMs = 0;
    let fillEase: (progress: number) => number = (progress) => progress;
    /* Whether this gesture ends on the solid glyph — it fills in, or it was solid already — which
       is the size the arrow is drawn at once its return leg is over. */
    let growing = solidDom;

    const write = () => {
      const pose = arrowPose(offset, scale);
      inkNode.setAttribute('transform', pose);
      holeNode.setAttribute('transform', pose);
      fillNode.setAttribute('r', (FILL.radius * spread).toFixed(3));
      hollowNode.setAttribute('d', hollowPath(FILL.radius * spread));
    };

    const tick = (now: number) => {
      frame = 0;
      const elapsed = now - struckAt;
      let running = false;
      if (elapsed < backAt) {
        /* Out through the cloud's top. */
        const lead = fly(clamp01(elapsed / flyMs));
        offset = from + (-FLY_OUT - from) * lead;
        running = true;
      } else if (elapsed < backAt + backMs) {
        /* Back in under its floor, growing into the filled glyph's arrow. */
        const follow = back(clamp01((elapsed - backAt) / backMs));
        offset = FLY_BACK * (1 - follow);
        scale = scaleFrom + (FILLED_SCALE - scaleFrom) * follow;
        running = true;
      } else {
        offset = 0;
        scale = growing || wanted.current ? FILLED_SCALE : 1;
      }
      if (filling.current) {
        const progress = clamp01((now - fillAt) / fillMs);
        spread = spreadFrom + (1 - spreadFrom) * fillEase(progress);
        if (progress < 1) {
          running = true;
        } else {
          filling.current = false;
          markSolid();
        }
      }
      if (running) {
        write();
        frame = requestAnimationFrame(tick);
        return;
      }
      /* Everything is over: the glyph goes back to the pose its markup draws — the filled one where
         the fill arrived — and the row's state, which may have changed while the gesture ran,
         decides whether it stays: a solid the row has left fades out rather than cutting. */
      offset = 0;
      scale = growing || wanted.current ? FILLED_SCALE : 1;
      spread = wanted.current || growing ? 1 : 0;
      write();
      settle();
    };

    const strike = () => {
      // Tier and speed are read here, at the moment the motion starts, not when the glyph mounts.
      if (motionTier('feedback') === 'off') return;
      begin();
      fly = springEase(SHAPE_SPEC[shapeFor('fastSpatial', 'feedback')]);
      back = springEase(SHAPE_SPEC[shapeFor('fastSpatial', 'feedback')]);
      flyMs = scaledMs(SPRING_MS.fastSpatial, 'feedback');
      backAt = flyMs * FOLLOW_OVERLAP;
      backMs = scaledMs(SPRING_MS.fastSpatial, 'feedback');
      /* An idle glyph is whatever its markup shows — the row may have changed style since the last
         gesture — so the cached pose is only trusted while a gesture is still running. */
      if (!frame) {
        const solidDom = Number(fillNode.getAttribute('r')) > 0;
        offset = 0;
        scale = solidDom ? FILLED_SCALE : 1;
        spread = solidDom ? 1 : 0;
      }
      from = offset;
      scaleFrom = scale;
      growing = spread < 1 || solidNow.current;
      struckAt = performance.now();
      /* The fill opens with the arrow's return, on `defaultSpatial`: quick enough to keep the
         gesture short, slow enough to read as a spread. */
      if (spread < 1) {
        spreadFrom = spread;
        fillEase = springEase(SHAPE_SPEC[shapeFor('defaultSpatial', 'feedback')]);
        fillMs = scaledMs(SPRING_MS.defaultSpatial, 'feedback');
        fillAt = struckAt + backAt;
        filling.current = true;
      }
      if (!frame) frame = requestAnimationFrame(tick);
    };

    strikeRef.current = strike;
    return () => {
      if (frame) cancelAnimationFrame(frame);
    };
  }, [begin, markSolid, settle, solidNow, wanted]);

  const pose = solid ? arrowPose(0, FILLED_SCALE) : undefined;

  return (
    <SvgIcon {...props}>
      <defs>
        {/* The cloud itself: what the arrow may not leave. */}
        <clipPath id={`upload-glyph-cloud-${id}`}>
          <path d={CLOUD} />
        </clipPath>
        <clipPath id={`upload-glyph-fill-${id}`}>
          <circle ref={fill} cx={FILL.x} cy={FILL.y} r={solid ? FILL.radius : 0} />
        </clipPath>
        <clipPath id={`upload-glyph-hollow-${id}`}>
          <path ref={hollow} clipRule="evenodd" d={hollowPath(solid ? FILL.radius : 0)} />
        </clipPath>
        <mask id={`upload-glyph-arrow-${id}`} maskUnits="userSpaceOnUse" x={0} y={0} width={24} height={24}>
          <rect width={24} height={24} fill="#fff" />
          <path ref={hole} d={ARROW} fill="#000" transform={pose} />
        </mask>
      </defs>
      <g ref={outlined}>
        <path d={CLOUD + HOLLOW} />
        <g clipPath={`url(#upload-glyph-cloud-${id})`}>
          <g clipPath={`url(#upload-glyph-hollow-${id})`}>
            <path ref={ink} d={ARROW} transform={pose} />
          </g>
        </g>
      </g>
      <g ref={solidLayer}>
        <g clipPath={`url(#upload-glyph-fill-${id})`}>
          <path d={CLOUD} mask={`url(#upload-glyph-arrow-${id})`} />
        </g>
      </g>
    </SvgIcon>
  );
}

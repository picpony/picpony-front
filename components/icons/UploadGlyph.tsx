'use client';

import { useEffect, useId, useRef } from 'react';
import { HANDOFF_MS } from '@/lib/motionTokens';
import { SPRINGS, SPRING_MS, springEase } from '@/lib/spring';
import { createGlyphClock } from './glyphClock';
import { outsideCircle } from './useRadialGlyph';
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
// One cloud-height apart: the outgoing tail clears the top as the new arrow enters.
const PITCH = 16;
const rise = springEase(SPRINGS.fastSpatial);
const fillEase = springEase(SPRINGS.defaultSpatial);

/** The fill's circle: it opens from the middle of the cloud's floor. */
const FILL = { x: 12, y: 20, radius: 17 };

/** The arrow's transform for a travel and a size. */
function arrowPose(offset: number, scale: number) {
  return `translate(0 ${offset.toFixed(3)}) translate(${ARROW_PIVOT.x} ${ARROW_PIVOT.y}) scale(${scale.toFixed(4)}) translate(${-ARROW_PIVOT.x} ${-ARROW_PIVOT.y})`;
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
 * are, so a second arrival never snaps the glyph back to rest. 减弱 and 关闭 play nothing: the glyph
 * takes its row's style as it is.
 */
export function UploadGlyph({ filled = false, ...props }: IconProps & { filled?: boolean }) {
  const arrow = useRef<SVGPathElement>(null);
  const fill = useRef<SVGCircleElement>(null);
  const hollow = useRef<SVGPathElement>(null);
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const arrowId = `upload-path-${id}`;
  const strikeRef = useRef<() => void>(() => {});
  const { outlined, solidLayer, solid, solidNow, begin, markSolid, settle } = useSolidStyle(
    filled,
    () => fill.current?.setAttribute('r', '0'),
    (open) => hollow.current?.setAttribute('d', outsideCircle(FILL, open ? 0 : FILL.radius)),
    /* The arrow is drawn larger in the filled glyph, so it comes back down with the fade rather
       than snapping when the markup takes the outline's pose. */
    (amount) => {
      const pose = arrowPose(0, 1 + (FILLED_SCALE - 1) * amount);
      arrow.current?.setAttribute('transform', pose);
    },
  );
  useGlyphTrigger(strikeRef, arrow);

  useEffect(() => {
    const arrowNode = arrow.current;
    const fillNode = fill.current;
    const hollowNode = hollow.current;
    if (!arrowNode || !fillNode || !hollowNode) return;

    const clock = createGlyphClock();
    let frame = 0;
    let offset = 0;
    let scale = 1;
    let spread = 0;
    let from = 0;
    let to = PITCH;
    let scaleFrom = 1;
    let spreadFrom = 0;

    const tick = (now: number) => {
      const elapsed = clock.read(now);
      const travel = rise(elapsed / SPRING_MS.fastSpatial);
      const fill = fillEase((elapsed - HANDOFF_MS) / SPRING_MS.defaultSpatial);
      offset = (from + (to - from) * travel) % PITCH;
      scale = scaleFrom + (FILLED_SCALE - scaleFrom) * fill;
      spread = spreadFrom + (1 - spreadFrom) * fill;
      arrowNode.setAttribute('transform', arrowPose(-offset, scale));
      fillNode.setAttribute('r', (FILL.radius * spread).toFixed(3));
      hollowNode.setAttribute('d', outsideCircle(FILL, FILL.radius * spread));
      if (elapsed < HANDOFF_MS + SPRING_MS.defaultSpatial) {
        frame = requestAnimationFrame(tick);
        return;
      }
      frame = 0;
      markSolid();
      settle();
    };

    strikeRef.current = () => {
      if (!begin()) return;
      from = frame ? offset : 0;
      to = from >= PITCH * 0.75 ? 2 * PITCH : PITCH;
      spreadFrom = frame ? spread : Number(solidNow.current);
      scaleFrom = frame ? scale : solidNow.current ? FILLED_SCALE : 1;
      clock.start(Boolean(frame));
      if (!frame) frame = requestAnimationFrame(tick);
    };
    return () => {
      if (frame) cancelAnimationFrame(frame);
    };
  }, [begin, markSolid, settle, solidNow]);

  // Scale the arrow itself, never the distance between copies. Both the ink and the
  // cutout must wrap at exactly PITCH, even as the filled arrow grows by 25%.
  const reel = (
    <>
      <use href={`#${arrowId}`} />
      <use href={`#${arrowId}`} y={PITCH} />
    </>
  );

  return (
    <SvgIcon {...props}>
      <defs>
        <path ref={arrow} id={arrowId} d={ARROW} transform={solid ? arrowPose(0, FILLED_SCALE) : undefined} />
        {/* The cloud itself: what the arrow may not leave. */}
        <clipPath id={`upload-glyph-cloud-${id}`}>
          <path d={CLOUD} />
        </clipPath>
        <clipPath id={`upload-glyph-fill-${id}`}>
          <circle ref={fill} cx={FILL.x} cy={FILL.y} r={solid ? FILL.radius : 0} />
        </clipPath>
        <clipPath id={`upload-glyph-hollow-${id}`}>
          <path ref={hollow} clipRule="evenodd" d={outsideCircle(FILL, solid ? FILL.radius : 0)} />
        </clipPath>
        <mask id={`upload-glyph-arrow-${id}`} maskUnits="userSpaceOnUse" x={0} y={0} width={24} height={24}>
          <rect width={24} height={24} fill="#fff" />
          <g fill="#000">{reel}</g>
        </mask>
      </defs>
      <g ref={outlined}>
        <path d={CLOUD + HOLLOW} />
        <g clipPath={`url(#upload-glyph-cloud-${id})`}>
          <g clipPath={`url(#upload-glyph-hollow-${id})`}>{reel}</g>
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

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
 * Material's `home`, as the parts the gesture moves. The outlined glyph is its silhouette with the
 * interior left hollow; the door is the block that fills that hollow's middle, and the doorway is
 * the strip cut out of everything so the door reads as a frame with an opening.
 */
const OUTLINE = 'M12 3 2 12h3v8h6v-6h2v6h6v-8h3zM12 5.69 17 10.19V18H7v-7.81z';
const DOOR = 'M9 12h6v6H9z';
/** The whole house with no doorway at all — what the fill grows into; the doorway cut makes it
 *  the filled glyph. */
const SOLID = 'M12 3 2 12h3v8h14v-8h3z';

/** The door's frame: where the fill starts, and the foot of its opening — the threshold the door
 *  stands on, and what its own pulse turns about. */
const DOOR_RECT = { x: 9, y: 12, width: 6, height: 6 };
const DOOR_FOOT = { x: 12, y: 18 };

/** The doorway's width in the outlined glyph and in the filled one, and how far down it reaches. */
const GAP = { narrow: 2, wide: 4, top: 14, bottom: 20 };

/** The glyph's whole box — how far the fill has to reach. */
const BOX = { x: 0, y: 0, width: 24, height: 24 };

/** How far the door contracts. */
const SHRUNK = 0.5;

/** How far into the contraction the door's return begins, as a fraction of that move's duration.
 *  The door is down by a third of it, so the return does not have to wait out the spring's tail. */
const FOLLOW_OVERLAP = 0.6;

/** The doorway cut out of the glyph, as an even-odd path: the whole box minus the doorway. The
 *  door only ever closes in height, so the doorway keeps its width and its top comes down with the
 *  door, its foot staying on the threshold; it widens to the filled glyph's doorway as the fill
 *  spreads. */
function gapPath(scale: number, spread: number) {
  const width = GAP.narrow + (GAP.wide - GAP.narrow) * spread;
  const x = DOOR_FOOT.x - width / 2;
  const y = DOOR_FOOT.y + (GAP.top - DOOR_FOOT.y) * scale;
  const height = GAP.bottom - y;
  const w = width.toFixed(3);
  return `M0 0h24v24H0zM${x.toFixed(3)} ${y.toFixed(3)}h${w}v${height.toFixed(3)}h-${w}z`;
}

/** The fill's window: the door's frame grown out to the whole box. */
function fillRect(spread: number) {
  const mix = (from: number, to: number) => from + (to - from) * spread;
  return {
    x: mix(DOOR_RECT.x, BOX.x),
    y: mix(DOOR_RECT.y, BOX.y),
    width: mix(DOOR_RECT.width, BOX.width),
    height: mix(DOOR_RECT.height, BOX.height),
  };
}

/** The fill's window at rest: nothing at all while the glyph is outlined. */
const NO_FILL = { x: DOOR_FOOT.x, y: DOOR_FOOT.y, width: 0, height: 0 };

/**
 * The drawer's 首页 glyph. The row's arrival makes the door flinch: it comes down to half its
 * height about the foot of its frame — a door closing onto its threshold, in height only, its width
 * untouched — and then opens again, both moves on `fastSpatial`, the second starting while the first
 * is still settling. As it opens the house fills, a window growing out of the door's own frame on
 * `defaultSpatial` until the whole glyph is the filled one. The doorway widens to the filled
 * glyph's as the fill spreads, so nothing snaps when it arrives.
 *
 * `filled` is the style the row asks for: outlined until the row is the page on screen, solid from
 * then on, and fading back to the outline when the row is left — after the gesture has finished, if
 * one is still running. An arrival landing mid-gesture continues from where the door and the fill
 * are, so a second arrival never snaps the glyph back to rest. Reduced motion keeps every move and
 * drops their overshoot; the off tier does not move the glyph at all.
 */
export function HomeGlyph({ filled = false, ...props }: IconProps & { filled?: boolean }) {
  const door = useRef<SVGPathElement>(null);
  const gap = useRef<SVGPathElement>(null);
  const fill = useRef<SVGRectElement>(null);
  const outlined = useRef<SVGGElement>(null);
  const solidLayer = useRef<SVGGElement>(null);
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const filling = useRef(false);
  const strikeRef = useRef<() => void>(() => {});
  const { solid, wanted, begin, markSolid, settle } = useSolidStyle(filled, outlined, solidLayer, undefined, (amount) =>
    gap.current?.setAttribute('d', gapPath(1, amount)),
  );
  useGlyphTrigger(strikeRef, door);

  useEffect(() => {
    const doorNode = door.current;
    const gapNode = gap.current;
    const fillNode = fill.current;
    if (!doorNode || !gapNode || !fillNode) return;

    let frame = 0;
    let struckAt = 0;
    let contractMs = 0;
    let followAt = 0;
    let openMs = 0;
    let contract: (progress: number) => number = (progress) => progress;
    let open: (progress: number) => number = (progress) => progress;
    /* The door's scale and the fill's spread, and where each started this gesture from. */
    let scale = 1;
    let from = 1;
    let spread = Number(fillNode.getAttribute('width')) > 0 ? 1 : 0;
    let spreadFrom = 0;
    let fillAt = 0;
    let fillMs = 0;
    let fillEase: (progress: number) => number = (progress) => progress;

    const write = () => {
      doorNode.setAttribute(
        'transform',
        `translate(${DOOR_FOOT.x} ${DOOR_FOOT.y}) scale(1 ${scale.toFixed(4)}) translate(${-DOOR_FOOT.x} ${-DOOR_FOOT.y})`,
      );
      gapNode.setAttribute('d', gapPath(scale, spread));
      const rect = spread > 0 ? fillRect(spread) : NO_FILL;
      fillNode.setAttribute('x', rect.x.toFixed(3));
      fillNode.setAttribute('y', rect.y.toFixed(3));
      fillNode.setAttribute('width', rect.width.toFixed(3));
      fillNode.setAttribute('height', rect.height.toFixed(3));
    };

    const tick = (now: number) => {
      frame = 0;
      const elapsed = now - struckAt;
      let running = false;
      if (elapsed < followAt + openMs) {
        const lead = contract(clamp01(elapsed / contractMs));
        const follow = open(clamp01((elapsed - followAt) / openMs));
        scale = from + (SHRUNK - from) * lead + (1 - SHRUNK) * follow;
        running = true;
      } else {
        scale = 1;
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
      scale = 1;
      spread = wanted.current || spread >= 1 ? 1 : 0;
      doorNode.removeAttribute('transform');
      write();
      settle();
    };

    const strike = () => {
      // Tier and speed are read here, at the moment the motion starts, not when the glyph mounts.
      if (motionTier('feedback') === 'off') return;
      begin();
      contract = springEase(SHAPE_SPEC[shapeFor('fastSpatial', 'feedback')]);
      open = springEase(SHAPE_SPEC[shapeFor('fastSpatial', 'feedback')]);
      contractMs = scaledMs(SPRING_MS.fastSpatial, 'feedback');
      followAt = contractMs * FOLLOW_OVERLAP;
      openMs = scaledMs(SPRING_MS.fastSpatial, 'feedback');
      /* An idle glyph is whatever its markup shows — the row may have changed style since the last
         gesture — so the cached pose is only trusted while a gesture is still running. */
      if (!frame) {
        scale = 1;
        spread = Number(fillNode.getAttribute('width')) > 0 ? 1 : 0;
      }
      from = scale;
      struckAt = performance.now();
      /* The fill starts as the door starts back, on `defaultSpatial`: quick enough to keep the
         gesture short, slow enough to read as a spread. */
      if (spread < 1) {
        spreadFrom = spread;
        fillEase = springEase(SHAPE_SPEC[shapeFor('defaultSpatial', 'feedback')]);
        fillMs = scaledMs(SPRING_MS.defaultSpatial, 'feedback');
        fillAt = struckAt + followAt;
        filling.current = true;
      }
      if (!frame) frame = requestAnimationFrame(tick);
    };

    strikeRef.current = strike;
    return () => {
      if (frame) cancelAnimationFrame(frame);
    };
  }, [begin, markSolid, settle, wanted]);

  const rest = solid ? BOX : NO_FILL;

  return (
    <SvgIcon {...props}>
      <defs>
        <clipPath id={`home-glyph-gap-${id}`}>
          <path ref={gap} clipRule="evenodd" d={gapPath(1, solid ? 1 : 0)} />
        </clipPath>
        <clipPath id={`home-glyph-fill-${id}`}>
          <rect ref={fill} x={rest.x} y={rest.y} width={rest.width} height={rest.height} />
        </clipPath>
      </defs>
      <g clipPath={`url(#home-glyph-gap-${id})`}>
        <g ref={outlined}>
          <path d={OUTLINE} />
          <path ref={door} d={DOOR} />
        </g>
        <g ref={solidLayer}>
          <path d={SOLID} clipPath={`url(#home-glyph-fill-${id})`} />
        </g>
      </g>
    </SvgIcon>
  );
}

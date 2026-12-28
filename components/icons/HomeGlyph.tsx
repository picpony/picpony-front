'use client';

import { useEffect, useId, useRef } from 'react';
import { SPRINGS, SPRING_MS, springEase } from '@/lib/spring';
import { createGlyphClock } from './glyphClock';
import { SvgIcon, type IconProps } from './SvgIcon';
import { useGlyphTrigger } from './rowGlyph';
import { useSolidStyle } from './useSolidStyle';

/**
 * Material's `home`, as the parts the gesture moves. The outlined glyph is its silhouette with the
 * interior left hollow; the door is the block that fills that hollow's middle, and the doorway is
 * the strip cut out of everything so the door reads as a frame with an opening.
 */
const OUTLINE = 'M12 3 2 12h3v8h14v-8h3zM12 5.69 17 10.19V18H7v-7.81z';
const DOOR = 'M9 12h6v6H9z';
/** The whole house with no doorway at all — what the fill grows into; the doorway cut makes it
 *  the filled glyph. */
const SOLID = 'M12 3 2 12h3v8h14v-8h3z';

/** The door's frame: where the fill starts, and the foot of its opening — the threshold the door
 *  stands on, and what its own pulse turns about. */
const DOOR_RECT = { x: 9, width: 6, height: 6 };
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
const followAt = SPRING_MS.fastSpatial * FOLLOW_OVERLAP;
const move = springEase(SPRINGS.fastSpatial);
const reveal = springEase(SPRINGS.defaultSpatial);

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
function fillRect(spread: number, scale: number) {
  const mix = (from: number, to: number) => from + (to - from) * spread;
  const height = DOOR_RECT.height * scale;
  return {
    x: mix(DOOR_RECT.x, BOX.x),
    y: mix(DOOR_FOOT.y - height, BOX.y),
    width: mix(DOOR_RECT.width, BOX.width),
    height: mix(height, BOX.height),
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
 * are, so a second arrival never snaps the glyph back to rest. 减弱 and 关闭 play nothing: the glyph
 * takes its row's style as it is.
 */
export function HomeGlyph({ filled = false, ...props }: IconProps & { filled?: boolean }) {
  const door = useRef<SVGPathElement>(null);
  const gap = useRef<SVGPathElement>(null);
  const fill = useRef<SVGRectElement>(null);
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const strikeRef = useRef<() => void>(() => {});
  const { outlined, solidLayer, solid, solidNow, begin, markSolid, settle } = useSolidStyle(
    filled,
    () => fill.current?.setAttribute('width', '0'),
    undefined,
    (amount) => gap.current?.setAttribute('d', gapPath(1, amount)),
  );
  useGlyphTrigger(strikeRef, door);

  useEffect(() => {
    const doorNode = door.current;
    const gapNode = gap.current;
    const fillNode = fill.current;
    if (!doorNode || !gapNode || !fillNode) return;

    let frame = 0;
    const gesture = createGlyphClock();

    /* The door's scale and the fill's spread, and where each started this gesture from. */
    let scale = 1;
    let from = 1;
    let spread = 0;
    let spreadFrom = 0;

    const write = () => {
      doorNode.setAttribute(
        'transform',
        `translate(${DOOR_FOOT.x} ${DOOR_FOOT.y}) scale(1 ${scale.toFixed(4)}) translate(${-DOOR_FOOT.x} ${-DOOR_FOOT.y})`,
      );
      gapNode.setAttribute('d', gapPath(scale, spread));
      const rect = spread > 0 ? fillRect(spread, scale) : NO_FILL;
      fillNode.setAttribute('x', rect.x.toFixed(3));
      fillNode.setAttribute('y', rect.y.toFixed(3));
      fillNode.setAttribute('width', rect.width.toFixed(3));
      fillNode.setAttribute('height', rect.height.toFixed(3));
    };

    const tick = (now: number) => {
      frame = 0;
      const elapsed = gesture.read(now);
      const lead = move(elapsed / SPRING_MS.fastSpatial);
      const follow = move((elapsed - followAt) / SPRING_MS.fastSpatial);
      scale = from + (SHRUNK - from) * lead + (1 - SHRUNK) * follow;
      spread = spreadFrom + (1 - spreadFrom) * reveal((elapsed - followAt) / SPRING_MS.defaultSpatial);
      write();
      if (elapsed < followAt + SPRING_MS.defaultSpatial) {
        frame = requestAnimationFrame(tick);
        return;
      }
      doorNode.removeAttribute('transform');
      markSolid();
      settle();
    };

    strikeRef.current = () => {
      if (!begin()) return;
      from = scale;
      // An overshooting reveal already covers the whole house. Never restart it from zero.
      spreadFrom = frame ? Math.min(1, spread) : Number(solidNow.current);
      gesture.start(Boolean(frame));
      if (!frame) frame = requestAnimationFrame(tick);
    };
    return () => {
      if (frame) cancelAnimationFrame(frame);
    };
  }, [begin, markSolid, settle, solidNow]);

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

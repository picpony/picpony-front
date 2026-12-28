'use client';

import { useId, useRef } from 'react';
import { SvgIcon, type IconProps } from './SvgIcon';
import { outsideCircle, useRadialGlyph } from './useRadialGlyph';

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

/** The fill's circle: it opens from the top of the box's inside, under the bars. */
const FILL = { x: 12, y: 12, radius: 15 };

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
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const { outlined, solidLayer, spread, rest, radius } = useRadialGlyph(filled, FILL, 'defaultSpatial', {
    center: PLAY_CENTRE,
    degrees: 360,
    mark: play,
    hole,
  });

  return (
    <SvgIcon {...props}>
      <defs>
        <clipPath id={`subscriptions-glyph-fill-${id}`}>
          <circle ref={spread} cx={FILL.x} cy={FILL.y} r={radius} />
        </clipPath>
        <clipPath id={`subscriptions-glyph-rest-${id}`}>
          <path ref={rest} clipRule="evenodd" d={outsideCircle(FILL, radius)} />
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

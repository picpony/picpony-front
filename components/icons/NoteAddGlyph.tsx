'use client';

import { useId, useRef } from 'react';
import { SvgIcon, type IconProps } from './SvgIcon';
import { outsideCircle, useRadialGlyph } from './useRadialGlyph';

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

/** The fill's circle: it opens from the floor of the hollow the outlined glyph leaves in the page
 *  and reaches the whole silhouette from there, the far top corner being the last thing it takes
 *  in. */
const FILL = { x: 12, y: 20, radius: 20 };

/**
 * The drawer's 发布帖子 glyph. The row's arrival turns the plus a quarter turn about its own centre on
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
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const { outlined, solidLayer, spread, rest, radius } = useRadialGlyph(filled, FILL, 'defaultSpatial', {
    center: PLUS_CENTRE,
    degrees: 90,
    mark: plus,
    hole,
  });

  return (
    <SvgIcon {...props}>
      <defs>
        <clipPath id={`note-add-fill-${id}`}>
          <circle ref={spread} cx={FILL.x} cy={FILL.y} r={radius} />
        </clipPath>
        <clipPath id={`note-add-rest-${id}`}>
          <path ref={rest} clipRule="evenodd" d={outsideCircle(FILL, radius)} />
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

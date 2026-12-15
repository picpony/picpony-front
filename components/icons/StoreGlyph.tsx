'use client';

import { useId } from 'react';
import { SvgIcon, type IconProps } from './SvgIcon';
import { useRadialGlyph } from './useRadialGlyph';

/**
 * Material's `store`, as the two styles the row asks for: the outlined shopfront, which leaves the
 * awning's band hollow, and the solid one, which inks that band in. The door stays a hole in both —
 * it is the one hollow the fill has nothing to say about.
 */
const OUTLINE = 'm18.36 9 .6 3H5.04l.6-3zM20 4H4v2h16zm0 3H4l-1 5v2h1v6h10v-6h4v6h2v-6h1v-2zM6 18v-4h6v4z';
const SOLID = 'M20 4H4v2h16zm1 10v-2l-1-5H4l-1 5v2h1v6h10v-6h4v6h2v-6zm-9 4H6v-4h6z';

/** The fill's circle: it opens from the left end of the awning's hollow — the middle of that end's
 *  own slanted edge — and spreads rightward. Its radius reaches the whole glyph, not only the
 *  hollow, so the solid layer is never left clipped anywhere the two styles share. */
const FILL = { x: 5.34, y: 10.5, radius: 18 };

/**
 * The drawer's 金币商店 glyph. The row's arrival fills the awning's hollow: a circle opens from its
 * left end and spreads along the band on `defaultSpatial` until the hollow is the solid one. That
 * is the whole gesture — the shopfront itself does not move.
 *
 * `filled` is the style the row asks for: outlined until the row is the page on screen, solid from
 * then on, and fading back to the outline when the row is left — after the fill has finished, when
 * one is still spreading. An arrival landing mid-fill carries on from where the circle is, so a
 * second arrival never snaps the glyph back to rest. 减弱 and 关闭 play nothing: the glyph takes
 * its row's style as it is.
 */
export function StoreGlyph({ filled = false, ...props }: IconProps & { filled?: boolean }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const { outlined, solidLayer, spread, radius } = useRadialGlyph(filled, FILL, 'defaultSpatial');

  return (
    <SvgIcon {...props}>
      <defs>
        <clipPath id={`store-glyph-fill-${id}`}>
          <circle ref={spread} cx={FILL.x} cy={FILL.y} r={radius} />
        </clipPath>
      </defs>
      <g ref={outlined}>
        <path d={OUTLINE} />
      </g>
      <g ref={solidLayer}>
        <path d={SOLID} clipPath={`url(#store-glyph-fill-${id})`} />
      </g>
    </SvgIcon>
  );
}

'use client';

import { useId } from 'react';
import { SvgIcon, type IconProps } from './SvgIcon';
import { useRadialGlyph } from './useRadialGlyph';

/**
 * Material's `forum`, as the parts the fill tells apart: the front bubble (the one that is hollow in
 * the outlined glyph) and the band the bubble behind it shows around it.
 */
const FRONT = 'M17 12V3c0-.55-.45-1-1-1H3c-.55 0-1 .45-1 1v14l4-4h10c.55 0 1-.45 1-1z';
const FRONT_HOLLOW = 'M15 4v7H5.17L4 12.17V4z';
const FRONT_OUTLINE = FRONT + FRONT_HOLLOW;
const BACK = 'M20 6h-2v9H6v2c0 .55.45 1 1 1h11l4 4V7c0-.55-.45-1-1-1z';

/** The fill's circle: it opens from the middle of the front bubble's underside. */
const FILL = { x: 12, y: 13, radius: 15 };

/**
 * The drawer's 论坛 glyph. The row's arrival fills the hollow front bubble: a circle opens from the
 * middle of its underside and spreads on `slowSpatial` until the whole bubble is the filled glyph's.
 * The bubbles themselves keep still — the fill is the whole gesture.
 *
 * `filled` is the style the row asks for: outlined until the row is lit, solid from then on, and
 * fading back to the outline when the row is left — after the fill has finished, if one is still
 * spreading. An arrival landing mid-fill carries on from where the circle is, so a second arrival
 * never snaps the glyph back to rest. 减弱 and 关闭 play nothing: the glyph takes its row's style as
 * it is.
 */
export function ForumGlyph({ filled = false, ...props }: IconProps & { filled?: boolean }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const { outlined, solidLayer, spread, radius } = useRadialGlyph(filled, FILL, 'slowSpatial');

  return (
    <SvgIcon {...props}>
      <defs>
        <clipPath id={`forum-glyph-fill-${id}`}>
          <circle ref={spread} cx={FILL.x} cy={FILL.y} r={radius} />
        </clipPath>
      </defs>
      <path d={BACK} />
      <g ref={outlined}>
        <path d={FRONT_OUTLINE} />
      </g>
      <g ref={solidLayer}>
        <path d={FRONT} clipPath={`url(#forum-glyph-fill-${id})`} />
      </g>
    </SvgIcon>
  );
}

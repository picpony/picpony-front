'use client';

import { useId } from 'react';
import { SvgIcon, type IconProps } from './SvgIcon';
import { useRadialGlyph } from './useRadialGlyph';

/**
 * Material's `emoji_events`, as the two styles the row asks for: the outlined trophy, which leaves
 * the inside of the cup hollow, and the solid one, which fills it. Both keep the handles' own holes,
 * so the cup's hollow is the only thing that changes between them.
 */
const OUTLINE =
  'M19 5h-2V3H7v2H5c-1.1 0-2 .9-2 2v1c0 2.55 1.92 4.63 4.39 4.94A5.01 5.01 0 0 0 11 15.9V19H7v2h10v-2h-4v-3.1a5.01 5.01 0 0 0 3.61-2.96C19.08 12.63 21 10.55 21 8V7c0-1.1-.9-2-2-2M5 8V7h2v3.82C5.84 10.4 5 9.3 5 8m7 6c-1.65 0-3-1.35-3-3V5h6v6c0 1.65-1.35 3-3 3m7-6c0 1.3-.84 2.4-2 2.82V7h2z';
const SOLID =
  'M19 5h-2V3H7v2H5c-1.1 0-2 .9-2 2v1c0 2.55 1.92 4.63 4.39 4.94A5.01 5.01 0 0 0 11 15.9V19H7v2h10v-2h-4v-3.1a5.01 5.01 0 0 0 3.61-2.96C19.08 12.63 21 10.55 21 8V7c0-1.1-.9-2-2-2M5 8V7h2v3.82C5.84 10.4 5 9.3 5 8m14 0c0 1.3-.84 2.4-2 2.82V7h2z';

/** The fill's circle: it opens from the bottom of the hollow the outlined glyph leaves in the cup —
 *  the hollow's own lower point — and reaches the whole silhouette from there, the far corner of
 *  the rim being the last thing it takes in. */
const FILL = { x: 12, y: 14, radius: 14 };

/**
 * The drawer's 任务 glyph. The row's arrival fills the trophy: a circle opens from the bottom of the
 * hollow the outlined glyph leaves in the cup and spreads over the whole silhouette on
 * `defaultSpatial`, until the glyph is the solid one. That is the whole gesture — the trophy itself
 * does not move.
 *
 * `filled` is the style the row asks for: outlined until the row is the page on screen, solid from
 * then on, and fading back to the outline when the row is left — after the fill has finished, if one
 * is still spreading. A solid glyph has nothing left to fill. 减弱 and 关闭 play nothing: the glyph
 * takes its row's style as it is.
 */
export function TasksGlyph({ filled = false, ...props }: IconProps & { filled?: boolean }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const { outlined, solidLayer, spread, radius } = useRadialGlyph(filled, FILL, 'defaultSpatial');

  return (
    <SvgIcon {...props}>
      <defs>
        <clipPath id={`tasks-glyph-fill-${id}`}>
          <circle ref={spread} cx={FILL.x} cy={FILL.y} r={radius} />
        </clipPath>
      </defs>
      <g ref={outlined}>
        <path d={OUTLINE} />
      </g>
      <g ref={solidLayer}>
        <path d={SOLID} clipPath={`url(#tasks-glyph-fill-${id})`} />
      </g>
    </SvgIcon>
  );
}

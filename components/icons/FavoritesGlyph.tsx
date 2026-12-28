'use client';

import type { IconProps } from './SvgIcon';
import { StackGlyph } from './StackGlyph';

/**
 * Material's `collections_bookmark`, as the parts the gesture moves: the edge of the sheet behind,
 * which both styles share, and the card in front of it in each style.
 */
const CARD_OUTLINE =
  'M20 2H8c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2m-3 2v5l-1-.75L15 9V4zm3 12H8V4h5v9l3-2.25L19 13V4h1z';
const CARD_SOLID =
  'M20 2H8c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2m0 10-2.5-1.5L15 12V4h5z';

/** The edge of the sheet behind, at a given thickness: its inner boundary stays where it is and the
 *  outer one follows — the corner's arc with it — so the line thins toward the upper right, away
 *  from the corner it stands on. */
function sheetEdge(thick: number) {
  const outer = (4 - thick).toFixed(3);
  const rise = (0.55 * thick).toFixed(3);
  const run = (0.45 * thick).toFixed(3);
  const t = thick.toFixed(3);
  return `M4 6H${outer}v14c0 ${rise} ${run} ${t} ${t} ${t}h14v${(-thick).toFixed(3)}H4z`;
}

const SHEET = {
  front: CARD_SOLID,
  outline: CARD_OUTLINE,
  edge: sheetEdge,
  origin: { x: 6, y: 18, radius: 23 },
  direction: -1,
};

export function FavoritesGlyph(props: IconProps & { filled?: boolean }) {
  return <StackGlyph {...props} sheet={SHEET} />;
}

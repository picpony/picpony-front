'use client';

import type { IconProps } from './SvgIcon';
import { StackGlyph } from './StackGlyph';

/**
 * Material's `bookmarks`, as the parts the gesture moves: the edge of the sheet behind, which both
 * styles share, and the bookmark in front of it in each style.
 */
const CARD_OUTLINE =
  'M15 5H5c-1.1 0-2 .9-2 2v16l7-3 7 3V7c0-1.1-.9-2-2-2M15 7v12.97l-4.21-1.81-.79-.34-.79.34L5 19.97V7z';
const CARD_SOLID = 'M15 5H5c-1.1 0-2 .9-2 2v16l7-3 7 3V7c0-1.1-.9-2-2-2z';

/** The edge of the sheet behind, at a given thickness: its inner boundary stays where it is and the
 *  outer one follows — the left cap, the outer corner and the slanted end with it — so the line
 *  thins toward the lower left, away from the corner it stands on. */
function sheetEdge(thick: number) {
  const outerTop = (3 - thick).toFixed(3);
  const cap = (3 - 0.55 * thick).toFixed(3);
  const drop = (-0.55 * thick).toFixed(3);
  const reach = (-0.45 * thick).toFixed(3);
  const t = thick.toFixed(3);
  const back = (-thick).toFixed(3);
  return `M19 ${outerTop}H8.99C7.89 ${outerTop} 7 ${cap} 7 3h10c1.1 0 2 .9 2 2v13l${t} ${(thick / 2).toFixed(3)}V3c0 ${drop} ${reach} ${back} ${back} ${back}z`;
}

const SHEET = {
  front: CARD_SOLID,
  outline: CARD_OUTLINE,
  edge: sheetEdge,
  origin: { x: 17, y: 5, radius: 23 },
  direction: 1,
};

export function TagGroupsGlyph(props: IconProps & { filled?: boolean }) {
  return <StackGlyph {...props} sheet={SHEET} />;
}

'use client';

import type { RefObject } from 'react';
import { SvgIcon, type IconProps } from './SvgIcon';
import { useGlyphImpulse } from './useGlyphImpulse';

const CAP =
  'M16 9V4h1c.55 0 1-.45 1-1s-.45-1-1-1H7c-.55 0-1 .45-1 1s.45 1 1 1h1v5c0 1.66-1.34 3-3 3v2h14v-2c-1.66 0-3-1.34-3-3z';
const OUTLINE = `${CAP}M14 4v5c0 1.12.37 2.16 1 3H9c.65-.86 1-1.9 1-3V4z`;

// Drive the filled cap halfway down the shaft. The point stays planted at y=22.
const press = (amount: number) => `translate(0 ${4 * amount})`;

/** Only the local press strikes the pin; a saved or synced selection just changes the ink. */
export function PinGlyph({
  pinned,
  onPinned,
  ...props
}: IconProps & { pinned: boolean; onPinned: RefObject<(() => void) | null> }) {
  const cap = useGlyphImpulse(press, false, onPinned);
  return (
    <SvgIcon {...props}>
      <path d="M10.97 13v8l1 1 1-1v-8z" />
      {/* An early unpin tosses the still-moving cap, leaving a stationary outline. */}
      <g ref={cap} display={pinned ? undefined : 'none'}>
        <path d={CAP} />
      </g>
      {!pinned && <path fillRule="evenodd" d={OUTLINE} />}
    </SvgIcon>
  );
}

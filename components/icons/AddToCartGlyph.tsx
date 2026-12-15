'use client';

import type { RefObject } from 'react';
import { SvgIcon, type IconProps } from './SvgIcon';
import { useGlyphImpulse } from './useGlyphImpulse';

// The plus descends into the basket, with one unit of clearance above the floor.
const drop = (amount: number) => `translate(12 ${5 + 2 * amount}) scale(${1 - 0.25 * amount}) translate(-12 -5)`;

export function AddToCartGlyph({ onAdded, ...props }: IconProps & { onAdded: RefObject<(() => void) | null> }) {
  const item = useGlyphImpulse(drop, false, onAdded);
  return (
    <SvgIcon {...props}>
      <g ref={item}>
        <path d="M11 9h2V6h3V4h-3V1h-2v3H8v2h3z" />
      </g>
      <path d="M7 18c-1.1 0-1.99.9-1.99 2S5.9 22 7 22s2-.9 2-2-.9-2-2-2m10 0c-1.1 0-1.99.9-1.99 2s.89 2 1.99 2 2-.9 2-2-.9-2-2-2m-9.83-3.25.03-.12.9-1.63h7.45c.75 0 1.41-.41 1.75-1.03l3.86-7.01L19.42 4h-.01l-1.1 2-2.76 5H8.53l-.13-.27L6.16 6l-.95-2-.94-2H1v2h2l3.6 7.59-1.35 2.45c-.16.28-.25.61-.25.96 0 1.1.9 2 2 2h12v-2H7.42c-.13 0-.25-.11-.25-.25" />
    </SvgIcon>
  );
}

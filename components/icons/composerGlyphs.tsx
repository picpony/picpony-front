'use client';

import { SEND_PATH } from './messages';
import { SvgIcon, type IconProps } from './SvgIcon';
import { useGlyphImpulse } from './useGlyphImpulse';

// Wink with one eye and widen the smile. The ring and the other eye stay still.
function wink(amount: number, index: number) {
  return index === 0
    ? `translate(15.5 9.5) scale(${1 + 0.35 * amount} ${1 - 0.65 * amount}) translate(-15.5 -9.5)`
    : `translate(12 14) scale(${1 + 0.2 * amount} ${1 + 0.08 * amount}) translate(-12 -14)`;
}

export function EmojiGlyph(props: IconProps) {
  const face = useGlyphImpulse(wink);
  return (
    <SvgIcon {...props}>
      <circle cx="8.5" cy="9.5" r="1.5" />
      <g ref={face}>
        <circle cx="15.5" cy="9.5" r="1.5" />
        <path d="M12 18c2.28 0 4.22-1.66 5-4H7c.78 2.34 2.72 4 5 4" />
      </g>
      <path d="M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2M12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8" />
    </SvgIcon>
  );
}

// A short diagonal launch with the nose leading and the tail following it up.
const launch = (amount: number) => `translate(${0.6 * amount} ${-0.6 * amount}) rotate(${-8 * amount} 6 12)`;

export function SendGlyph(props: IconProps) {
  const plane = useGlyphImpulse(launch);
  return (
    <SvgIcon {...props}>
      <g ref={plane}>
        <path d={SEND_PATH} />
      </g>
    </SvgIcon>
  );
}

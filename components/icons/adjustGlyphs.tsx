'use client';

import { useId } from 'react';
import { SvgIcon, type IconProps } from './SvgIcon';
import { useGlyphImpulse } from './useGlyphImpulse';

// Write along the baseline. The pencil tips around its moving nib, not its centre.
const write = (amount: number) => `translate(${2.5 * amount} 0) rotate(${-8 * amount} 3 21)`;

export function EditGlyph(props: IconProps) {
  const pencil = useGlyphImpulse(write);
  return (
    <SvgIcon {...props}>
      <g ref={pencil}>
        <path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75zM20.71 7.04a.996.996 0 0 0 0-1.41l-2.34-2.34a.996.996 0 0 0-1.41 0l-1.83 1.83 3.75 3.75z" />
      </g>
    </SvgIcon>
  );
}

// The middle and bottom stops share an edge at y=15. Send them apart, never through
// each other. At full travel the two outermost stops still have 1.5 units of rail.
const adjust = (amount: number, index: number) => `translate(${(index === 1 ? -2.5 : 2.5) * amount} 0)`;

export function TuneGlyph(props: IconProps) {
  const rails = useGlyphImpulse(adjust, true);
  const clip = `tune-rails-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return (
    <SvgIcon {...props}>
      <defs>
        <clipPath id={clip}>
          <rect x="3" y="3" width="18" height="18" />
        </clipPath>
      </defs>
      <g ref={rails} clipPath={`url(#${clip})`}>
        <path d="M-1 5H13v2H-1zM15 3h2v2h8v2h-8v2h-2z" />
        <path d="M-1 11H7V9h2v6H7v-2H-1zM11 11h14v2H11z" />
        <path d="M-1 17H9v2H-1zM11 15h2v2h12v2H13v2h-2z" />
      </g>
    </SvgIcon>
  );
}

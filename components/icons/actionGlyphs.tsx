'use client';

import type { Ref } from 'react';
import CheckGlyph from '@/components/CheckGlyph';
import { SvgIcon, type IconProps } from './SvgIcon';
import { useGlyphImpulse } from './useGlyphImpulse';

// Open each dot into a short menu row, top to bottom. Pin the right edge of the stack.
const dot = (amount: number) => `translate(14 0) scale(${1 + 0.75 * amount} 1) translate(-14 0)`;

export function MoreGlyph(props: IconProps) {
  const dots = useGlyphImpulse(dot, true);
  return (
    <SvgIcon {...props}>
      <g ref={dots}>
        <circle cx="12" cy="6" r="2" />
        <circle cx="12" cy="12" r="2" />
        <circle cx="12" cy="18" r="2" />
      </g>
    </SvgIcon>
  );
}

// Split Material share at the left joint. Each arm reaches inside the hub, even as the
// branches fold towards one another, so the connections never show a hairline seam.
function fold(amount: number, index: number) {
  return `rotate(${(index === 0 ? 11 : -11) * amount} 6 12)`;
}

/** The inert detail copy and the live button share the same resting ink. */
export function ShareIcon({ arms, ...props }: IconProps & { arms?: Ref<SVGGElement> }) {
  return (
    <SvgIcon {...props}>
      <circle cx="6" cy="12" r="3" />
      <g ref={arms}>
        <path d="M6 12l2.91-.7 7.05-4.11c.54.5 1.25.81 2.04.81 1.66 0 3-1.34 3-3s-1.34-3-3-3-3 1.34-3 3c0 .24.04.47.09.7L8.04 9.81z" />
        <path d="M6 12l2.04 2.19 7.12 4.16c-.05.21-.08.43-.08.65 0 1.61 1.31 2.92 2.92 2.92s2.92-1.31 2.92-2.92-1.31-2.92-2.92-2.92c-.76 0-1.44.3-1.96.77L8.91 12.7z" />
      </g>
    </SvgIcon>
  );
}

export function ShareGlyph(props: IconProps) {
  const arms = useGlyphImpulse(fold);
  return <ShareIcon arms={arms} {...props} />;
}

// Separate the sheets along their existing diagonal. The plus stays a cutout in the front one.
function fan(amount: number, index: number) {
  const distance = (index === 0 ? -1 : 1) * amount;
  return `translate(${distance} ${-distance})`;
}

export function LibraryAddIcon({ sheets, ...props }: IconProps & { sheets?: Ref<SVGGElement> }) {
  return (
    <SvgIcon {...props}>
      <g ref={sheets}>
        <path d="M4 6H2v14c0 1.1.9 2 2 2h14v-2H4z" />
        <path d="M20 2H8c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2m-1 9h-4v4h-2v-4H9V9h4V5h2v4h4z" />
      </g>
    </SvgIcon>
  );
}

export function LibraryAddGlyph(props: IconProps) {
  const sheets = useGlyphImpulse(fan);
  return <LibraryAddIcon sheets={sheets} {...props} />;
}

// The back sheet lifts as the new copy slides out. Clipboard confirmation is independent:
// a denied write still acknowledges the press but never draws a check.
const separate = (amount: number, index: number) => {
  const direction = index === 0 ? -1 : 1;
  return `translate(${direction * 1.5 * amount} ${direction * 0.8 * amount})`;
};

export function CopyGlyph({ receipt }: { receipt?: number }) {
  const sheets = useGlyphImpulse(separate);
  return (
    <SvgIcon className="copy-glyph" data-copied={receipt ? '' : undefined}>
      <g className="copy-sheets" ref={sheets}>
        <path d="M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12z" />
        <path d="M19 5H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2m0 16H8V7h11z" />
      </g>
      <g className="copy-receipt">
        <CheckGlyph
          key={receipt}
          weight="light"
          className="size-full text-success"
          pathProps={{ pathLength: 1, strokeDasharray: '1.1 1.1' }}
        />
      </g>
    </SvgIcon>
  );
}

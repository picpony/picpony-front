'use client';

import type { IconProps } from './SvgIcon';
import { librarySheet, StackGlyph } from './StackGlyph';

const SHEET = librarySheet({
  outline: 'M17 4v5l-1-.75L15 9V4zm3 12H8V4h5v9l3-2.25L19 13V4h1z',
  solid: 'M20 12l-2.5-1.5L15 12V4h5z',
});

export function FavoritesGlyph(props: IconProps & { filled?: boolean }) {
  return <StackGlyph {...props} sheet={SHEET} />;
}

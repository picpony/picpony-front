'use client';

import type { CSSProperties } from 'react';
import CheckGlyph from '@/components/CheckGlyph';
import type { FaceScheme, PaletteHues, PaletteTone } from '@/lib/appearance';
import { cn } from '@/lib/utils';

/**
 * A palette tile's own press-wave tint (`--ripple-color`), drawn from its dominant primary bar
 * pair in both harmony modes: the darker of `primary` / `onPrimary` in light and the lighter in
 * dark, so the wave follows the tile's own brand hue while contrasting against its miniature page.
 */
export function tileRippleStyle(tone: PaletteTone, scheme: 'light' | 'dark'): CSSProperties {
  const color =
    scheme === 'light'
      ? tone.onPrimary === '#ffffff'
        ? tone.primary
        : tone.onPrimary
      : tone.onPrimary === '#ffffff'
        ? tone.onPrimary
        : tone.primary;
  return { '--ripple-color': color } as CSSProperties;
}

/**
 * Geometry per size. `tile` fills a responsive 56dp-tall theme preview (the palette cards in
 * /settings, and 从图片取色's options); `featured` fills the 64dp-tall seasonal showcase preview;
 * `compact` a 48 × 36 one (`ColorPicker`'s 副色相 tiles). The bar takes a little under half the
 * height at every size — the theme's identity is its bar, so it is the largest area — and the page
 * holds one row: the selection's pill at the leading edge (scaled proportionally to the tile's
 * width so wide cards do not leave a hollow middle and narrow cards never crowd the dot), the
 * accent's dot at the trailing one.
 */
const SIZES = {
  tile: { bar: 'h-6', row: 'top-6 px-2', pick: 'h-2.5 w-1/2 max-w-12', accent: 'size-2.5' },
  featured: { bar: 'h-7', row: 'top-7 px-2.5', pick: 'h-3 w-1/2 max-w-14', accent: 'size-3' },
  compact: { bar: 'h-4', row: 'top-4 px-1.5', pick: 'h-2 w-5', accent: 'size-2' },
} as const;

/** Concave 4-point sparkle star (16×16) matching the Christmas wordmark star in `AppLayout`. */
const SPARKLE_STAR_PATH = 'M8 0.6 Q9.15 6.85 15.4 8 Q9.15 9.15 8 15.4 Q6.85 9.15 0.6 8 Q6.85 6.85 8 0.6 Z';

/**
 * A theme in miniature: a band of its `primary` across the top — its app bar — over its own page,
 * and on the page what a selection wears there and, under 多色, a dot of the accent. A tile shows
 * *a theme*, where a disc is the shape of *a colour*: the chip this replaced quartered a disc to
 * fit a theme into it, and a pale second colour greyed the pie. Here each colour sits where the
 * theme puts it, at the size it has there — the selection a quiet pill, the accent a mark — so 单色
 * shows one hue and 多色 its two more without a word of explanation.
 *
 * **Borderless.** The page is the theme's `surface-container-lowest`, the one step that separates
 * by tone from every surface a tile is drawn on (numbers on `FACE_ROLES`, `lib/paletteRule.ts`;
 * ASSERTION 16) — this app separates by tone, and a keyline around a tile is an edge the tone
 * already draws. The caller's box gives the corner and clips; under forced colours the box draws
 * the system's edge itself, since these fills are flattened to the canvas.
 *
 * **The selected tile carries a check badge at its top-right**: a disc of the theme's `primary`
 * with its `on-primary` tick — the pair every theme clears. It sits on the bar, so in colour the
 * disc is the bar and the tick is what shows; the disc is there for forced colours, where it takes
 * the system's selection pair (Highlight under HighlightText) while the bar goes to the canvas. A
 * 20dp disc 2dp inside the corner is concentric with `ImagePalettePicker`'s 12dp tile and clears
 * `/settings`'s concentric 8dp preview corner cleanly.
 *
 * Colours are inline for the reason `PalettePreview` gives: every token is the active theme's.
 * Every layer sits at a negative z-index, under the state layer's pseudo-element in the tile's own
 * stacking context, so a hover tints the whole miniature evenly — the badge included, or its disc
 * would surface out of a tinted bar.
 */
export default function PaletteTileFace({
  tone,
  face,
  hues,
  selected = false,
  size = 'tile',
  variant = 'default',
}: {
  /** The theme's bar in the scheme in force. */
  tone: PaletteTone;
  /** Its face in the scheme in force. */
  face: FaceScheme;
  /** 配色方案 in force: which page and selection, and whether the accent is shown. */
  hues: PaletteHues;
  selected?: boolean;
  size?: keyof typeof SIZES;
  /** Optional seasonal miniature motif rendered inside the bar at `-z-10`. */
  variant?: 'default' | 'christmas';
}) {
  const multi = hues === 'multi';
  const geometry = SIZES[size];
  const christmas = variant === 'christmas';
  return (
    <>
      <span
        aria-hidden="true"
        className="absolute inset-0 -z-10"
        style={{ background: multi ? face.page : face.monoPage }}
      />
      <span
        aria-hidden="true"
        className={cn('absolute inset-x-0 top-0 -z-10', geometry.bar)}
        style={{ background: tone.primary }}
      >
        {christmas && (
          <span
            className="forced-colors:hidden pointer-events-none absolute inset-0 overflow-hidden"
            style={{ color: tone.onPrimary }}
          >
            {/* Leading sparkle trio kept clear of the top-right selected check disc. */}
            <svg
              viewBox="0 0 16 16"
              className="absolute top-1/2 left-2 size-3.5 -translate-y-1/2 opacity-85"
              fill="currentColor"
            >
              <path d={SPARKLE_STAR_PATH} transform="rotate(12 8 8)" />
            </svg>
            <svg viewBox="0 0 16 16" className="absolute top-1 left-6 size-2 opacity-45" fill="currentColor">
              <path d={SPARKLE_STAR_PATH} transform="rotate(-10 8 8)" />
            </svg>
            <svg viewBox="0 0 16 16" className="absolute bottom-1 left-8 size-1.5 opacity-30" fill="currentColor">
              <path d={SPARKLE_STAR_PATH} transform="rotate(16 8 8)" />
            </svg>
            <span className="absolute inset-x-0 bottom-0 h-px opacity-25" style={{ background: tone.onPrimary }} />
          </span>
        )}
      </span>
      <span
        aria-hidden="true"
        className={cn('absolute inset-x-0 bottom-0 -z-10 flex items-center justify-between', geometry.row)}
      >
        <span className={cn('rounded-full', geometry.pick)} style={{ background: multi ? face.pick : face.monoPick }} />
        {multi && <span className={cn('rounded-full', geometry.accent)} style={{ background: face.accent }} />}
      </span>
      {selected && (
        <span
          aria-hidden="true"
          className="forced-selected absolute top-0.5 right-0.5 -z-10 grid size-5 place-items-center rounded-full"
          style={{ background: tone.primary, color: tone.onPrimary }}
        >
          <CheckGlyph className="size-3.5" />
        </span>
      )}
    </>
  );
}

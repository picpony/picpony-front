/**
 * Unified media sizing rules, optimizer presets, and Derpibooru rendition selection.
 *
 * Plain isomorphic module (safe in Server Components, Client Components and Node tests):
 * every gallery card, banner, detail surface, thumbnail and share preview derives its
 * rendition and CSS `sizes` from this single table instead of hand-rolling fallback chains.
 */

export type GalleryImageSize = 'small' | 'medium' | 'large';
export type DetailImageSize = 'medium' | 'large' | 'full';

export interface MediaSizePreferences {
  gallery: GalleryImageSize;
  detail: DetailImageSize;
}

export const DEFAULT_GALLERY_IMAGE_SIZE: GalleryImageSize = 'medium';
export const DEFAULT_DETAIL_IMAGE_SIZE: DetailImageSize = 'large';

export const DEFAULT_MEDIA_SIZE_PREFERENCES: MediaSizePreferences = {
  gallery: DEFAULT_GALLERY_IMAGE_SIZE,
  detail: DEFAULT_DETAIL_IMAGE_SIZE,
};

/** Single optimizer quality across the entire app (configured in `next.config.ts`). */
export const IMAGE_QUALITY = 82;

/**
 * Semantic `sizes` strings for `/_next/image`, matched against `next.config.ts`'s
 * `imageSizes` (`[64, 128, 256, 384]`) and `deviceSizes` (`[640, 960, 1280, 1920]`).
 */
export const MEDIA_SIZES = {
  /** Compact list thumbnails (48–56 dp): history, posts, reports, search preview, share dialog. */
  micro: '56px',
  /** Account settings preview tile. */
  accountPreview: '128px',
  /** Message share card thumbnail. */
  shareCard: '224px',
  /** Reverse-image search modal preview. */
  searchPreview: '(min-width: 640px) 344px, 100vw',
  /** Reading-column media: forum post cover and embedded BBCode pictures. */
  content: '(max-width: 960px) 100vw, 900px',
  /** Profile page hero banner. */
  profileBanner: '(min-width: 1024px) 1024px, 100vw',
} as const;

export function parseGalleryImageSize(raw: unknown): GalleryImageSize {
  return raw === 'small' || raw === 'medium' || raw === 'large' ? raw : DEFAULT_GALLERY_IMAGE_SIZE;
}

export function parseDetailImageSize(raw: unknown): DetailImageSize {
  return raw === 'medium' || raw === 'large' || raw === 'full' ? raw : DEFAULT_DETAIL_IMAGE_SIZE;
}

// ---------------------------------------------------------------------------
// Derpibooru renditions
// ---------------------------------------------------------------------------

/**
 * Derpibooru's renditions and the box each is fitted into (never upscaled past the original).
 * `tall` is left out: it is a long-strip format, not a general-purpose thumbnail.
 */
const RENDITION_BOXES = [
  ['thumb_small', 150, 150],
  ['thumb', 250, 250],
  ['small', 320, 240],
  ['medium', 800, 600],
  ['large', 1280, 1024],
] as const;

export type RenditionName = (typeof RENDITION_BOXES)[number][0];

type RenditionSlot = RenditionName | 'thumb_tiny' | 'full';

export interface MediaRepresentations {
  full?: string;
  large?: string;
  medium?: string;
  small?: string;
  thumb?: string;
  thumb_small?: string;
  thumb_tiny?: string;
}

export interface MediaImageCandidate {
  format?: string;
  animated?: unknown;
  width?: number;
  height?: number;
  size?: number;
  view_url?: string;
  representations?: MediaRepresentations;
}

/** A still frame at this density does not read soft in motion; past it the bytes are wasted. */
export const ANIMATED_MAX_DENSITY = 1.5;

/** Detail images above either threshold drop from `large` to `medium` under default `large` mode. */
const DETAIL_LARGE_MAX_BYTES = 16 * 1024 * 1024;
const DETAIL_LARGE_MAX_PIXELS = 40_000_000;

const RENDITION_ORDER: readonly RenditionName[] = ['thumb_small', 'thumb', 'small', 'medium', 'large'];

/** The width a rendition comes out at for a `width` × `height` original. */
export function renditionWidth(name: RenditionName, width: number, height: number): number {
  const box = RENDITION_BOXES.find(([n]) => n === name);
  if (!box || !(width > 0) || !(height > 0)) return 0;
  const scale = Math.min(1, box[1] / width, box[2] / height);
  return Math.round(width * scale);
}

/**
 * The smallest rendition at least `targetWidth` wide (10% short still counts — a slightly soft
 * frame does not read in motion), capped at `maxRendition` when specified; falls back to the
 * largest available within the cap (or any available if the cap is absent).
 */
export function pickRendition(
  representations: Partial<Record<RenditionName, string>> | undefined,
  width: number,
  height: number,
  targetWidth: number,
  maxRendition: RenditionName = 'large',
): string {
  const maxIndex = RENDITION_ORDER.indexOf(maxRendition);
  const limit = maxIndex >= 0 ? maxIndex : RENDITION_BOXES.length - 1;
  let best = '';
  for (let i = 0; i <= limit; i += 1) {
    const [name] = RENDITION_BOXES[i];
    const url = representations?.[name];
    if (typeof url !== 'string' || !url) continue;
    best = url;
    if (renditionWidth(name, width, height) >= targetWidth * 0.9) return url;
  }
  if (best) return best;
  for (let i = limit + 1; i < RENDITION_BOXES.length; i += 1) {
    const [name] = RENDITION_BOXES[i];
    const url = representations?.[name];
    if (typeof url === 'string' && url) return url;
  }
  return '';
}

function selectRendition(image: MediaImageCandidate | null | undefined, order: readonly RenditionSlot[]): string {
  if (!image) return '';
  const reps = image.representations;
  for (const slot of order) {
    const url = slot === 'full' ? reps?.full || image.view_url : reps?.[slot];
    if (typeof url === 'string' && url) return url;
  }
  return image.view_url || '';
}

function selectFromRepresentations(
  representations: Partial<MediaRepresentations> | null | undefined,
  order: readonly RenditionSlot[],
): string {
  if (!representations) return '';
  for (const slot of order) {
    const url = representations[slot];
    if (typeof url === 'string' && url) return url;
  }
  return '';
}

const MICRO_ORDER: readonly RenditionSlot[] = [
  'thumb',
  'small',
  'thumb_small',
  'medium',
  'thumb_tiny',
  'large',
  'full',
];
const SHARE_ORDER: readonly RenditionSlot[] = [
  'small',
  'thumb',
  'medium',
  'thumb_small',
  'thumb_tiny',
  'large',
  'full',
];
const STAGE_IMAGE_ORDER: readonly RenditionSlot[] = [
  'large',
  'medium',
  'small',
  'thumb',
  'thumb_small',
  'thumb_tiny',
  'full',
];
const STAGE_VIDEO_ORDER: readonly RenditionSlot[] = [
  'medium',
  'large',
  'small',
  'thumb',
  'thumb_small',
  'thumb_tiny',
  'full',
];

const GALLERY_STILL_ORDERS: Record<GalleryImageSize, readonly RenditionSlot[]> = {
  small: ['small', 'thumb', 'medium', 'thumb_small', 'thumb_tiny', 'large', 'full'],
  medium: ['medium', 'small', 'thumb', 'thumb_small', 'thumb_tiny', 'large', 'full'],
  large: ['large', 'medium', 'small', 'thumb', 'thumb_small', 'thumb_tiny', 'full'],
};

const GALLERY_VIDEO_ORDERS: Record<GalleryImageSize, readonly RenditionSlot[]> = {
  small: ['small', 'thumb', 'thumb_small', 'thumb_tiny', 'medium', 'large', 'full'],
  medium: ['small', 'thumb', 'thumb_small', 'thumb_tiny', 'medium', 'large', 'full'],
  large: ['medium', 'small', 'thumb', 'thumb_small', 'thumb_tiny', 'large', 'full'],
};

const DETAIL_IMAGE_ORDERS: Record<DetailImageSize, readonly RenditionSlot[]> = {
  medium: ['medium', 'large', 'full', 'small', 'thumb', 'thumb_small', 'thumb_tiny'],
  large: ['large', 'medium', 'full', 'small', 'thumb', 'thumb_small', 'thumb_tiny'],
  full: ['full', 'large', 'medium', 'small', 'thumb', 'thumb_small', 'thumb_tiny'],
};

const DETAIL_VIDEO_ORDERS: Record<DetailImageSize, readonly RenditionSlot[]> = {
  medium: ['medium', 'small', 'large', 'full', 'thumb', 'thumb_small', 'thumb_tiny'],
  large: ['medium', 'large', 'full', 'small', 'thumb', 'thumb_small', 'thumb_tiny'],
  full: ['full', 'large', 'medium', 'small', 'thumb', 'thumb_small', 'thumb_tiny'],
};

/** Compact thumbnail for list rows, browsing history, moderation reports and direct detail previews. */
export function microImageSource(image: MediaImageCandidate | null | undefined): string {
  return selectRendition(image, MICRO_ORDER);
}

/** Thumbnail embedded into message share cards (`small` preferred, then `thumb`, then `medium`). */
export function shareImageSource(representations: Partial<MediaRepresentations> | null | undefined): string {
  return selectFromRepresentations(representations, SHARE_ORDER);
}

/** Best still source for a gallery card or folder cover at the requested gallery size. */
export function galleryStillSource(
  image: MediaImageCandidate,
  size: GalleryImageSize = DEFAULT_GALLERY_IMAGE_SIZE,
): string {
  return selectRendition(image, GALLERY_STILL_ORDERS[size]);
}

/** Best video stream for a gallery card hover preview at the requested gallery size. */
export function galleryVideoSource(
  image: MediaImageCandidate,
  size: GalleryImageSize = DEFAULT_GALLERY_IMAGE_SIZE,
): string {
  return selectRendition(image, GALLERY_VIDEO_ORDERS[size]);
}

/**
 * Whether a gallery card / folder cover bypasses `/_next/image`:
 * - Animated pictures always bypass (the optimizer passes animations through unresized).
 * - `large` (高清) bypasses so the card paints the full 1280px CDN derivative directly without
 *   downscaling it back to 384/640px or re-encoding it — also letting Hero transitions reuse
 *   the detail's exact `large` bitmap from the browser cache.
 */
export function shouldBypassGalleryOptimizer(
  animated: boolean,
  size: GalleryImageSize = DEFAULT_GALLERY_IMAGE_SIZE,
): boolean {
  return animated || size === 'large';
}

/**
 * Shared card image URL for `ImageCard`, `FolderCard` and `ImageGridSkeleton`: identical still
 * fallback and animated rendition selection so folder handoffs reuse the exact cached bitmap.
 */
export function galleryImageSource(
  image: MediaImageCandidate,
  {
    animated,
    targetWidth,
    size = DEFAULT_GALLERY_IMAGE_SIZE,
  }: { animated: boolean; targetWidth?: number; size?: GalleryImageSize },
): string {
  const still = galleryStillSource(image, size);
  if (!animated) return still;
  if (typeof targetWidth === 'number' && targetWidth > 0) {
    return pickRendition(image.representations, image.width || 0, image.height || 0, targetWidth, size) || still;
  }
  return (size === 'small' ? image.representations?.thumb_small : undefined) || image.representations?.thumb || still;
}

/** Stage still source for large showcase surfaces such as the 近日推荐 banner. */
export function stageImageSource(image: MediaImageCandidate | null | undefined): string {
  return selectRendition(image, STAGE_IMAGE_ORDER);
}

/** Stage video source for large showcase surfaces such as the 近日推荐 banner. */
export function stageVideoSource(image: MediaImageCandidate | null | undefined): string {
  return selectRendition(image, STAGE_VIDEO_ORDER);
}

/** Detail-page still image source honoring the device's `detailImageSize` preference. */
export function detailImageSource(
  image: MediaImageCandidate | null | undefined,
  size: DetailImageSize = DEFAULT_DETAIL_IMAGE_SIZE,
): string {
  if (!image) return '';
  if (size === 'large') {
    const oversized =
      (image.size || 0) > DETAIL_LARGE_MAX_BYTES || (image.width || 0) * (image.height || 0) > DETAIL_LARGE_MAX_PIXELS;
    if (oversized) return selectRendition(image, DETAIL_IMAGE_ORDERS.medium);
  }
  return selectRendition(image, DETAIL_IMAGE_ORDERS[size]);
}

/** Detail-page video source honoring the device's `detailImageSize` preference. */
export function detailVideoSource(
  image: MediaImageCandidate | null | undefined,
  size: DetailImageSize = DEFAULT_DETAIL_IMAGE_SIZE,
): string {
  return selectRendition(image, DETAIL_VIDEO_ORDERS[size]);
}

/** Unscaled original file (`full` or `view_url`) for the fullscreen lightbox, slideshows and downloads. */
export function originalMediaSource(image: MediaImageCandidate | null | undefined): string {
  return selectRendition(image, ['full']);
}

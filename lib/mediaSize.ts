import { derpiVideoPosterUrl } from '@/lib/videoFormat';

/**
 * Unified media sizing rules, optimizer presets, and Derpibooru rendition selection.
 *
 * Plain isomorphic module (safe in Server Components, Client Components and Node tests).
 *
 * Upstream contract (`derpibooru/philomena`, `PhilomenaWeb.ImageView.thumb_urls/2`):
 * Every visible image/video record (JPEG, PNG/APNG, GIF, SVG, WebM) always populates all 8
 * standard `representations` keys (`thumb_tiny`, `thumb_small`, `thumb`, `small`, `medium`,
 * `large`, `tall`, `full`). Whenever the original already fits inside a rendition box, the
 * server fills that key directly with `full.<ext>`. Initial selection reads a single standard
 * slot (`full` also accepts `view_url`). Only a failed card request needs smaller renditions.
 */

export type GalleryImageSize = 'small' | 'medium';
export type DetailImageSize = 'medium' | 'large';
export type SlideshowImageSize = 'medium' | 'large';
export type DetailVideoSize = 'follow' | 'medium' | 'large' | 'full';
export type ResolvedDetailVideoSize = Exclude<DetailVideoSize, 'follow'>;

export interface MediaSizePreferences {
  gallery: GalleryImageSize;
  detail: DetailImageSize;
  slideshow: SlideshowImageSize;
  detailVideo: DetailVideoSize;
}

export const DEFAULT_GALLERY_IMAGE_SIZE: GalleryImageSize = 'medium';
export const DEFAULT_DETAIL_IMAGE_SIZE: DetailImageSize = 'large';
export const DEFAULT_SLIDESHOW_IMAGE_SIZE: SlideshowImageSize = 'large';
export const DEFAULT_DETAIL_VIDEO_SIZE: DetailVideoSize = 'follow';

export const DEFAULT_MEDIA_SIZE_PREFERENCES: MediaSizePreferences = {
  gallery: DEFAULT_GALLERY_IMAGE_SIZE,
  detail: DEFAULT_DETAIL_IMAGE_SIZE,
  slideshow: DEFAULT_SLIDESHOW_IMAGE_SIZE,
  detailVideo: DEFAULT_DETAIL_VIDEO_SIZE,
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
  return raw === 'small' || raw === 'medium' ? raw : DEFAULT_GALLERY_IMAGE_SIZE;
}

export function parseDetailImageSize(raw: unknown): DetailImageSize {
  return raw === 'medium' || raw === 'large' ? raw : DEFAULT_DETAIL_IMAGE_SIZE;
}

export function parseSlideshowImageSize(raw: unknown): SlideshowImageSize {
  return raw === 'medium' || raw === 'large' ? raw : DEFAULT_SLIDESHOW_IMAGE_SIZE;
}

export function parseDetailVideoSize(raw: unknown): DetailVideoSize {
  return raw === 'follow' || raw === 'medium' || raw === 'large' || raw === 'full' ? raw : DEFAULT_DETAIL_VIDEO_SIZE;
}

/** Resolve `'follow'` to the active detail image size; explicit video sizes stay independent. */
export function resolveDetailVideoSize(
  videoSize: DetailVideoSize,
  imageSize: DetailImageSize,
): ResolvedDetailVideoSize {
  return videoSize === 'follow' ? imageSize : videoSize;
}

// ---------------------------------------------------------------------------
// Derpibooru renditions
// ---------------------------------------------------------------------------

/**
 * Derpibooru's rendition boxes (`Philomena.Images.Thumbnailer.@versions`, never upscaled past the
 * original). `tall` (1024×4096) is omitted: it is a long-strip format, not a general thumbnail.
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

/** The width a rendition comes out at for a `width` × `height` original. */
export function renditionWidth(name: RenditionName, width: number, height: number): number {
  const box = RENDITION_BOXES.find(([n]) => n === name);
  if (!box || !(width > 0) || !(height > 0)) return 0;
  const scale = Math.min(1, box[1] / width, box[2] / height);
  return Math.round(width * scale);
}

/**
 * The smallest rendition at least `targetWidth` wide (10% short still counts — a slightly soft
 * frame does not read in motion), capped at `maxRendition` when specified.
 */
export function pickRendition(
  representations: Partial<Record<RenditionName, string>> | undefined,
  width: number,
  height: number,
  targetWidth: number,
  maxRendition: RenditionName = 'large',
): string {
  const maxIndex = RENDITION_BOXES.findIndex(([name]) => name === maxRendition);
  const limit = maxIndex >= 0 ? maxIndex : RENDITION_BOXES.length - 1;
  let best = '';
  for (let i = 0; i <= limit; i += 1) {
    const [name] = RENDITION_BOXES[i];
    const url = representations?.[name];
    if (typeof url !== 'string' || !url) continue;
    best = url;
    if (renditionWidth(name, width, height) >= targetWidth * 0.9) return url;
  }
  return best;
}

/**
 * Read one standard Philomena rendition slot directly (no multi-slot fallback: Philomena always
 * populates all eight standard keys on visible media, and omits `representations` altogether on
 * hidden/deleted records). `full` also accepts `view_url`.
 */
function readSlot(image: MediaImageCandidate | null | undefined, slot: RenditionSlot): string {
  if (!image) return '';
  const url = slot === 'full' ? image.representations?.full || image.view_url : image.representations?.[slot];
  return typeof url === 'string' && url ? url : '';
}

/** Old history rows and messages may contain a video URL instead of a still. */
export function stillThumbnail(url: string, representations?: MediaRepresentations): string {
  if (!/\.(?:webm|mp4)(?:[?#]|$)/i.test(url)) return url;
  return derpiVideoPosterUrl({ representations: representations ?? { thumb: url } }) ?? '';
}

/** Compact thumbnail for list rows, history and previews. */
export function microImageSource(image: MediaImageCandidate | null | undefined): string {
  return stillThumbnail(readSlot(image, 'thumb'), image?.representations);
}

/** Use a small still or a generated video poster for message cards. */
export function shareImageSource(representations: MediaRepresentations | null | undefined): string {
  const url = representations?.small;
  return typeof url === 'string' ? stillThumbnail(url, representations ?? undefined) : '';
}

/** Still source for a gallery card or folder cover at the requested gallery size. */
export function galleryStillSource(
  image: MediaImageCandidate,
  size: GalleryImageSize = DEFAULT_GALLERY_IMAGE_SIZE,
): string {
  return readSlot(image, size);
}

/** Only a distinct small thumbnail of the same picture can replace a failed medium. */
export function galleryStillFallback(image: MediaImageCandidate, size: GalleryImageSize): string | null {
  if (size !== 'medium') return null;
  const medium = readSlot(image, 'medium');
  const small = readSlot(image, 'small');
  const directory = medium.slice(0, medium.lastIndexOf('/') + 1);
  if (!directory || small === medium || !small.startsWith(directory)) return null;
  return /^small\.(?:jpe?g|png|webp|avif|apng)$/i.test(small.slice(directory.length)) ? small : null;
}

/** Video stream for a gallery card hover preview (`small`). */
export function galleryVideoSource(image: MediaImageCandidate): string {
  return readSlot(image, 'small');
}

/**
 * Shared card image URL for `ImageCard`, `FolderCard` and `ImageGridSkeleton`: identical still
 * slot and animated rendition selection so folder handoffs reuse the exact cached bitmap.
 */
export function galleryImageSource(
  image: MediaImageCandidate,
  {
    animated,
    targetWidth,
    size = DEFAULT_GALLERY_IMAGE_SIZE,
  }: { animated: boolean; targetWidth?: number; size?: GalleryImageSize },
): string {
  if (!animated) return galleryStillSource(image, size);
  if (typeof targetWidth === 'number' && targetWidth > 0) {
    return pickRendition(image.representations, image.width || 0, image.height || 0, targetWidth, size);
  }
  return readSlot(image, size === 'small' ? 'thumb_small' : 'thumb');
}

/** Stage still source (`large`) for large showcase surfaces such as the 近日推荐 banner. */
export function stageImageSource(image: MediaImageCandidate | null | undefined): string {
  return readSlot(image, 'large');
}

/** Stage video source (`medium`) for large showcase surfaces such as the 近日推荐 banner. */
export function stageVideoSource(image: MediaImageCandidate | null | undefined): string {
  return readSlot(image, 'medium');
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
    if (oversized) return readSlot(image, 'medium');
  }
  return readSlot(image, size);
}

/** Detail-page video source at the resolved video size (`medium` / `large` / `full`). */
export function detailVideoSource(
  image: MediaImageCandidate | null | undefined,
  size: ResolvedDetailVideoSize = DEFAULT_DETAIL_IMAGE_SIZE,
): string {
  return readSlot(image, size);
}

/** Slides request the selected rendition even for oversized originals. Some previews only have a view URL. */
export function slideshowImageSource(
  image: MediaImageCandidate | null | undefined,
  size: SlideshowImageSize = DEFAULT_SLIDESHOW_IMAGE_SIZE,
): string {
  return readSlot(image, image?.representations ? size : 'full');
}

/** Unscaled original file (`full` or `view_url`) for single pictures, slideshow videos and downloads. */
export function originalMediaSource(image: MediaImageCandidate | null | undefined): string {
  return readSlot(image, 'full');
}

function urlExtension(url: string): string {
  const segment = url.split(/[?#]/, 1)[0].split('/').pop() ?? '';
  const dot = segment.lastIndexOf('.');
  return dot > 0 ? segment.slice(dot + 1) : '';
}

/** Upper-case format string for a Derpibooru image record (`'UNKNOWN'` when absent). */
export function imageFormatOf(image: MediaImageCandidate | null | undefined): string {
  if (!image) return 'UNKNOWN';
  if (image.format) return image.format.toUpperCase();
  const url =
    originalMediaSource(image) ||
    image.representations?.large ||
    image.representations?.medium ||
    image.representations?.thumb ||
    '';
  return (urlExtension(url) || 'UNKNOWN').toUpperCase();
}

/** Whether a Derpibooru image record is a video (`WEBM` or `MP4`). */
export function isVideoImage(image: MediaImageCandidate | null | undefined, format = imageFormatOf(image)): boolean {
  return format === 'WEBM' || format === 'MP4';
}

/**
 * An animated non-video picture: the optimizer passes animations through unresized, so cards
 * pick a Derpibooru rendition sized for the card instead (R12-001).
 */
export function isAnimatedImage(image: MediaImageCandidate | null | undefined, format = imageFormatOf(image)): boolean {
  if (!image || isVideoImage(image, format)) return false;
  return image.animated === true || format === 'GIF' || format === 'APNG';
}

'use client';

import { HERO_BACKGROUND_SELECTOR, HERO_BACKGROUND_VISUAL_SELECTOR, HERO_UNCLIP_SELECTOR } from './constants';
import type { HeroRect } from './geometry';

export type VisualMedia = HTMLImageElement | HTMLVideoElement;

export type DomLease = {
  release: () => void;
};

export const NO_OP_LEASE: DomLease = { release() {} };

type LeasedStyleProperty =
  | 'opacity'
  | 'visibility'
  | 'pointerEvents'
  | 'transform'
  | 'transformOrigin'
  | 'transition'
  | 'willChange'
  | 'minHeight'
  | 'touchAction';

/** Concrete routed-detail controls hidden without transition during a closing flight. */
const CLOSING_FLIGHT_CHROME_SELECTOR = '[data-image-detail-zoom], [data-image-detail-step-arrow]';
/** Routed-detail OverlayScrollbars tracks hidden immediately during a closing flight. */
const CLOSING_FLIGHT_SCROLLBAR_SELECTOR = '.os-detail-slot > .os-scrollbar';

type InlineStyleLeaseEntry = {
  id: symbol;
  value: string;
};

type InlineStyleLeaseState = {
  baseline: string;
  entries: InlineStyleLeaseEntry[];
};

type AttributeLeaseEntry = {
  id: symbol;
  value: string | null;
};

type AttributeLeaseState = {
  hadBaseline: boolean;
  baseline: string | null;
  entries: AttributeLeaseEntry[];
};

/**
 * Stacked inline-style ownership. Concurrent sessions (a retiring close beneath
 * a fresh open) routinely want the same property on the same node; last writer
 * wins visually and releasing out of order still restores the correct value.
 */
const inlineStyleLeases = new WeakMap<HTMLElement, Map<LeasedStyleProperty, InlineStyleLeaseState>>();
/** Stacked attribute ownership, mirroring `inlineStyleLeases` for overlapping route seals. */
const attributeLeases = new WeakMap<HTMLElement, Map<string, AttributeLeaseState>>();

function escapeSelector(value: string) {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, '\\$&');
}

export function normalizeHeroSrc(src: string) {
  if (!src) return '';
  try {
    return new URL(src, window.location.href).href;
  } catch {
    return src;
  }
}

export function getHeroRect(element: HTMLElement): HeroRect {
  const rect = element.getBoundingClientRect();
  return {
    top: rect.top,
    left: rect.left,
    width: rect.width,
    height: rect.height,
  };
}

/**
 * The detail's landing box with its window/counter-transform pair removed. Their sampled
 * tracks are inverse at keyframes, but can drift between them. Measuring that drift as layout
 * re-aims a flight at a box the resting detail will never occupy; see docs/hero.md#opening.
 * Both window boxes fill the untransformed overlay, so the counter box supplies the complete
 * axis-aligned projection, including the transform origins, without changing any live track.
 */
export function getHeroRestingDetailRect(element: HTMLElement, overlay: HTMLElement): HeroRect {
  const rect = getHeroRect(element);
  const unclip = overlay.querySelector<HTMLElement>(HERO_UNCLIP_SELECTOR);
  if (!unclip?.contains(element)) return rect;
  const projected = getHeroRect(unclip);
  const host = getHeroRect(overlay);
  if (Math.min(projected.width, projected.height, host.width, host.height) <= 0) return rect;
  const scaleX = host.width / projected.width;
  const scaleY = host.height / projected.height;
  return {
    left: host.left + (rect.left - projected.left) * scaleX,
    top: host.top + (rect.top - projected.top) * scaleY,
    width: rect.width * scaleX,
    height: rect.height * scaleY,
  };
}

/**
 * The corner a flyer or a container mask starts from. Read rather than assumed: the
 * gallery tile and the detail media happen to share 16dp today, and pinning either one
 * would silently break the morph the day the shape scale moves.
 */
export function getHeroCornerRadius(element: HTMLElement) {
  return Number.parseFloat(getComputedStyle(element).borderRadius) || 0;
}

/**
 * Whether a detail media target rides inside a sticky split pane rather than scrolling with the
 * detail's scroller. A sticky target stays pinned to the overlay's own box while the right info
 * feed scrolls, so an opening flyer must mount in the non-scrolling plane (`fixedAnchor`) and
 * compositor scroll-follow must translate only the scrolling right-column blocks.
 */
export function isHeroTargetSticky(target: HTMLElement | null): boolean {
  if (!target?.isConnected) return false;
  const pane = target.closest<HTMLElement>('[data-image-detail-media-pane]');
  if (!pane) return false;
  return getComputedStyle(pane).position === 'sticky';
}

const MATRIX_2D_RE = /^matrix\(([^,]+),([^,]+),([^,]+),([^,]+),([^,]+),([^)]+)\)$/;

export type ParsedMatrix2D = {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
};

/**
 * Parse a computed 2D CSS `matrix(a, b, c, d, e, f)` string without allocating `DOMMatrixReadOnly`.
 * Returns `null` for `matrix3d(...)`, `'none'`, or malformed strings so callers can fall back.
 */
export function parseMatrix2D(transform: string): ParsedMatrix2D | null {
  const match = MATRIX_2D_RE.exec(transform);
  if (!match) return null;
  const a = Number(match[1]);
  const b = Number(match[2]);
  const c = Number(match[3]);
  const d = Number(match[4]);
  const e = Number(match[5]);
  const f = Number(match[6]);
  if (
    !Number.isFinite(a) ||
    !Number.isFinite(b) ||
    !Number.isFinite(c) ||
    !Number.isFinite(d) ||
    !Number.isFinite(e) ||
    !Number.isFinite(f)
  ) {
    return null;
  }
  return { a, b, c, d, e, f };
}

type RectInverter = (box: HeroRect) => HeroRect;

function createAncestorRectInverter(
  ancestor: HTMLElement,
  priorInverters: readonly RectInverter[],
): RectInverter | null {
  const style = getComputedStyle(ancestor);
  const transform = style.transform;
  if (!transform || transform === 'none') return null;

  const parsed = parseMatrix2D(transform);
  if (parsed) {
    // Hero background and pull motion are axis-aligned. Refuse a rotated/skewed matrix
    // rather than inventing a bounding box whose corners do not match media.
    if (Math.abs(parsed.b) > 0.0001 || Math.abs(parsed.c) > 0.0001) return null;
    if (Math.abs(parsed.a) <= 1e-9 || Math.abs(parsed.d) <= 1e-9) return null;
    // Pure 2D translation (`a === 1, d === 1`): transform-origin cancels out identically,
    // saving an extra `getBoundingClientRect()` and `transformOrigin` parse on every pull.
    if (Math.abs(parsed.a - 1) <= 1e-6 && Math.abs(parsed.d - 1) <= 1e-6) {
      const { e, f } = parsed;
      return (box) => ({
        top: box.top - f,
        left: box.left - e,
        width: box.width,
        height: box.height,
      });
    }
    const [originX = 0, originY = 0] = style.transformOrigin
      .split(/\s+/)
      .slice(0, 2)
      .map((value) => Number.parseFloat(value) || 0);
    let transformedAncestor = getHeroRect(ancestor);
    for (let i = 0; i < priorInverters.length; i += 1) {
      transformedAncestor = priorInverters[i](transformedAncestor);
    }
    const { a, d, e, f } = parsed;
    const worldOriginX = transformedAncestor.left - e + a * originX;
    const worldOriginY = transformedAncestor.top - f + d * originY;
    const mapX = (x: number) => (x - worldOriginX - e) / a + worldOriginX;
    const mapY = (y: number) => (y - worldOriginY - f) / d + worldOriginY;
    return (box) => {
      const left = mapX(box.left);
      const top = mapY(box.top);
      const right = mapX(box.left + box.width);
      const bottom = mapY(box.top + box.height);
      return {
        top,
        left,
        width: right - left,
        height: bottom - top,
      };
    };
  }

  try {
    const matrix = new DOMMatrixReadOnly(transform);
    if (Math.abs(matrix.b) > 0.0001 || Math.abs(matrix.c) > 0.0001) return null;
    const [originX = 0, originY = 0] = style.transformOrigin
      .split(/\s+/)
      .slice(0, 2)
      .map((value) => Number.parseFloat(value) || 0);
    let transformedAncestor = getHeroRect(ancestor);
    for (let i = 0; i < priorInverters.length; i += 1) {
      transformedAncestor = priorInverters[i](transformedAncestor);
    }
    const shiftX = originX + matrix.e - matrix.a * originX - matrix.c * originY;
    const shiftY = originY + matrix.f - matrix.b * originX - matrix.d * originY;
    const worldOriginX = transformedAncestor.left - shiftX + originX;
    const worldOriginY = transformedAncestor.top - shiftY + originY;
    const inverse = matrix.inverse();
    const map = (x: number, y: number) => {
      const point = new DOMPoint(x - worldOriginX, y - worldOriginY).matrixTransform(inverse);
      return { x: point.x + worldOriginX, y: point.y + worldOriginY };
    };
    return (box) => {
      const topLeft = map(box.left, box.top);
      const bottomRight = map(box.left + box.width, box.top + box.height);
      return {
        top: topLeft.y,
        left: topLeft.x,
        width: bottomRight.x - topLeft.x,
        height: bottomRight.y - topLeft.y,
      };
    };
  } catch {
    return null;
  }
}

/**
 * Measure an element as if transformed ancestor(s) were at rest.
 *
 * The gallery sinks under an open detail view, so a thumbnail measured during
 * that sink reports a shrunken box. Likewise, a pull-to-dismiss translates the
 * detail's pull container (`.os-detail-slot` or `.image-detail-overlay-scroll`),
 * so passing either `content`, `pullTarget` or `[data-image-detail-overlay]` strips
 * every pull-level transform strictly below `[data-image-detail-unclip]` without
 * touching container-transform `clip`/`unclip` or window-scroll tracks.
 */
export function getHeroRectWithoutAncestorTransform(element: HTMLElement, ancestor: HTMLElement | null): HeroRect {
  let rect = getHeroRect(element);
  if (!ancestor || !ancestor.contains(element)) return rect;

  const overlay = ancestor.closest?.<HTMLElement>('[data-image-detail-overlay]') ?? null;
  if (!overlay) {
    const inverter = createAncestorRectInverter(ancestor, []);
    return inverter ? inverter(rect) : rect;
  }

  // Inside a detail overlay: collect ancestors from `element` upward up to (but excluding)
  // `[data-image-detail-unclip]`, so passing `route.content`, `pullTarget`, or `overlay`
  // consistently strips the pull transform regardless of which container owns it.
  const unclip = overlay.querySelector?.<HTMLElement>(HERO_UNCLIP_SELECTOR) ?? null;
  const stopAt = unclip && unclip.contains(element) ? unclip : overlay;
  const chain: HTMLElement[] = [];
  for (let current = element.parentElement; current && current !== stopAt; current = current.parentElement) {
    chain.push(current);
  }
  if (stopAt === overlay && !chain.includes(overlay)) chain.push(overlay);

  // Strip outermost-to-innermost so nested transforms unwind in exact screen-to-local order.
  const inverters: RectInverter[] = [];
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const inverter = createAncestorRectInverter(chain[index], inverters);
    if (!inverter) continue;
    rect = inverter(rect);
    inverters.push(inverter);
  }
  return rect;
}

export function findImageHeroThumbnail(imageId: number, sourceKey?: string | null) {
  const id = escapeSelector(String(imageId));
  /* Profile uploads and favourites can contain the same image, and TabPanes
     keeps both trees. Land in the active pane rather than the first DOM match.
     Check layout, not visibility: the flight itself hides the real thumbnail
     while its captured frame is on screen. */
  const activeCandidates = [
    ...document.querySelectorAll<HTMLElement>(`[data-image-hero-role="thumbnail"][data-image-hero-id="${id}"]`),
  ].filter((candidate) => {
    /* Every enclosing pane, not only the nearest: a concealed pane keeps its layout
       (`content-visibility: hidden`), so a card in the active inner pane of a concealed outer
       one still has client rects — and reading them would lay the hidden subtree out. */
    for (
      let pane = candidate.closest('[data-tab-pane]');
      pane;
      pane = pane.parentElement?.closest('[data-tab-pane]') ?? null
    ) {
      if (!pane.hasAttribute('data-tab-pane-active')) return false;
    }
    return true;
  });
  if (sourceKey) {
    for (const candidate of activeCandidates) {
      if (candidate.dataset.imageHeroSourceKey === sourceKey && candidate.getClientRects().length > 0) {
        return candidate;
      }
    }
  }
  for (const candidate of activeCandidates) {
    if (sourceKey && candidate.dataset.imageHeroSourceKey === sourceKey) continue;
    if (candidate.getClientRects().length > 0) return candidate;
  }
  return null;
}

/** The card link around a picture's thumbnail — where focus returns as its detail closes. */
export function findImageHeroCardLink(imageId: number, sourceKey?: string | null) {
  return findImageHeroThumbnail(imageId, sourceKey)?.closest<HTMLElement>('a') ?? null;
}

/**
 * Whether enough of a gallery card is on screen for a return flight to land on it — half of it,
 * or half the gallery's height for a card taller than that. A card scrolled off (or, after
 * 上一张 / 下一张, one the list never scrolled to) would carry the picture out of view instead
 * of home; the close asks the list to reveal it first.
 */
export function isHeroThumbnailInView(
  thumbnail: HTMLElement | null,
  preread?: {
    cardRect?: HeroRect | null;
    host?: Pick<HeroRect, 'top' | 'left' | 'width' | 'height'> | null;
    background?: HTMLElement | null;
  },
) {
  if (!thumbnail?.isConnected) return false;
  let top: number;
  let left: number;
  let width: number;
  let height: number;
  if (preread?.host) {
    ({ top, left, width, height } = preread.host);
  } else {
    const scroller = document.querySelector<HTMLElement>(HERO_BACKGROUND_SELECTOR);
    if (!scroller) return false;
    const box = scroller.getBoundingClientRect();
    top = box.top + scroller.clientTop;
    left = box.left + scroller.clientLeft;
    width = scroller.clientWidth;
    height = scroller.clientHeight;
  }
  const background = preread?.background !== undefined ? preread.background : getHeroBackgroundVisual();
  const card = preread?.cardRect ?? getHeroRectWithoutAncestorTransform(thumbnail, background);
  const bottom = top + height;
  const right = left + width;
  const visibleWidth = Math.min(card.left + card.width, right) - Math.max(card.left, left);
  const visibleHeight = Math.min(card.top + card.height, bottom) - Math.max(card.top, top);
  if (visibleWidth <= 0 || visibleHeight <= 0) return false;
  return visibleHeight >= Math.min(card.height, height) / 2;
}

let backgroundVisual: HTMLElement | null = null;

/**
 * The gallery layer that sinks behind an open detail view.
 *
 * Memoized because it is read on every frame of a dismiss drag; a document-wide
 * query per frame was the most expensive thing in the gesture. The cache
 * self-heals whenever the node is replaced by a route change.
 */
export function getHeroBackgroundVisual() {
  if (backgroundVisual?.isConnected) return backgroundVisual;
  backgroundVisual = document.querySelector<HTMLElement>(HERO_BACKGROUND_VISUAL_SELECTOR);
  return backgroundVisual;
}

// ---------------------------------------------------------------------------
// Visual media resolution
// ---------------------------------------------------------------------------

export function getVisualMediaSrc(media: VisualMedia) {
  return normalizeHeroSrc(media.currentSrc || media.getAttribute('src') || '');
}

export function getMediaSize(media: VisualMedia) {
  const isVideo = media instanceof HTMLVideoElement;
  if (isVideo && media.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return null;
  if (!isVideo && !media.complete) return null;
  const width = isVideo ? media.videoWidth : media.naturalWidth;
  const height = isVideo ? media.videoHeight : media.naturalHeight;
  return width > 0 && height > 0 ? { width, height } : null;
}

/**
 * The pixels the element actually decoded, which is what a capture should be sized from.
 *
 * `naturalWidth` is not that for a `srcset` image: the spec makes it the *density-corrected*
 * width, `pixels / (w-descriptor / sizes)`. A production card is `next/image` with a `w`-descriptor
 * srcset, so a 244px card on a 2× screen that downloaded the 640px file reports `naturalWidth`
 * 244, and a capture sized from it threw away 60% of the card's own pixels — the flyer took off
 * blurrier than the card it left. Dev serves the card unoptimized (a bare `src`, density 1), which
 * is why only production showed it.
 *
 * Same URL, bare `src`: the document's list of available images answers it synchronously with
 * the bitmap already decoded, density 1. Where it does not (an engine without that path), the
 * chosen candidate's `w` descriptor is the file's width, at most a few percent over when the
 * optimizer would not upscale — and `drawImage` maps the whole bitmap either way.
 */
const MAX_MEDIA_PIXEL_SIZE_CACHE = 64;
const mediaPixelSizeCache = new Map<string, { readonly width: number; readonly height: number }>();

function readCachedMediaPixelSize(key: string) {
  const cached = mediaPixelSizeCache.get(key);
  if (!cached) return null;
  mediaPixelSizeCache.delete(key);
  mediaPixelSizeCache.set(key, cached);
  return { width: cached.width, height: cached.height };
}

function writeCachedMediaPixelSize(key: string, value: { width: number; height: number }) {
  const entry = { width: value.width, height: value.height };
  mediaPixelSizeCache.delete(key);
  mediaPixelSizeCache.set(key, entry);
  while (mediaPixelSizeCache.size > MAX_MEDIA_PIXEL_SIZE_CACHE) {
    mediaPixelSizeCache.delete(mediaPixelSizeCache.keys().next().value!);
  }
  return { width: entry.width, height: entry.height };
}

export function getMediaPixelSize(media: VisualMedia, originalWidth?: number) {
  const size = getMediaSize(media);
  if (!size || !(media instanceof HTMLImageElement) || !media.srcset || !media.currentSrc) return size;
  const cacheKey = `${media.currentSrc}\n${size.width}x${size.height}`;
  const cached = readCachedMediaPixelSize(cacheKey);
  if (cached) return cached;

  const descriptor = getSrcsetWidth(media.srcset, media.currentSrc);
  // When the chosen `srcset` `w` descriptor does not exceed the upstream source's known pixel
  // width, Next.js's optimizer serves exact `w`-wide output — compute the decoded dimensions
  // directly without allocating a synchronous `new Image()` probe on cold pointerdown.
  if (descriptor > 0 && typeof originalWidth === 'number' && originalWidth > 0 && descriptor <= originalWidth) {
    const resolved =
      descriptor <= size.width
        ? size
        : {
            width: descriptor,
            height: Math.max(1, Math.round((size.height * descriptor) / size.width)),
          };
    return writeCachedMediaPixelSize(cacheKey, resolved);
  }

  const probe = new Image();
  probe.src = media.currentSrc;
  if (probe.complete && probe.naturalWidth > 0 && probe.naturalHeight > 0) {
    const resolved =
      probe.naturalWidth >= size.width ? { width: probe.naturalWidth, height: probe.naturalHeight } : size;
    return writeCachedMediaPixelSize(cacheKey, resolved);
  }
  probe.removeAttribute('src');
  const resolved =
    descriptor <= size.width
      ? size
      : {
          width: descriptor,
          height: Math.max(1, Math.round((size.height * descriptor) / size.width)),
        };
  return writeCachedMediaPixelSize(cacheKey, resolved);
}

function getSrcsetWidth(srcset: string, currentSrc: string) {
  for (const candidate of srcset.split(/,\s+/)) {
    const [url, descriptor] = candidate.trim().split(/\s+/);
    if (!url || !descriptor?.endsWith('w')) continue;
    let resolved = url;
    try {
      resolved = new URL(url, document.baseURI).href;
    } catch {
      continue;
    }
    if (resolved === currentSrc) return Number.parseInt(descriptor, 10) || 0;
  }
  return 0;
}

function isPaintableVisualMedia(media: VisualMedia) {
  if (!getVisualMediaSrc(media) || !getMediaSize(media)) return false;
  if (media instanceof HTMLImageElement) return true;
  return media.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
}

function getPresentedMediaOpacity(media: VisualMedia) {
  const style = getComputedStyle(media);
  if (style.display === 'none' || style.visibility === 'hidden') return 0;
  const opacity = Number.parseFloat(style.opacity);
  return Number.isFinite(opacity) ? opacity : 1;
}

/**
 * Find the media element that is actually on screen inside `element`.
 *
 * A detail target stacks a preview layer over a full-resolution layer and
 * cross-fades them, so the answer depends on presented opacity rather than on
 * which layer exists. Data attributes stay CSS/debug mirrors, never the gate.
 */
export function getVisualMedia(element: HTMLElement | null): VisualMedia | null {
  if (!element) return null;
  const directMedia = element instanceof HTMLImageElement || element instanceof HTMLVideoElement ? element : null;
  const isThumbnail = !directMedia && element.dataset?.imageHeroRole === 'thumbnail';
  const detailHost = isThumbnail
    ? null
    : directMedia?.hasAttribute('data-image-detail-layer')
      ? directMedia.hasAttribute('data-image-detail-hero-active')
        ? directMedia
        : directMedia.closest<HTMLElement>('[data-image-detail-hero-active]')
      : element.hasAttribute('data-image-detail-hero-active')
        ? element
        : directMedia
          ? null
          : element.querySelector<HTMLElement>('[data-image-detail-hero-active]');

  if (detailHost) {
    const layers = [
      ...(detailHost.matches('img[data-image-detail-layer], video[data-image-detail-layer]')
        ? [detailHost as VisualMedia]
        : []),
      ...detailHost.querySelectorAll<VisualMedia>('img[data-image-detail-layer], video[data-image-detail-layer]'),
    ].filter((media) => media.closest<HTMLElement>('[data-image-detail-hero-active]') === detailHost);
    const final = layers.find((media) => media.dataset.imageDetailLayer === 'final') ?? null;
    const preview = layers.find((media) => media.dataset.imageDetailLayer === 'preview') ?? null;
    const previewOpacity = preview && isPaintableVisualMedia(preview) ? getPresentedMediaOpacity(preview) : 0;
    if (preview && previewOpacity >= 1) return preview;
    const finalOpacity = final && isPaintableVisualMedia(final) ? getPresentedMediaOpacity(final) : 0;
    if (preview && previewOpacity > 0.001 && previewOpacity >= finalOpacity) return preview;
    return final && finalOpacity > 0.001 ? final : null;
  }

  if (directMedia) return isPaintableVisualMedia(directMedia) ? directMedia : null;
  const candidates = element.querySelectorAll<VisualMedia>('img, video');
  for (let index = 0; index < candidates.length; index += 1) {
    const media = candidates.item(index);
    if (media && isPaintableVisualMedia(media)) return media;
  }
  return null;
}

export function isAnimatedVisualSource(src: string) {
  if (!src) return false;
  let decoded = src;
  try {
    decoded = decodeURIComponent(src);
  } catch {
    // A malformed escape does not prevent the plain URL checks below.
  }
  if (/(?:\.gif|\.apng)(?:[?#]|$)/i.test(decoded)) return true;
  try {
    const base = typeof window === 'undefined' ? 'http://localhost/' : window.location.href;
    const nested = new URL(decoded, base).searchParams.get('url');
    if (!nested || nested === src) return false;
    let decodedNested = nested;
    try {
      decodedNested = decodeURIComponent(nested);
    } catch {
      // The URLSearchParams value may already be decoded.
    }
    return /(?:\.gif|\.apng)(?:[?#]|$)/i.test(decodedNested);
  } catch {
    return false;
  }
}

/** Media whose pixels change over time cannot be captured ahead of activation. */
export function isVolatileVisualMedia(media: VisualMedia) {
  return media instanceof HTMLVideoElement || isAnimatedVisualSource(getVisualMediaSrc(media));
}

// ---------------------------------------------------------------------------
// Leases
// ---------------------------------------------------------------------------

export function leaseInlineStyles(
  element: HTMLElement,
  values: Partial<Record<LeasedStyleProperty, string>>,
): DomLease {
  const entries = Object.entries(values) as Array<[LeasedStyleProperty, string]>;
  const leaseId = Symbol('hero-inline-style');
  let elementLeases = inlineStyleLeases.get(element);
  if (!elementLeases) {
    elementLeases = new Map();
    inlineStyleLeases.set(element, elementLeases);
  }
  const leases = elementLeases;

  entries.forEach(([property, value]) => {
    let state = leases.get(property);
    if (!state) {
      state = { baseline: element.style[property], entries: [] };
      leases.set(property, state);
    }
    const entry: InlineStyleLeaseEntry = { id: leaseId, value };
    state.entries.push(entry);
    try {
      element.style[property] = value;
      // Record the browser's canonical inline serialization (e.g. `transition: 'none'`) so release
      // recognizes ownership even when a shorthand expands on readback.
      const applied = element.style[property];
      if (typeof applied === 'string') entry.value = applied;
    } catch {
      // Ignore browser-specific readonly style members.
    }
  });

  let released = false;
  return {
    release() {
      if (released) return;
      released = true;
      for (let index = entries.length - 1; index >= 0; index -= 1) {
        const [property] = entries[index];
        const state = leases.get(property);
        if (!state) continue;
        const leaseIndex = state.entries.findIndex((entry) => entry.id === leaseId);
        if (leaseIndex < 0) continue;
        const wasTop = leaseIndex === state.entries.length - 1;
        const [removed] = state.entries.splice(leaseIndex, 1);
        // Only the visible (top) owner may write; inner releases just unstack.
        if (!wasTop) continue;

        const next = state.entries.at(-1);
        // Something outside the lease system took over this property; leave it.
        if (!next && element.style[property] !== removed.value) {
          leases.delete(property);
          continue;
        }
        try {
          element.style[property] = next?.value ?? state.baseline;
        } catch {
          // Element may have disconnected during route reconciliation.
        }
        if (!next) leases.delete(property);
      }
      if (leases.size === 0) inlineStyleLeases.delete(element);
    },
  };
}

function applyAttribute(element: HTMLElement, name: string, value: string | null) {
  if (value === null) element.removeAttribute(name);
  else element.setAttribute(name, value);
}

export function leaseAttribute(element: HTMLElement, name: string, value: string | null): DomLease {
  const leaseId = Symbol('hero-attribute');
  let elementLeases = attributeLeases.get(element);
  if (!elementLeases) {
    elementLeases = new Map();
    attributeLeases.set(element, elementLeases);
  }
  const leases = elementLeases;
  let state = leases.get(name);
  if (!state) {
    state = {
      hadBaseline: element.hasAttribute(name),
      baseline: element.getAttribute(name),
      entries: [],
    };
    leases.set(name, state);
  }
  state.entries.push({ id: leaseId, value });
  applyAttribute(element, name, value);

  let released = false;
  return {
    release() {
      if (released) return;
      released = true;
      const currentState = leases.get(name);
      if (!currentState) return;
      const leaseIndex = currentState.entries.findIndex((entry) => entry.id === leaseId);
      if (leaseIndex < 0) return;
      const wasTop = leaseIndex === currentState.entries.length - 1;
      currentState.entries.splice(leaseIndex, 1);
      // Only the visible (top) owner may write; inner releases just unstack.
      if (!wasTop) return;

      const next = currentState.entries.at(-1);
      if (!next) {
        const current = element.getAttribute(name);
        leases.delete(name);
        if (leases.size === 0) attributeLeases.delete(element);
        // Something outside the lease system took over this attribute; leave it.
        if (value === null ? current !== null : current !== value) return;
        if (currentState.hadBaseline && currentState.baseline !== null) {
          element.setAttribute(name, currentState.baseline);
        } else {
          element.removeAttribute(name);
        }
        return;
      }
      applyAttribute(element, name, next.value);
    },
  };
}

export function combineHeroLeases(...leases: Array<DomLease | null | undefined>): DomLease {
  let released = false;
  return {
    release() {
      if (released) return;
      released = true;
      for (let index = leases.length - 1; index >= 0; index -= 1) {
        try {
          leases[index]?.release();
        } catch {
          // Best-effort: one disconnected node cannot block the rest.
        }
      }
    },
  };
}

/** Hide the real element whose pixels the flyer is currently presenting. */
export function leaseHeroVisibility(element: HTMLElement | null, visible: boolean): DomLease {
  if (!element) return NO_OP_LEASE;
  return leaseInlineStyles(element, {
    opacity: visible ? '1' : '0',
    pointerEvents: visible ? '' : 'none',
  });
}

/** Fade a gallery card's score/format badges while its thumbnail is in flight. */
export function leaseHeroCardChrome(element: HTMLElement | null): DomLease {
  const card = element?.closest<HTMLElement>('.image-hero-card-link');
  if (!card) return NO_OP_LEASE;
  return combineHeroLeases(
    ...[...card.querySelectorAll<HTMLElement>('[data-image-hero-chrome]')].map((chrome) =>
      leaseInlineStyles(chrome, { opacity: '0', willChange: 'opacity' }),
    ),
  );
}

/**
 * Lease inline suppression directly on concrete detail zoom/step controls and scrollbar tracks
 * during a closing flight so those nodes do not rely on ancestor `[data-image-hero-flight]` rules.
 */
export function leaseHeroClosingFlightChrome(overlay: HTMLElement | null): DomLease {
  if (!overlay || typeof overlay.querySelectorAll !== 'function') return NO_OP_LEASE;
  const leases: DomLease[] = [];
  overlay.querySelectorAll<HTMLElement>(CLOSING_FLIGHT_CHROME_SELECTOR).forEach((node) => {
    leases.push(leaseInlineStyles(node, { opacity: '0', transition: 'none' }));
  });
  overlay.querySelectorAll<HTMLElement>(CLOSING_FLIGHT_SCROLLBAR_SELECTOR).forEach((node) => {
    leases.push(
      leaseInlineStyles(node, { opacity: '0', visibility: 'hidden', pointerEvents: 'none', transition: 'none' }),
    );
  });
  return leases.length > 0 ? combineHeroLeases(...leases) : NO_OP_LEASE;
}

/**
 * Make a detail route invisible and non-interactive without unmounting it.
 *
 * **`visibility`, not `opacity`.** `IconButton` carries `opacity` in its own transition
 * list, so a seal that also set `opacity: 0` made the routed back affordance ramp 0 → 1
 * over 200ms while the Stage's copy was hidden in the same frame by `visibility` — one
 * blink per open. `visibility: hidden` hides the subtree, takes the node out of the tab
 * order, and is not transitionable, so the reveal is a single frame.
 */
export function leaseHeroRouteSealed(nodes: { overlay: HTMLElement; floatingBack: HTMLElement | null }): DomLease {
  const sealed = { visibility: 'hidden', pointerEvents: 'none' } as const;
  return combineHeroLeases(
    leaseInlineStyles(nodes.overlay, sealed),
    leaseAttribute(nodes.overlay, 'inert', ''),
    leaseAttribute(nodes.overlay, 'data-image-hero-route-state', 'sealed'),
    nodes.floatingBack ? leaseInlineStyles(nodes.floatingBack, sealed) : null,
  );
}

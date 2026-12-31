'use client';

import type { ImagePreview } from '@/lib/types/image';
import {
  cancelOtherBackgroundImageDetailPrefetch,
  prefetchImageDetail,
  type DetailRequestPriority,
} from '@/lib/detail';
import { HERO_GALLERY_ANCHOR_SELECTOR } from './constants';
import { motionTier } from '@/lib/appearance';
import { detailImageSource, isVideoImage, renditionWidth } from '@/lib/mediaSize';
import { derpiVideoPosterUrl } from '@/lib/videoFormat';
import {
  findImageHeroThumbnail,
  getHeroRect,
  getVisualMedia,
  isAnimatedVisualSource,
  isVolatileVisualMedia,
  normalizeHeroSrc,
} from './dom';
import { captureHeroFrame, isHeroFrameAlive, type FrameAsset } from './frameCache';
import type { ImageHeroSnapshot } from './types';

let detailComponentWarmup: Promise<unknown> | null = null;

/**
 * The last frame a press captured for each picture, so **a card that cannot be captured right
 * now still flies**. `captureHeroFrame` needs the card's `<img>` decoded; one that is reloading
 * — e.g. a retry re-requesting with a cache-busting query or a media-size preference change —
 * reads `complete === false` for that while, and a press then got no snapshot: the open fell
 * through to an ordinary navigation, a cut with no flight. The picture was decoded a moment ago;
 * its frame is still good. A few entries, each a canvas the frame cache already budgets; checked
 * alive before use.
 */
type RetainedFrameEntry = { src: string; asset: FrameAsset };

const lastPressFrames = new Map<number, RetainedFrameEntry>();
const MAX_LAST_PRESS_FRAMES = 6;
/**
 * Intentionally tighter pixel cap (`1152 * 1152 * 2`, below `HERO_FRAME_CACHE_MAX_PIXELS`)
 * shared across `lastPressFrames` and `warmedDetailFrames` so secondary maps cannot pin
 * evicted canvases past the retained-frame memory budget. Kept local to preserve module
 * isolation in unit tests that stub `./constants` and `./frameCache`.
 */
const MAX_RETAINED_FRAME_PIXELS = 1152 * 1152 * 2;

function pruneDeadFrames(store: Map<number, RetainedFrameEntry>) {
  store.forEach((entry, id) => {
    if (!isHeroFrameAlive(entry.asset)) store.delete(id);
  });
}

function countRetainedPixels() {
  const seen = new Set<FrameAsset>();
  let total = 0;
  for (const store of [lastPressFrames, warmedDetailFrames]) {
    store.forEach(({ asset }) => {
      if (seen.has(asset)) return;
      seen.add(asset);
      total += asset.pixels;
    });
  }
  return total;
}

function evictOldestFrame(
  store: Map<number, RetainedFrameEntry>,
  protectedStore: Map<number, RetainedFrameEntry>,
  protectedId: number,
) {
  for (const id of store.keys()) {
    if (store === protectedStore && id === protectedId) continue;
    store.delete(id);
    return true;
  }
  return false;
}

function trimRetainedFrames(protectedStore: Map<number, RetainedFrameEntry>, protectedId: number) {
  pruneDeadFrames(lastPressFrames);
  pruneDeadFrames(warmedDetailFrames);
  while (countRetainedPixels() > MAX_RETAINED_FRAME_PIXELS) {
    if (evictOldestFrame(lastPressFrames, protectedStore, protectedId)) continue;
    if (evictOldestFrame(warmedDetailFrames, protectedStore, protectedId)) continue;
    break;
  }
}

function rememberPressFrame(imageId: number, src: string, asset: FrameAsset) {
  lastPressFrames.delete(imageId);
  lastPressFrames.set(imageId, { src, asset });
  while (lastPressFrames.size > MAX_LAST_PRESS_FRAMES) {
    lastPressFrames.delete(lastPressFrames.keys().next().value!);
  }
  trimRetainedFrames(lastPressFrames, imageId);
}

function fallbackPressFrame(imageId: number): { src: string; asset: FrameAsset } | null {
  for (const store of [lastPressFrames, warmedDetailFrames]) {
    const entry = store.get(imageId);
    if (!entry) continue;
    if (isHeroFrameAlive(entry.asset)) return entry;
    store.delete(imageId);
  }
  return null;
}

/**
 * Detail-sized frames **already rasterised**, per image id — for steps (上一张 / 下一张) only.
 *
 * When the viewer arrives on a picture, both neighbours are warmed (`warmImageHeroSource`), so
 * a step lands on a detail-sized preview instead of the gallery card's ~300px variant
 * (`prepareImageHeroStep`). The opening flight does not read this: it takes off from the
 * card's own frame and sharpens in the air from the detail's final `<img>`
 * (`lib/hero/upgrade.ts`).
 *
 * A canvas, not an `<img>`: the probe is dropped as soon as the canvas exists, and the canvas
 * is the unit `heroFrameCache` budgets in pixels.
 *
 * **Recorded only after `decode()` resolves**: a source that has not decoded paints nothing.
 *
 * Cross-origin is fine: the canvas may be *tainted* (a derpicdn derivative is not same-origin),
 * and nothing in the hero path reads pixels back. Do not add a readback here without giving
 * this an opt-in `crossOrigin`, which derpicdn may not answer.
 */
const warmedDetailFrames = new Map<number, RetainedFrameEntry>();
/**
 * Four, and the number is a memory bound rather than a mirror of `HERO_FRAME_CACHE_LIMIT`.
 * These canvases also land in `heroFrameCache`, whose per-entry budget a landscape `medium`
 * capture slightly exceeds — six would flush every gallery-card frame out of that cache *and*
 * hold six of its own on top, ~22MB of backing store on a phone. Four covers both neighbours of
 * the current picture and of the one just left.
 */
const MAX_WARMED_DETAIL_FRAMES = 4;

/** In-flight probes, so arriving on the same neighbourhood twice is one download per picture. */
const warmingDetail = new Set<number>();

/**
 * Start decoding a **viewer neighbour's** picture, and remember it once it is genuinely ready,
 * so a step (上一张 / 下一张) lands on a detail-sized preview (`prepareImageHeroStep`).
 *
 * Steps only. The opening flight no longer warms anything: it takes off from the card's own
 * frame and sharpens in the air from the detail's final `<img>` (`lib/hero/upgrade.ts`).
 * Runs in every motion tier, because a step paints this rung as its preview in all of them.
 */
export function warmImageHeroSource(image: ImagePreview | null | undefined) {
  if (!image || typeof window === 'undefined') return;
  if (warmedDetailFrames.has(image.id) || warmingDetail.has(image.id)) return;
  if (isVideoImage(image)) return;
  /* `medium` is the smallest rung that reads at the detail's size (800px against the ~944px well);
     the same URL becomes the step's `previewSrc`, so it is one fetch for two consumers. */
  const url = detailImageSource(image, 'medium');
  // A medium alias can be the original. Wait until that neighbour is actually selected.
  if (url === image.representations?.full || url === image.view_url) return;
  /* An animated source is excluded rather than captured: a freshly decoded copy is at frame 0,
     and a still canvas of it would freeze the preview on a frame nobody chose. */
  if (!url || isAnimatedVisualSource(url)) return;
  const probe = new Image();
  probe.decoding = 'async';
  probe.src = url;
  warmingDetail.add(image.id);
  void probe
    .decode()
    .then(() => {
      if (probe.naturalWidth <= 0 || warmedDetailFrames.has(image.id)) return;
      const asset = captureHeroFrame(probe);
      if (!asset) return;
      warmedDetailFrames.delete(image.id);
      warmedDetailFrames.set(image.id, { src: url, asset });
      while (warmedDetailFrames.size > MAX_WARMED_DETAIL_FRAMES) {
        warmedDetailFrames.delete(warmedDetailFrames.keys().next().value!);
      }
      trimRetainedFrames(warmedDetailFrames, image.id);
    })
    .catch(() => {
      /* A network failure, a 404, or a format the browser will not decode. The step falls back to
         the card's frame or the preview URL, which is what it had before this existed. */
    })
    .finally(() => {
      warmingDetail.delete(image.id);
    });
}

export function warmImageHero(imageId?: number, priority: DetailRequestPriority = 'immediate') {
  detailComponentWarmup ??= import('@/components/PicDetail').catch(() => {
    detailComponentWarmup = null;
  });
  if (imageId === undefined) return detailComponentWarmup;
  if (priority === 'immediate') cancelOtherBackgroundImageDetailPrefetch(imageId);
  return Promise.all([detailComponentWarmup, prefetchImageDetail(imageId, { priority }).catch(() => undefined)]);
}

/**
 * Upper bound on the decoded upstream file width feeding `visual` so `getMediaPixelSize` can
 * safely bypass its synchronous `new Image()` probe whenever the chosen `srcset` `w` descriptor
 * fits inside the actual upstream rendition (never over-estimating portrait renditions).
 */
function resolveUpstreamSourceWidth(image: ImagePreview, visual: HTMLElement | null): number | undefined {
  const width = image.width;
  const height = image.height;
  if (!(width > 0) || !(height > 0)) return undefined;
  if (typeof HTMLImageElement === 'undefined' || !(visual instanceof HTMLImageElement) || !visual.currentSrc) {
    return width;
  }
  const src = visual.currentSrc;
  if (/(?:\/|%2f)small\./i.test(src)) return renditionWidth('small', width, height);
  if (/(?:\/|%2f)medium\./i.test(src)) return renditionWidth('medium', width, height);
  if (/(?:\/|%2f)large\./i.test(src)) return renditionWidth('large', width, height);
  if (/(?:\/|%2f)thumb\./i.test(src)) return renditionWidth('thumb', width, height);
  if (/(?:\/|%2f)thumb_small\./i.test(src)) return renditionWidth('thumb_small', width, height);
  return width;
}

export function prepareImageHero(
  image: ImagePreview,
  source: HTMLElement | null,
  canAnimate: boolean,
): ImageHeroSnapshot | null {
  if (!source) return null;
  const visual = getVisualMedia(source);
  const mediaType = visual instanceof HTMLVideoElement ? 'video' : 'image';
  /* **The card's own frame, always**, and the preview layer paints the same variant, so the two
     cannot disagree. The card's bitmap is sized for a card; the flyer sharpens in the air from
     the detail's final `<img>` (`lib/hero/upgrade.ts`) rather than needing anything sharper
     before take-off. */
  const captured = captureHeroFrame(visual, resolveUpstreamSourceWidth(image, visual));
  const fallback = captured ? null : fallbackPressFrame(image.id);
  const previewFrame = captured ?? fallback?.asset ?? null;
  if (!previewFrame) return null;
  const previewSrc = normalizeHeroSrc(fallback?.src || visual?.currentSrc || visual?.getAttribute('src') || '');
  if (captured && mediaType === 'image' && previewSrc) rememberPressFrame(image.id, previewSrc, captured);
  const rect = getHeroRect(source);
  return {
    image,
    previewSrc,
    previewFrame,
    sourceKey: source.dataset.imageHeroSourceKey ?? null,
    sourceRect: rect,
    mediaType,
    canAnimate: canAnimate && rect.width > 0 && rect.height > 0,
    createdAt: Date.now(),
  };
}

/**
 * The snapshot a step (上一张 / 下一张) lands on: what the detail paints the moment it swaps,
 * before the record arrives. The list's own preview record, and the best bitmap already decoded
 * for the picture — the card's, when the list is showing it, or the rung warmed when the viewer
 * arrived beside it (`warmImageHeroSource`). There is no press to capture from, so the frame
 * may be absent: it matters only to a later flight home, which captures the live frame first.
 */
export function prepareImageHeroStep(image: ImagePreview): ImageHeroSnapshot {
  // A banner can show the same image before its card in DOM order. A step
  // still belongs to the gallery sequence, including on history replay.
  const cardKey = `card:${image.id}`;
  const card = findImageHeroThumbnail(image.id, cardKey);
  const visual = card ? getVisualMedia(card) : null;
  const warmedEntry = warmedDetailFrames.get(image.id);
  const warmed = warmedEntry && isHeroFrameAlive(warmedEntry.asset) ? warmedEntry : undefined;
  if (warmedEntry && !warmed) warmedDetailFrames.delete(image.id);
  const cardFrame = visual ? captureHeroFrame(visual, resolveUpstreamSourceWidth(image, visual)) : null;
  const usedWarmed = Boolean(
    warmed && (!visual || !isVolatileVisualMedia(visual)) && (!cardFrame || warmed.asset.pixels > cardFrame.pixels),
  );
  const previewFrame = usedWarmed ? warmed!.asset : cardFrame;
  /* With nothing decoded to show, the smallest rung that reads at the detail's size: `medium` for
     a still, and Derpicdn's `.gif` poster when available for a video (never a `.webm`/`.mp4` video
     URL because the offscreen step uses `mediaType: 'image'`). */
  const fallback = isVideoImage(image) ? (derpiVideoPosterUrl(image) ?? '') : detailImageSource(image, 'medium');
  const previewSrc = normalizeHeroSrc(
    (usedWarmed ? warmed!.src : undefined) || visual?.currentSrc || visual?.getAttribute('src') || fallback,
  );
  return {
    image,
    previewSrc,
    previewFrame,
    sourceKey: card?.dataset.imageHeroSourceKey === cardKey ? cardKey : null,
    mediaType: visual instanceof HTMLVideoElement ? 'video' : 'image',
    canAnimate: false,
    createdAt: Date.now(),
  };
}

export function canAnimateImageHero(snapshot: ImageHeroSnapshot) {
  return Boolean(
    snapshot.canAnimate &&
    /* The flight is a container transform — a box travelling and resizing across the
       screen, the whole of what the reduced tier removes — so only the standard tier
       flies; the other two fall back to an ordinary navigation (under `reduced` the
       overlay fades in instead; under `off` the same rule collapses to 0s).

       Read through `motionTier()` rather than `matchMedia` directly: the tier is an
       attribute on `<html>`, already correct before the first paint, so this is a
       synchronous attribute lookup with no listener and no import cycle. */
    motionTier('image') === 'standard' &&
    typeof HTMLElement !== 'undefined' &&
    typeof HTMLElement.prototype.animate === 'function' &&
    document.querySelector(HERO_GALLERY_ANCHOR_SELECTOR),
  );
}

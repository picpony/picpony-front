'use client';

import { HERO_FRAME_CACHE_LIMIT, HERO_FRAME_MAX_DIMENSION, HERO_FRAME_MAX_DPR, HERO_MAX_HEIGHT_DVH } from './constants';
import { getMediaPixelSize, getVisualMedia, getVisualMediaSrc, isVolatileVisualMedia, type VisualMedia } from './dom';
import { initializeHeroInput, isHeroInteractionQuiet, subscribeHeroInteraction } from './input';
import { clamp } from '@/lib/utils';

const HERO_FRAME_CACHE_MAX_PIXELS = HERO_FRAME_MAX_DIMENSION * HERO_FRAME_MAX_DIMENSION * 6;

export type FrameLease = {
  canvas: HTMLCanvasElement;
  release: (animationsCleared?: boolean) => void;
};

export type FrameAsset = {
  readonly source: string;
  readonly width: number;
  readonly height: number;
  readonly pixels: number;
  acquire: () => FrameLease;
  /** False once the canvas behind it lost its pixels (see `lostPrimaries`). */
  alive: () => boolean;
};

type HeroFrameCapture = {
  source: string;
  sourceWidth: number;
  sourceHeight: number;
  width: number;
  height: number;
  /** `<= 1`. 1 means a 1:1 blit, which needs no resampling filter at all. */
  scale: number;
};

const heroFrameCache = new Map<string, FrameAsset>();
/** Each asset's primary canvas, so a flyer canvas repainted in place can stay indexed in the cache. */
const assetByPrimary = new WeakMap<HTMLCanvasElement, FrameAsset>();
/** Internal source updater so an upgraded primary canvas updates its asset's reported source URL. */
const assetSourceUpdaters = new WeakMap<FrameAsset, (source: string) => void>();

function getHeroFrameDimension(width: number, height: number) {
  const ratio = width / height;
  const maxViewportHeight = window.innerHeight * (HERO_MAX_HEIGHT_DVH / 100);
  const maxHeight = Math.min(maxViewportHeight, height, window.innerWidth / ratio);
  const maxWidth = Math.min(window.innerWidth, width, maxViewportHeight * ratio);
  const dpr = clamp(window.devicePixelRatio || 1, 1, HERO_FRAME_MAX_DPR);
  return clamp(Math.ceil(Math.max(maxWidth, maxHeight) * dpr), 1, HERO_FRAME_MAX_DIMENSION);
}

function getHeroFrameCapture(media: VisualMedia, originalWidth?: number): HeroFrameCapture | null {
  const size = getMediaPixelSize(media, originalWidth);
  if (!size) return null;
  const { width: sourceWidth, height: sourceHeight } = size;
  const maxDimension = getHeroFrameDimension(sourceWidth, sourceHeight);
  const scale = Math.min(1, maxDimension / Math.max(sourceWidth, sourceHeight));
  return {
    source: getVisualMediaSrc(media),
    sourceWidth,
    sourceHeight,
    width: Math.max(1, Math.round(sourceWidth * scale)),
    height: Math.max(1, Math.round(sourceHeight * scale)),
    scale,
  };
}

function getHeroFrameCacheKey(capture: HeroFrameCapture) {
  return [capture.source, `${capture.sourceWidth}x${capture.sourceHeight}`, `${capture.width}x${capture.height}`].join(
    '\n',
  );
}

/**
 * Primaries whose backing store was lost. **A 2D canvas loses its pixels with the GPU context**
 * — on Android that happens on its own: memory pressure, the app going to the background, the GPU
 * process restarting — and a restored context comes back *cleared*. A cached frame does not know:
 * the next flight of that picture took off from a transparent canvas, so the open or the return
 * ran with nothing on screen ("the animation vanished", intermittently, and always again for the
 * same picture, because the cache handed out the same dead canvas). A lost primary leaves the
 * cache, and a frame is checked before it is handed out.
 */
const lostPrimaries = new WeakSet<HTMLCanvasElement>();

function watchContextLoss(canvas: HTMLCanvasElement) {
  canvas.addEventListener(
    'contextlost',
    () => {
      lostPrimaries.add(canvas);
      const owner = assetByPrimary.get(canvas);
      if (!owner) return;
      deleteHeroFrameAsset(owner);
    },
    { once: true },
  );
}

function isCanvasLost(canvas: HTMLCanvasElement) {
  if (lostPrimaries.has(canvas)) return true;
  const context = canvas.getContext('2d') as (CanvasRenderingContext2D & { isContextLost?: () => boolean }) | null;
  return !context || context.isContextLost?.() === true;
}

/** Whether a frame still holds its pixels — see `lostPrimaries`. */
export function isHeroFrameAlive(asset: FrameAsset | null | undefined): asset is FrameAsset {
  return Boolean(asset && asset.alive());
}

function deleteHeroFrameAsset(target: FrameAsset) {
  heroFrameCache.forEach((asset, key) => {
    if (asset === target) heroFrameCache.delete(key);
  });
}

function getCachedHeroFrame(key: string) {
  const cached = heroFrameCache.get(key);
  if (!cached) return null;
  if (!cached.alive()) {
    deleteHeroFrameAsset(cached);
    return null;
  }
  // LRU touch.
  heroFrameCache.delete(key);
  heroFrameCache.set(key, cached);
  return cached;
}

function countHeroFrameCacheUsage() {
  const seen = new Set<FrameAsset>();
  let pixels = 0;
  heroFrameCache.forEach((asset) => {
    if (seen.has(asset)) return;
    seen.add(asset);
    pixels += asset.pixels;
  });
  return { count: seen.size, pixels };
}

function hasHeroFrameAssetAlias(target: FrameAsset) {
  for (const asset of heroFrameCache.values()) {
    if (asset === target) return true;
  }
  return false;
}

function trimHeroFrameCache() {
  let { count, pixels } = countHeroFrameCacheUsage();
  while (count > HERO_FRAME_CACHE_LIMIT || pixels > HERO_FRAME_CACHE_MAX_PIXELS) {
    const oldest = heroFrameCache.entries().next();
    if (oldest.done) break;
    const [key, asset] = oldest.value;
    heroFrameCache.delete(key);
    if (!hasHeroFrameAssetAlias(asset)) {
      count -= 1;
      pixels -= asset.pixels;
    }
  }
}

function clearCanvasPresentation(canvas: HTMLCanvasElement, animationsCleared = false) {
  if (!animationsCleared) {
    canvas.getAnimations?.().forEach((animation) => {
      try {
        animation.cancel();
      } catch {
        // The flight may already have settled and canceled this animation.
      }
    });
  }
  canvas.remove();
  canvas.removeAttribute('style');
  canvas.removeAttribute('class');
  canvas.removeAttribute('aria-hidden');
}

function copyCanvas(source: HTMLCanvasElement) {
  const copy = document.createElement('canvas');
  copy.width = source.width;
  copy.height = source.height;
  const context = copy.getContext('2d');
  if (!context) return null;
  try {
    context.drawImage(source, 0, 0);
  } catch {
    copy.width = 0;
    copy.height = 0;
    return null;
  }
  return copy;
}

function createFrameAsset(source: string, primary: HTMLCanvasElement): FrameAsset {
  let primaryLeased = false;
  let currentSource = source;

  const asset: FrameAsset = {
    get source() {
      return currentSource;
    },
    get width() {
      return primary.width;
    },
    get height() {
      return primary.height;
    },
    get pixels() {
      return primary.width * primary.height;
    },
    alive: () => !isCanvasLost(primary),
    acquire() {
      const ownsPrimary = !primaryLeased;
      const concurrentCopy = ownsPrimary ? null : copyCanvas(primary);
      if (!ownsPrimary && !concurrentCopy) {
        throw new Error('Unable to copy a concurrently leased Hero frame');
      }
      const canvas = ownsPrimary ? primary : concurrentCopy!;
      if (ownsPrimary) primaryLeased = true;

      let released = false;
      return {
        canvas,
        release(animationsCleared = false) {
          if (released) return;
          released = true;
          clearCanvasPresentation(canvas, animationsCleared);
          if (ownsPrimary) {
            primaryLeased = false;
          } else {
            canvas.width = 0;
            canvas.height = 0;
          }
        },
      };
    },
  };
  assetByPrimary.set(primary, asset);
  assetSourceUpdaters.set(asset, (nextSource) => {
    currentSource = nextSource;
  });
  watchContextLoss(primary);
  return asset;
}

export function captureHeroFrame(media: VisualMedia | null, originalWidth?: number): FrameAsset | null {
  if (!media) return null;
  const capture = getHeroFrameCapture(media, originalWidth);
  if (!capture) return null;

  const volatile = isVolatileVisualMedia(media);
  const cacheKey = getHeroFrameCacheKey(capture);
  if (!volatile) {
    const cached = getCachedHeroFrame(cacheKey);
    if (cached) return cached;
  }

  const frame = document.createElement('canvas');
  frame.width = capture.width;
  frame.height = capture.height;
  const context = frame.getContext('2d');
  if (!context) return null;
  /* Quality follows the scale rather than being `high` unconditionally: this `drawImage`
     is the biggest single item in the press handler. At `scale === 1` it is a 1:1 blit —
     a resampling filter has nothing to resample and `high`'s multi-pass filter is pure
     cost — and `medium` covers the genuine downscales: a bitmap that exists for one leg
     behind a growing mask, not the picture the user is going to look at. */
  context.imageSmoothingEnabled = capture.scale < 1;
  context.imageSmoothingQuality = 'medium';
  try {
    context.drawImage(media, 0, 0, frame.width, frame.height);
  } catch {
    frame.width = 0;
    frame.height = 0;
    return null;
  }

  const asset = createFrameAsset(capture.source, frame);
  if (!volatile) {
    heroFrameCache.set(cacheKey, asset);
    trimHeroFrameCache();
  }
  return asset;
}

/**
 * Repaint a **live flyer canvas** from a sharper decoded source of the same picture, in place.
 * Returns whether it repainted. See `lib/hero/upgrade.ts` for why the flight needs this.
 *
 * - Same sizing rule as a capture (`getHeroFrameCapture`), so the result is exactly what a
 *   capture of `media` would have been — never above the viewport × DPR cap.
 * - Only upward: a source with no more pixels than the canvas already holds is ignored, so a final
 *   smaller than the card's capture (a tiny original) never downgrades the flyer.
 * - Decoded `HTMLImageElement` sources blit directly into the live canvas in one pass;
 *   `HTMLVideoElement` sources stage through a scratch canvas first so a mid-seek `drawImage`
 *   error never leaves the resized live canvas blank.
 * - When the canvas is the primary of a cached non-volatile asset, prior cache keys (such as the
 *   card thumbnail URL) stay aliased alongside `media`'s upgraded key — deduplicated in LRU
 *   accounting and exposed through live `FrameAsset` getters — so both return launches and repeat
 *   opens reuse the warm canvas without double-counting pixels (see `docs/hero.md#sharpness`).
 *   Volatile upgrades clear all aliases via `deleteHeroFrameAsset`.
 */
export function repaintHeroFrame(canvas: HTMLCanvasElement, media: VisualMedia): boolean {
  const capture = getHeroFrameCapture(media);
  if (!capture) return false;
  if (capture.width * capture.height <= canvas.width * canvas.height) return false;

  if (media instanceof HTMLImageElement && media.complete && media.naturalWidth > 0) {
    // Already-decoded still images blit directly into the live canvas in one pass, avoiding a
    // full-size temporary offscreen scratch canvas (~5MB) and double blit mid-flight.
    const context = canvas.getContext('2d');
    if (!context) return false;
    canvas.width = capture.width;
    canvas.height = capture.height;
    context.imageSmoothingEnabled = capture.scale < 1;
    context.imageSmoothingQuality = 'medium';
    try {
      context.drawImage(media, 0, 0, canvas.width, canvas.height);
    } catch {
      return false;
    }
  } else {
    // Retain scratch staging for `HTMLVideoElement` (seek/DRM errors can throw after resize).
    const scratch = document.createElement('canvas');
    scratch.width = capture.width;
    scratch.height = capture.height;
    try {
      const scratchContext = scratch.getContext('2d');
      if (!scratchContext) return false;
      scratchContext.imageSmoothingEnabled = capture.scale < 1;
      scratchContext.imageSmoothingQuality = 'medium';
      try {
        scratchContext.drawImage(media, 0, 0, scratch.width, scratch.height);
      } catch {
        return false;
      }

      const context = canvas.getContext('2d');
      if (!context) return false;
      canvas.width = capture.width;
      canvas.height = capture.height;
      context.imageSmoothingEnabled = false;
      try {
        context.drawImage(scratch, 0, 0);
      } catch {
        return false;
      }
    } finally {
      // Release the temporary offscreen backing store immediately rather than waiting for GC.
      scratch.width = 0;
      scratch.height = 0;
    }
  }

  const owner = assetByPrimary.get(canvas);
  if (owner) {
    if (isVolatileVisualMedia(media)) {
      deleteHeroFrameAsset(owner);
    } else {
      // Keep prior keys (e.g. the card thumbnail URL) aliased to the upgraded canvas alongside
      // `media`'s key so return launches and repeat opens hit the warm cache without double-counting
      // pixels or re-uploading on launch (`docs/hero.md#sharpness`).
      assetSourceUpdaters.get(owner)?.(capture.source);
      const nextKey = getHeroFrameCacheKey(capture);
      heroFrameCache.delete(nextKey);
      heroFrameCache.set(nextKey, owner);
      trimHeroFrameCache();
    }
  }
  return true;
}

/**
 * Captures a source's pixels into the cache before they are needed.
 *
 * `immediate` is for the press path, and it changes *when* rather than *what*. The idle
 * path refuses to run while input is active and schedules through `requestIdleCallback`,
 * neither of which can fire during a tap (no hover on touch, no idle callback during a
 * gesture) — so the one capture that mattered always landed synchronously in the click
 * handler, which is exactly the intermittent press-time spike. With `immediate` the
 * capture is posted as a macrotask from `pointerdown`, and pointerdown-to-click is ≥100ms
 * on touch, so the click finds it in the LRU and costs nothing. A press that turns into a
 * scroll therefore pays one `drawImage` it did not need — bounded by the viewport check
 * and the LRU, and one capture against the alternative of paying it at the worst moment.
 */
export function warmImageHeroFrame(source: HTMLElement | null, { immediate = false }: { immediate?: boolean } = {}) {
  if (!source || typeof window === 'undefined') return () => {};
  initializeHeroInput();
  const initialMedia = getVisualMedia(source);
  const initialCapture = initialMedia ? getHeroFrameCapture(initialMedia) : null;
  // Animated media must be captured at activation so the flyer starts on the
  // frame the user actually saw. A warm capture cannot be reused correctly.
  if (initialMedia && isVolatileVisualMedia(initialMedia)) return () => {};
  if (
    initialMedia &&
    initialCapture &&
    !isVolatileVisualMedia(initialMedia) &&
    getCachedHeroFrame(getHeroFrameCacheKey(initialCapture))
  ) {
    return () => {};
  }

  let cancelled = false;
  let finished = false;
  let idleId = 0;
  let timerId = 0;
  let firstFrame = 0;
  let secondFrame = 0;

  const clearScheduled = () => {
    if (idleId && typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(idleId);
    if (timerId) window.clearTimeout(timerId);
    if (firstFrame) cancelAnimationFrame(firstFrame);
    if (secondFrame) cancelAnimationFrame(secondFrame);
    idleId = 0;
    timerId = 0;
    firstFrame = 0;
    secondFrame = 0;
  };

  const finish = () => {
    if (finished) return;
    finished = true;
    clearScheduled();
    source.removeEventListener('load', schedule, true);
    source.removeEventListener('loadeddata', schedule, true);
    releaseInteraction();
  };

  const captureFrame = () => {
    idleId = 0;
    timerId = 0;
    if (cancelled || finished) return;
    if (!source.isConnected) {
      finish();
      return;
    }
    if (!immediate && !isHeroInteractionQuiet()) return;
    const media = getVisualMedia(source);
    if (!media) return;
    if (isVolatileVisualMedia(media)) {
      finish();
      return;
    }
    const rect = source.getBoundingClientRect();
    if (rect.bottom >= -200 && rect.top <= window.innerHeight + 200) {
      captureHeroFrame(media);
    }
    finish();
  };

  const schedule = () => {
    clearScheduled();
    if (cancelled || finished) return;
    if (immediate) {
      // A macrotask, not an idle callback: an idle callback does not run while a
      // gesture is live, which is the whole reason this option exists.
      timerId = window.setTimeout(captureFrame, 0);
      return;
    }
    if (!isHeroInteractionQuiet()) return;
    if ('requestIdleCallback' in window) {
      idleId = window.requestIdleCallback(captureFrame, { timeout: 200 });
    } else {
      firstFrame = requestAnimationFrame(() => {
        firstFrame = 0;
        secondFrame = requestAnimationFrame(() => {
          secondFrame = 0;
          captureFrame();
        });
      });
    }
  };

  const releaseInteraction = subscribeHeroInteraction(schedule);
  source.addEventListener('load', schedule, true);
  source.addEventListener('loadeddata', schedule, true);
  schedule();
  return () => {
    cancelled = true;
    clearScheduled();
    source.removeEventListener('load', schedule, true);
    source.removeEventListener('loadeddata', schedule, true);
    releaseInteraction();
  };
}

const DETAIL_FINAL_SELECTOR = 'img.image-detail-final';
const DETAIL_FINAL_WARM_FRAMES = 4;

/**
 * Warm a settled detail route's final `<img>` into `heroFrameCache` during a post-`detail-idle`
 * idle slice (after the settle frames) so return launches hit warm cache even when mid-flight
 * `repaintHeroFrame` did not run (e.g. small originals or post-handoff final loads). When
 * `repaintHeroFrame` already re-keyed the upgraded canvas, `captureHeroFrame` hits the LRU in
 * O(1) with zero extra allocation (`docs/hero.md#sharpness`).
 */
export function warmHeroDetailFinalFrame(target: HTMLElement | null, isStillActive: () => boolean = () => true) {
  if (!target || typeof window === 'undefined') return () => {};
  initializeHeroInput();
  let cancelled = false;
  let frame = 0;
  let idleId = 0;
  let timerId = 0;
  let watchedImg: HTMLImageElement | null = null;
  let releaseInteraction: (() => void) | null = null;

  const clearScheduled = () => {
    if (frame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
    if (idleId && typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(idleId);
    if (timerId) window.clearTimeout(timerId);
    frame = 0;
    idleId = 0;
    timerId = 0;
  };

  const cleanup = () => {
    if (cancelled) return;
    cancelled = true;
    clearScheduled();
    if (watchedImg) {
      watchedImg.removeEventListener('load', onImgLoad);
      watchedImg = null;
    }
    releaseInteraction?.();
    releaseInteraction = null;
  };

  const tryCapture = () => {
    idleId = 0;
    timerId = 0;
    if (cancelled) return;
    if (!target.isConnected || !isStillActive()) {
      cleanup();
      return;
    }
    if (!isHeroInteractionQuiet()) {
      releaseInteraction ??= subscribeHeroInteraction(scheduleIdle);
      return;
    }
    const finalImg = target.querySelector?.<HTMLImageElement>(DETAIL_FINAL_SELECTOR) ?? null;
    if (!finalImg) {
      cleanup();
      return;
    }
    if (isVolatileVisualMedia(finalImg)) {
      cleanup();
      return;
    }
    if (finalImg.complete && finalImg.naturalWidth > 0) {
      captureHeroFrame(finalImg);
      cleanup();
      return;
    }
    if (watchedImg !== finalImg) {
      watchedImg?.removeEventListener('load', onImgLoad);
      watchedImg = finalImg;
      finalImg.addEventListener('load', onImgLoad, { once: true });
    }
  };

  const scheduleIdle = () => {
    if (cancelled || idleId || timerId) return;
    if (!target.isConnected || !isStillActive()) {
      cleanup();
      return;
    }
    if (!isHeroInteractionQuiet()) {
      releaseInteraction ??= subscribeHeroInteraction(scheduleIdle);
      return;
    }
    if (typeof window.requestIdleCallback === 'function') {
      idleId = window.requestIdleCallback(tryCapture, { timeout: 200 });
    } else {
      timerId = window.setTimeout(tryCapture, 50);
    }
  };

  const onImgLoad = () => {
    watchedImg = null;
    scheduleIdle();
  };

  let remainingFrames = DETAIL_FINAL_WARM_FRAMES;
  const stepFrame = () => {
    frame = 0;
    if (cancelled) return;
    if (!target.isConnected || !isStillActive()) {
      cleanup();
      return;
    }
    remainingFrames -= 1;
    if (remainingFrames > 0 && typeof requestAnimationFrame === 'function') {
      frame = requestAnimationFrame(stepFrame);
      return;
    }
    scheduleIdle();
  };

  if (typeof requestAnimationFrame === 'function') {
    frame = requestAnimationFrame(stepFrame);
  } else {
    timerId = window.setTimeout(tryCapture, 50);
  }

  return cleanup;
}

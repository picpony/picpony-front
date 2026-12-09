'use client';

import { HERO_FRAME_CACHE_LIMIT, HERO_FRAME_MAX_DIMENSION, HERO_FRAME_MAX_DPR, HERO_MAX_HEIGHT_DVH } from './constants';
import { getMediaPixelSize, getVisualMedia, getVisualMediaSrc, isVolatileVisualMedia, type VisualMedia } from './dom';
import { initializeHeroInput, isHeroInteractionQuiet, subscribeHeroInteraction } from './input';
import { clamp } from '@/lib/utils';

const HERO_FRAME_CACHE_MAX_PIXELS = HERO_FRAME_MAX_DIMENSION * HERO_FRAME_MAX_DIMENSION * 2;

export type FrameLease = {
  element: HTMLElement;
  /** Backing canvas when captured through Canvas2D; `null` for the static `<img>` fast-path. */
  canvas: HTMLCanvasElement | null;
  release: (animationsCleared?: boolean) => void;
};

type ImageFetchPolicy = {
  crossOrigin: string | null;
  referrerPolicy: string;
};

type StaticImageAssetState = {
  src: string;
  normalizedSrc: string;
  policy: ImageFetchPolicy;
  width: number;
  height: number;
  /** Keeps the decoded image strongly referenced across retained snapshots and interruptions. */
  pin: HTMLImageElement;
  pinLeased: boolean;
};

type StaticImageLeaseState = {
  asset: StaticImageAssetState;
  wrapper: HTMLElement;
  baseImg: HTMLImageElement;
  upgradeImg: HTMLImageElement | null;
  released: boolean;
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
/** Active static-`<img>` flyer wrappers, keyed so `repaintHeroFrame` layers sharper `<img>` nodes in place. */
const staticLeaseByWrapper = new WeakMap<HTMLElement, StaticImageLeaseState>();

function isCanvasElement(element: HTMLElement): element is HTMLCanvasElement {
  if (typeof HTMLCanvasElement !== 'undefined') return element instanceof HTMLCanvasElement;
  return typeof (element as Partial<HTMLCanvasElement>).getContext === 'function';
}

function isDecodedImageReady(img: HTMLImageElement): boolean {
  return Boolean(img.complete && img.naturalWidth > 0 && img.naturalHeight > 0);
}

function isNonFastPathImageSource(src: string): boolean {
  if (!src) return true;
  if (/^(?:blob:|data:image\/svg\+xml\b)/i.test(src)) return true;
  let decoded = src;
  try {
    decoded = decodeURIComponent(src);
  } catch {
    // A malformed escape does not prevent the plain URL checks below.
  }
  if (/\.svg(?:[?#]|$)/i.test(decoded)) return true;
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
    return /\.svg(?:[?#]|$)/i.test(decodedNested);
  } catch {
    return false;
  }
}

/**
 * Decoded still raster `<img>` elements can fly directly as a pinned `<img>` inside a plain
 * wrapper instead of copying pixels through Canvas2D's separate decode cache. Videos, animated
 * formats (`.gif`/`.apng`), SVGs and `blob:` URLs remain on the Canvas2D capture path.
 */
function canUseStaticImageFastPath(media: VisualMedia): boolean {
  if (typeof HTMLImageElement === 'undefined' || !(media instanceof HTMLImageElement)) return false;
  if (!isDecodedImageReady(media)) return false;
  const src = media.currentSrc;
  if (!src || isNonFastPathImageSource(src)) return false;
  return !isVolatileVisualMedia(media);
}

function readImageFetchPolicy(media: HTMLImageElement): ImageFetchPolicy {
  const attrCrossOrigin = typeof media.getAttribute === 'function' ? media.getAttribute('crossorigin') : null;
  const crossOrigin = attrCrossOrigin !== null ? attrCrossOrigin : (media.crossOrigin ?? null);
  const referrerPolicy =
    media.referrerPolicy ||
    (typeof media.getAttribute === 'function' ? media.getAttribute('referrerpolicy') : '') ||
    '';
  return { crossOrigin, referrerPolicy };
}

function applyImageFetchPolicy(img: HTMLImageElement, policy: ImageFetchPolicy) {
  if (policy.crossOrigin !== null) {
    img.crossOrigin = policy.crossOrigin;
    img.setAttribute?.('crossorigin', policy.crossOrigin);
  }
  if (policy.referrerPolicy) {
    img.referrerPolicy = policy.referrerPolicy;
    img.setAttribute?.('referrerpolicy', policy.referrerPolicy);
  }
}

function applyFlyerImageLayerStyle(img: HTMLImageElement, overlay: boolean) {
  img.style.width = '100%';
  img.style.height = '100%';
  img.style.display = 'block';
  img.style.objectFit = 'fill';
  if (overlay) {
    img.style.position = 'absolute';
    img.style.inset = '0';
  } else {
    img.style.position = '';
    img.style.inset = '';
  }
}

function createPinnedFlyerImage(src: string, policy: ImageFetchPolicy, overlay: boolean): HTMLImageElement {
  const img = document.createElement('img');
  img.alt = '';
  img.draggable = false;
  img.decoding = 'sync';
  applyImageFetchPolicy(img, policy);
  applyFlyerImageLayerStyle(img, overlay);
  img.src = src;
  return img;
}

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
      heroFrameCache.forEach((asset, key) => {
        if (asset === owner) heroFrameCache.delete(key);
      });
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

function clearElementPresentation(element: HTMLElement, animationsCleared = false) {
  if (!animationsCleared) {
    element.getAnimations?.().forEach((animation) => {
      try {
        animation.cancel();
      } catch {
        // The flight may already have settled and canceled this animation.
      }
    });
  }
  element.remove();
  element.removeAttribute('style');
  element.removeAttribute('class');
  element.removeAttribute('aria-hidden');
}

function createStaticImageAsset(
  src: string,
  normalizedSrc: string,
  policy: ImageFetchPolicy,
  pin: HTMLImageElement,
): FrameAsset {
  const state: StaticImageAssetState = {
    src,
    normalizedSrc,
    policy,
    width: pin.naturalWidth,
    height: pin.naturalHeight,
    pin,
    pinLeased: false,
  };

  return {
    get source() {
      return state.normalizedSrc;
    },
    get width() {
      return state.width;
    },
    get height() {
      return state.height;
    },
    get pixels() {
      return state.width * state.height;
    },
    alive: () => Boolean(state.src && isDecodedImageReady(state.pin)),
    acquire() {
      const wrapper = document.createElement('div');
      let baseImg: HTMLImageElement;
      if (!state.pinLeased) {
        state.pinLeased = true;
        baseImg = state.pin;
        applyFlyerImageLayerStyle(baseImg, false);
      } else {
        baseImg = createPinnedFlyerImage(state.src, state.policy, false);
      }
      wrapper.appendChild(baseImg);
      const leaseState: StaticImageLeaseState = {
        asset: state,
        wrapper,
        baseImg,
        upgradeImg: null,
        released: false,
      };
      staticLeaseByWrapper.set(wrapper, leaseState);

      return {
        element: wrapper,
        canvas: null,
        release(animationsCleared = false) {
          if (leaseState.released) return;
          leaseState.released = true;
          staticLeaseByWrapper.delete(wrapper);
          clearElementPresentation(wrapper, animationsCleared);
          const { upgradeImg } = leaseState;
          const heldPin = baseImg === state.pin || upgradeImg === state.pin;
          upgradeImg?.remove();
          leaseState.upgradeImg = null;
          baseImg.remove();
          if (heldPin) {
            applyFlyerImageLayerStyle(state.pin, false);
            state.pinLeased = false;
          }
        },
      };
    },
  };
}

function captureStaticImageFrame(media: HTMLImageElement): FrameAsset | null {
  const src = media.currentSrc;
  const normalizedSrc = getVisualMediaSrc(media);
  if (!src || !normalizedSrc) return null;
  const policy = readImageFetchPolicy(media);
  const pin = createPinnedFlyerImage(src, policy, false);
  // Require a synchronous MemoryCache / list-of-available-images hit; otherwise drop `src` and
  // fall back to Canvas2D capture so take-off never starts on an incomplete image.
  if (!isDecodedImageReady(pin)) {
    pin.removeAttribute('src');
    return null;
  }
  return createStaticImageAsset(src, normalizedSrc, policy, pin);
}

function upgradeStaticImageLease(lease: StaticImageLeaseState, media: VisualMedia): boolean {
  if (lease.released || typeof HTMLImageElement === 'undefined' || !(media instanceof HTMLImageElement)) return false;
  if (!canUseStaticImageFastPath(media)) return false;
  const nextNormalizedSrc = getVisualMediaSrc(media);
  const { asset } = lease;
  if (!nextNormalizedSrc || nextNormalizedSrc === asset.normalizedSrc) return false;
  const estimatedSize = getMediaPixelSize(media);
  if (!estimatedSize || estimatedSize.width * estimatedSize.height <= asset.width * asset.height) return false;

  const nextSrc = media.currentSrc;
  const nextPolicy = readImageFetchPolicy(media);
  const candidate = createPinnedFlyerImage(nextSrc, nextPolicy, true);
  let nextImg: HTMLImageElement;
  if (isDecodedImageReady(candidate)) {
    if (candidate.naturalWidth * candidate.naturalHeight <= asset.width * asset.height) {
      candidate.removeAttribute('src');
      return false;
    }
    nextImg = candidate;
  } else {
    candidate.removeAttribute('src');
    if (media.isConnected || media.parentNode || media.srcset) return false;
    if (media.naturalWidth * media.naturalHeight <= asset.width * asset.height) return false;
    // Off-DOM decoded probe (e.g. served with `Cache-Control: no-store` where cloning cannot hit
    // MemoryCache synchronously): layer the already-decoded probe directly to avoid a blank frame
    // or redundant network fetch.
    media.alt = '';
    media.draggable = false;
    media.decoding = 'sync';
    applyFlyerImageLayerStyle(media, true);
    nextImg = media;
  }

  const previousUpgrade = lease.upgradeImg;
  // Append above the base `<img>` before removing any intermediate upgrade so no blank frame occurs.
  lease.wrapper.appendChild(nextImg);
  if (previousUpgrade && previousUpgrade !== nextImg) {
    previousUpgrade.remove();
  }
  lease.upgradeImg = nextImg;
  asset.src = nextSrc;
  asset.normalizedSrc = nextNormalizedSrc;
  asset.policy = nextPolicy;
  asset.width = nextImg.naturalWidth;
  asset.height = nextImg.naturalHeight;
  asset.pin = nextImg;
  asset.pinLeased = true;
  return true;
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
        element: canvas,
        canvas,
        release(animationsCleared = false) {
          if (released) return;
          released = true;
          clearElementPresentation(canvas, animationsCleared);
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
  if (
    typeof HTMLImageElement !== 'undefined' &&
    media instanceof HTMLImageElement &&
    canUseStaticImageFastPath(media)
  ) {
    const staticAsset = captureStaticImageFrame(media);
    if (staticAsset) return staticAsset;
  }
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
 * Upgrade a **live flyer element** from a sharper decoded source of the same picture, in place.
 * Returns whether it upgraded. See `lib/hero/upgrade.ts` for why the flight needs this.
 *
 * - For static-`<img>` flyer wrappers, stacks a pinned `decoding="sync"` overlay `<img>` above
 *   the base `<img>` (keeping the base underneath until release for a flash-free swap and pruning
 *   any earlier intermediate overlay) and updates the owning asset's intrinsic metadata.
 * - For Canvas2D fallback flyers, applies the same sizing rule as `captureHeroFrame` (only upward),
 *   blitting already-decoded still images directly or staging video frames via a scratch canvas,
 *   and retains earlier non-volatile cache keys aliased alongside `media`'s key so both Close
 *   Frame 1 and repeat opens hit the warm canvas without double-counting pixels.
 */
export function repaintHeroFrame(target: HTMLElement, media: VisualMedia): boolean {
  const staticLease = staticLeaseByWrapper.get(target);
  if (staticLease) return upgradeStaticImageLease(staticLease, media);
  if (!isCanvasElement(target)) return false;
  const canvas = target;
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
      // `media`'s key so both Close Frame 1 and repeat fallback opens hit warm cache.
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
  const initialMedia = getVisualMedia(source);
  // Animated media must be captured at activation so the flyer starts on the frame the user
  // actually saw, and decoded static `<img>` elements take the zero-copy `<img>` fast-path without
  // caching a Canvas2D copy.
  if (initialMedia && (isVolatileVisualMedia(initialMedia) || canUseStaticImageFastPath(initialMedia))) {
    return () => {};
  }
  initializeHeroInput();
  const initialCapture = initialMedia ? getHeroFrameCapture(initialMedia) : null;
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
    if (idleId) window.cancelIdleCallback(idleId);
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
    if (isVolatileVisualMedia(media) || canUseStaticImageFastPath(media)) {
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
 * idle slice (strictly after the settle tail frames) so Close Frame 1 hits warm cache even when
 * mid-flight `repaintHeroFrame` did not run (e.g. small originals or post-handoff final loads).
 * When `repaintHeroFrame` already re-keyed the upgraded canvas, `captureHeroFrame` hits the LRU
 * in O(1) with zero extra allocation or GPU upload.
 */
export function warmHeroDetailFinalFrame(target: HTMLElement | null, isStillActive: () => boolean = () => true) {
  if (!target || typeof window === 'undefined') return () => {};
  const initialFinal = target.querySelector?.<HTMLImageElement>(DETAIL_FINAL_SELECTOR) ?? null;
  if (initialFinal && (isVolatileVisualMedia(initialFinal) || canUseStaticImageFastPath(initialFinal))) {
    return () => {};
  }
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
    if (isVolatileVisualMedia(finalImg) || canUseStaticImageFastPath(finalImg)) {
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

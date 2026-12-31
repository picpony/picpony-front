'use client';

/**
 * Device-only gallery, detail and slideshow preferences. Mirror first-paint choices
 * into cookies so SSR matches the browser without hydration drift. Intentionally NOT
 * in `SYNCED_SETTINGS`: a phone and a desktop can keep independent clarity vs bandwidth choices.
 */

import { useSyncExternalStore } from 'react';
import { COOKIE_KEYS, LS_KEYS } from '@/lib/constants';
import {
  DEFAULT_DETAIL_IMAGE_SIZE,
  DEFAULT_DETAIL_VIDEO_SIZE,
  DEFAULT_GALLERY_IMAGE_SIZE,
  DEFAULT_SLIDESHOW_IMAGE_SIZE,
  parseDetailImageSize,
  parseDetailVideoSize,
  parseGalleryImageSize,
  parseSlideshowImageSize,
  type DetailImageSize,
  type DetailVideoSize,
  type GalleryImageSize,
  type SlideshowImageSize,
} from '@/lib/mediaSize';
import { useSsrMediaSizes } from '@/lib/mediaSizeContext';
import {
  DEFAULT_MEDIA_METHOD,
  mediaUrlFor,
  parseMediaMethod,
  REMOTE_RELAY_METHOD,
  type MediaMethod,
} from '@/lib/mediaRoute';
import { forcedMediaMethod, isMediaForced, subscribeRouteState } from '@/lib/route';

const COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

const mirrored = new Map<string, string | null>();
const listeners = new Set<() => void>();
let galleryFallback: GalleryImageSize = DEFAULT_GALLERY_IMAGE_SIZE;
let detailFallback: DetailImageSize = DEFAULT_DETAIL_IMAGE_SIZE;
let slideshowFallback: SlideshowImageSize = DEFAULT_SLIDESHOW_IMAGE_SIZE;
let detailVideoFallback: DetailVideoSize = DEFAULT_DETAIL_VIDEO_SIZE;
let galleryStorageFailed = false;
let detailStorageFailed = false;
let slideshowStorageFailed = false;
let detailVideoStorageFailed = false;
let mediaFallback = false;
let mediaStorageFailed = false;
let methodFallback: MediaMethod = DEFAULT_MEDIA_METHOD;
let methodStorageFailed = false;
let parallelFallback = true;
let parallelStorageFailed = false;

function readStorage(key: string): string | null | undefined {
  if (typeof window === 'undefined') return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return undefined;
  }
}

function writeStorage(key: string, value: string | null): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    return true;
  } catch {
    /* Storage disabled or quota exceeded: in-memory fallback governs this session. */
    return false;
  }
}

function mirrorCookie(name: string, value: string | null) {
  if (typeof document === 'undefined') return;
  if (mirrored.get(name) === value) return;
  mirrored.set(name, value);
  try {
    document.cookie =
      value === null
        ? `${name}=;path=/;max-age=0;samesite=lax`
        : `${name}=${encodeURIComponent(value)};path=/;max-age=${COOKIE_MAX_AGE};samesite=lax`;
  } catch {
    /* Cookies blocked: live client reads still govern every render after hydration. */
  }
}

function notify() {
  for (const listener of listeners) listener();
}

function onStorage(event: StorageEvent) {
  if (
    event.key === null ||
    event.key === LS_KEYS.galleryImageSize ||
    event.key === LS_KEYS.detailImageSize ||
    event.key === LS_KEYS.slideshowImageSize ||
    event.key === LS_KEYS.detailVideoSize ||
    event.key === LS_KEYS.mediaAcceleration ||
    event.key === LS_KEYS.mediaMethod ||
    event.key === LS_KEYS.parallelMedia
  ) {
    if (event.key === null || event.key === LS_KEYS.galleryImageSize) galleryStorageFailed = false;
    if (event.key === null || event.key === LS_KEYS.detailImageSize) detailStorageFailed = false;
    if (event.key === null || event.key === LS_KEYS.slideshowImageSize) slideshowStorageFailed = false;
    if (event.key === null || event.key === LS_KEYS.detailVideoSize) detailVideoStorageFailed = false;
    if (event.key === null || event.key === LS_KEYS.mediaAcceleration) mediaStorageFailed = false;
    if (event.key === null || event.key === LS_KEYS.mediaMethod) methodStorageFailed = false;
    if (event.key === null || event.key === LS_KEYS.parallelMedia) parallelStorageFailed = false;
    /* Keep the SSR cookies in step when another tab changes a preference. */
    readGalleryImageSize();
    readDetailImageSize();
    readSlideshowImageSize();
    readDetailVideoSize();
    readMediaAcceleration();
    readMediaMethod();
    notify();
  }
}

/** Subscribe to device media preferences (same-tab writes and cross-tab storage events). */
export function subscribeMediaSize(listener: () => void): () => void {
  if (listeners.size === 0 && typeof window !== 'undefined') {
    window.addEventListener('storage', onStorage);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && typeof window !== 'undefined') {
      window.removeEventListener('storage', onStorage);
    }
  };
}

/** Only the personal opt-in belongs in storage. Never persist a site override. */
function readMediaAcceleration(): boolean {
  const raw = mediaStorageFailed ? undefined : readStorage(LS_KEYS.mediaAcceleration);
  const enabled = raw === undefined ? mediaFallback : raw === 'true';
  mediaFallback = enabled;
  mirrorCookie(COOKIE_KEYS.mediaAcceleration, enabled ? 'true' : null);
  return enabled;
}

export function changeMediaAcceleration(enabled: boolean): void {
  if (isMediaForced()) return;
  const stored = enabled ? 'true' : null;
  mediaFallback = enabled;
  mediaStorageFailed = !writeStorage(LS_KEYS.mediaAcceleration, stored);
  mirrorCookie(COOKIE_KEYS.mediaAcceleration, stored);
  notify();
}

export function readMediaMethod(): MediaMethod {
  if (typeof window === 'undefined') return DEFAULT_MEDIA_METHOD;
  const raw = methodStorageFailed ? undefined : readStorage(LS_KEYS.mediaMethod);
  const value = raw === undefined ? methodFallback : parseMediaMethod(raw);
  methodFallback = value;
  // A build-time shutdown changes routing, not the saved preference. SSR applies the same parser.
  mirrorCookie(
    COOKIE_KEYS.mediaMethod,
    raw === REMOTE_RELAY_METHOD ? raw : value === DEFAULT_MEDIA_METHOD ? null : value,
  );
  return value;
}

/** A legacy acceleration-only policy still lets the device pick a method. */
export function changeMediaMethod(next: MediaMethod): void {
  if (forcedMediaMethod()) return;
  const value = parseMediaMethod(next);
  const stored = value === DEFAULT_MEDIA_METHOD ? null : value;
  methodFallback = value;
  methodStorageFailed = !writeStorage(LS_KEYS.mediaMethod, stored);
  mirrorCookie(COOKIE_KEYS.mediaMethod, stored);
  notify();
}

/** Default-on for eligible originals, independent of the accelerator and its policy. */
export function readParallelMedia(): boolean {
  if (typeof window === 'undefined') return true;
  const raw = parallelStorageFailed ? undefined : readStorage(LS_KEYS.parallelMedia);
  if (raw !== undefined) parallelFallback = raw !== 'false';
  return parallelFallback;
}

export function changeParallelMedia(enabled: boolean): void {
  parallelFallback = enabled;
  parallelStorageFailed = !writeStorage(LS_KEYS.parallelMedia, enabled ? null : 'false');
  notify();
}

export function useParallelMedia(): boolean {
  return useSyncExternalStore(subscribeMediaSize, readParallelMedia, () => true);
}

export function subscribeMediaRoute(listener: () => void) {
  const stopDevice = subscribeMediaSize(listener);
  const stopPolicy = subscribeRouteState(listener);
  return () => {
    stopDevice();
    stopPolicy();
  };
}

export function mediaAccelerationEnabled() {
  return isMediaForced() || readMediaAcceleration();
}

/** Never mirror a site pin into the device preference or its SSR cookie. */
export function effectiveMediaMethod(): MediaMethod {
  return forcedMediaMethod() ?? readMediaMethod();
}

/** For imperative download and warmup requests. Rendered media uses useMediaUrl(). */
export function currentMediaUrl(src: string) {
  return mediaUrlFor(mediaAccelerationEnabled(), effectiveMediaMethod())(src);
}

/** Live gallery image size on this device, mirroring into the SSR cookie if needed. */
export function readGalleryImageSize(): GalleryImageSize {
  if (typeof window === 'undefined') return DEFAULT_GALLERY_IMAGE_SIZE;
  const raw = galleryStorageFailed ? undefined : readStorage(LS_KEYS.galleryImageSize);
  const value = raw === undefined ? galleryFallback : parseGalleryImageSize(raw);
  galleryFallback = value;
  mirrorCookie(COOKIE_KEYS.galleryImageSize, value === DEFAULT_GALLERY_IMAGE_SIZE ? null : value);
  return value;
}

/** Live detail image size on this device, mirroring into the SSR cookie if needed. */
export function readDetailImageSize(): DetailImageSize {
  if (typeof window === 'undefined') return DEFAULT_DETAIL_IMAGE_SIZE;
  const raw = detailStorageFailed ? undefined : readStorage(LS_KEYS.detailImageSize);
  const value = raw === undefined ? detailFallback : parseDetailImageSize(raw);
  detailFallback = value;
  mirrorCookie(COOKIE_KEYS.detailImageSize, value === DEFAULT_DETAIL_IMAGE_SIZE ? null : value);
  return value;
}

export function readSlideshowImageSize(): SlideshowImageSize {
  if (typeof window === 'undefined') return DEFAULT_SLIDESHOW_IMAGE_SIZE;
  const raw = slideshowStorageFailed ? undefined : readStorage(LS_KEYS.slideshowImageSize);
  const value = raw === undefined ? slideshowFallback : parseSlideshowImageSize(raw);
  slideshowFallback = value;
  mirrorCookie(COOKIE_KEYS.slideshowImageSize, value === DEFAULT_SLIDESHOW_IMAGE_SIZE ? null : value);
  return value;
}

/** Live detail video size on this device, mirroring into the SSR cookie if needed. */
export function readDetailVideoSize(): DetailVideoSize {
  if (typeof window === 'undefined') return DEFAULT_DETAIL_VIDEO_SIZE;
  const raw = detailVideoStorageFailed ? undefined : readStorage(LS_KEYS.detailVideoSize);
  const value = raw === undefined ? detailVideoFallback : parseDetailVideoSize(raw);
  detailVideoFallback = value;
  mirrorCookie(COOKIE_KEYS.detailVideoSize, value === DEFAULT_DETAIL_VIDEO_SIZE ? null : value);
  return value;
}

/** Persist gallery image size on this device, mirror to cookie, and notify subscribers. */
export function changeGalleryImageSize(next: GalleryImageSize): void {
  const value = parseGalleryImageSize(next);
  const stored = value === DEFAULT_GALLERY_IMAGE_SIZE ? null : value;
  galleryFallback = value;
  galleryStorageFailed = !writeStorage(LS_KEYS.galleryImageSize, stored);
  mirrorCookie(COOKIE_KEYS.galleryImageSize, stored);
  notify();
}

/** Persist detail image size on this device, mirror to cookie, and notify subscribers. */
export function changeDetailImageSize(next: DetailImageSize): void {
  const value = parseDetailImageSize(next);
  const stored = value === DEFAULT_DETAIL_IMAGE_SIZE ? null : value;
  detailFallback = value;
  detailStorageFailed = !writeStorage(LS_KEYS.detailImageSize, stored);
  mirrorCookie(COOKIE_KEYS.detailImageSize, stored);
  notify();
}

export function changeSlideshowImageSize(next: SlideshowImageSize): void {
  const value = parseSlideshowImageSize(next);
  const stored = value === DEFAULT_SLIDESHOW_IMAGE_SIZE ? null : value;
  slideshowFallback = value;
  slideshowStorageFailed = !writeStorage(LS_KEYS.slideshowImageSize, stored);
  mirrorCookie(COOKIE_KEYS.slideshowImageSize, stored);
  notify();
}

/** Persist detail video size on this device, mirror to cookie, and notify subscribers. */
export function changeDetailVideoSize(next: DetailVideoSize): void {
  const value = parseDetailVideoSize(next);
  const stored = value === DEFAULT_DETAIL_VIDEO_SIZE ? null : value;
  detailVideoFallback = value;
  detailVideoStorageFailed = !writeStorage(LS_KEYS.detailVideoSize, stored);
  mirrorCookie(COOKIE_KEYS.detailVideoSize, stored);
  notify();
}

/** Reactive gallery image size — matches SSR cookie on hydration, live localStorage afterwards. */
export function useGalleryImageSize(): GalleryImageSize {
  const ssr = useSsrMediaSizes().gallery;
  return useSyncExternalStore(subscribeMediaSize, readGalleryImageSize, () => ssr);
}

/** Reactive detail image size — matches SSR cookie on hydration, live localStorage afterwards. */
export function useDetailImageSize(): DetailImageSize {
  const ssr = useSsrMediaSizes().detail;
  return useSyncExternalStore(subscribeMediaSize, readDetailImageSize, () => ssr);
}

export function useSlideshowImageSize(): SlideshowImageSize {
  const ssr = useSsrMediaSizes().slideshow;
  return useSyncExternalStore(subscribeMediaSize, readSlideshowImageSize, () => ssr);
}

/** Reactive detail video size — matches SSR cookie on hydration, live localStorage afterwards. */
export function useDetailVideoSize(): DetailVideoSize {
  const ssr = useSsrMediaSizes().detailVideo;
  return useSyncExternalStore(subscribeMediaSize, readDetailVideoSize, () => ssr);
}

/** For tests: reset the cached cookie mirror map and in-memory fallbacks between isolated runs. */
export function resetMediaSizeStoreForTests(): void {
  mirrored.clear();
  galleryFallback = DEFAULT_GALLERY_IMAGE_SIZE;
  detailFallback = DEFAULT_DETAIL_IMAGE_SIZE;
  slideshowFallback = DEFAULT_SLIDESHOW_IMAGE_SIZE;
  detailVideoFallback = DEFAULT_DETAIL_VIDEO_SIZE;
  galleryStorageFailed = false;
  detailStorageFailed = false;
  slideshowStorageFailed = false;
  detailVideoStorageFailed = false;
  mediaFallback = false;
  mediaStorageFailed = false;
  methodFallback = DEFAULT_MEDIA_METHOD;
  methodStorageFailed = false;
  parallelFallback = true;
  parallelStorageFailed = false;
}

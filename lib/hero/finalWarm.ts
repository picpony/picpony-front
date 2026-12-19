'use client';

import { mediaFacts } from '@/lib/detail';
import { currentMediaUrl, readDetailImageSize } from '@/lib/mediaSizeStore';
import type { ImagePreview } from '@/lib/types/image';

/** The URL the detail's final `<img>` will request for this picture, or `''` for none. */
function detailFinalRequestUrl(image: ImagePreview): string {
  const facts = mediaFacts(image, { detailSize: readDetailImageSize() });
  return facts.isVideo ? '' : currentMediaUrl(facts.imageSrc);
}

type WarmProbeEntry = {
  probe: HTMLImageElement;
  listeners: Set<(img: HTMLImageElement) => void>;
};

/** Requests in flight, held so they are not collected (and cancelled) before they land. */
const warming = new Map<string, WarmProbeEntry>();
const warmed = new Set<string>();
const MAX_WARMING = 3;
const MAX_WARMED = 24;

function resolveDetailFinalUrl(image: ImagePreview | null | undefined): string {
  if (!image || typeof window === 'undefined') return '';
  try {
    return detailFinalRequestUrl(image);
  } catch {
    return '';
  }
}

function startWarmProbe(url: string): WarmProbeEntry {
  if (warming.size >= MAX_WARMING) {
    const [oldestUrl, oldest] = warming.entries().next().value!;
    oldest.probe.onload = null;
    oldest.probe.onerror = null;
    oldest.probe.removeAttribute('src');
    oldest.listeners.clear();
    warming.delete(oldestUrl);
  }
  const probe = new Image();
  probe.decoding = 'async';
  probe.fetchPriority = 'high';
  const entry: WarmProbeEntry = { probe, listeners: new Set() };
  const settle = (ok: boolean) => {
    probe.onload = null;
    probe.onerror = null;
    warming.delete(url);
    const pending = [...entry.listeners];
    entry.listeners.clear();
    if (!ok) return;
    if (warmed.size >= MAX_WARMED) warmed.delete(warmed.values().next().value!);
    warmed.add(url);
    for (const listener of pending) {
      try {
        listener(probe);
      } catch {
        // One watcher throwing must not starve sibling listeners.
      }
    }
  };
  probe.onload = () => settle(true);
  probe.onerror = () => settle(false);
  warming.set(url, entry);
  probe.src = url;
  return entry;
}

/**
 * **Start the detail's picture on the press, not on the route commit.** The final layer mounts
 * when the detail route commits — after the flight has landed and the route's payload has come
 * back, 300–550ms after the tap on a phone (measured on dev.picpony.top at 4× CPU) — and only
 * then asked for the full-size file, so the reader looked at the card's small bitmap, blown up,
 * for that long plus the download. A press is the user choosing this picture (the record and the
 * route are already fetched from here), so the file starts downloading in the same gesture; the
 * final `<img>` later finds it in the memory cache, and the flyer sharpens in the air directly
 * from this probe (`lib/hero/upgrade.ts`).
 *
 * Stills only (a video's `medium` is the video file); at most three in flight, so a run of
 * presses that each became a scroll cannot queue a gallery's worth of full-size files.
 */
export function warmDetailFinal(image: ImagePreview | null | undefined) {
  const url = resolveDetailFinalUrl(image);
  if (!url || warming.has(url) || warmed.has(url)) return;
  startWarmProbe(url);
}

/**
 * Subscribe to the full-resolution probe for `image` so the flyer canvas can sharpen mid-flight
 * without waiting for `<PicDetail>` to mount. Reuses any in-flight `warmDetailFinal` probe; if
 * already warmed or opened programmatically without a prior press, uses a short-lived bounded
 * probe and never retains decoded bitmaps past the flight.
 */
export function watchDetailFinalProbe(
  image: ImagePreview | null | undefined,
  onReady: (img: HTMLImageElement) => void,
): () => void {
  const url = resolveDetailFinalUrl(image);
  if (!url) return () => {};

  let disposed = false;
  let delivered = false;
  const deliver = (probe: HTMLImageElement) => {
    if (disposed || delivered) return;
    delivered = true;
    onReady(probe);
  };

  const existing = warming.get(url);
  if (existing) {
    if (existing.probe.complete && existing.probe.naturalWidth > 0) {
      queueMicrotask(() => deliver(existing.probe));
      return () => {
        disposed = true;
      };
    }
    existing.listeners.add(deliver);
    return () => {
      disposed = true;
      existing.listeners.delete(deliver);
    };
  }

  if (warmed.has(url)) {
    const probe = new Image();
    probe.decoding = 'async';
    probe.fetchPriority = 'high';
    const detach = () => {
      probe.onload = null;
      probe.onerror = null;
    };
    probe.onload = () => {
      detach();
      deliver(probe);
    };
    probe.onerror = () => {
      detach();
    };
    probe.src = url;
    if (probe.complete && probe.naturalWidth > 0) {
      detach();
      queueMicrotask(() => deliver(probe));
    }
    return () => {
      disposed = true;
      detach();
    };
  }

  const started = startWarmProbe(url);
  if (started.probe.complete && started.probe.naturalWidth > 0) {
    queueMicrotask(() => deliver(started.probe));
    return () => {
      disposed = true;
    };
  }
  started.listeners.add(deliver);
  return () => {
    disposed = true;
    started.listeners.delete(deliver);
  };
}

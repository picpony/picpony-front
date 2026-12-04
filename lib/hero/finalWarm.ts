'use client';

import { mediaFacts } from '@/lib/detail';
import { readDetailImageSize } from '@/lib/mediaSizeStore';
import type { ImagePreview } from '@/lib/types/image';

/** The URL the detail's final `<img>` will request for this picture, or `''` for none. */
export function detailFinalRequestUrl(image: ImagePreview): string {
  const facts = mediaFacts(image, { detailSize: readDetailImageSize() });
  return facts.isVideo ? '' : facts.imageSrc;
}

/** Requests in flight, held so they are not collected (and cancelled) before they land. */
const warming = new Map<string, HTMLImageElement>();
const warmed = new Set<string>();
const MAX_WARMING = 3;
const MAX_WARMED = 24;

/**
 * **Start the detail's picture on the press, not on the route commit.** The final layer mounts
 * when the detail route commits — after the flight has landed and the route's payload has come
 * back, 300–550ms after the tap on a phone (measured on dev.picpony.top at 4× CPU) — and only
 * then asked for the full-size file, so the reader looked at the card's small bitmap, blown up,
 * for that long plus the download. A press is the user choosing this picture (the record and the
 * route are already fetched from here), so the file starts downloading in the same gesture; the
 * final `<img>` later finds it in the memory cache, and the flyer sharpens in the air from it
 * (`lib/hero/upgrade.ts`).
 *
 * Stills only (a video's `medium` is the video file); at most three in flight, so a run of
 * presses that each became a scroll cannot queue a gallery's worth of full-size files.
 */
export function warmDetailFinal(image: ImagePreview | null | undefined) {
  if (!image || typeof window === 'undefined') return;
  let url = '';
  try {
    url = detailFinalRequestUrl(image);
  } catch {
    return;
  }
  if (!url || warming.has(url) || warmed.has(url)) return;
  if (warming.size >= MAX_WARMING) {
    const [oldestUrl, oldest] = warming.entries().next().value!;
    oldest.removeAttribute('src');
    warming.delete(oldestUrl);
  }
  const probe = new Image();
  probe.decoding = 'async';
  probe.fetchPriority = 'high';
  const settle = (ok: boolean) => {
    probe.onload = null;
    probe.onerror = null;
    warming.delete(url);
    if (!ok) return;
    if (warmed.size >= MAX_WARMED) warmed.delete(warmed.values().next().value!);
    warmed.add(url);
  };
  probe.onload = () => settle(true);
  probe.onerror = () => settle(false);
  warming.set(url, probe);
  probe.src = url;
}

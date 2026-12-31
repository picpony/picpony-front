'use client';

import { mediaFacts } from '@/lib/detail';
import { isRelayMediaUrl } from '@/lib/mediaRoute';
import { isAnimatedImage } from '@/lib/mediaSize';
import { currentMediaUrl, readDetailImageSize } from '@/lib/mediaSizeStore';
import { speculationAllowed } from '@/lib/resource';
import type { ImagePreview } from '@/lib/types/image';

type WarmProbeEntry = {
  probe: HTMLImageElement;
  listeners: Set<(img: HTMLImageElement) => void>;
};

/** Requests in flight, held so they are not collected (and cancelled) before they land. */
const warming = new Map<string, WarmProbeEntry>();
const MAX_WARMING = 3;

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

/** Only a confirmed opening flight needs a sharper bitmap before the detail mounts.
 * Never speculate on an original alias or a response the mounted image cannot reuse. */
export function watchDetailFinalProbe(
  image: ImagePreview | null | undefined,
  onReady: (img: HTMLImageElement) => void,
): () => void {
  if (!image || typeof window === 'undefined' || !speculationAllowed() || isAnimatedImage(image)) return () => {};
  const facts = mediaFacts(image, { detailSize: readDetailImageSize() });
  if (facts.isVideo || !facts.imageSrc || facts.imageSrc === facts.fullSrc) return () => {};
  const url = facts.smallSource ? facts.imageSrc : currentMediaUrl(facts.imageSrc);
  if (isRelayMediaUrl(url)) return () => {};

  const entry = warming.get(url) ?? startWarmProbe(url);
  entry.listeners.add(onReady);
  return () => {
    entry.listeners.delete(onReady);
  };
}

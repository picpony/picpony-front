'use client';

import type { ImagePreview } from '@/lib/types/image';
import { isVolatileVisualMedia } from './dom';
import { watchDetailFinalProbe } from './finalWarm';
import { repaintHeroFrame } from './frameCache';

/**
 * **The flyer sharpens in the air.**
 *
 * The flyer is one canvas captured from the card at the press. In production the card's bitmap
 * is a `/_next/image` variant sized *for a card* (~300–640px), and the flight stretches it to
 * the ~900px well; development hides this because `images.unoptimized` hands the card the raw
 * 800px `medium`.
 *
 * Nothing sharper is required before take-off — any pre-take-off source races the press and
 * loses on exactly the first open. Instead the press's `warmDetailFinal` probe (reused off-DOM
 * while `<PicDetail>` waits for `motion.landed`) and the routed detail's final `<img>` fallback
 * repaint the flyer's canvas in place the moment the image **decodes**. Geometry never reads
 * the canvas's backing-store size (every transform is relative to `flight.base`, a CSS box),
 * so a bigger bitmap is purely a resolution change: no layout, no animation restart. If the
 * final has not decoded by the landing, the flight keeps the card's frame and the handoff
 * shows the detail as usual.
 */

const FINAL_SELECTOR = 'img.image-detail-final';

function isDetailFinalOf(node: EventTarget | null, imageId: number): node is HTMLImageElement {
  if (!(node instanceof HTMLImageElement) || !node.classList.contains('image-detail-final')) {
    return false;
  }
  const owner = node.closest('[data-image-hero-role="detail"]');
  return owner?.getAttribute('data-image-hero-id') === String(imageId);
}

/**
 * Watch for the detail's final bitmap of `image` while `target` is flying, and upgrade it in place
 * (layering a decoded `<img>` inside static-`<img>` flyer wrappers, or repainting fallback canvases).
 * Returns the disposer; hand it to the session's visual lease so it ends with the flyer.
 *
 * Stills only: an animated source decodes at frame 0, and upgrading a GIF mid-flight would
 * jump frames — those keep the frame the user pressed.
 */
export function watchImageHeroFlightUpgrade(target: HTMLElement, image: ImagePreview): () => void {
  if (typeof document === 'undefined') return () => {};
  const imageId = image.id;
  let disposed = false;
  let stopProbe: (() => void) | null = null;

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    document.removeEventListener('load', onLoad, true);
    stopProbe?.();
    stopProbe = null;
  };

  const upgrade = (media: HTMLImageElement, requireConnected: boolean) => {
    if (disposed || !target.isConnected) return;
    if (requireConnected && !media.isConnected) return;
    if (media.naturalWidth <= 0 || isVolatileVisualMedia(media)) return;
    // One sharper upgrade finishes the watch; drop both probe and document watchers at once.
    if (repaintHeroFrame(target, media)) cleanup();
  };

  /* `load` is not `decoded`: a `drawImage` of a loaded-but-undecoded 1280px JPEG decodes it
     synchronously on the main thread, mid-flight. `decode()` moves that off the frame. */
  const decodeThenUpgrade = (media: HTMLImageElement, requireConnected: boolean) => {
    if (disposed || isVolatileVisualMedia(media)) return;
    const decoded = typeof media.decode === 'function' ? media.decode() : Promise.resolve();
    void decoded.then(
      () => upgrade(media, requireConnected),
      () => {
        /* A broken or replaced source: the flight keeps what it has. */
      },
    );
  };

  /* Primary path: sharpen directly from the off-DOM `warmDetailFinal` probe while `<PicDetail>`
     is deferred past `opening.flight`. */
  stopProbe = watchDetailFinalProbe(image, (probe) => decodeThenUpgrade(probe, false));

  /* `load` does not bubble, so capture on the document; fallback for a routed `img.image-detail-final`
     when a route is already mounted or decodes first after landing. */
  const onLoad = (event: Event) => {
    if (isDetailFinalOf(event.target, imageId)) decodeThenUpgrade(event.target, true);
  };
  document.addEventListener('load', onLoad, true);

  document
    .querySelectorAll<HTMLImageElement>(
      `[data-image-hero-role="detail"][data-image-hero-id="${imageId}"] ${FINAL_SELECTOR}`,
    )
    .forEach((media) => {
      if (media.complete && media.naturalWidth > 0) decodeThenUpgrade(media, true);
    });

  return cleanup;
}

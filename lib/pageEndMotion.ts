'use client';

import { heroOwnsScreen } from '@/lib/appScroller';
import { motionTier } from '@/lib/appearance';
import { springTiming } from '@/lib/springTiming';

/**
 * The next page owns the scroll range from the start. Move only the visible part of
 * the boundary, in paint; a thousand offscreen rows add no travel and no delay.
 * The visual host clips the translated wrapper so it cannot extend the scroll range.
 */
export function trackPageEnd(scroller: HTMLElement, plane: HTMLElement, end: HTMLElement) {
  const layer = document.querySelector<HTMLElement>('[data-route-crossfade-layer]');
  const windowBox = layer?.parentElement;
  let category: 'page' | 'tabs' = 'page';
  let height = 0;
  let width = 0;
  let view = 0;
  let top = 0;
  let heldAt: number | null = null;
  let travel = 0;
  let motion: Animation | null = null;
  let masks: Animation[] = [];

  const clearMasks = () => {
    for (const mask of masks) mask.cancel();
    masks = [];
  };
  const stop = () => {
    motion?.cancel();
    motion = null;
    end.style.translate = '';
    clearMasks();
  };
  const frames = (distance: number) => [{ transform: `translate3d(0, ${distance}px, 0)` }, { transform: 'none' }];

  // Move an overflow window and counter-move its snapshot. Both use the footer’s
  // transform clock: an animated clip-path can raster a frame behind its edge.
  const crop = () => {
    if (!layer || !windowBox) return;
    const snapshot = layer.firstElementChild;
    if (!snapshot || snapshot.hasAttribute('data-route-fade-only')) {
      clearMasks();
      layer.style.translate = windowBox.style.translate = '';
      return;
    }
    const inset = Math.max(0, view - top);
    windowBox.style.translate = `0 ${-inset}px`;
    layer.style.translate = `0 ${inset}px`;
    if (!motion || masks.length) return;
    const timing = motion.effect!.getTiming();
    masks = [windowBox.animate(frames(travel), timing), layer.animate(frames(-travel), timing)];
    for (const mask of masks) {
      mask.id = 'page-end-window';
      if (motion.startTime !== null) mask.startTime = motion.startTime;
    }
  };
  const route = new MutationObserver(crop);
  if (layer) route.observe(layer, { childList: true });

  // The old transform still applies to the new box at a route commit. Recover the
  // interrupted pose from the last scroll-relative edge, not the new layout.
  const paintedEdge = (position: number) => {
    const transform = motion ? getComputedStyle(end).transform : 'none';
    const shift = transform === 'none' ? 0 : new DOMMatrixReadOnly(transform).m42;
    return Math.min(view, Math.min(view, position) + shift);
  };

  // Place a distant layout box just outside the window. Changing its offscreen offset
  // during a departure (font load, additional rows or scroll) must not restart the spring.
  const pin = () => {
    end.style.translate = top > view ? `0 ${view - top}px` : '';
  };
  const place = (tabEdge = heldAt === null ? 0 : top) => {
    // Read layout pixels on both paths. At fractional phone scales the DOMRect and
    // ResizeObserver box differ by a subpixel, cancelling a fresh spring as a resize.
    const nextHeight = plane.offsetHeight;
    const nextWidth = plane.offsetWidth;
    const resized = width !== nextWidth || view !== scroller.clientHeight;
    const previous = top;
    const offset = scroller.scrollTop;
    const next = nextHeight - offset;
    const hold = !resized && tabEdge > 0 && tabEdge > next;
    if (!resized && !hold && heldAt === null && next === top && nextHeight === height) return;
    width = nextWidth;
    height = nextHeight;
    view = scroller.clientHeight;
    // A cold tab owns its natural scroll range. Until its rows arrive, keep
    // a shorter placeholder from pulling the visible edge up and back down.
    heldAt = hold ? offset : null;
    top = hold ? tabEdge : next;
    if (hold) {
      stop();
      end.style.translate = `0 ${top - next}px`;
    } else if (
      resized ||
      motionTier(category) !== 'standard' ||
      heroOwnsScreen() ||
      scroller.hasAttribute('data-follow-height-running')
    ) {
      stop();
    } else if (motion && previous >= view && top >= view) {
      pin();
    } else {
      travel = paintedEdge(previous) - Math.min(view, top);
      stop();
      if (Math.abs(travel) >= 1) {
        pin();
        const run = end.animate(frames(travel), {
          ...springTiming('layout', category),
          fill: 'backwards',
          id: 'page-end',
        });
        motion = run;
        run.onfinish = () => {
          if (motion === run) stop();
        };
      }
    }
    if (layer?.childElementCount) crop();
  };

  const releaseTabEdge = () => {
    if (heldAt !== null) place(0);
  };
  const onScroll = () => {
    // A layout change can adjust scrollTop before ResizeObserver runs. Never pair
    // that new offset with the old height: place() needs the last painted edge.
    if (plane.offsetHeight !== height || scroller.scrollTop === heldAt) return;
    if (heldAt !== null) return releaseTabEdge();
    const previous = top;
    top = height - scroller.scrollTop;
    if (motion && previous >= view && top >= view) pin();
    else if (motion && (previous >= view || top >= view)) stop();
    if (layer?.childElementCount) crop();
  };
  const size = new ResizeObserver(() => place());
  size.observe(plane, { box: 'border-box' });
  size.observe(scroller);
  scroller.addEventListener('scroll', onScroll, { passive: true });
  end.addEventListener('focusin', releaseTabEdge);

  return {
    get height() {
      return height;
    },
    get visibleHeight() {
      // A height-only viewport resize need not resize a long list. As in place(),
      // discard an old spring pose if the window changed underneath it.
      const limit = scroller.clientHeight;
      return limit === view ? paintedEdge(top) : Math.min(limit, top);
    },
    commit(cause?: 'page' | 'tabs', pendingTabEdge = 0) {
      if (cause) category = cause;
      // Turn the pose at the commit, before the next hit test or route snapshot. The
      // observer alone runs later than frame callbacks and handles subsequent reflow.
      if (!height || heroOwnsScreen() || scroller.hasAttribute('data-sidebar-resizing')) return releaseTabEdge();
      place(pendingTabEdge);
    },
    disconnect() {
      scroller.removeEventListener('scroll', onScroll);
      end.removeEventListener('focusin', releaseTabEdge);
      size.disconnect();
      route.disconnect();
      stop();
      if (layer && windowBox) layer.style.translate = windowBox.style.translate = '';
    },
  };
}

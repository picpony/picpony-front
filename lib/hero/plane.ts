'use client';

import { HERO_BACKGROUND_SELECTOR, HERO_GALLERY_ANCHOR_SELECTOR } from './constants';
import type { HeroHost, HeroRect } from './geometry';
import { clamp } from '@/lib/utils';

/**
 * A scroll plane pins the flyer into a scroller's own coordinate system.
 *
 * The flight layer is positioned at the scroll offset captured when the flight
 * begins, so ordinary and inertial scrolling carry the flyer along with its
 * source for free — no per-frame scrollTop correction, and therefore no
 * scroll-linked layout work at all.
 */
export type HeroScrollPlane = {
  anchor: HTMLElement;
  scroller: HTMLElement;
  host: HeroHost;
  originLeft: number;
  originTop: number;
  scrollLeft: number;
  scrollTop: number;
  viewportWidth: number;
  viewportHeight: number;
  maxScrollLeft: number;
  maxScrollTop: number;
};

/**
 * @param host An element whose border box is the scroller's untransformed border box,
 *   defaulting to the scroller itself (the origin is then moved to the padding edge, below).
 *   It exists because the scroller may sit **inside the container transform's window**, and a
 *   mid-flight `rebuild` re-creates the plane — at which point the scroller's rect is the
 *   *scaled* box and every later `screenRectToPlane` is wrong by the whole transform. The
 *   Stage passes its overlay, the one node in that chain never carrying a transform; its box
 *   *is* the scroller's untransformed box — exact, one rect read, no matrix.
 *
 *   Only `top`/`left` are read from it. The client/scroll sizes and offsets are layout
 *   values, unaffected by any ancestor transform.
 *
 * The plane's origin is the scroller's **padding** edge, not its border edge: the anchor is
 * absolutely positioned, and `inset: 0` resolves against the padding box. The two differ by a
 * border and by a leading scrollbar gutter — the page scroller's `scrollbar-gutter: stable
 * both-edges` puts one on the left, 10px with a classic scrollbar — which is exactly what
 * `clientLeft` / `clientTop` measure. Taken from the border edge, every flight planted in the
 * gallery plane (every return) landed one gutter right of its thumbnail and snapped back at
 * the handoff. Layout values, so the offset holds for the Stage's overlay host too. The host
 * box is the padding box — the region the anchor's content is painted and clipped in.
 */
function createPlane(anchor: HTMLElement, scroller: HTMLElement, host: HTMLElement = scroller): HeroScrollPlane {
  const rect = host.getBoundingClientRect();
  const scrollLeft = scroller.scrollLeft;
  const scrollTop = scroller.scrollTop;
  const viewportWidth = scroller.clientWidth;
  const viewportHeight = scroller.clientHeight;
  const maxScrollLeft = Math.max(0, scroller.scrollWidth - viewportWidth);
  const maxScrollTop = Math.max(0, scroller.scrollHeight - viewportHeight);
  return {
    anchor,
    scroller,
    host: {
      element: scroller,
      top: rect.top + scroller.clientTop,
      left: rect.left + scroller.clientLeft,
      width: viewportWidth,
      height: viewportHeight,
    },
    originLeft: clamp(scrollLeft, 0, maxScrollLeft),
    originTop: clamp(scrollTop, 0, maxScrollTop),
    scrollLeft,
    scrollTop,
    viewportWidth,
    viewportHeight,
    maxScrollLeft,
    maxScrollTop,
  };
}

export function getGalleryScrollPlane(scrollerHint?: HTMLElement | null): HeroScrollPlane | null {
  const scroller =
    scrollerHint?.isConnected &&
    typeof scrollerHint.matches === 'function' &&
    scrollerHint.matches(HERO_BACKGROUND_SELECTOR)
      ? scrollerHint
      : document.querySelector<HTMLElement>(HERO_BACKGROUND_SELECTOR);
  if (!scroller) return null;
  const anchor =
    scroller.querySelector?.<HTMLElement>(HERO_GALLERY_ANCHOR_SELECTOR) ??
    document.querySelector<HTMLElement>(HERO_GALLERY_ANCHOR_SELECTOR);
  return anchor ? createPlane(anchor, scroller) : null;
}

export function getElementScrollPlane(anchor: HTMLElement, scroller: HTMLElement, host?: HTMLElement) {
  return createPlane(anchor, scroller, host);
}

export type HeroPlaneScroll = { top: number; left: number };

/** Snapshot the plane scroller's live scroll offset once, before DOM writes. */
export function readPlaneScroll(plane: HeroScrollPlane): HeroPlaneScroll {
  return {
    top: plane.scroller.scrollTop,
    left: plane.scroller.scrollLeft,
  };
}

/**
 * Screen box → plane box.
 *
 * Uses the scroller's live offset rather than the captured one unless the caller passes a
 * pre-read `scroll` from earlier in the same task (avoiding forced layout after DOM writes).
 * At capture time live and captured offsets are equal, reducing to the plain host offset.
 */
export function screenRectToPlane(rect: HeroRect, plane: HeroScrollPlane, scroll?: HeroPlaneScroll): HeroRect {
  const scrollTop = scroll ? scroll.top : plane.scroller.scrollTop;
  const scrollLeft = scroll ? scroll.left : plane.scroller.scrollLeft;
  return {
    top: rect.top - plane.host.top + scrollTop - plane.originTop,
    left: rect.left - plane.host.left + scrollLeft - plane.originLeft,
    width: rect.width,
    height: rect.height,
  };
}

/** Exact inverse of `screenRectToPlane`. */
export function planeRectToScreen(rect: HeroRect, plane: HeroScrollPlane, scroll?: HeroPlaneScroll): HeroRect {
  const scrollTop = scroll ? scroll.top : plane.scroller.scrollTop;
  const scrollLeft = scroll ? scroll.left : plane.scroller.scrollLeft;
  return {
    top: rect.top + plane.host.top - scrollTop + plane.originTop,
    left: rect.left + plane.host.left - scrollLeft + plane.originLeft,
    width: rect.width,
    height: rect.height,
  };
}

export function sizePlaneLayer(layer: HTMLElement, plane: HeroScrollPlane) {
  plane.originTop = clamp(plane.originTop, 0, plane.maxScrollTop);
  plane.originLeft = clamp(plane.originLeft, 0, plane.maxScrollLeft);
  layer.style.top = `${plane.originTop}px`;
  layer.style.left = `${plane.originLeft}px`;
  layer.style.width = `${plane.viewportWidth}px`;
  layer.style.height = `${plane.viewportHeight}px`;
}

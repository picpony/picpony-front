'use client';

import { getAppScroller } from '@/lib/appScroller';
import { captureVisualClone, revealCloneImage } from '@/lib/pageSnapshot';
import { findPageCoverSlot, readLiveImg, readWellBackground, type LiveFolderCover } from '@/lib/folderTransit';
import { FORUM_FADE, visibleBox, type Box, type Radii } from '@/lib/forumContainer';
import {
  hide,
  radiiOf,
  rectOf,
  reveal,
  surfaceOf,
  type Hidden,
  type SharedMedia,
  type SharedMediaEnd,
  type Surface,
} from '@/lib/containerTransformPlay';
import {
  claimable,
  crossFadeLayer,
  dismissFlight,
  flightOn,
  flyOnRoute,
  inShownPanes,
  release,
  routePlayable,
  turnFlight,
  type Flight,
} from '@/lib/routeContainerPlay';

/**
 * A folder card ⇄ its page, the half that touches the DOM (`lib/folderTransit.ts` says when and
 * why the page column is the far end). The forum's construction on the forum's engine: the card
 * is taken from the route cross-fade's still frame of the list, the page from its live column,
 * and the other way round on the way back.
 *
 * When the card carries a decoded cover picture and its matching card (or first grid slot on a
 * cold open) is visible on the folder page, the cover rides above the cross-fading text as a
 * shared media morph (`SharedMedia`), keeping the image visible and circular-clipped while
 * morphing its bounds and `object-cover` crop on the same spring clock. Visible arriving images
 * also stay alive in the clone (`keepImages`) so cached grids and card covers translate visibly
 * rather than fading through blank shimmer blocks.
 */

const SQUARE: Radii = [0, 0, 0, 0];

/** The cover picture last seen on a folder's card, for mid-flight turns and scrolled returns. */
const lastCover = new Map<string, { id: string; src: string }>();
const MAX_LAST_COVERS = 64;

function rememberLastCover(href: string, id: string, src: string) {
  lastCover.delete(href);
  lastCover.set(href, { id, src });
  if (lastCover.size > MAX_LAST_COVERS) {
    const oldest = lastCover.keys().next().value;
    if (oldest !== undefined) lastCover.delete(oldest);
  }
}

function hasArmedImg(container: HTMLElement): boolean {
  const img = container.querySelector<HTMLImageElement>('img');
  if (!img || img.style.visibility === 'hidden') return false;
  return img.hasAttribute('src') || img.hasAttribute('srcset');
}

const keyOf = (href: string) => `folder:${href}`;
const cardIn = (root: ParentNode, href: string) =>
  root.querySelector<HTMLElement>(`[data-folder-card="${CSS.escape(href)}"]`);
const pageIn = (root: ParentNode, href: string) =>
  root.querySelector<HTMLElement>(`[data-folder-page="${CSS.escape(href)}"]`);

/** The page's own surface: square, in the tone the scroller paints under every page. */
function pageSurface(box: Box): Surface {
  const scroller = getAppScroller();
  return {
    box,
    radii: SQUARE,
    colour: scroller ? getComputedStyle(scroller).backgroundColor : 'transparent',
  };
}

/** A card's surface is its face — the link, which draws the tone and the 12dp corner; the marked
    wrapper around it also holds the card's ⋮, and is what is copied. */
function cardSurface(card: HTMLElement, box: Box): Surface {
  return surfaceOf(card.querySelector('a[href]') ?? card, box);
}

/** The cover's top corners come from the card's `overflow-hidden` face; its bottom edge is flat. */
const coverTopRadii = (cardRadii: Radii): Radii => [cardRadii[0], cardRadii[1], 0, 0];

/** Maximum time handoff waits past landing for the live destination cover `<img>` to finish painting. */
const HANDOFF_COVER_WAIT_MS = 250;

/** Hides a cloned slot via opacity so descendant `visibility: visible` image reveals cannot bleed through. */
function hideCloneSlot(el: HTMLElement | null) {
  if (!el) return;
  el.style.opacity = '0';
}

/** Hides every `ImageCard` badge overlay inside an opening folder clone so badges fade in cleanly at handoff. */
function hideCloneCardBadges(root: HTMLElement) {
  for (const link of root.querySelectorAll<HTMLElement>('.image-hero-card-link')) {
    const chrome = link.children[1];
    if (chrome instanceof HTMLElement) hideCloneSlot(chrome);
  }
}

/** Forces visible copied images inside a bounded container-transform clone to decode synchronously on Frame 1. */
function syncDecodeImages(root: HTMLElement) {
  for (const img of root.querySelectorAll<HTMLImageElement>('img')) {
    if (img.style.visibility === 'hidden') continue;
    if (!img.hasAttribute('src') && !img.hasAttribute('srcset')) continue;
    img.loading = 'eager';
    img.decoding = 'sync';
  }
}

/** Promotes the live destination cover `<img>` so it loads/decodes immediately even while hidden under the flight. */
function promoteLiveImg(container: HTMLElement | null) {
  const img = container?.querySelector<HTMLImageElement>('img') ?? null;
  if (!img) return;
  if (img.loading === 'lazy') img.loading = 'eager';
  img.decoding = 'sync';
}

/** Finds the live cover `<img>` on a folder page (matching masonry card or seeded cover slot). */
function livePageCoverImg(page: HTMLElement, coverId: string | null): HTMLImageElement | null {
  if (!coverId) return null;
  return findPageCoverSlot(page, coverId)?.boxEl.querySelector<HTMLImageElement>('img') ?? null;
}

/**
 * Bounded handoff gate: 0ms delay when the live destination cover is already decoded and opaque
 * (or absent/broken), otherwise holds the landed layer briefly so `handoffFade` never reveals a
 * grey loading placeholder underneath the cover.
 */
function holdForLiveCover(findImg: () => HTMLImageElement | null): () => boolean {
  let started = 0;
  return () => {
    const img = findImg();
    if (!img || !img.isConnected) return false;
    if (img.complete) {
      if (img.naturalWidth <= 0) return false;
      if (parseFloat(getComputedStyle(img).opacity) >= 0.95) return false;
    }
    const now = performance.now();
    if (started === 0) started = now;
    return now - started < HANDOFF_COVER_WAIT_MS;
  };
}

/** The folder card's cover box inside `card`, if visible in `view`. */
function cardCoverEnd(
  card: HTMLElement,
  cardRadii: Radii,
  view: Box,
): { el: HTMLElement; id: string | null; end: SharedMediaEnd } | null {
  const el = card.querySelector<HTMLElement>('[data-folder-cover]');
  if (!el) return null;
  const box = rectOf(el);
  if (!visibleBox(box, view)) return null;
  return {
    el,
    id: el.dataset.folderCover || null,
    end: { box, radii: coverTopRadii(cardRadii), anchorY: 0.5 },
  };
}

/** Where a folder card's cover lands on the folder page: its matching card, seeded cover slot, or fallback placeholder #0. */
function pageCoverTarget(
  page: HTMLElement,
  coverId: string | null,
  view: Box,
): { end: SharedMediaEnd; liveEl: HTMLElement | null; hideInClone: (clone: HTMLElement) => void } | null {
  const hit = coverId ? findPageCoverSlot(page, coverId) : null;
  if (hit) {
    const box = rectOf(hit.boxEl);
    if (visibleBox(box, view)) {
      const anchorY = hit.boxEl.querySelector('img')?.classList.contains('object-top') ? 0 : 0.5;
      return {
        end: { box, radii: radiiOf(getComputedStyle(hit.boxEl)), anchorY },
        liveEl: hit.boxEl,
        hideInClone: (clone) => hideCloneSlot(clone.querySelector<HTMLElement>(hit.selector)),
      };
    }
  }
  const placeholder = page.querySelector<HTMLElement>('[data-grid-placeholder]');
  if (placeholder) {
    const box = rectOf(placeholder);
    if (visibleBox(box, view)) {
      return {
        end: { box, radii: radiiOf(getComputedStyle(placeholder)), anchorY: 0.5 },
        liveEl: null,
        hideInClone: (clone) => hideCloneSlot(clone.querySelector<HTMLElement>('[data-grid-placeholder]')),
      };
    }
  }
  return null;
}

/** The folder page's matching cover picture inside the route cross-fade snapshot, when visible. */
function pageCoverSource(
  pageCopy: HTMLElement,
  coverId: string | null,
  view: Box,
  fallback?: LiveFolderCover | null,
): { src: string; ratio: number; background?: string; end: SharedMediaEnd; selector: string } | null {
  if (!coverId) return null;
  const hit = findPageCoverSlot(pageCopy, coverId);
  if (!hit) return null;
  const box = rectOf(hit.boxEl);
  if (!visibleBox(box, view)) return null;
  const matchingFallback = fallback && fallback.id === coverId ? fallback : null;
  const media = readLiveImg(hit.boxEl) ?? (matchingFallback && hasArmedImg(hit.boxEl) ? matchingFallback : null);
  if (!media) return null;
  return {
    src: media.src,
    ratio: media.ratio,
    background: readWellBackground(hit.bgEl) ?? matchingFallback?.background,
    end: { box, radii: radiiOf(getComputedStyle(hit.boxEl)), anchorY: media.anchorY },
    selector: hit.selector,
  };
}

/** Points a freshly cloned card cover at its cached `currentSrc` when no shared cover flies to it. */
function warmCardCoverClone(
  clone: HTMLElement,
  coverId: string | null,
  href: string,
  liveCover?: LiveFolderCover | null,
) {
  const cached = lastCover.get(href) ?? (liveCover && coverId && liveCover.id === coverId ? liveCover : undefined);
  if (!cached || !coverId || cached.id !== coverId) return;
  const img = clone.querySelector<HTMLImageElement>('[data-folder-cover] img');
  if (!img || (img.complete && img.naturalWidth > 0)) return;
  const revealImg = () => {
    if (img.naturalWidth > 0) revealCloneImage(img);
  };
  img.removeAttribute('srcset');
  img.removeAttribute('sizes');
  img.setAttribute('loading', 'eager');
  img.setAttribute('decoding', 'sync');
  img.setAttribute('src', cached.src);
  if (img.complete && img.naturalWidth > 0) revealImg();
  else img.addEventListener('load', revealImg, { once: true });
}

/**
 * Opening: the card the folder was pressed on grows into the page's column, from the column's ref
 * in the commit that mounts it — built a frame later, once the list's still frame is in place and
 * the page's offset has landed, still before anything is painted. With `fresh` false it only
 * turns a card that was closing back into this page (Forward). Returns a cleanup.
 */
export function playFolderOpen(
  page: HTMLElement,
  href: string,
  fresh: boolean,
  liveCover: LiveFolderCover | null = null,
): () => void {
  const adopted = flightOn(page);
  if (adopted) return () => release(adopted);
  const key = keyOf(href);
  if (!routePlayable(page) || (!fresh && claimable(key, 'open') === null)) return () => {};
  const hidden: Hidden[] = [];
  /* Opacity, not visibility: the route lands focus on the page's heading as soon as it can. */
  hide(page, 'opacity', hidden);
  let flight: Flight | null = null;
  const frame = requestAnimationFrame(() => {
    const crossFade = crossFadeLayer();
    const view = crossFade ? rectOf(crossFade) : null;
    const pageBox = rectOf(page);
    const toBox = view ? visibleBox(pageBox, view) : null;
    /* The page was closing back into its card when Forward brought it back. */
    const closing = claimable(key, 'open');
    if (closing) {
      const cardCopy = crossFade ? cardIn(crossFade, href) : null;
      if (cardCopy) hide(cardCopy, 'visibility', hidden);
      const coverId =
        cardCopy?.querySelector<HTMLElement>('[data-folder-cover]')?.dataset.folderCover ||
        liveCover?.id ||
        lastCover.get(href)?.id ||
        null;
      const target = view ? pageCoverTarget(page, coverId, view) : null;
      if (target) promoteLiveImg(target.liveEl);
      const sharedTo = target?.end ?? null;
      const holdHandoff = coverId ? holdForLiveCover(() => livePageCoverImg(page, coverId)) : undefined;
      if (toBox && turnFlight(closing, 'open', page, { to: pageSurface(toBox), sharedTo, hidden }, holdHandoff))
        flight = closing;
      else {
        if (!toBox) dismissFlight(closing);
        reveal(hidden);
      }
      return;
    }
    const cardCopy = crossFade ? cardIn(crossFade, href) : null;
    const cardBox = cardCopy ? rectOf(cardCopy) : null;
    const fromBox = cardBox && view ? visibleBox(cardBox, view) : null;
    const incoming =
      fresh && fromBox && toBox && crossFade ? captureVisualClone(page, crossFade, { keepImages: true }) : null;
    if (!crossFade || !cardCopy || !cardBox || !fromBox || !toBox || !incoming || !view) {
      reveal(hidden);
      return;
    }
    const fromSurface = cardSurface(cardCopy, fromBox);
    /* The route may have committed a placeholder first and this page a round trip later, by when
       the list's still frame is already fading: its card is not brought back. */
    const listFrame = crossFade.firstElementChild;
    const leaving = listFrame ? parseFloat(getComputedStyle(listFrame).opacity) > 0.9 : false;
    const outgoing = leaving ? { el: cardCopy.cloneNode(true) as HTMLElement, box: cardBox } : null;
    if (outgoing) syncDecodeImages(outgoing.el);
    let shared: SharedMedia | null = null;
    const fromCover = cardCoverEnd(cardCopy, fromSurface.radii, view);
    const matchingLiveCover = liveCover && fromCover?.id && liveCover.id === fromCover.id ? liveCover : null;
    const coverMedia = fromCover
      ? (readLiveImg(fromCover.el) ?? (matchingLiveCover && hasArmedImg(fromCover.el) ? matchingLiveCover : null))
      : null;
    if (fromCover?.id && coverMedia) rememberLastCover(href, fromCover.id, coverMedia.src);
    hideCloneCardBadges(incoming.node);
    let sharedCoverId: string | null = null;
    if (outgoing && fromCover && coverMedia) {
      const target = pageCoverTarget(page, fromCover.id, view);
      if (target) {
        shared = {
          src: coverMedia.src,
          ratio: coverMedia.ratio,
          background: readWellBackground(fromCover.el) ?? matchingLiveCover?.background,
          from: fromCover.end,
          to: target.end,
        };
        sharedCoverId = fromCover.id;
        promoteLiveImg(target.liveEl);
        hideCloneSlot(outgoing.el.querySelector<HTMLElement>('[data-folder-cover]'));
        target.hideInClone(incoming.node);
      }
    }
    hide(cardCopy, 'visibility', hidden);
    flight = flyOnRoute(
      {
        from: fromSurface,
        to: pageSurface(toBox),
        outgoing,
        incoming: incoming.node,
        incomingBox: pageBox,
        shared,
        fade: FORUM_FADE.open,
        hidden,
      },
      {
        kind: 'folder',
        key,
        leg: 'open',
        target: page,
        handoffFade: true,
        holdHandoff: sharedCoverId ? holdForLiveCover(() => livePageCoverImg(page, sharedCoverId)) : undefined,
      },
    );
  });
  return () => {
    cancelAnimationFrame(frame);
    if (flight) release(flight);
    else reveal(hidden);
  };
}

/**
 * The return: the page that was left shrinks back into `card`, a frame after the list is laid out
 * (the caller's job). The page is taken from the route's still frame, exactly where it was on
 * screen, and only its visible part is the container's first shape — or, when the page was still
 * opening as it was left, the opening container itself turns.
 */
export function playFolderReturn(
  card: HTMLElement,
  href: string,
  liveCover: LiveFolderCover | null = null,
): () => void {
  const adopted = flightOn(card);
  if (adopted) return () => release(adopted);
  if (!routePlayable(card) || !inShownPanes(card)) return () => {};
  const crossFade = crossFadeLayer();
  if (!crossFade) return () => {};
  const key = keyOf(href);
  const view = rectOf(crossFade);
  const cardBox = rectOf(card);
  const cardShown = visibleBox(cardBox, view);
  const cardSurf = cardSurface(card, cardBox);
  const cardCover = cardCoverEnd(card, cardSurf.radii, view);
  const pageCopy = pageIn(crossFade, href);
  const opening = claimable(key, 'back');
  if (opening) {
    /* A card the restored offset leaves off screen has nowhere to be flown to. */
    if (!cardShown) {
      dismissFlight(opening);
      return () => {};
    }
    if (cardCover) promoteLiveImg(cardCover.el);
    const hidden: Hidden[] = [];
    hide(card, 'visibility', hidden);
    if (pageCopy) hide(pageCopy, 'visibility', hidden);
    const holdHandoff = cardCover
      ? holdForLiveCover(() => card.querySelector<HTMLImageElement>('[data-folder-cover] img'))
      : undefined;
    if (!turnFlight(opening, 'back', card, { to: cardSurf, sharedTo: cardCover?.end ?? null, hidden }, holdHandoff)) {
      reveal(hidden);
      return () => {};
    }
    return () => release(opening);
  }
  if (!pageCopy) return () => {};
  const pageBox = rectOf(pageCopy);
  const fromBox = visibleBox(pageBox, view);
  /* A card the restored offset leaves off screen has nowhere to be flown to: the route's fade. */
  if (!fromBox || !cardShown) return () => {};
  if (cardCover) promoteLiveImg(cardCover.el);
  const incoming = captureVisualClone(card, crossFade, { keepImages: true });
  if (!incoming) return () => {};
  const hidden: Hidden[] = [];
  const outgoing = pageCopy.cloneNode(true) as HTMLElement;
  syncDecodeImages(outgoing);
  let shared: SharedMedia | null = null;
  if (cardCover) {
    const source = pageCoverSource(pageCopy, cardCover.id, view, liveCover);
    if (source) {
      shared = {
        src: source.src,
        ratio: source.ratio,
        background: source.background ?? readWellBackground(cardCover.el),
        from: source.end,
        to: cardCover.end,
      };
      hideCloneSlot(outgoing.querySelector<HTMLElement>(source.selector));
      hideCloneSlot(incoming.node.querySelector<HTMLElement>('[data-folder-cover]'));
    } else {
      warmCardCoverClone(incoming.node, cardCover.id, href, liveCover);
    }
  }
  hide(pageCopy, 'visibility', hidden);
  hide(card, 'visibility', hidden);
  const flight = flyOnRoute(
    {
      from: pageSurface(fromBox),
      to: cardSurf,
      outgoing: { el: outgoing, box: pageBox },
      incoming: incoming.node,
      incomingBox: cardBox,
      shared,
      fade: FORUM_FADE.back,
      hidden,
    },
    {
      kind: 'folder',
      key,
      leg: 'back',
      target: card,
      handoffFade: true,
      holdHandoff: cardCover
        ? holdForLiveCover(() => card.querySelector<HTMLImageElement>('[data-folder-cover] img'))
        : undefined,
    },
  );
  return () => {
    if (flight) release(flight);
  };
}

'use client';

/**
 * The picture detail's entrance and exit **when nothing flies** — a picture opened from a list row
 * with no shared image to carry (浏览历史), from a link in a comment or a message, by Forward, or
 * closed when the card it came from is gone.
 *
 * The overlay's entrance belongs to the hero flight (`.image-detail-route` carries no animation of
 * its own, and the flight requires the standard tier). Below it, globals.css gives the overlay the
 * weak form, a fade and 8px; but in the standard tier an open that did not fly had nothing at all,
 * and every close that did not fly was a cut in every tier. So:
 *
 * - **from a row that asked for it** (`rememberDetailOrigin`, the history list), the row grows
 *   into the overlay and shrinks back into it on the way out — the forum's container transform,
 *   one engine (`lib/containerTransformPlay.ts`), the contents anchored and never scaled;
 * - **otherwise**, the overlay arrives as the reduced tier's does at the standard tier's travel —
 *   a fade and 16px on the enter step — and leaves the same way on the exit step.
 *
 * Nothing here runs while a flight owns the screen, and nothing here imports the hero engine: the
 * runtime store says whether one is running, and the shell reaches this module.
 */

import { motionTier, MOTION_SPEED_SCALE } from '@/lib/appearance';
import { getImageHeroRuntime, isImageHeroTransitionRunning } from '@/lib/hero/runtime';
import { TRAVEL_PX } from '@/lib/motionTokens';
import { SPRING_MS } from '@/lib/spring';
import { springTiming, surfaceArrival } from '@/lib/springTiming';
import { captureVisualClone, restoreSnapshotScroll, type RouteSnapshot } from '@/lib/pageSnapshot';

/** How long a press on a row stays the reason for the next open: the navigation, with room. */
const ORIGIN_TTL_MS = 3000;
let origin: { id: string; at: number } | null = null;
/** Exact pressed row for disambiguating multiple rows targeting one image (e.g. profile comments). */
let originRow: { id: string; ref: WeakRef<HTMLElement> } | null = null;

/**
 * The entrance running on each overlay, so a second mount of the same overlay adopts it instead of
 * landing it and starting over. React's development double-invoke of layout effects runs at the
 * passive-effect flush of a transition render — after the first paint — and landed the first
 * container a quarter of the way in, snapping the copy back to the row to grow again (M1-043).
 * A cleanup therefore lands the run a task later, and a remount in between takes it over.
 */
const entrances = new WeakMap<HTMLElement, { stop: () => void; timer: number }>();

/** Overlays whose exit has been played, so the commit that removes one does not play it twice. */
const exited = new WeakSet<HTMLElement>();

let play: typeof import('@/lib/detailTransitPlay') | null = null;
let loading = false;

/** The container transform's chunk, fetched by the press that will want it (as the forum's is). */
function ensurePlay() {
  if (play || loading) return;
  loading = true;
  void import('@/lib/detailTransitPlay').then(
    (module) => {
      play = module;
    },
    () => {
      /* A failed fetch is not retried per press: opens from a row then take the plain arrival. */
    },
  );
}

/** Whether nothing is flying: a flight's own legs own every pixel of the overlay. */
function heroIdle(): boolean {
  const { phase } = getImageHeroRuntime();
  return (phase === 'gallery-idle' || phase === 'detail-idle') && !isImageHeroTransitionRunning();
}

/** Pulls the container-transform playback chunk on gesture intent so a warm first open never misses it. */
export function warmDetailTransit() {
  if (motionTier('image') !== 'standard') return;
  ensurePlay();
}

/**
 * Call on the press of a row marked `data-detail-origin={id}`, before the link navigates. Passing
 * `row` pins the exact pressed row when several rows on the page target the same picture (such as
 * multiple comments on one picture). Under 减弱 and 关闭 nothing animates, though `row` is still
 * remembered so closing returns focus to the pressed row.
 */
export function rememberDetailOrigin(id: number | string, row?: HTMLElement | null) {
  const imageId = String(id);
  originRow = row ? { id: imageId, ref: new WeakRef(row) } : null;
  if (motionTier('image') !== 'standard') return;
  ensurePlay();
  origin = { id: imageId, at: performance.now() };
}

/**
 * Whether an overlay of this picture mounting now grows out of the row it was pressed in — the
 * press recorded it, inside the TTL, on the tier that plays the container. Read by the detail's
 * first render, which then leaves its body for a later commit, as a flight's open does: the copy
 * the container carries is taken in the commit that mounts the overlay, and with the whole body in
 * that commit (its actions, tags, description and comments) a 4× throttled phone started the
 * container ~300ms after it could have. The body mounts under the layer while the container runs
 * and comes in with the handoff's fade.
 */
export function opensFromDetailOrigin(id: number | string): boolean {
  return (
    motionTier('image') === 'standard' &&
    origin !== null &&
    origin.id === String(id) &&
    performance.now() - origin.at <= ORIGIN_TTL_MS
  );
}

function isVisibleOriginRow(row: HTMLElement | null): row is HTMLElement {
  if (!row?.isConnected || row.getClientRects().length === 0) return false;
  for (let pane = row.closest('[data-tab-pane]'); pane; pane = pane.parentElement?.closest('[data-tab-pane]') ?? null) {
    if (!pane.hasAttribute('data-tab-pane-active')) return false;
  }
  return true;
}

/** The row a picture was opened from, while it is in the list on screen. */
export function findDetailOriginRow(id: number | string): HTMLElement | null {
  const targetId = String(id);
  if (originRow) {
    const el = originRow.ref.deref() ?? null;
    if (!el || !el.isConnected) originRow = null;
    else if (originRow.id === targetId && isVisibleOriginRow(el)) return el;
  }
  for (const candidate of document.querySelectorAll<HTMLElement>(`[data-detail-origin="${CSS.escape(targetId)}"]`)) {
    if (isVisibleOriginRow(candidate)) return candidate;
  }
  return null;
}

/** The control inside that row — where focus returns when the picture closes. */
export function findDetailOriginLink(id: number | string): HTMLElement | null {
  const row = findDetailOriginRow(id);
  if (!row) return null;
  return row.matches('a[href]')
    ? row
    : (row.querySelector<HTMLElement>(':scope > a[href]') ?? row.querySelector<HTMLElement>('a[href]'));
}

function travel(): number {
  return motionTier('image') === 'reduced' ? TRAVEL_PX.small : TRAVEL_PX.standard;
}

function adopt(section: HTMLElement, entry: { stop: () => void; timer: number }): () => void {
  return () => {
    window.clearTimeout(entry.timer);
    entry.timer = window.setTimeout(() => {
      if (entrances.get(section) === entry) entrances.delete(section);
      entry.stop();
    }, 0);
  };
}

/**
 * The overlay's entrance, from `PicDetail`'s layout effect on mount — before the first paint, so
 * the full overlay is never shown for a frame first. Returns a cleanup that lands it. The picture
 * is the overlay's own `data-image-hero-route-id`: the route's id, which a step to the next picture
 * does not change.
 */
export function playDetailEntrance(section: HTMLElement): () => void {
  exited.delete(section);
  const running = entrances.get(section);
  if (running) {
    window.clearTimeout(running.timer);
    return adopt(section, running);
  }
  /* 减弱 has its keyframe in globals.css; 关闭 is a cut. */
  if (motionTier('image') !== 'standard' || !heroIdle()) return () => {};
  const imageId = section.getAttribute('data-image-hero-route-id') ?? '';
  /* Not consumed by reading: the id and the TTL bound it; a close clears it. */
  const pressed = origin && origin.id === imageId && performance.now() - origin.at <= ORIGIN_TTL_MS;
  const row = pressed ? findDetailOriginRow(imageId) : null;
  let stop: (() => void) | null = row && play ? play.playDetailOpen(section, row) : null;
  if (!stop) {
    /* No card to fly from: the detail arrives as a full-screen surface (`surfaceArrival('slow')`),
       its rise on the slow spatial spring and its fade on the slow effects one. */
    const { spatial, effects } = surfaceArrival('slow', 'image');
    const fade = section.animate([{ opacity: 0 }, { opacity: 1 }], effects);
    const rise = section.animate(
      [{ transform: `translateY(${TRAVEL_PX.standard}px)` }, { transform: 'none' }],
      spatial,
    );
    stop = () => {
      fade.cancel();
      rise.cancel();
    };
  }
  const entry = { stop, timer: 0 };
  entrances.set(section, entry);
  return adopt(section, entry);
}

/** What a closing overlay looked like, captured before React removes it. */
export interface DetailExitSnapshot {
  id: string;
  snapshot: RouteSnapshot;
  parent: HTMLElement;
  box: DOMRect;
}

/**
 * Called by the shell as the overlay closes: when the hero seals it — a close that has to wait for
 * the router keeps the overlay mounted, hidden, for the whole round trip — or else in the commit
 * that removes it. Either way the overlay is still laid out, with its own column's scroll offset.
 * Null when a flight is carrying it home, under 关闭, when its exit has already been played, or
 * when it is too large to copy.
 */
export function captureDetailExit(): DetailExitSnapshot | null {
  origin = null;
  if (motionTier('image') === 'off' || !heroIdle()) return null;
  const section = document.querySelector<HTMLElement>('[data-image-detail-overlay]');
  const parent = section?.parentElement;
  if (!section || !parent || exited.has(section)) return null;
  /* An overlay still hidden behind its own entrance has nothing on screen to carry out. */
  if (parseFloat(getComputedStyle(section).opacity) < 0.5) return null;
  const snapshot = captureVisualClone(section, parent);
  if (!snapshot) return null;
  exited.add(section);
  /* The hero's seal is on the overlay as it is copied (`visibility: hidden`, on it and on its back
     affordance): the copy is what the overlay looked like before it, not after. The fade path
     never cleared it, so every close that took it was invisible — a cut (M1-042). */
  const node = snapshot.node;
  node.style.visibility = 'visible';
  node.style.opacity = '';
  node.removeAttribute('inert');
  unsealDetailCopy(node);
  return {
    id: section.getAttribute('data-image-hero-route-id') ?? '',
    snapshot,
    parent,
    box: section.getBoundingClientRect(),
  };
}

/**
 * Shows a copy of the overlay's back affordance, which the hero's seal hides with the overlay
 * (`leaseHeroRouteSealed`). Found by its class: the copy has lost every `data-image-detail-*`
 * marker (`captureVisualClone` strips them so no lookup resolves into it), and the marker the
 * close used to look for matched nothing — the back affordance was missing from every copy, and
 * popped back in as the live overlay took over.
 */
export function unsealDetailCopy(copy: HTMLElement) {
  for (const back of copy.querySelectorAll<HTMLElement>('.image-detail-back')) {
    back.style.visibility = '';
    back.style.pointerEvents = '';
  }
}

/** The overlay is on screen again (Forward before the router committed the close): its next close
    plays an exit of its own. */
export function forgetDetailExit() {
  const section = document.querySelector<HTMLElement>('[data-image-detail-overlay]');
  if (section) exited.delete(section);
}

/**
 * The exit, played as soon as its copy is taken: back into the row it came from when that row is
 * on screen (standard tier), otherwise a fade and a short drop on the exit step — leaving is
 * quicker than arriving.
 */
export function playDetailExit(exit: DetailExitSnapshot) {
  const row = motionTier('image') === 'standard' && play ? findDetailOriginRow(exit.id) : null;
  if (row && play && play.playDetailReturn(exit, row)) return;
  const node = exit.snapshot.node;
  node.inert = true;
  node.setAttribute('aria-hidden', 'true');
  node.setAttribute('data-detail-exit', '');
  node.style.pointerEvents = 'none';
  exit.parent.appendChild(node);
  restoreSnapshotScroll(exit.snapshot);
  const leaving = node.animate(
    [
      { opacity: 1, transform: 'none' },
      { opacity: 0, transform: `translateY(${travel()}px)` },
    ],
    { ...springTiming('defaultEffects', 'image'), fill: 'forwards' },
  );
  const remove = () => node.remove();
  leaving.finished.then(remove, remove);
  /* By the wall-clock rule, in case the animation never settles (a frozen tab). */
  window.setTimeout(remove, SPRING_MS.defaultEffects * MOTION_SPEED_SCALE.slow + 300);
}

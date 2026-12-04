'use client';

import { useSyncExternalStore } from 'react';

/**
 * Minimum gap between the layout viewport bottom and the visual viewport bottom (CSS px)
 * treated as an on-screen virtual keyboard.
 *
 * Matches `lib/mascot/visibility.ts` (`> 80`): excludes subpixel rounding on engines where
 * `interactive-widget=resizes-content` already shrank the layout viewport (Chrome Android,
 * Firefox Android 132+) as well as transient Safari toolbar deltas (~44–70 px), while catching
 * every portrait and landscape virtual keyboard on iOS/iPadOS Safari 16.4+ and Firefox Android 115–131.
 */
export const KEYBOARD_INSET_THRESHOLD_PX = 80;

/** Root CSS custom property mirrored while a virtual keyboard overlays the layout viewport. */
export const KEYBOARD_INSET_CSS_VAR = '--keyboard-inset';

/** Above this visual-viewport scale, height shrink reflects pinch-zoom rather than a keyboard. */
const MAX_UNZOOMED_SCALE = 1.05;

export interface VisualViewportMetrics {
  readonly innerHeight: number;
  readonly visualHeight: number;
  readonly offsetTop: number;
  readonly scale?: number;
}

export interface KeyboardViewportState {
  /** Occluded bottom inset in CSS px (`0` when `resizes-content` already resized or no keyboard is open). */
  readonly inset: number;
  /** Visual viewport vertical scroll offset inside the layout viewport (CSS px). */
  readonly offsetTop: number;
  /** Current visible viewport height in CSS px (`0` on SSR or while unsubscribed). */
  readonly viewportHeight: number;
}

const EMPTY_VIEWPORT: KeyboardViewportState = Object.freeze({
  inset: 0,
  offsetTop: 0,
  viewportHeight: 0,
});

/** Pure keyboard-inset calculation shared by all visual-viewport overlays and tests. */
export function computeKeyboardInset(metrics: VisualViewportMetrics | null | undefined): number {
  if (!metrics) return 0;
  const { innerHeight, visualHeight, offsetTop, scale = 1 } = metrics;
  if (!Number.isFinite(innerHeight) || !Number.isFinite(visualHeight) || !Number.isFinite(offsetTop)) return 0;
  if (Number.isFinite(scale) && scale > MAX_UNZOOMED_SCALE) return 0;
  const raw = Math.max(0, Math.round(innerHeight - visualHeight - offsetTop));
  return raw > KEYBOARD_INSET_THRESHOLD_PX ? raw : 0;
}

/** Imperative snapshot of the current visual-viewport keyboard state (safe during SSR). */
export function readKeyboardViewport(): KeyboardViewportState {
  if (typeof window === 'undefined') return EMPTY_VIEWPORT;
  const innerHeight = window.innerHeight;
  const viewport = window.visualViewport;
  if (!viewport) {
    return {
      inset: 0,
      offsetTop: 0,
      viewportHeight: Number.isFinite(innerHeight) ? Math.max(0, Math.round(innerHeight)) : 0,
    };
  }
  const inset = computeKeyboardInset({
    innerHeight,
    visualHeight: viewport.height,
    offsetTop: viewport.offsetTop,
    scale: viewport.scale,
  });
  const offsetTop = inset > 0 && Number.isFinite(viewport.offsetTop) ? Math.max(0, Math.round(viewport.offsetTop)) : 0;
  const viewportHeight = Number.isFinite(viewport.height) ? Math.max(0, Math.round(viewport.height)) : 0;
  return { inset, offsetTop, viewportHeight };
}

/* Cached snapshot refreshed strictly from visualViewport/window events — never inside
   `useSyncExternalStore`'s `getSnapshot`, which React invokes during render and after commit
   and would otherwise force layout reads on unrelated renders (see `lib/mascot/visibility.ts`). */
let currentState: KeyboardViewportState = EMPTY_VIEWPORT;
let writtenCssInset = 0;
const listeners = new Set<() => void>();

function syncRootCssVar(inset: number): void {
  if (inset === writtenCssInset) return;
  writtenCssInset = inset;
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (inset > 0) root.style.setProperty(KEYBOARD_INSET_CSS_VAR, `${inset}px`);
  else root.style.removeProperty(KEYBOARD_INSET_CSS_VAR);
}

function refreshViewport(notify: boolean): void {
  const live = readKeyboardViewport();
  /* Collapse to `EMPTY_VIEWPORT` while no keyboard overlays the screen so desktop window resizes
     and mobile Safari address-bar transitions never re-render subscribed overlays. */
  const next = live.inset > 0 ? live : EMPTY_VIEWPORT;
  syncRootCssVar(next.inset);
  if (
    next.inset === currentState.inset &&
    next.offsetTop === currentState.offsetTop &&
    next.viewportHeight === currentState.viewportHeight
  ) {
    return;
  }
  currentState = next;
  if (notify) listeners.forEach((listener) => listener());
}

const handleViewportEvent = () => {
  refreshViewport(true);
};

/** Refcounted subscription to visual-viewport keyboard updates. Zero listeners while unused. */
export function subscribeKeyboardViewport(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  if (listeners.size === 0) {
    refreshViewport(false);
    window.visualViewport?.addEventListener('resize', handleViewportEvent, { passive: true });
    window.visualViewport?.addEventListener('scroll', handleViewportEvent, { passive: true });
    window.addEventListener('resize', handleViewportEvent, { passive: true });
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    window.visualViewport?.removeEventListener('resize', handleViewportEvent);
    window.visualViewport?.removeEventListener('scroll', handleViewportEvent);
    window.removeEventListener('resize', handleViewportEvent);
    syncRootCssVar(0);
    currentState = EMPTY_VIEWPORT;
  };
}

const noopSubscribe = () => () => {};
const zeroInset = () => 0;
const getInsetSnapshot = () => currentState.inset;
const emptyViewport = () => EMPTY_VIEWPORT;
const getViewportSnapshot = () => currentState;

/**
 * Current occluded bottom virtual-keyboard inset in CSS px (`0` on desktop, Chrome Android,
 * Firefox Android 132+, or when `enabled` is false). Re-renders subscribers only when `inset` changes.
 */
export function useKeyboardInset(enabled = true): number {
  return useSyncExternalStore(
    enabled ? subscribeKeyboardViewport : noopSubscribe,
    enabled ? getInsetSnapshot : zeroInset,
    zeroInset,
  );
}

/**
 * Full visual-viewport keyboard state (`inset`, `offsetTop`, `viewportHeight`) for overlays that
 * also constrain their height to the visible area above an iOS/FF-Android keyboard.
 */
export function useKeyboardViewport(enabled = true): KeyboardViewportState {
  return useSyncExternalStore(
    enabled ? subscribeKeyboardViewport : noopSubscribe,
    enabled ? getViewportSnapshot : emptyViewport,
    emptyViewport,
  );
}

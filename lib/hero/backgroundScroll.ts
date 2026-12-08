'use client';

import { HERO_BACKGROUND_SELECTOR } from './constants';
import { currentHeroHref, imageHeroHistory } from './history';
import type { Disposer } from './session';

const MAX_BACKGROUND_SCROLLS = 32;
/** An idle slice arrives within a frame or two once a landing settles; this only bounds a busy page. */
const BACKGROUND_SCROLL_READ_TIMEOUT_MS = 1000;
/** How long a remounted list may take to grow back to the offset it is being returned to. */
const BACKGROUND_SCROLL_RESTORE_MS = 1500;

export const DETAIL_PATHNAME = /^\/pic\/(\d+)\/?$/;

/**
 * Remembers and restores the list's scroll offset beneath a settled detail viewer (R12-017).
 *
 * When the user leaves an open detail for another route (e.g. a tag or artist) and returns
 * with Back, Next.js remounts the underlying list at whatever offset the scroller was left at.
 * This stores the list's offset per history entry once settled and restores it across the
 * commits it takes a remounted feed to regrow.
 */
export class BackgroundScrollMemory {
  private scrolls = new Map<string, number>();
  private pending: { key: string; top: number } | null = null;
  private cancelRead: Disposer | null = null;
  private restoreFrame = 0;

  constructor(private readonly isDetailIdle: () => boolean) {}

  /** The viewer's history entry, as the key for what the list under it looked like. */
  private viewerEntryKey() {
    const nav = (window as unknown as { navigation?: { currentEntry?: { key?: string } | null } }).navigation;
    const key = nav?.currentEntry?.key;
    if (key) return `entry:${key}`;
    // Without the Navigation API: the ladder's token, or for a detail with none, its URL.
    const marker = imageHeroHistory.currentMarker();
    return `${marker?.token ?? 'plain'}:${currentHeroHref()}`;
  }

  /**
   * The list under a settled viewer cannot move until the viewer closes (it is inert and
   * covered), so its offset now is the one to return to if the user leaves the viewer for another
   * route and comes back with Back.
   */
  remember() {
    if (typeof window === 'undefined' || !this.isDetailIdle()) return;
    if (!DETAIL_PATHNAME.test(window.location.pathname)) return;
    const key = this.viewerEntryKey();
    // Not put back yet: the stored value is the one that counts.
    if (this.pending?.key === key) return;
    /* Read in the next idle slice, not now: this runs at a landing and after a step, when the
       layout is dirty, and reading `scrollTop` there forced a layout of the whole page — the
       gallery and the detail together, 77ms on a first open measured in development. The list
       cannot move in between (the viewer covers it and it is inert), so the later read is the
       same number at a fraction of the cost. */
    this.cancelRead?.();
    const read = () => {
      this.cancelRead = null;
      if (!this.isDetailIdle() || this.viewerEntryKey() !== key) return;
      if (this.pending?.key === key) return;
      const scroller = document.querySelector<HTMLElement>(HERO_BACKGROUND_SELECTOR);
      if (!scroller) return;
      this.scrolls.delete(key);
      this.scrolls.set(key, scroller.scrollTop);
      while (this.scrolls.size > MAX_BACKGROUND_SCROLLS) {
        const oldest = this.scrolls.keys().next().value;
        if (oldest === undefined) break;
        this.scrolls.delete(oldest);
      }
    };
    // Safari shipped `requestIdleCallback` late; a timer is the same promise with less care.
    const idle = (window as { requestIdleCallback?: Window['requestIdleCallback'] }).requestIdleCallback;
    if (idle) {
      const handle = window.requestIdleCallback(read, {
        timeout: BACKGROUND_SCROLL_READ_TIMEOUT_MS,
      });
      this.cancelRead = () => window.cancelIdleCallback(handle);
    } else {
      const handle = window.setTimeout(read, 50);
      this.cancelRead = () => window.clearTimeout(handle);
    }
  }

  scheduleRestore() {
    this.cancelPendingRestore();
    const key = this.viewerEntryKey();
    const top = this.scrolls.get(key);
    this.pending = top === undefined ? null : { key, top };
  }

  /**
   * After the commit that remounted the list: put it back where it stood. Frame by frame while
   * the list is still shorter than that (a feed's cached pages paint over a commit or two), up
   * to a bound — the list is covered and inert, so nothing else can be moving it.
   */
  applyPending() {
    const pending = this.pending;
    if (!pending) return;
    const scroller = document.querySelector<HTMLElement>(HERO_BACKGROUND_SELECTOR);
    if (!scroller) {
      this.cancelPendingRestore();
      return;
    }
    if (this.restoreFrame) {
      cancelAnimationFrame(this.restoreFrame);
      this.restoreFrame = 0;
    }
    const deadline = performance.now() + BACKGROUND_SCROLL_RESTORE_MS;
    const apply = () => {
      this.restoreFrame = 0;
      if (this.pending !== pending) return;
      if (!this.isDetailIdle() || this.viewerEntryKey() !== pending.key) {
        this.pending = null;
        return;
      }
      scroller.scrollTop = pending.top;
      if (Math.abs(scroller.scrollTop - pending.top) <= 1 || performance.now() >= deadline) {
        this.pending = null;
        return;
      }
      this.restoreFrame = requestAnimationFrame(apply);
    };
    apply();
  }

  private cancelPendingRestore() {
    if (this.restoreFrame) {
      cancelAnimationFrame(this.restoreFrame);
      this.restoreFrame = 0;
    }
    this.pending = null;
  }

  /** Cancel any in-flight idle read or restore rAF loop (pagehide / HMR destroy). */
  dispose() {
    this.cancelRead?.();
    this.cancelRead = null;
    this.cancelPendingRestore();
  }
}

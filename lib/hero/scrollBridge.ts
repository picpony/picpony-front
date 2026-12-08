'use client';

import { isHeroTargetSticky, leaseInlineStyles, type DomLease } from './dom';
import { followHeroScroll, type HeroScrollFollow, type HeroScrollFollowStart } from './follow';
import { getElementScrollPlane, type HeroScrollPlane } from './plane';
import { heroFrameScheduler } from './scheduler';
import type { HeroScrollContinuity, HeroScrollOffset } from './scroll';
import type { HeroRoute } from './routes';
import type { HeroStageNodes } from './types';

export type OpeningScrollMeasurement = {
  top: number;
  range: number;
  stageClientHeight: number;
  routeTop: number;
  routeLeft: number;
  routeRange: number;
  /** Read in the scheduler's read phase so adoption never calls `getComputedStyle` during write. */
  sticky: boolean;
};

/** Read before installing mirror tracks or changing the route's visibility. */
export function readOpeningScroll(stage: HeroStageNodes, route: HeroRoute): OpeningScrollMeasurement {
  const stageClientHeight = stage.scroller.clientHeight;
  return {
    top: stage.scroller.scrollTop,
    range: Math.max(0, stage.scroller.scrollHeight - stageClientHeight),
    stageClientHeight,
    routeTop: route.scroller.scrollTop,
    routeLeft: route.scroller.scrollLeft,
    routeRange: Math.max(0, route.scroller.scrollHeight - route.scroller.clientHeight),
    sticky: isHeroTargetSticky(route.target),
  };
}

/**
 * The opening flight's coordinate plane: the scroller's own plane in the stacked layout (so
 * native scroll carries the flyer for free), or the non-scrolling overlay plane when the media
 * target rides inside a sticky split pane (so scrolling the info feed mid-flight never drags
 * the flyer off its stationary landing box).
 */
export function getOpeningPlane(
  surface: Pick<HeroStageNodes, 'overlay' | 'scroller' | 'anchor' | 'fixedAnchor'>,
  target: HTMLElement | null,
): HeroScrollPlane {
  if (surface.fixedAnchor?.isConnected && isHeroTargetSticky(target)) {
    return getElementScrollPlane(surface.fixedAnchor, surface.overlay, surface.overlay);
  }
  return getElementScrollPlane(surface.anchor, surface.scroller, surface.overlay);
}

/** Keeps the Stage scroller and the routed scroller at the same offset. */
export type OpeningScrollBridge = {
  /** The route as a scroll peer: offsets mirrored from scroll events, on the main thread. */
  addTarget: (scroller: HTMLElement, content?: HTMLElement) => void;
  /**
   * The route as a compositor follower of the Stage's scroll (`lib/hero/follow.ts`), sized from
   * its content like a peer. Null where scroll-driven animations are missing — the caller then
   * keeps the peer bridge and its old ordering.
   */
  follow: (
    scroller: HTMLElement,
    content: HTMLElement,
    node: HTMLElement | readonly HTMLElement[],
    initial: HeroScrollFollowStart,
  ) => HeroScrollFollow | null;
  sync: () => void;
  /**
   * The route as **the** scroller: the only continuity peer and input target. The Stage is hidden
   * while owned, so its `minHeight` is deferred until `disown()` if a reversal ever needs it.
   */
  own: (
    scroller: HTMLElement,
    content: HTMLElement,
    transferStageInput: boolean,
    initial: HeroScrollOffset,
    stageScroll?: HeroScrollOffset,
  ) => void;
  /** The Stage takes the scroll back, aligned once to where the route was. */
  disown: (preread?: { scrollTop: number; scrollHeight: number; stageScrollTop?: number }) => void;
  returnToGallery: (
    galleryScroller: HTMLElement,
    initial?: HeroScrollOffset,
    priorSource?: HTMLElement,
    priorScroll?: HeroScrollOffset,
    stageScroll?: HeroScrollOffset,
  ) => void;
  release: (options?: { preserveInput?: boolean }) => void;
};

/**
 * Keep the Stage and the routed scroller in lockstep across the handoff, and grow the Stage to
 * the real content height whenever the Stage is actually driving scroll so a scroll started on
 * the Stage does not hit a shorter bottom than the route it becomes.
 */
export function createOpeningScrollBridge<TMeasurement>({
  stage,
  continuity,
  isOwned,
  hasAdoption,
  measureDestination,
  onTargetResize,
  onRelease,
}: {
  stage: HeroStageNodes;
  continuity: HeroScrollContinuity;
  isOwned: () => boolean;
  hasAdoption: () => boolean;
  measureDestination: () => TMeasurement | null;
  onTargetResize: (measured?: TMeasurement | null) => void;
  onRelease: (continuity: HeroScrollContinuity, preserveInput: boolean) => void;
}): OpeningScrollBridge {
  const sizeOwner = {};
  let targetScroller: HTMLElement | null = null;
  let targetContent: HTMLElement | null = null;
  let heightLease: DomLease | null = null;
  let lastSyncedHeight = 0;
  /** True while `own()` gave scroll ownership to the route and the Stage is hidden. */
  let routeOwnsScroll = false;
  /** The route following on the compositor, until the handoff commits it into a peer. */
  let following: HeroScrollFollow | null = null;
  let released = false;
  const resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => syncHeight(true));

  const applyStageMinHeight = (height: number) => {
    const rounded = Math.ceil(height);
    if (rounded <= 0 || rounded === lastSyncedHeight) return false;
    lastSyncedHeight = rounded;
    const next = leaseInlineStyles(stage.content, { minHeight: `${rounded}px` });
    const previous = heightLease;
    heightLease = next;
    previous?.release();
    return true;
  };

  const sync = () => {
    if (released || !isOwned()) return;
    continuity.sync();
  };

  const syncHeight = (fromObserver = false) => {
    if (released || !isOwned() || !targetContent) return;
    /* A ResizeObserver delivers after layout, so this frame's heights and boxes are already
       there. Read in the scheduler's read phase instead, they forced the just-committed route's
       style and layout (~11ms of forced layout inside the flush, traced on a bare `scrollHeight`).
       While the route owns the scroll, the Stage is hidden and never needs `minHeight` writes, so
       only mid-flight destination re-aiming runs from the ResizeObserver delivery. */
    const needsStageHeight = !routeOwnsScroll;
    const measuredStage =
      fromObserver && needsStageHeight
        ? {
            height: targetContent.scrollHeight,
            stageClientHeight: stage.scroller.clientHeight,
            stageScrollHeight: stage.scroller.scrollHeight,
          }
        : undefined;
    const measured = fromObserver && hasAdoption() ? measureDestination() : undefined;
    if (!needsStageHeight && measured === undefined && !hasAdoption()) return;
    heroFrameScheduler.request(sizeOwner, {
      read: () =>
        needsStageHeight
          ? (measuredStage ?? {
              height: targetContent?.scrollHeight ?? 0,
              stageClientHeight: stage.scroller.clientHeight,
              stageScrollHeight: stage.scroller.scrollHeight,
            })
          : null,
      write: (sizes) => {
        if (released || !isOwned() || !targetContent) return;
        if (!routeOwnsScroll && sizes && sizes.height > 0) {
          const rounded = Math.ceil(sizes.height);
          const hadLease = heightLease !== null;
          const changed = applyStageMinHeight(sizes.height);
          /* Same task as the new height: the follow maps the Stage's whole range, so its
             keyframes must describe the range the compositor will scroll next frame. Pass the
             pre-read range whenever the post-write scrollHeight is known (growing, or bounded by
             the unleased Stage's natural height) so `refresh` avoids a forced layout read after
             writing `minHeight`. */
          if (changed) {
            const knownRange =
              rounded >= sizes.stageScrollHeight
                ? Math.max(0, rounded - sizes.stageClientHeight)
                : !hadLease
                  ? Math.max(0, sizes.stageScrollHeight - sizes.stageClientHeight)
                  : undefined;
            following?.refresh(knownRange);
          }
          if (changed || !following) sync();
        }
        /* The route's content moved under a route already on screen (its record arrived,
           the body mounted): if that moved its picture, the flyer re-aims at it. */
        if (measured !== undefined) onTargetResize(measured);
        else if (hasAdoption()) onTargetResize();
      },
    });
  };

  const bridge: OpeningScrollBridge = {
    addTarget: (target, content) => {
      if (released || targetScroller === target) return;
      if (targetContent) resizeObserver?.unobserve(targetContent);
      if (targetScroller) continuity.removePeer(targetScroller);
      routeOwnsScroll = false;
      targetScroller = target;
      targetContent = content ?? null;
      if (targetContent) resizeObserver?.observe(targetContent);
      continuity.addPeer(target);
      syncHeight();
      sync();
    },
    follow: (target, content, node, initial) => {
      if (released) return null;
      if (targetContent) resizeObserver?.unobserve(targetContent);
      if (targetScroller) continuity.removePeer(targetScroller);
      routeOwnsScroll = false;
      targetScroller = null;
      targetContent = content;
      following?.release();
      following = followHeroScroll(stage.scroller, target, node, initial);
      if (!following) {
        targetContent = null;
        return null;
      }
      const follow = following;
      resizeObserver?.observe(content);
      syncHeight();
      return {
        refresh: follow.refresh,
        commit: (offsets) => {
          follow.commit(offsets);
          if (following === follow) following = null;
        },
        release: () => {
          follow.release();
          if (following !== follow) return;
          following = null;
          if (targetContent === content) {
            resizeObserver?.unobserve(content);
            targetContent = null;
          }
        },
      };
    },
    sync,
    own: (target, content, transferStageInput, initial, stageScroll) => {
      if (released) return;
      following?.release();
      following = null;
      if (targetContent && targetContent !== content) resizeObserver?.unobserve(targetContent);
      routeOwnsScroll = true;
      targetScroller = target;
      targetContent = content;
      // Keep observing for mid-flight header/body resizes (`landing-content-resize`), without
      // mutating the hidden Stage's `minHeight` until `disown()` actually needs it.
      resizeObserver?.observe(content);
      continuity.replacePeers(target, initial);
      if (transferStageInput) {
        continuity.addDeltaSource(stage.scroller, stageScroll);
        continuity.takeOverReturnInput(stage.scroller);
      }
    },
    disown: (preread) => {
      if (released || !targetScroller) return;
      const owner = targetScroller;
      const content = targetContent;
      if (content) resizeObserver?.unobserve(content);
      routeOwnsScroll = false;
      targetScroller = null;
      targetContent = null;
      const scrollTop = preread?.scrollTop ?? owner.scrollTop;
      const stageTop = preread?.stageScrollTop ?? stage.scroller.scrollTop;
      if (scrollTop > 0) {
        const scrollHeight = preread?.scrollHeight || content?.scrollHeight || 0;
        if (scrollHeight > 0) applyStageMinHeight(scrollHeight);
      }
      if (stageTop !== scrollTop) stage.scroller.scrollTop = scrollTop;
      continuity.replacePeers(stage.scroller, { left: 0, top: scrollTop });
    },
    returnToGallery: (galleryScroller, initial, priorSource, priorScroll, stageScroll) => {
      if (released) return;
      const outgoing = new Set<HTMLElement>();
      for (const element of [stage.scroller, targetScroller, priorSource]) {
        if (element && element !== galleryScroller) outgoing.add(element);
      }
      // Pre-read any scroll offset not supplied by the caller BEFORE mutating continuity peers,
      // and reuse caller-supplied pre-reads so `addDeltaSource` never forces layout after reverse().
      const hints = new Map<HTMLElement, HeroScrollOffset>();
      outgoing.forEach((element) => {
        if (element === priorSource && priorScroll) {
          hints.set(element, priorScroll);
        } else if (element === stage.scroller && stageScroll) {
          hints.set(element, stageScroll);
        } else {
          hints.set(element, { left: element.scrollLeft, top: element.scrollTop });
        }
      });
      continuity.replacePeers(galleryScroller, initial);
      // The browser may still be delivering a wheel stream to the old
      // scroller; keep it as a delta source so that momentum is not lost.
      outgoing.forEach((element) => {
        continuity.addDeltaSource(element, hints.get(element));
        continuity.takeOverReturnInput(element);
      });
    },
    release: ({ preserveInput = false } = {}) => {
      if (released) return;
      released = true;
      heroFrameScheduler.cancel(sizeOwner);
      resizeObserver?.disconnect();
      following?.release();
      following = null;
      heightLease?.release();
      heightLease = null;
      lastSyncedHeight = 0;
      routeOwnsScroll = false;
      targetScroller = null;
      targetContent = null;
      if (!preserveInput) continuity.release();
      onRelease(continuity, preserveInput);
    },
  };

  return bridge;
}

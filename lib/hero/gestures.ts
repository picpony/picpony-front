'use client';

import {
  DISMISS_DISTANCE_PX,
  DISMISS_MIN_FLING_DISTANCE_PX,
  DISMISS_VELOCITY_PX_PER_MS,
  DISMISS_RETREAT_VELOCITY_PX_PER_MS,
  DRAG_ACTIVATION_PX,
  TOUCH_AXIS_LOCK_PX,
} from './constants';
import { HeroVelocityTracker } from './velocity';
import { createPullSample, PULL_REST, type HeroPullSample } from './pull';
import { heroFrameScheduler } from './scheduler';
import { noteHeroInteraction } from './input';

/** How the gesture ended, plus the fling speed that ended it. */
export type HeroPullRelease = {
  sample: HeroPullSample;
  /** Downward px/ms of the finger at release (`HeroVelocityTracker`); negative is upward. */
  velocity: number;
  /** Rightward px/ms of the finger at release. */
  velocityX: number;
};

export type HeroDismissGestureOptions = {
  /** Geometry bounds for hit testing. */
  target: HTMLElement;
  /**
   * Event surface, when the visual target is intentionally pointer-transparent
   * (the opening Stage/flyer). Capture here while bounds still come from
   * `target`.
   */
  listenTarget?: EventTarget;
  scroller: HTMLElement;
  canStart: () => boolean;
  onPull: (sample: HeroPullSample) => void;
  onCancel: (release: HeroPullRelease) => void | Promise<void>;
  onCommit: (release: HeroPullRelease) => void | Promise<void>;
  /**
   * A finger landed where a pull could start (`true`), or that candidate ended without one
   * (`false`). Lets the surface promote its layers before the slop is crossed.
   */
  onCandidate?: (ready: boolean) => void;
  /**
   * The scroller's offset, when the caller wrote it in this same task (an adoption parks the
   * route at the Stage's offset). The recognizer needs it to choose the first `touch-action`,
   * and reading `scrollTop` for it landed in the frame after a commit had dirtied the page —
   * a forced style and layout of the whole newly mounted detail (6–15ms, one dropped frame per
   * open). Read by the caller, it costs nothing: the value is already in hand.
   */
  initialScrollTop?: number;
};

type ReleasedClick = {
  x: number;
  y: number;
  committed: boolean;
  expiresAt: number;
};

const POINTER_WATCHDOG_MS = 2000;
const CLICK_SUPPRESSION_MS = 1200;
const CLICK_SUPPRESSION_RADIUS_PX = 24;
/** Idle window for deferred `touch-action` sync when `scrollend` is absent or a flight is active. */
const TOUCH_ACTION_SCROLL_IDLE_MS = 160;
/**
 * A browser emits its click a few ms after the pointerup we already acted on.
 * Long enough to cover that gap, short enough that a deliberate second tap is
 * never eaten.
 */
const NATIVE_CLICK_SUPPRESSION_MS = 350;

/** Touch-action when `pan-down` is supported and the scroller sits at its top edge. */
export const HERO_PULL_TOP_TOUCH_ACTION = 'pan-x pan-down pinch-zoom';
/** Cross-engine touch-action used when `pan-down` is unsupported (Firefox / Safari) or scrolled away from top. */
export const DETAIL_PULL_TOUCH_ACTION = 'pan-x pan-y pinch-zoom';

let panDownSupport: boolean | null = null;

/**
 * Whether the engine supports directional `touch-action: pan-down` (Chromium).
 * Firefox >= 115 and Safari >= 16.4 reject `pan-down` as invalid; those engines keep
 * `DETAIL_PULL_TOUCH_ACTION` and rely on a non-passive `touchmove` guard at `scrollTop <= 0.5`.
 */
export function supportsDirectionalPanDown(): boolean {
  if (panDownSupport !== null) return panDownSupport;
  if (typeof CSS === 'undefined' || typeof CSS.supports !== 'function') return false;
  panDownSupport = CSS.supports('touch-action', 'pan-down');
  return panDownSupport;
}

/** Valid `touch-action` string for the image-detail scroller at `scrollTop`. */
export function resolvePullTouchAction(scrollTop: number): string {
  return scrollTop <= 0.5 && supportsDirectionalPanDown() ? HERO_PULL_TOP_TOUCH_ACTION : DETAIL_PULL_TOUCH_ACTION;
}

/** Apply the valid pull-to-dismiss `touch-action` directly to `scroller`, returning the written value. */
export function applyPullTouchAction(scroller: HTMLElement, scrollTop = scroller.scrollTop): string {
  const next = resolvePullTouchAction(scrollTop);
  if (scroller.style.touchAction !== next) scroller.style.touchAction = next;
  return next;
}

/**
 * Whether the current browsing environment can deliver native compositor touch gestures.
 * Returns `true` when `window.matchMedia` is absent (SSR / Node test harnesses) so unit tests
 * keep exercising `touch-action` writes directly; on non-touch desktop browsers, skipping eager
 * `scroller.style.touchAction` writes avoids Blink's subtree-wide `touch-action` invalidation.
 */
function hasTouchCapability(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.maxTouchPoints === 'number' &&
    navigator.maxTouchPoints > 0
  ) {
    return true;
  }
  if ('ontouchstart' in window) return true;
  return window.matchMedia('(any-pointer: coarse)').matches;
}

/**
 * Whether `scroller` already carries `next` via static CSS (`app/globals.css` / Tailwind utilities)
 * with no inline override, so writing `scroller.style.touchAction` on Frame 2 would be a redundant
 * style mutation triggering Blink's subtree-wide `UpdateLayoutTree`.
 */
function hasMatchingStaticTouchAction(scroller: HTMLElement, next: string): boolean {
  if (scroller.style.touchAction) return false;
  if (next !== resolvePullTouchAction(0)) return false;
  const classes = scroller.classList;
  return Boolean(
    classes?.contains('image-detail-overlay-scroll') &&
    classes.contains('touch-pan-x') &&
    classes.contains('touch-pan-y') &&
    classes.contains('touch-pinch-zoom'),
  );
}

function findTouchById(touches: TouchList, id: number): Touch | null {
  for (let index = 0; index < touches.length; index += 1) {
    if (touches[index].identifier === id) return touches[index];
  }
  return null;
}

/**
 * Pull-to-dismiss recognizer.
 *
 * Only reports intent; the visual response belongs to `HeroPullSurface`. Guards real mobile
 * behaviours: touch-action is declared before pointerdown so the compositor decision is not
 * a race, the synthetic click a drag leaves behind is swallowed, and a release landing on
 * the just-dismissed (now transparent) route is forwarded to the gallery card underneath —
 * some compositors keep the old hit-test target for one more touch.
 */
export function bindHeroDismissGesture({
  target,
  listenTarget,
  scroller,
  canStart,
  onPull,
  onCancel,
  onCommit,
  onCandidate,
  initialScrollTop,
}: HeroDismissGestureOptions) {
  const gestureOwner = `hero-dismiss:${Math.random().toString(36).slice(2)}`;
  const frameOwner = {};
  let disposed = false;
  let tracking = false;
  let dragging = false;
  let pointerId: number | null = null;
  let startX = 0;
  let startY = 0;
  /* Where the finger was when the drag was claimed. The surface follows from there, so the
     slop the recognizer spent deciding (`TOUCH_AXIS_LOCK_PX`) is not a jump on the first frame
     — Flutter's `DragGestureRecognizer` subtracts it the same way. */
  let claimX = 0;
  let claimY = 0;
  let latest = PULL_REST;
  const tracker = new HeroVelocityTracker();
  let releasedClick: ReleasedClick | null = null;
  let postCommitBridgeUntil = 0;
  /** Set when we synthesized a click, to swallow the browser's own duplicate. */
  let suppressNativeClickUntil = 0;
  let postCommitListenersAttached = false;
  let postCommitTimer = 0;
  let pointerWatchdog = 0;
  let settleGeneration = 0;
  let candidateListenersAttached = false;
  let candidatePrimed = false;
  let touchTrackingId: number | null = null;
  let touchStartX = 0;
  let touchStartY = 0;

  // At the top edge on engines supporting directional `pan-down` (Chromium),
  // scrolling down stays compositor-native (the finger moves up) while the opposite
  // direction is reserved for dismiss. On engines that reject `pan-down` (Firefox /
  // Safari), keep valid `pan-x pan-y pinch-zoom` and prevent native bounce/scroll
  // via a non-passive `touchmove` handler once a downward pull begins at `scrollTop <= 0.5`.
  const supportsPanDown = supportsDirectionalPanDown();
  // Real browsers sample `touch-action` only at `touchstart`, so mutating `scroller.style.touchAction`
  // inside active `scroll` bursts or mid-flight triggers needless subtree-wide `UpdateLayoutTree`
  // passes. Keep immediate sync only when `window.matchMedia` is absent (unit test harnesses).
  const deferScrollTouchActionSync = typeof window !== 'undefined' && typeof window.matchMedia === 'function';
  const supportsScrollEnd = deferScrollTouchActionSync && 'onscrollend' in window;
  const originalTouchAction = scroller.style.touchAction;
  let writtenTouchAction = '';
  let touchActionDirty = false;
  let touchActionTimer = 0;
  const isHeroFlightActive = () => {
    const state = document.documentElement.dataset.imageHeroState;
    return state === 'opening.flight' || state === 'closing.flight' || state === 'reversing';
  };
  const clearTouchActionTimer = () => {
    if (!touchActionTimer) return;
    window.clearTimeout(touchActionTimer);
    touchActionTimer = 0;
  };
  const syncTouchAction = (scrollTop?: number, force = false) => {
    const resolvedScrollTop = scrollTop ?? scroller.scrollTop;
    const next = resolvePullTouchAction(resolvedScrollTop);
    if (!force && !writtenTouchAction && (!hasTouchCapability() || hasMatchingStaticTouchAction(scroller, next))) {
      return;
    }
    if (scroller.style.touchAction !== next) scroller.style.touchAction = next;
    writtenTouchAction = next;
  };
  const scheduleTouchActionSync = () => {
    clearTouchActionTimer();
    touchActionTimer = window.setTimeout(() => {
      touchActionTimer = 0;
      flushTouchActionSync();
    }, TOUCH_ACTION_SCROLL_IDLE_MS);
  };
  const flushTouchActionSync = () => {
    if (disposed || !touchActionDirty) return;
    if (isHeroFlightActive()) {
      scheduleTouchActionSync();
      return;
    }
    touchActionDirty = false;
    syncTouchAction();
  };

  const setGestureState = (state: 'dragging' | 'settling' | 'dismissing') => {
    const root = document.documentElement;
    root.dataset.imageHeroDismissGesture = state;
    root.dataset.imageHeroDismissOwner = gestureOwner;
  };

  const clearGestureState = () => {
    const root = document.documentElement;
    if (root.dataset.imageHeroDismissOwner !== gestureOwner) return;
    delete root.dataset.imageHeroDismissGesture;
    delete root.dataset.imageHeroDismissOwner;
  };

  const releaseVelocity = (event?: PointerEvent) =>
    tracker.velocity(
      event ? { time: event.timeStamp, x: event.clientX - startX, y: event.clientY - startY } : undefined,
    );

  const finishGesture = (
    callback: (release: HeroPullRelease) => void | Promise<void>,
    release: HeroPullRelease,
    immediate: boolean,
    postState?: 'dismissing' | 'settling',
  ) => {
    const generation = ++settleGeneration;
    const run = () => {
      // A newer drag or recognizer disposal before `settled()` resolves retires this callback.
      if (generation !== settleGeneration || disposed) return;
      let pending: Promise<void>;
      try {
        pending = Promise.resolve(callback(release));
      } catch {
        pending = Promise.resolve();
      }
      if (postState && generation === settleGeneration && !disposed) {
        setGestureState(postState);
      }
      return pending
        .catch(() => undefined)
        .finally(() => {
          if (generation !== settleGeneration || disposed) return;
          latest = PULL_REST;
          clearGestureState();
        });
    };

    if (immediate) {
      // Commit the release pose and open the closing transaction inside this
      // pointerup task. Waiting a frame left the outgoing route interactive for
      // one extra mobile tap, unlike button and History closes.
      heroFrameScheduler.cancel(frameOwner);
      try {
        onPull(release.sample);
      } catch {
        // The controller reconciles a detached surface through the commit.
      }
      void run();
      return;
    }
    // The final touch sample may still be queued for this frame; let it commit
    // before the spring starts, so the first settle frame never jumps.
    void heroFrameScheduler.settled().then(run, run);
  };

  const publish = (sample: HeroPullSample) => {
    latest = sample;
    heroFrameScheduler.request(frameOwner, { read: () => latest, write: onPull });
  };

  const record = (clientX: number, clientY: number) => {
    publish(createPullSample(clientY - claimY, clientX - claimX));
  };

  const resetPointer = (releaseCandidate = true) => {
    if (pointerWatchdog) window.clearTimeout(pointerWatchdog);
    pointerWatchdog = 0;
    if (candidatePrimed) {
      candidatePrimed = false;
      if (releaseCandidate) onCandidate?.(false);
    }
    tracking = false;
    dragging = false;
    pointerId = null;
    touchTrackingId = null;
    tracker.reset();
  };

  const detachCandidateListeners = () => {
    if (!candidateListenersAttached) return;
    candidateListenersAttached = false;
    window.removeEventListener('pointermove', handlePointerMove, true);
    window.removeEventListener('pointerup', handlePointerUp, true);
    window.removeEventListener('pointercancel', handlePointerCancel, true);
  };

  const attachCandidateListeners = () => {
    if (candidateListenersAttached || disposed) return;
    candidateListenersAttached = true;
    window.addEventListener('pointermove', handlePointerMove, { capture: true, passive: false });
    window.addEventListener('pointerup', handlePointerUp, { capture: true, passive: false });
    window.addEventListener('pointercancel', handlePointerCancel, { capture: true, passive: true });
  };

  const armPointerWatchdog = () => {
    if (pointerWatchdog) window.clearTimeout(pointerWatchdog);
    pointerWatchdog = window.setTimeout(() => {
      pointerWatchdog = 0;
      if (tracking) handlePointerCancel();
    }, POINTER_WATCHDOG_MS);
  };

  const beginDrag = (clientX: number, clientY: number) => {
    // A fresh pull owns any in-progress settle; bumping the generation retires
    // the previous callback so it cannot clear this gesture's state.
    settleGeneration += 1;
    dragging = true;
    claimX = clientX;
    claimY = clientY;
    setGestureState('dragging');
    noteHeroInteraction();
  };

  /** Drag can only continue while the surface is at its top edge. */
  const dragStillValid = (deltaX: number, deltaY: number) =>
    deltaY > 0 && Math.abs(deltaX) < deltaY && scroller.scrollTop <= 0.5 && canStart();

  function handlePointerDown(event: PointerEvent) {
    if (
      disposed ||
      tracking ||
      event.pointerType !== 'touch' ||
      !event.isPrimary ||
      scroller.scrollTop > 0.5 ||
      !canStart()
    ) {
      return;
    }
    const bounds = target.getBoundingClientRect();
    if (
      event.clientX < bounds.left ||
      event.clientX > bounds.right ||
      event.clientY < bounds.top ||
      event.clientY > bounds.bottom
    ) {
      return;
    }
    tracking = true;
    pointerId = event.pointerId;
    startX = event.clientX;
    startY = event.clientY;
    latest = PULL_REST;
    tracker.reset();
    tracker.add(event.timeStamp, 0, 0);
    armPointerWatchdog();
    attachCandidateListeners();
    // Prime pull layers on eligible `pointerdown` (after all reads above) so fast or synthetic
    // pulls that cross `TOUCH_AXIS_LOCK_PX` on the first `pointermove` move promoted layers
    // instead of cold-promoting and rasterizing on Frame 1. Cleared immediately on tap/scroll/cancel.
    candidatePrimed = true;
    onCandidate?.(true);
  }

  function handlePointerMove(event: PointerEvent) {
    if (!tracking || event.pointerId !== pointerId) return;
    armPointerWatchdog();
    tracker.addEvent(event, startX, startY);
    const deltaX = event.clientX - startX;
    const deltaY = event.clientY - startY;
    if (!dragging) {
      if (Math.max(Math.abs(deltaX), Math.abs(deltaY)) < TOUCH_AXIS_LOCK_PX) {
        // Hold the axis open until the direction is unambiguous.
        if (deltaY > 0 && Math.abs(deltaY) >= Math.abs(deltaX) && event.cancelable) {
          event.preventDefault();
        }
        return;
      }
      if (!dragStillValid(deltaX, deltaY)) {
        resetPointer();
        detachCandidateListeners();
        return;
      }
      // Claimed at the point the slop was crossed, along the move: the surface then picks up
      // the rest of this very event, as Flutter reports `delta - slop` on acceptance.
      const lead = TOUCH_AXIS_LOCK_PX / Math.max(Math.abs(deltaX), Math.abs(deltaY));
      beginDrag(startX + deltaX * lead, startY + deltaY * lead);
    }
    if (event.cancelable) event.preventDefault();
    record(event.clientX, event.clientY);
  }

  function handlePointerUp(event: PointerEvent) {
    if (!tracking || event.pointerId !== pointerId) return;
    const deltaX = event.clientX - startX;
    const deltaY = event.clientY - startY;
    if (!dragging) {
      if (deltaY <= DRAG_ACTIVATION_PX || !dragStillValid(deltaX, deltaY)) {
        resetPointer();
        detachCandidateListeners();
        return;
      }
      beginDrag(startX, startY);
    }
    if (event.cancelable) event.preventDefault();
    latest = createPullSample(event.clientY - claimY, event.clientX - claimX);

    const { x: velocityX, y: velocity } = releaseVelocity(event);
    /* A hand moving back up at release is taking the pull back, however far it got: native
       viewers (and Flutter's `Dismissible`, which settles by fling direction first) cancel then.
       Committing on distance alone flew the picture away from a finger that was visibly
       returning it. */
    const shouldCommit =
      canStart() &&
      velocity > -DISMISS_RETREAT_VELOCITY_PX_PER_MS &&
      (latest.raw >= DISMISS_DISTANCE_PX ||
        (latest.raw >= DISMISS_MIN_FLING_DISTANCE_PX && velocity >= DISMISS_VELOCITY_PX_PER_MS));
    if (!shouldCommit) publish(latest);
    releasedClick = {
      x: event.clientX,
      y: event.clientY,
      committed: shouldCommit,
      expiresAt: performance.now() + CLICK_SUPPRESSION_MS,
    };
    postCommitBridgeUntil = shouldCommit ? performance.now() + CLICK_SUPPRESSION_MS : 0;
    if (shouldCommit) armPostCommitListeners(CLICK_SUPPRESSION_MS);

    const release: HeroPullRelease = { sample: latest, velocity, velocityX };
    // The pull surface is active now and owns clearing `pull-ready` on `reset()`; do not strip it
    // right before `onCommit` reads layout in `beginClosing()`.
    resetPointer(false);
    detachCandidateListeners();
    // `beginDrag` already published `data-image-hero-dismiss-gesture="dragging"` on `<html>`;
    // defer updating it to `'dismissing'` until `onCommit` has run synchronously so `beginClosing()`
    // reads clean layout without an intervening `<html>` attribute mutation.
    if (!shouldCommit) setGestureState('settling');
    finishGesture(shouldCommit ? onCommit : onCancel, release, shouldCommit, shouldCommit ? 'dismissing' : undefined);
  }

  function handlePointerCancel(event?: PointerEvent) {
    if (!tracking || (event && event.pointerId !== pointerId)) return;
    if (dragging) {
      const { x: velocityX, y: velocity } = releaseVelocity();
      const release: HeroPullRelease = { sample: latest, velocity, velocityX };
      resetPointer(false);
      setGestureState('settling');
      finishGesture(onCancel, release, false);
    } else {
      resetPointer(true);
    }
    detachCandidateListeners();
  }

  const findGalleryCard = (x: number, y: number) => {
    for (const element of document.elementsFromPoint(x, y)) {
      const card = element.closest<HTMLAnchorElement>('a.image-hero-card-link');
      if (card && !target.contains(card)) return card;
    }
    return null;
  };

  const detachPostCommitListeners = () => {
    if (postCommitTimer) window.clearTimeout(postCommitTimer);
    postCommitTimer = 0;
    if (!postCommitListenersAttached) return;
    postCommitListenersAttached = false;
    window.removeEventListener('pointerup', handlePostCommitPointerUp, true);
    window.removeEventListener('click', handleDuplicateClick, true);
  };

  const armPostCommitListeners = (durationMs: number) => {
    if (disposed) return;
    if (!postCommitListenersAttached) {
      postCommitListenersAttached = true;
      window.addEventListener('pointerup', handlePostCommitPointerUp, {
        capture: true,
        passive: false,
      });
      window.addEventListener('click', handleDuplicateClick, { capture: true });
    }
    if (postCommitTimer) window.clearTimeout(postCommitTimer);
    postCommitTimer = window.setTimeout(() => {
      postCommitTimer = 0;
      const now = performance.now();
      if (now <= postCommitBridgeUntil || now <= suppressNativeClickUntil) return;
      detachPostCommitListeners();
    }, durationMs + 50);
  };

  const forwardToGalleryCard = (x: number, y: number) => {
    const card = findGalleryCard(x, y);
    if (!card) return false;
    releasedClick = null;
    postCommitBridgeUntil = 0;
    queueMicrotask(() => {
      if (!card.isConnected) return;
      card.click();
      // Arm only after our own dispatch has been delivered, or the guard would
      // swallow the very click it exists to substitute for.
      suppressNativeClickUntil = performance.now() + NATIVE_CLICK_SUPPRESSION_MS;
      armPostCommitListeners(NATIVE_CLICK_SUPPRESSION_MS);
    });
    return true;
  };

  const isClosing = () => document.documentElement.dataset.imageHeroState === 'closing.flight';

  // Some mobile compositors keep the just-dismissed route as the hit-test target
  // for one more touch even after it becomes pointer-transparent. Transfer that
  // activation to the gallery card actually under the finger.
  const handlePostCommitPointerUp = (event: PointerEvent) => {
    if (
      performance.now() > postCommitBridgeUntil ||
      !isClosing() ||
      event.pointerType !== 'touch' ||
      !(event.target instanceof Node) ||
      !target.contains(event.target)
    ) {
      return;
    }
    if (!forwardToGalleryCard(event.clientX, event.clientY)) return;
    if (event.cancelable) event.preventDefault();
    event.stopImmediatePropagation();
  };

  /**
   * Swallow the browser's native click for a tap we already forwarded.
   *
   * Listens at the document rather than on `target`, because the duplicate lands
   * on the gallery card — outside the dismissed route — once hit testing
   * refreshes. Without this, the same tap activates twice and the second
   * activation reverses the flight the first one started.
   */
  const handleDuplicateClick = (event: MouseEvent) => {
    if (performance.now() > suppressNativeClickUntil) return;
    suppressNativeClickUntil = 0;
    if (performance.now() > postCommitBridgeUntil) detachPostCommitListeners();
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  const handleClick = (event: MouseEvent) => {
    if (releasedClick && performance.now() > releasedClick.expiresAt) releasedClick = null;
    const release = releasedClick;
    if (release) {
      const isGestureClick =
        Math.hypot(event.clientX - release.x, event.clientY - release.y) <= CLICK_SUPPRESSION_RADIUS_PX;
      releasedClick = null;
      if (isGestureClick) {
        // Swallow the synthetic click a drag leaves behind.
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (!release.committed) return;
    }
    if (performance.now() > postCommitBridgeUntil || !isClosing()) return;
    if (!forwardToGalleryCard(event.clientX, event.clientY)) return;
    event.preventDefault();
    event.stopPropagation();
  };

  const handlePageExit = () => {
    if (tracking) handlePointerCancel();
  };

  /* Touch-event fallback for engines without directional `touch-action: pan-down` (Firefox / Safari):
     prevents native vertical bounce / pull-to-refresh and keeps the gesture from firing `pointercancel`
     when pulling downward from `scrollTop <= 0.5`, while leaving upward scroll, horizontal swipe stepping,
     and multi-touch pinch completely native. */
  const handleTouchStart = (event: TouchEvent) => {
    touchTrackingId = null;
    if (disposed || event.touches.length !== 1 || scroller.scrollTop > 0.5 || !canStart()) return;
    const touch = event.touches[0];
    const bounds = target.getBoundingClientRect();
    if (
      touch.clientX < bounds.left ||
      touch.clientX > bounds.right ||
      touch.clientY < bounds.top ||
      touch.clientY > bounds.bottom
    ) {
      return;
    }
    touchTrackingId = touch.identifier;
    touchStartX = touch.clientX;
    touchStartY = touch.clientY;
  };

  const handleTouchMove = (event: TouchEvent) => {
    if (disposed) return;
    if (event.touches.length !== 1) {
      touchTrackingId = null;
      return;
    }
    if (dragging) {
      if (event.cancelable) event.preventDefault();
      return;
    }
    if (touchTrackingId === null) return;
    const touch = findTouchById(event.touches, touchTrackingId);
    if (!touch || scroller.scrollTop > 0.5 || !canStart()) {
      touchTrackingId = null;
      return;
    }
    const deltaX = touch.clientX - touchStartX;
    const deltaY = touch.clientY - touchStartY;
    if (deltaY < 0) {
      touchTrackingId = null;
      return;
    }
    if (Math.max(Math.abs(deltaX), Math.abs(deltaY)) >= TOUCH_AXIS_LOCK_PX && Math.abs(deltaX) >= deltaY) {
      touchTrackingId = null;
      return;
    }
    if (deltaY > 0 && deltaY >= Math.abs(deltaX) && event.cancelable) {
      event.preventDefault();
    }
  };

  const handleTouchEnd = (event: TouchEvent) => {
    if (touchTrackingId !== null && !findTouchById(event.touches, touchTrackingId)) {
      touchTrackingId = null;
    }
  };

  const handleTouchCancel = () => {
    touchTrackingId = null;
  };

  const pointerSurface = listenTarget ?? target;
  /* A caller that already wrote the offset (an adoption) hands it over; the first
     `touch-action` then costs nothing and no frame is spent forcing the new detail's layout. */
  let initialSync = 0;
  const onScroll = () => {
    if (initialSync) {
      cancelAnimationFrame(initialSync);
      initialSync = 0;
    }
    if (!deferScrollTouchActionSync) {
      syncTouchAction();
      return;
    }
    touchActionDirty = true;
    if (!supportsScrollEnd) {
      scheduleTouchActionSync();
    } else if (touchActionTimer) {
      clearTouchActionTimer();
    }
  };
  const onScrollEnd = () => {
    clearTouchActionTimer();
    flushTouchActionSync();
  };
  const onTouchActionSyncEnd = () => {
    if (disposed || !touchActionDirty || isHeroFlightActive()) return;
    // Once scrolled away from top (`pan-y`), wait for `scrollend` to restore `pan-down` at top.
    if (writtenTouchAction === DETAIL_PULL_TOUCH_ACTION) return;
    const top = scroller.scrollTop;
    if (top > 0.5) {
      touchActionDirty = false;
      clearTouchActionTimer();
      syncTouchAction(top);
    }
  };
  if (!supportsPanDown) {
    /* Constant across scroll positions (`DETAIL_PULL_TOUCH_ACTION`), so apply immediately without reading `scrollTop`. */
    syncTouchAction(0);
    pointerSurface.addEventListener('touchstart', handleTouchStart as EventListener, {
      capture: true,
      passive: true,
    });
    pointerSurface.addEventListener('touchmove', handleTouchMove as EventListener, {
      capture: true,
      passive: false,
    });
    pointerSurface.addEventListener('touchend', handleTouchEnd as EventListener, {
      capture: true,
      passive: true,
    });
    pointerSurface.addEventListener('touchcancel', handleTouchCancel as EventListener, {
      capture: true,
      passive: true,
    });
  } else {
    if (typeof initialScrollTop === 'number' && Number.isFinite(initialScrollTop)) {
      if (deferScrollTouchActionSync && initialScrollTop > 0.5) {
        touchActionDirty = true;
        scheduleTouchActionSync();
      } else {
        syncTouchAction(initialScrollTop);
      }
    } else {
      /* Two frames when the offset is not in hand. The bind lands in the commit that reveals a
         route (a landing, a step) or mounts one (an open), when the layout is dirty: reading
         `scrollTop` one frame later still forced a style pass of the fresh detail (7.8ms traced on
         an open, on the very frame the route mounted). By the second frame the browser has laid
         the commit out, the read is free, and no touch can begin in between that this surface
         could have claimed. */
      initialSync = requestAnimationFrame(() => {
        initialSync = requestAnimationFrame(() => {
          initialSync = 0;
          if (disposed) return;
          if (deferScrollTouchActionSync && isHeroFlightActive()) {
            touchActionDirty = true;
            scheduleTouchActionSync();
            return;
          }
          syncTouchAction();
        });
      });
    }
    scroller.addEventListener('scroll', onScroll, { passive: true });
    if (supportsScrollEnd) {
      scroller.addEventListener('scrollend', onScrollEnd, { passive: true });
    }
    if (deferScrollTouchActionSync) {
      pointerSurface.addEventListener('touchend', onTouchActionSyncEnd, { capture: true, passive: true });
      pointerSurface.addEventListener('touchcancel', onTouchActionSyncEnd, { capture: true, passive: true });
    }
  }
  pointerSurface.addEventListener('pointerdown', handlePointerDown as EventListener, {
    capture: true,
    passive: true,
  });
  target.addEventListener('click', handleClick, { capture: true });
  window.addEventListener('blur', handlePageExit);
  window.addEventListener('pagehide', handlePageExit);

  return () => {
    disposed = true;
    if (initialSync) cancelAnimationFrame(initialSync);
    clearTouchActionTimer();
    settleGeneration += 1;
    pointerSurface.removeEventListener('pointerdown', handlePointerDown as EventListener, true);
    if (!supportsPanDown) {
      pointerSurface.removeEventListener('touchstart', handleTouchStart as EventListener, { capture: true });
      pointerSurface.removeEventListener('touchmove', handleTouchMove as EventListener, { capture: true });
      pointerSurface.removeEventListener('touchend', handleTouchEnd as EventListener, { capture: true });
      pointerSurface.removeEventListener('touchcancel', handleTouchCancel as EventListener, { capture: true });
    } else {
      scroller.removeEventListener('scroll', onScroll);
      if (supportsScrollEnd) {
        scroller.removeEventListener('scrollend', onScrollEnd);
      }
      if (deferScrollTouchActionSync) {
        pointerSurface.removeEventListener('touchend', onTouchActionSyncEnd, { capture: true });
        pointerSurface.removeEventListener('touchcancel', onTouchActionSyncEnd, { capture: true });
      }
    }
    detachPostCommitListeners();
    detachCandidateListeners();
    target.removeEventListener('click', handleClick, true);
    window.removeEventListener('blur', handlePageExit);
    window.removeEventListener('pagehide', handlePageExit);
    if (
      writtenTouchAction &&
      writtenTouchAction !== originalTouchAction &&
      scroller.style.touchAction === writtenTouchAction
    ) {
      scroller.style.touchAction = originalTouchAction;
    }
    heroFrameScheduler.cancel(frameOwner);
    resetPointer();
    releasedClick = null;
    postCommitBridgeUntil = 0;
    suppressNativeClickUntil = 0;
    clearGestureState();
  };
}

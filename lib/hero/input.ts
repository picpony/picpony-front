'use client';

/**
 * The single source of truth for "is the user currently touching the page".
 *
 * Every Hero decision that must not fight live input — handing a scroll stream
 * to a new scroller, publishing detail data, capturing a warm frame — reads
 * this one signal. No component installs its own scroll observer or settling
 * timer, so nothing can compete with an active gesture.
 */

const QUIET_AFTER_MS = 96;
/** A scroll event this recent means the content is still moving (a fling's frames are ~16ms). */
const SCROLL_MOVING_MS = 100;
/**
 * Wheel streams can gap well above one frame (trackpads and high-resolution
 * wheels especially). Releasing a handoff after ~48ms detached the latched
 * scroller between two events of the same stream and the rest of that stream
 * appeared to vanish.
 */
const WHEEL_RELEASE_MS = 160;
/** A quiet wheel can still be latched to its old receiver after its active flag clears. */
export const HERO_INPUT_TRANSFER_QUIET_MS = 320;
/** A touch that never reports an end (tab switch mid-drag) must not latch. */
const TOUCH_SAFETY_MS = 4000;

let initialized = false;
let legacyTouchCount = 0;
const activeTouchPointers = new Set<number>();
let wheelActive = false;
let wheelReleaseTimer = 0;
let lastWheelAt = 0;
let lastTouchAt = 0;
let lastActivityAt = 0;
let quietTimer = 0;
let touchSafetyTimer = 0;
let quiet = true;

export type HeroTouchInput = {
  identifier: number;
  clientX: number;
  clientY: number;
  target: EventTarget;
};

let wheelSequence = 0;
let wheelStream: { id: number; target: EventTarget | null; at: number; seenAt: number } | null = null;
let touchInputs: HeroTouchInput[] = [];
const touchTargets = new Map<EventTarget, EventListener>();

function releaseTouchTarget(target: EventTarget) {
  const listener = touchTargets.get(target);
  if (!listener) return;
  for (const type of ['touchmove', 'touchend', 'touchcancel']) target.removeEventListener(type, listener);
  touchTargets.delete(target);
}

function clearTouchTargets() {
  for (const target of touchTargets.keys()) releaseTouchTarget(target);
}

const activityListeners = new Set<() => void>();
const inputReleaseListeners = new Set<() => void>();
const viewportListeners = new Set<() => void>();

function now() {
  return typeof performance === 'undefined' ? Date.now() : performance.now();
}

function notify(listeners: Set<() => void>) {
  listeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // One stale waiter cannot strand the active interaction stream.
    }
  });
}

function activeTouchCount() {
  return Math.max(legacyTouchCount, activeTouchPointers.size);
}

export function hasActiveHeroInput() {
  return activeTouchCount() > 0 || wheelActive;
}

export function isHeroInteractionQuiet() {
  return quiet && !hasActiveHeroInput();
}

export function isHeroInteractionQuietFor(quietFor = QUIET_AFTER_MS) {
  return isHeroInteractionQuiet() && now() - lastActivityAt >= quietFor;
}

function publishQuiet(next: boolean) {
  if (quiet === next) return;
  quiet = next;
  notify(activityListeners);
}

function clearQuietTimer() {
  if (!quietTimer) return;
  window.clearTimeout(quietTimer);
  quietTimer = 0;
}

function scheduleQuietCheck(at = now()) {
  if (quietTimer || hasActiveHeroInput()) return;
  const remaining = Math.max(0, QUIET_AFTER_MS - (at - lastActivityAt));
  quietTimer = window.setTimeout(() => {
    quietTimer = 0;
    if (hasActiveHeroInput()) return;
    const current = now();
    if (current - lastActivityAt < QUIET_AFTER_MS) {
      scheduleQuietCheck(current);
      return;
    }
    publishQuiet(true);
  }, remaining + 1);
}

function markActivity(at = now()) {
  lastActivityAt = at;
  publishQuiet(false);
  scheduleQuietCheck(at);
}

function setLegacyTouchCount(next: number) {
  if (legacyTouchCount === next) return;
  legacyTouchCount = next;
  notify(inputReleaseListeners);
}

function scheduleTouchSafety(delay: number) {
  touchSafetyTimer = window.setTimeout(() => {
    touchSafetyTimer = 0;
    if (activeTouchCount() <= 0) return;
    const remaining = TOUCH_SAFETY_MS - (now() - lastTouchAt);
    if (remaining > 0) {
      scheduleTouchSafety(remaining + 1);
      return;
    }
    legacyTouchCount = 0;
    touchInputs = [];
    clearTouchTargets();
    activeTouchPointers.clear();
    notify(inputReleaseListeners);
    markActivity();
  }, delay);
}

function armTouchSafety(at = now()) {
  if (activeTouchCount() <= 0) {
    if (touchSafetyTimer) window.clearTimeout(touchSafetyTimer);
    touchSafetyTimer = 0;
    return;
  }
  lastTouchAt = at;
  if (!touchSafetyTimer) scheduleTouchSafety(TOUCH_SAFETY_MS);
}

function scheduleWheelRelease(delay: number) {
  if (wheelReleaseTimer) return;
  wheelReleaseTimer = window.setTimeout(() => {
    wheelReleaseTimer = 0;
    if (!wheelActive) return;
    const remaining = WHEEL_RELEASE_MS - (now() - lastWheelAt);
    if (remaining > 0) {
      scheduleWheelRelease(remaining + 1);
      return;
    }
    wheelActive = false;
    notify(inputReleaseListeners);
    scheduleQuietCheck();
  }, delay);
}

function resetInteraction() {
  const hadInput = hasActiveHeroInput();
  legacyTouchCount = 0;
  activeTouchPointers.clear();
  wheelActive = false;
  wheelStream = null;
  touchInputs = [];
  clearTouchTargets();
  if (wheelReleaseTimer) window.clearTimeout(wheelReleaseTimer);
  wheelReleaseTimer = 0;
  if (hadInput) notify(inputReleaseListeners);
  if (touchSafetyTimer) window.clearTimeout(touchSafetyTimer);
  touchSafetyTimer = 0;
  clearQuietTimer();
  lastActivityAt = now();
  publishQuiet(true);
}

let lastScrollAt = -Infinity;

const handleScroll = () => {
  const current = now();
  lastScrollAt = current;
  markActivity(current);
};

const handleWheel = (event: WheelEvent) => {
  const current = now();
  const at = event.timeStamp || current;
  if (!wheelStream || at - wheelStream.at > HERO_INPUT_TRANSFER_QUIET_MS) {
    wheelStream = { id: ++wheelSequence, target: event.target, at, seenAt: current };
  } else {
    wheelStream.at = at;
    wheelStream.seenAt = current;
  }
  lastScrollAt = current;
  lastWheelAt = current;
  if (!wheelActive) {
    wheelActive = true;
    clearQuietTimer();
    notify(inputReleaseListeners);
  }
  scheduleWheelRelease(WHEEL_RELEASE_MS);
  markActivity(current);
};

const handleTouch = (event: TouchEvent) => {
  const current = now();
  touchInputs = Array.from(event.touches, ({ identifier, clientX, clientY, target }) => ({
    identifier,
    clientX,
    clientY,
    target,
  }));
  for (const target of touchTargets.keys()) {
    if (!touchInputs.some((touch) => touch.target === target)) releaseTouchTarget(target);
  }
  setLegacyTouchCount(event.touches.length);
  // An outgoing touch target can be detached before pointerup reaches the window. The native
  // touch list still proves that no touch pointer remains; see docs/hero.md#closing-and-pull.
  if (event.touches.length === 0 && activeTouchPointers.size > 0) {
    activeTouchPointers.clear();
    notify(inputReleaseListeners);
  }
  if (activeTouchCount() > 0) clearQuietTimer();
  armTouchSafety(current);
  markActivity(current);
};

const handlePointerStart = (event: PointerEvent) => {
  if (event.pointerType !== 'touch') return;
  const current = now();
  const size = activeTouchPointers.size;
  activeTouchPointers.add(event.pointerId);
  if (activeTouchPointers.size !== size) notify(inputReleaseListeners);
  clearQuietTimer();
  armTouchSafety(current);
  markActivity(current);
};

const handlePointerEnd = (event: PointerEvent) => {
  if (event.pointerType !== 'touch') return;
  const current = now();
  if (activeTouchPointers.delete(event.pointerId)) notify(inputReleaseListeners);
  armTouchSafety(current);
  markActivity(current);
};

const handleVisibility = () => {
  if (document.visibilityState === 'hidden') resetInteraction();
};

// ---------------------------------------------------------------------------
// Viewport invalidation
//
// Only a change in the visible box matters. iOS fires continuous
// `visualViewport` scroll while the address bar collapses; treating those as
// invalidation restarted the flight spring on every frame of the collapse.
// ---------------------------------------------------------------------------

let viewportWidth = 0;
let viewportHeight = 0;
let trackedViewport: { width: number; height: number } = { width: 0, height: 0 };

function readViewportSize() {
  const visual = window.visualViewport;
  return {
    width: Math.round(visual?.width ?? window.innerWidth),
    height: Math.round(visual?.height ?? window.innerHeight),
  };
}

function setTrackedViewport(width: number, height: number) {
  viewportWidth = width;
  viewportHeight = height;
  trackedViewport = { width, height };
}

const handleViewportChange = () => {
  const { width, height } = readViewportSize();
  if (width === viewportWidth && height === viewportHeight) return;
  setTrackedViewport(width, height);
  notify(viewportListeners);
};

/** Orientation changes may report the old size synchronously. */
const handleOrientationChange = () => {
  setTrackedViewport(0, 0);
  notify(viewportListeners);
};

/**
 * Cached viewport dimensions updated on `resize`, `orientationchange`, and `visualViewport.resize`.
 * Returns an immutable reference that changes identity on every real viewport invalidation,
 * avoiding live `innerWidth`/`innerHeight` layout reads on click after DOM writes.
 */
export function getTrackedViewportSize() {
  initializeHeroInput();
  if (trackedViewport.width === 0 && trackedViewport.height === 0 && typeof window !== 'undefined') {
    const { width, height } = readViewportSize();
    setTrackedViewport(width, height);
  }
  return trackedViewport;
}

export function initializeHeroInput() {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  const passiveCapture = { capture: true, passive: true } as const;
  window.addEventListener('scroll', handleScroll, passiveCapture);
  window.addEventListener('wheel', handleWheel, passiveCapture);
  window.addEventListener('touchstart', handleTouch, passiveCapture);
  window.addEventListener('touchmove', handleTouch, passiveCapture);
  window.addEventListener('touchend', handleTouch, passiveCapture);
  window.addEventListener('touchcancel', handleTouch, passiveCapture);
  window.addEventListener('pointerdown', handlePointerStart, passiveCapture);
  window.addEventListener('pointerup', handlePointerEnd, passiveCapture);
  window.addEventListener('pointercancel', handlePointerEnd, passiveCapture);
  window.addEventListener('blur', resetInteraction);
  window.addEventListener('pagehide', resetInteraction);
  document.addEventListener('visibilitychange', handleVisibility);

  const initialViewport = readViewportSize();
  setTrackedViewport(initialViewport.width, initialViewport.height);
  window.addEventListener('resize', handleViewportChange, { passive: true });
  window.addEventListener('orientationchange', handleOrientationChange, { passive: true });
  window.visualViewport?.addEventListener('resize', handleViewportChange, { passive: true });
}

export function noteHeroInteraction() {
  initializeHeroInput();
  markActivity();
}

/** Native input already in progress when a return changes its visible scroll owner. */
export function readHeroScrollInput() {
  initializeHeroInput();
  return {
    wheel: wheelStream && now() - wheelStream.seenAt <= HERO_INPUT_TRANSFER_QUIET_MS ? wheelStream : null,
    touches: touchInputs,
  };
}

/** Detached native targets still deliver events directly, outside the window capture path. */
export function noteDetachedHeroInput(event: WheelEvent | TouchEvent) {
  if (event.type === 'wheel') handleWheel(event as WheelEvent);
  else handleTouch(event as TouchEvent);
}

/**
 * Keep observing the real end of a touch whose DOM target may leave. Input state outlives a
 * cancelled scroll relay: removing the movement lease must neither forget a held finger nor
 * strand its eventual touchend outside the window's capture path.
 */
export function observeHeroTouchTarget(target: EventTarget) {
  initializeHeroInput();
  if (touchTargets.has(target)) return;
  const listener: EventListener = (raw) => {
    if (target instanceof Node && !target.isConnected) handleTouch(raw as TouchEvent);
  };
  touchTargets.set(target, listener);
  for (const type of ['touchmove', 'touchend', 'touchcancel']) {
    target.addEventListener(type, listener, { passive: true });
  }
}

/**
 * True while content is actually moving under a scroll or wheel — narrower than
 * `isScrollLikelyActive`, which a finger merely resting on the glass also sets. A press during
 * a fling stops the fling rather than opening anything.
 */
export function isScrollMoving(withinMs = SCROLL_MOVING_MS) {
  initializeHeroInput();
  return now() - lastScrollAt < withinMs;
}

/** True while a real scroll/wheel/touch sequence is in flight. */
export function isScrollLikelyActive() {
  initializeHeroInput();
  return !isHeroInteractionQuiet();
}

export function subscribeHeroInteraction(listener: () => void) {
  activityListeners.add(listener);
  return () => activityListeners.delete(listener);
}

export function subscribeHeroViewportInvalidation(listener: () => void) {
  viewportListeners.add(listener);
  return () => viewportListeners.delete(listener);
}

/**
 * Resolves once no *finger* is holding the page.
 *
 * Touch only, deliberately. The one caller is the flyer teardown, and its
 * reason is entirely about touch: tearing the flyer down while a finger is
 * still on the glass shows the user the thumbnail reappearing under their own
 * contact point. A wheel stream has no such relationship to the flyer — the
 * pointer is not holding anything — and letting it hold the gate was open-ended
 * in a way touch is not: every wheel event pushes `WHEEL_RELEASE_MS` out
 * another 160ms, and a trackpad delivers them closer together than that, so
 * scrolling continuously through the return kept the teardown pending for as
 * long as the user kept scrolling, with the route left pinned to the detail.
 *
 * `waitForHeroInteractionQuiet` is the one that still counts the wheel, and
 * should: it guards the scroll *handoff*, where a latched wheel stream really
 * does have to finish before the receiver changes.
 */
export function waitForHeroInputRelease(signal?: AbortSignal) {
  if (signal?.aborted) return Promise.resolve(false);
  if (activeTouchCount() === 0) return Promise.resolve(true);

  return new Promise<boolean>((resolve) => {
    let finished = false;
    const finish = (value: boolean) => {
      if (finished) return;
      finished = true;
      inputReleaseListeners.delete(check);
      signal?.removeEventListener('abort', abort);
      resolve(value);
    };
    const check = () => {
      if (activeTouchCount() === 0) finish(true);
    };
    const abort = () => finish(false);
    inputReleaseListeners.add(check);
    signal?.addEventListener('abort', abort, { once: true });
    check();
  });
}

export type HeroInteractionQuietResult = 'quiet' | 'expired' | 'aborted';

/**
 * Resolves once input has been quiet continuously for `quietFor` ms.
 *
 * `budget` is a wall-clock ceiling on the *wait*, and without one this cannot be bounded from
 * outside: a wheel stream refreshes `wheelActive` every `WHEEL_RELEASE_MS`, so `quietFor` may
 * never elapse and a caller that checks a deadline around its `await` never gets to check it.
 * Expiry and abort are distinct outcomes. Browsers truncate a fractional timeout to whole
 * milliseconds, so a budget timer can fire just before a caller's floating-point deadline;
 * comparing the clock again would mistake a normal expiry for a cancelled handoff.
 */
export function waitForHeroInteractionQuiet(
  signal?: AbortSignal,
  quietFor = QUIET_AFTER_MS,
  budget?: number,
): Promise<HeroInteractionQuietResult> {
  if (signal?.aborted) return Promise.resolve('aborted');
  if (isHeroInteractionQuiet() && now() - lastActivityAt >= quietFor) {
    return Promise.resolve('quiet');
  }
  if (typeof budget === 'number' && budget <= 0) return Promise.resolve('expired');

  return new Promise<HeroInteractionQuietResult>((resolve) => {
    let timer = 0;
    let expiry = 0;
    let finished = false;
    const finish = (value: HeroInteractionQuietResult) => {
      if (finished) return;
      finished = true;
      if (timer) window.clearTimeout(timer);
      if (expiry) window.clearTimeout(expiry);
      activityListeners.delete(check);
      signal?.removeEventListener('abort', abort);
      resolve(value);
    };
    const check = () => {
      if (signal?.aborted) {
        finish('aborted');
        return;
      }
      const remaining = quietFor - (now() - lastActivityAt);
      if (isHeroInteractionQuiet() && remaining <= 0) {
        finish('quiet');
        return;
      }
      if (timer) window.clearTimeout(timer);
      // Active input is released through `scheduleQuietCheck`, which publishes
      // the next quiet-state change. Spinning a 1ms timer while a wheel stream
      // is live starves the very scroll events this waiter observes.
      timer = hasActiveHeroInput() ? 0 : window.setTimeout(check, Math.max(1, remaining));
    };
    const abort = () => finish('aborted');
    activityListeners.add(check);
    signal?.addEventListener('abort', abort, { once: true });
    /* The ceiling is its own timer rather than a check inside `check`, because a live wheel
       stream is exactly the case where `check` stops being scheduled. */
    if (typeof budget === 'number') expiry = window.setTimeout(() => finish('expired'), budget);
    check();
  });
}

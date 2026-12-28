'use client';

import { startTransition, useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { usePathname } from 'next/navigation';
import { motionTier } from '@/lib/appearance';
import { getAppScroller } from '@/lib/appScroller';
import { cancelImageDetailPrefetch, peekImageDetail, prefetchImageDetail } from '@/lib/detail';
import { canWarmDetail } from '@/lib/detailAccess';
import { isEditableTarget } from '@/lib/hooks';
import { speculationAllowed } from '@/lib/resource';
import { springTiming } from '@/lib/springTiming';
import {
  activeImageSequence,
  imageNeighbours,
  stepImageSequence,
  useImageNeighbours,
  type ImageNeighbours,
} from '@/lib/imageSequence';
import type { ImagePreview } from '@/lib/types/image';
import { imageHeroController } from './controller';
import { prepareImageHeroStep, warmImageHeroSource } from './media';
import { publishWhenHeroSettled } from './publish';
import { setImageHeroStepAnimating } from './runtime';
import {
  bindStepSwipe,
  holdStepEnterStart,
  playStepEnter,
  playStepExit,
  playStepReturn,
  settleStepMotion,
  takeOverStepMotion,
  type StepDirection,
  type StepMotion,
} from './step';
import { heroProbeMark } from './probe';

export type { StepDirection } from './step';

const DETAIL_PATH = /^\/pic\/([^/]+)$/;
/** How close to the loaded window's end, in pictures, the list's next page is read ahead. */
const PAGE_READ_AHEAD = 4;

/**
 * A step heading for `id` within the last few pictures of the loaded window reads the list's next
 * page ahead, in the way the reader is stepping: a reader walking through the list reaches its
 * end, and waiting there for a live page read (seconds, on Derpibooru's lane) is what read as the
 * swipe having stopped working. At a step rather than on arrival, so a run of quick flicks — which
 * never lets the viewer settle — still has it read in time. The boundary step joins this read
 * rather than repeating it (docs/data-requests.md#prefetch-and-scheduling).
 */
function readAhead(id: number, direction: StepDirection) {
  if (!speculationAllowed()) return;
  const source = activeImageSequence();
  const loaded = source?.ids() ?? [];
  const index = loaded.indexOf(id);
  if (!source || index === -1) return;
  if (direction === 1 && loaded.length - 1 - index <= PAGE_READ_AHEAD && source.hasNext?.()) {
    void source.loadNext?.().catch(() => undefined);
  } else if (direction === -1 && index <= PAGE_READ_AHEAD && source.hasPrevious?.()) {
    void source.loadPrevious?.().catch(() => undefined);
  }
}

/**
 * Where focus may be for ←/→ to step: nowhere in particular, or inside the viewer — never in a
 * dialog over it (portalled outside), never in a control that owns the arrow keys itself.
 */
const ARROW_KEY_OWNERS =
  '[role="tablist"], [role="radiogroup"], [role="menu"], [role="menubar"], [role="listbox"], ' +
  '[role="slider"], [role="spinbutton"], [role="tree"], [role="grid"], [role="toolbar"], ' +
  '[role="scrollbar"], [role="combobox"], video, audio, input, select, textarea';

type StepView = {
  /** The picture on screen. */
  id: number;
  /** Where the viewer is heading — the latest step's picture; equal to `id` once it has swapped. */
  target: number;
  /** The location's picture when the view last agreed with it. */
  location: number;
  /** A step's history half is still rewriting the URL, so the location is not yet the truth. */
  stepping: boolean;
  /** Monotonic swap commit counter so even an A → B → A swap runs post-commit handoff reliably. */
  commitSeq: number;
};

type PendingSwap = { id: number; direction: StepDirection };

type CommittingSwap = {
  id: number;
  direction: StepDirection;
  wasScrolled: boolean;
  focusWasInside: boolean;
  seq: number;
};

let postFrameChannel: MessageChannel | null = null;
const postFrameQueue: Array<() => void> = [];

/**
 * Schedule `task` in a macrotask outside the current `BeginMainFrame` (`serviceScriptedAnimations`
 * microtask checkpoint) so a finishing WAAPI animation lets Frame N commit cleanly before the swap
 * renders. Uses `MessageChannel` to avoid nested timer clamping, with `setTimeout(0)` fallback.
 */
function schedulePostFrameTask(task: () => void): () => void {
  let cancelled = false;
  const run = () => {
    if (!cancelled) task();
  };
  if (typeof MessageChannel === 'undefined') {
    const id = window.setTimeout(run, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(id);
    };
  }
  if (!postFrameChannel) {
    postFrameChannel = new MessageChannel();
    postFrameChannel.port1.onmessage = () => {
      const pending = postFrameQueue.splice(0);
      for (const fn of pending) fn();
    };
  }
  postFrameQueue.push(run);
  if (postFrameQueue.length === 1) postFrameChannel.port2.postMessage(null);
  return () => {
    cancelled = true;
  };
}

type StepLoadResult = { ok: true; toId: number; preview: ImagePreview } | { ok: false; error?: unknown };

/**
 * Resolve the target image ID (loading the next/previous sequence page if needed) and its
 * preview record. Kept at module scope so `useDetailStep` has no `try/finally` inside the
 * hook body and compiles cleanly under React Compiler.
 */
async function loadStepTarget(
  fromId: number,
  initialToId: number | null,
  direction: StepDirection,
): Promise<StepLoadResult> {
  try {
    const toId = initialToId ?? (await stepImageSequence(fromId, direction));
    if (toId === null) return { ok: false };
    const preview =
      activeImageSequence()?.preview?.(toId) ??
      peekImageDetail(toId)?.image ??
      (await prefetchImageDetail(toId, { priority: 'immediate' })).image;
    return { ok: true, toId, preview };
  } catch (error) {
    return { ok: false, error };
  }
}

export type DetailStepOptions = {
  /** The picture this route was mounted for — the route's own `[id]`. */
  routeId: number;
  /** The node the shared axis moves: everything that belongs to one picture, and nothing else. */
  contentRef: RefObject<HTMLElement | null>;
  /** Where ←/→ belong — the overlay's dialog, or the page's content. */
  rootRef: RefObject<HTMLElement | null>;
  /** The scroller that returns to the top on a swap. `null` is the app's own scroller. */
  scrollerRef: RefObject<HTMLElement | null> | null;
  /** Something layered over the detail owns input right now (a dialog, the lightbox, a menu). */
  isBlocked: () => boolean;
  /** A step could not reach its picture — its record could not be read, and the list had none. */
  onError: (error: unknown) => void;
  /** Fires whenever horizontal drag or step exit/enter/return animation starts or settles. */
  onStepAnimatingChange?: (active: boolean) => void;
  /** Fires late in `playStepExit` (once outgoing content has faded past 99%) so heavy body tail subtrees can unmount concurrently ahead of `commitSwap` (`docs/hero.md#data-and-handoff`). */
  onPrepareSwap?: () => void;
};

export type DetailStep = {
  /** The picture to render. */
  imageId: number;
  /** Either side of the picture the viewer is heading for — what 上一张 / 下一张 offer. */
  neighbours: ImageNeighbours;
  /** The direction whose next page is loading (the button shows it busy). */
  loading: StepDirection | null;
  /** Turn the page; resolves with whether the step was started. */
  step: (direction: StepDirection) => Promise<boolean>;
  /** A callback ref for the picture's box: binds the horizontal swipe. */
  bindSwipe: (node: HTMLElement | null) => (() => void) | undefined;
  /** A step is moving the content, loading, or under a finger — the pull-down stands aside. */
  isStepping: () => boolean;
};

/**
 * 上一张 / 下一张 for the open detail (decision 19): which picture it shows, the shared axis
 * between two of them, the arrows' state, ←/→ and the swipe — and, on arrival, warming both
 * neighbours so the next step paints at once.
 *
 * **The picture shown is this hook's state, not the route's `[id]` and not the URL.** A step is
 * in place: the route never remounts and the tree keeps naming the picture it opened on, while
 * the history ladder is rewritten behind the step to name the new one (`requestDetailStep`). The
 * URL lags the swap by a traversal, and the swap lags the press by the outgoing half of the
 * transition, so neither can drive what is on screen. The location is adopted whenever no step
 * is rewriting it (a Back, a forward replay, a reload): the view agrees with the URL at rest.
 */
export function useDetailStep({
  routeId,
  contentRef,
  rootRef,
  scrollerRef,
  isBlocked,
  onError,
  onStepAnimatingChange,
  onPrepareSwap,
}: DetailStepOptions): DetailStep {
  const pathname = usePathname();
  const match = DETAIL_PATH.exec(pathname ?? '');
  const locationId = match ? Number(match[1]) : routeId;
  const [view, setView] = useState<StepView>(() => ({
    id: locationId,
    target: locationId,
    location: locationId,
    stepping: false,
    commitSeq: 0,
  }));
  if (!view.stepping && view.location !== locationId) {
    setView({
      id: locationId,
      target: locationId,
      location: locationId,
      stepping: false,
      commitSeq: view.commitSeq,
    });
  }
  const [loading, setLoading] = useState<StepDirection | null>(null);
  const neighbours = useImageNeighbours(view.target);
  const settled = useImageNeighbours(view.id);

  const viewRef = useRef(view);
  const mountedRef = useRef(false);
  /** A step waiting on a read (the list's next page, or a record no list row describes). */
  const pendingLoadRef = useRef<{
    direction: StepDirection;
    fromId: number;
    step: Promise<boolean>;
  } | null>(null);
  const motionRef = useRef<StepMotion | null>(null);
  const pendingEnterRef = useRef<{ frame: number; element: HTMLElement; direction: StepDirection } | null>(null);
  const phaseRef = useRef<'idle' | 'exit' | 'enter' | 'return'>('idle');
  const stepGenerationRef = useRef(0);
  const pendingSwapRef = useRef<PendingSwap | null>(null);
  const committingSwapRef = useRef<CommittingSwap | null>(null);
  const commitSeqRef = useRef(0);
  const cancelPendingCommitRef = useRef<(() => void) | null>(null);
  const draggingRef = useRef(false);
  const stepAnimatingRef = useRef(false);
  /** Where the content was when the finger took it over — the drag's offsets are added to it. */
  const dragOriginRef = useRef(0);
  const prepareSwapTimerRef = useRef(0);
  const exitScrollRef = useRef<{ scrolled: boolean; stop: () => void } | null>(null);
  const optionsRef = useRef({ isBlocked, onError, onStepAnimatingChange, onPrepareSwap });

  useLayoutEffect(() => {
    viewRef.current = view;
    optionsRef.current = { isBlocked, onError, onStepAnimatingChange, onPrepareSwap };
  });

  const syncStepAnimating = useCallback(() => {
    const next = draggingRef.current || phaseRef.current !== 'idle';
    if (stepAnimatingRef.current === next) return;
    stepAnimatingRef.current = next;
    setImageHeroStepAnimating(next);
    optionsRef.current.onStepAnimatingChange?.(next);
  }, []);

  const cancelPendingEnter = useCallback(() => {
    const pending = pendingEnterRef.current;
    if (!pending) return;
    pendingEnterRef.current = null;
    cancelAnimationFrame(pending.frame);
  }, []);

  const clearExitTracking = useCallback(() => {
    if (prepareSwapTimerRef.current) {
      window.clearTimeout(prepareSwapTimerRef.current);
      prepareSwapTimerRef.current = 0;
    }
    cancelPendingCommitRef.current?.();
    cancelPendingCommitRef.current = null;
    exitScrollRef.current?.stop();
    exitScrollRef.current = null;
  }, []);

  const startStepEnter = useCallback(
    (element: HTMLElement, direction: StepDirection) => {
      const motion = playStepEnter(element, direction);
      motionRef.current = motion;
      void motion.finished.then(() => {
        if (motionRef.current !== motion) return;
        motionRef.current = null;
        phaseRef.current = 'idle';
        syncStepAnimating();
      });
    },
    [syncStepAnimating],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stepGenerationRef.current += 1;
      const pendingElement = pendingEnterRef.current?.element ?? null;
      cancelPendingEnter();
      clearExitTracking();
      motionRef.current?.cancel();
      motionRef.current = null;
      if (pendingElement) settleStepMotion(pendingElement);
      draggingRef.current = false;
      phaseRef.current = 'idle';
      pendingSwapRef.current = null;
      committingSwapRef.current = null;
      syncStepAnimating();
    };
  }, [cancelPendingEnter, clearExitTracking, syncStepAnimating]);

  const startReturnMotion = useCallback(
    (element: HTMLElement | null, speed: number) => {
      cancelPendingEnter();
      if (!element) {
        syncStepAnimating();
        return;
      }
      phaseRef.current = 'return';
      syncStepAnimating();
      const motion = playStepReturn(element, speed);
      motionRef.current = motion;
      void motion.finished.then(() => {
        if (motionRef.current !== motion) return;
        motionRef.current = null;
        phaseRef.current = 'idle';
        syncStepAnimating();
      });
    },
    [cancelPendingEnter, syncStepAnimating],
  );

  const resetScroll = useCallback(
    (knownScrolled?: boolean) => {
      const scroller = scrollerRef ? scrollerRef.current : getAppScroller();
      if (!scroller) return;
      if (knownScrolled === false) return;
      if (knownScrolled === true || scroller.scrollTop !== 0) {
        scroller.scrollTo({ top: 0, behavior: 'instant' });
      }
    },
    [scrollerRef],
  );

  const finishCommittedSwap = useCallback(
    (
      swap: { id: number; direction: StepDirection; wasScrolled: boolean; focusWasInside: boolean },
      instant: boolean,
      deferEnter: boolean,
    ) => {
      if (swap.wasScrolled) resetScroll(true);
      imageHeroController.settleDetailStep(swap.id);
      cancelPendingEnter();
      motionRef.current?.cancel();
      motionRef.current = null;
      const element = contentRef.current;
      if (!element || instant || motionTier('image') === 'off') {
        settleStepMotion(element);
        phaseRef.current = 'idle';
        syncStepAnimating();
      } else if (deferEnter) {
        // Hold the incoming start pose statically across the swap frame's UpdateLifecycle
        // (layout + paint at opacity 0), then launch `playStepEnter` on the following rAF so
        // starting WAAPI animations never forces a second UpdateLayoutTree pass in the swap frame.
        phaseRef.current = 'enter';
        syncStepAnimating();
        holdStepEnterStart(element, swap.direction);
        const direction = swap.direction;
        const pending = { frame: 0, element, direction };
        pendingEnterRef.current = pending;
        pending.frame = requestAnimationFrame(() => {
          if (pendingEnterRef.current !== pending) return;
          pending.frame = requestAnimationFrame(() => {
            if (pendingEnterRef.current !== pending) return;
            pendingEnterRef.current = null;
            const target = contentRef.current ?? element;
            if (
              !mountedRef.current ||
              phaseRef.current !== 'enter' ||
              !target.isConnected ||
              motionTier('image') === 'off' ||
              imageHeroController.hasForeground()
            ) {
              settleStepMotion(target);
              phaseRef.current = 'idle';
              syncStepAnimating();
              return;
            }
            startStepEnter(target, direction);
          });
        });
      } else {
        phaseRef.current = 'enter';
        syncStepAnimating();
        startStepEnter(element, swap.direction);
      }
      /* The swap replaced the body the focus was in (its action row mounts again with the new
         record): keep the keyboard in the viewer rather than on the document. */
      if (swap.focusWasInside && (!document.activeElement || document.activeElement === document.body)) {
        rootRef.current?.focus({ preventScroll: true });
      }
    },
    [cancelPendingEnter, contentRef, resetScroll, rootRef, startStepEnter, syncStepAnimating],
  );

  useLayoutEffect(() => {
    const committed = committingSwapRef.current;
    if (!committed || committed.seq !== view.commitSeq) return;
    committingSwapRef.current = null;
    if (pendingSwapRef.current?.id === committed.id) {
      pendingSwapRef.current = null;
    }
    clearExitTracking();
    finishCommittedSwap(committed, false, true);
  }, [clearExitTracking, finishCommittedSwap, view.commitSeq]);

  /**
   * The swap itself: commits the incoming picture while nothing of the outgoing picture is visible,
   * returns the scroller to the top, notifies the engine, and starts the incoming half.
   *
   * - Normal post-exit swaps (`!instant && deferEnter`) run via `startTransition` so React 19
   *   time-slices rendering in 5ms chunks while `playStepExit`'s `fill: forwards` holds `opacity: 0`,
   *   then hand off to `finishCommittedSwap` in `useLayoutEffect` before paint.
   * - `instant` (close / motion-off) and `!deferEnter` (mid-exit swipe takeover) flush synchronously
   *   with `flushSync` so layout measurements and drag handover see the incoming DOM immediately.
   */
  const commitSwap = useCallback(
    (instant: boolean, deferEnter = !instant) => {
      const swap = pendingSwapRef.current;
      if (!swap || !mountedRef.current) return;
      const element = contentRef.current;
      const active = document.activeElement;
      const focusWasInside = Boolean(element && active instanceof HTMLElement && element.contains(active));
      // Reuse scroll state captured before `playStepExit` (plus passive scroll tracking during
      // exit) so `commitSwap` avoids a forced style+layout read.
      const scroller = scrollerRef ? scrollerRef.current : getAppScroller();
      const trackedExitScroll = exitScrollRef.current;
      const wasScrolled = trackedExitScroll ? trackedExitScroll.scrolled : scroller ? scroller.scrollTop !== 0 : false;
      const seq = ++commitSeqRef.current;
      if (!instant && deferEnter) {
        committingSwapRef.current = {
          id: swap.id,
          direction: swap.direction,
          wasScrolled,
          focusWasInside,
          seq,
        };
        startTransition(() => {
          setView((current) => ({
            ...current,
            id: swap.id,
            target: viewRef.current.target,
            stepping: viewRef.current.stepping,
            commitSeq: seq,
          }));
        });
        return;
      }
      pendingSwapRef.current = null;
      committingSwapRef.current = null;
      clearExitTracking();
      flushSync(() => {
        setView((current) => ({
          ...current,
          id: swap.id,
          target: viewRef.current.target,
          stepping: viewRef.current.stepping,
          commitSeq: seq,
        }));
      });
      finishCommittedSwap({ id: swap.id, direction: swap.direction, wasScrolled, focusWasInside }, instant, false);
    },
    [clearExitTracking, contentRef, finishCommittedSwap, scrollerRef],
  );

  /** The history rewrite failed: the URL still names the picture the view last agreed with. */
  const revert = useCallback(() => {
    stepGenerationRef.current += 1;
    pendingSwapRef.current = null;
    committingSwapRef.current = null;
    cancelPendingEnter();
    clearExitTracking();
    motionRef.current?.cancel();
    motionRef.current = null;
    phaseRef.current = 'idle';
    syncStepAnimating();
    settleStepMotion(contentRef.current);
    flushSync(() => {
      setView((current) => ({
        id: current.location,
        target: current.location,
        location: current.location,
        stepping: false,
        commitSeq: current.commitSeq,
      }));
    });
  }, [cancelPendingEnter, clearExitTracking, contentRef, syncStepAnimating]);

  /**
   * Start a step whose picture and record are in hand. `'busy'` when a flight still owns the
   * screen — the press landed in the last frames of an open — so the caller can try once more
   * when it settles rather than drop the press (R10-014).
   */
  const begin = useCallback(
    (
      fromId: number,
      toId: number,
      direction: StepDirection,
      preview: ImagePreview,
      speed: number,
    ): 'started' | 'busy' | 'refused' => {
      const synced = imageHeroController.requestDetailStep({
        fromId,
        toId,
        snapshot: prepareImageHeroStep(preview),
        flush: () => commitSwap(true),
      });
      if (synced === false) return imageHeroController.hasForeground() ? 'busy' : 'refused';
      // A page read can land under a second drag. The exit takes its pose, not its later moves or release.
      draggingRef.current = false;
      const generation = ++stepGenerationRef.current;
      viewRef.current = { ...viewRef.current, target: toId, stepping: true };
      readAhead(toId, direction);
      startTransition(() => {
        setView((current) => ({ ...current, target: toId, stepping: true }));
      });
      pendingSwapRef.current = { id: toId, direction };
      cancelPendingEnter();
      if (phaseRef.current !== 'exit') {
        const element = contentRef.current;
        if (!element || motionTier('image') === 'off') {
          commitSwap(true);
        } else {
          clearExitTracking();
          committingSwapRef.current = null;
          const scroller = scrollerRef ? scrollerRef.current : getAppScroller();
          const initialScrolled = scroller ? scroller.scrollTop !== 0 : false;
          const exitScroll = { scrolled: initialScrolled, stop: () => {} };
          if (scroller && !initialScrolled) {
            const onScroll = () => {
              exitScroll.scrolled = true;
            };
            scroller.addEventListener('scroll', onScroll, { passive: true, once: true });
            exitScroll.stop = () => scroller.removeEventListener('scroll', onScroll);
          }
          exitScrollRef.current = exitScroll;
          phaseRef.current = 'exit';
          syncStepAnimating();
          const motion = playStepExit(element, direction, speed);
          motionRef.current = motion;
          // At 75% of `fastEffects`, outgoing opacity is < 0.008 (visually transparent), leaving
          // ~35-55ms for concurrent body-tail pruning before the swap lands.
          const pruneDelay = Math.round(springTiming('fastEffects', 'image').duration * 0.75);
          prepareSwapTimerRef.current = window.setTimeout(() => {
            prepareSwapTimerRef.current = 0;
            if (!mountedRef.current || phaseRef.current !== 'exit' || !pendingSwapRef.current) return;
            optionsRef.current.onPrepareSwap?.();
          }, pruneDelay);
          void motion.finished.then((completed) => {
            if (!completed || motionRef.current !== motion || !mountedRef.current) return;
            // Decouple swap scheduling out of WAAPI's `serviceScriptedAnimations` microtask
            // checkpoint so Frame N finishes cleanly while `fill: forwards` holds `opacity: 0`.
            cancelPendingCommitRef.current?.();
            cancelPendingCommitRef.current = schedulePostFrameTask(() => {
              cancelPendingCommitRef.current = null;
              if (!mountedRef.current || motionRef.current !== motion || !pendingSwapRef.current) return;
              commitSwap(false);
            });
          });
        }
      } else if (committingSwapRef.current) {
        // A rapid step arrived after `playStepExit` finished while the concurrent swap was still
        // rendering: redirect the in-flight transition directly to the latest target.
        const nextSeq = ++commitSeqRef.current;
        committingSwapRef.current = {
          ...committingSwapRef.current,
          id: toId,
          direction,
          seq: nextSeq,
        };
        startTransition(() => {
          setView((current) => ({
            ...current,
            id: toId,
            target: toId,
            stepping: true,
            commitSeq: nextSeq,
          }));
        });
      }
      void synced.then((ok) => {
        // Ignore superseded step syncs so rapid A → B → C cannot drop `stepping` early or revert C.
        if (!mountedRef.current || stepGenerationRef.current !== generation) return;
        if (!ok) {
          revert();
          return;
        }
        setView((current) => (current.stepping ? { ...current, stepping: false } : current));
      });
      return 'started';
    },
    [cancelPendingEnter, clearExitTracking, commitSwap, contentRef, revert, scrollerRef, syncStepAnimating],
  );

  /** A step whose picture and record are in hand; waits out a flight still owning the screen. */
  const start = useCallback(
    async (
      fromId: number,
      toId: number,
      direction: StepDirection,
      preview: ImagePreview,
      speed: number,
    ): Promise<boolean> => {
      const outcome = begin(fromId, toId, direction, preview, speed);
      if (outcome !== 'busy') return outcome === 'started';
      await imageHeroController.waitForFlightIdle();
      if (!mountedRef.current || viewRef.current.target !== fromId || optionsRef.current.isBlocked()) {
        return false;
      }
      return begin(fromId, toId, direction, preview, 0) === 'started';
    },
    [begin],
  );

  /** Past the loaded window, or a picture the list holds no record for: read it, then step. */
  const loadThenStart = useCallback(
    async (fromId: number, toId: number | null, direction: StepDirection): Promise<boolean> => {
      setLoading(direction);
      const result = await loadStepTarget(fromId, toId, direction);
      if (mountedRef.current) setLoading(null);
      if (!result.ok) {
        if ('error' in result && mountedRef.current) optionsRef.current.onError(result.error);
        return false;
      }
      if (!mountedRef.current || viewRef.current.target !== fromId || optionsRef.current.isBlocked()) {
        return false;
      }
      return start(fromId, result.toId, direction, result.preview, 0);
    },
    [start],
  );

  const runStep = useCallback(
    (direction: StepDirection, speed = 0, fromSwipe = false): Promise<boolean> => {
      if (optionsRef.current.isBlocked()) return Promise.resolve(false);
      const fromId = viewRef.current.target;
      const source = activeImageSequence();
      const around = imageNeighbours(fromId, source);
      if (!around.inSequence) return Promise.resolve(false);
      const toId = direction === 1 ? around.next : around.previous;
      const preview = toId === null ? undefined : (source?.preview?.(toId) ?? peekImageDetail(toId)?.image);
      if (toId !== null && preview) return start(fromId, toId, direction, preview, speed);

      /* Something must be read first. The page returns to rest under the finger while the arrow
         shows the wait, and pages when the read lands. */
      if (fromSwipe) startReturnMotion(contentRef.current, speed);
      const pending = pendingLoadRef.current;
      if (pending) {
        /* Already reading this way from this picture: this is the step that read will make — one
           picture, however often it is asked for while the page is on its way. It used to refuse,
           so every swipe during a slow page read did nothing at all. */
        return pending.direction === direction && pending.fromId === fromId ? pending.step : Promise.resolve(false);
      }
      if (toId === null && !(direction === 1 ? around.canLoadNext : around.canLoadPrevious)) {
        return Promise.resolve(false);
      }
      const step = loadThenStart(fromId, toId, direction);
      const entry = { direction, fromId, step };
      pendingLoadRef.current = entry;
      void step.finally(() => {
        if (pendingLoadRef.current === entry) pendingLoadRef.current = null;
      });
      return step;
    },
    [contentRef, loadThenStart, start, startReturnMotion],
  );

  const step = useCallback((direction: StepDirection) => runStep(direction), [runStep]);

  const isStepping = useCallback(
    () => phaseRef.current !== 'idle' || draggingRef.current || pendingLoadRef.current !== null,
    [],
  );

  /* ←/→ while the viewer has the keyboard: not in a field, not in a composition, not with a
     modifier (those are the browser's and the system's), not in a control that owns the arrows.
     While a detail overlay covers the gallery, focus still resting on the opening card before
     `useOverlayLayer` moves it into the dialog still belongs to the viewer, never the hidden list. */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const target = event.target;
      const root = rootRef.current;
      const inCoveredGallery =
        Boolean(root?.hasAttribute('data-image-detail-overlay')) &&
        !root?.hasAttribute('data-image-hero-leaving') &&
        target instanceof Element &&
        Boolean(target.closest('[data-image-hero-gallery-scroll]'));
      const inViewer =
        target === document.body ||
        target === document.documentElement ||
        (target instanceof Node && Boolean(root?.contains(target))) ||
        inCoveredGallery;
      if (
        !inViewer ||
        optionsRef.current.isBlocked() ||
        isEditableTarget(target) ||
        isEditableTarget(document.activeElement)
      ) {
        return;
      }
      if (target instanceof Element && target !== root && target.closest(ARROW_KEY_OWNERS)) return;
      if (!activeImageSequence()) return;
      event.preventDefault();
      void runStep(event.key === 'ArrowRight' ? 1 : -1);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [rootRef, runStep]);

  const bindSwipe = useCallback(
    (node: HTMLElement | null) => {
      if (!node) return undefined;
      return bindStepSwipe({
        target: node,
        /* In any phase of a step: a second flick while the first is still settling is taken over
           (`onStart`), never dropped — and while the next page is on its way, since the drag then
           shows the wait itself (resistance, and the step once the page lands). Only while
           something else owns the surface does a finger find nothing to hold. */
        canStart: () =>
          !optionsRef.current.isBlocked() &&
          !document.documentElement.dataset.imageHeroDismissGesture &&
          !imageHeroController.hasForeground() &&
          imageNeighbours(viewRef.current.target).inSequence,
        canStep: (direction) => {
          const around = imageNeighbours(viewRef.current.target);
          return direction === 1
            ? around.next !== null || around.canLoadNext
            : around.previous !== null || around.canLoadPrevious;
        },
        /* Nothing loaded that way yet — a page still to come, or the list's end: the drag is
           resisted, so the finger feels the end rather than a picture that is not there. */
        resists: (direction) => {
          const around = imageNeighbours(viewRef.current.target);
          return (direction === 1 ? around.next : around.previous) === null;
        },
        onStart: () => {
          draggingRef.current = true;
          syncStepAnimating();
          /* The finger takes the content over from where it is, as a native pager takes a new
             drag from its in-flight pose. Before the swap, the outgoing picture is already leaving
             and nearly gone: the swap lands now and the finger takes the incoming picture from
             its first pose. After it, the incoming half stops where it is — its travel becomes
             the drag's origin, and its fade runs on. */
          if (phaseRef.current === 'exit') {
            commitSwap(false, false);
            /* The swap can take the gesture away with the picture — a surface that no longer
               holds this recogniser releases its drag in that very commit — and the incoming
               half then carries the content to rest by itself. Taking over after that pinned the
               content at the incoming half's first pose, with no finger left to move it. */
            if (!draggingRef.current) return;
          } else if (pendingEnterRef.current) {
            const { element, direction } = pendingEnterRef.current;
            cancelPendingEnter();
            const target = contentRef.current ?? element;
            if (target.isConnected) startStepEnter(target, direction);
          }
          motionRef.current = null;
          phaseRef.current = 'idle';
          dragOriginRef.current = takeOverStepMotion(contentRef.current);
          syncStepAnimating();
        },
        onDrag: (offset) => {
          const element = contentRef.current;
          if (element && draggingRef.current) {
            element.style.transform = `translate3d(${dragOriginRef.current + offset}px, 0, 0)`;
            heroProbeMark('hx:step-write');
          }
        },
        onRelease: ({ speed, direction }) => {
          if (!draggingRef.current || !mountedRef.current) return;
          draggingRef.current = false;
          const element = contentRef.current;
          if (direction === null) {
            startReturnMotion(element, speed);
            return;
          }
          void runStep(direction, speed, true).then((started) => {
            if (started || !mountedRef.current || draggingRef.current) return;
            if (contentRef.current && phaseRef.current === 'idle') {
              startReturnMotion(contentRef.current, speed);
            } else {
              syncStepAnimating();
            }
          });
          syncStepAnimating();
        },
      });
    },
    [cancelPendingEnter, commitSwap, contentRef, runStep, startReturnMotion, startStepEnter, syncStepAnimating],
  );

  /* Warm both neighbours once the viewer has arrived and settled: the record (background
     priority, so it never takes the lane from the picture on screen) and the `medium` rung the
     step paints as its preview. Moving on cancels a neighbour's read that has not started. A
     guess, so it asks first: a metered or slow connection pays for no speculation. */
  const settledNext = settled.next;
  const settledPrevious = settled.previous;
  useEffect(() => {
    if (view.stepping) return;
    const ids = [settledNext, settledPrevious].filter((id): id is number => id !== null);
    if (ids.length === 0) return;
    const cancelWarm = publishWhenHeroSettled(() => {
      if (!speculationAllowed()) return;
      const source = activeImageSequence();
      for (const id of ids) {
        void prefetchImageDetail(id, { priority: 'background' }).catch(() => undefined);
        const preview = source?.preview?.(id) ?? peekImageDetail(id)?.image;
        if (preview && canWarmDetail(preview)) warmImageHeroSource(preview);
      }
    });
    return () => {
      cancelWarm();
      for (const id of ids) {
        if (id !== viewRef.current.target && id !== viewRef.current.id) cancelImageDetailPrefetch(id);
      }
    };
  }, [settledNext, settledPrevious, view.stepping]);

  return {
    imageId: view.id,
    neighbours,
    loading,
    step,
    bindSwipe,
    isStepping,
  };
}

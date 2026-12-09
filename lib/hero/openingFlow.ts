'use client';

import { afterFirstFrame } from '@/lib/afterFirstFrame';
import {
  HERO_DETAIL_ROUTE_TIMEOUT_MS,
  HERO_HANDOFF_FOLLOW_MAX_MS,
  HERO_HANDOFF_SCROLL_DEFER_MAX_MS,
  HERO_HANDOFF_SCROLL_QUIET_MS,
  HERO_LANDED_ROUTE_DEFER_MAX_MS,
  HERO_ROUTE_TIMEOUT_MS,
} from './constants';
import {
  combineHeroLeases,
  getHeroRect,
  leaseAttribute,
  leaseHeroCardChrome,
  leaseHeroVisibility,
  leaseInlineStyles,
} from './dom';
import { canFollowHeroScroll } from './follow';
import type { FrameAsset } from './frameCache';
import { bindHeroDismissGesture, type HeroPullRelease } from './gestures';
import { currentHeroHref, imageHeroHistory, normalizeHeroHref, type HeroHistoryRecord } from './history';
import { isHeroInteractionQuiet, waitForHeroInputRelease, waitForHeroInteractionQuiet } from './input';
import type { HeroMotion } from './motion';
import { getGalleryScrollPlane } from './plane';
import { heroProbeMark } from './probe';
import { HeroPullSurface } from './pull';
import type { HeroRoute } from './routes';
import { HeroScrollContinuity } from './scroll';
import { createOpeningScrollBridge, getOpeningPlane, readOpeningScroll } from './scrollBridge';
import { ResourceScope, runScheduledFrame, waitForSignal } from './session';
import { watchImageHeroFlightUpgrade } from './upgrade';
import {
  adoptArmed,
  buildOpeningMotion,
  claimArmedBackground,
  dropPreparedFlight,
  releaseArmedBackground,
  takePreparedFlight,
} from './armedOpen';
import { adoptOpeningRoute, promoteAdoption, releaseAdoption } from './openingAdoption';
import {
  backgroundHref,
  currentBackground,
  EMPTY_STAGE,
  findThumbnail,
  getGalleryLandingRect,
  isDetailMobilePullDismissEnabled,
  setStageReady,
  type HeroControllerContext,
  type OpeningOptions,
  type OpeningSession,
} from './sessionTypes';
import type { HeroOpenIntent, HeroStageNodes, ImageHeroStageState } from './types';

export function bindOpeningDismiss(ctx: HeroControllerContext, session: OpeningSession, stage: HeroStageNodes) {
  if (!isDetailMobilePullDismissEnabled()) return;
  const pull = new HeroPullSurface(
    { overlay: stage.overlay, floatingBack: stage.floatingBack },
    {
      // A route revealed early is what the reader is dragging; the Stage under it follows too,
      // so a release that reverses the open takes over from the same pose.
      mirrors: () => (session.adoption ? [session.adoption.route.overlay] : []),
      onOffset: (distance, x) => session.motion?.setPullOffset(distance, x),
      onSeize: () => {
        session.pullSeized = true;
        // Hand the background sink and reveal cascade to the gesture.
        session.motion?.releaseShared();
      },
    },
  );
  session.pull = pull;
  // A freshly mounted Stage with quiet input is guaranteed at scrollTop 0; avoid scheduling a
  // mid-flight double-rAF `scrollTop` read just to initialize `touch-action`.
  bindOpeningPullRecognizer(
    ctx,
    session,
    stage.overlay,
    stage.scroller,
    !session.resuming && isHeroInteractionQuiet() ? 0 : undefined,
  );

  session.shared.add(() => {
    session.pullRecognizer?.();
    session.pullRecognizer = null;
    session.pullSeized = false;
  });
  // The gesture presentation is torn down with the flyer, not with the
  // listeners. Holding it through a committed dismiss lets the closing fade
  // start from the opacity the finger left behind instead of snapping back to
  // fully opaque for one frame first.
  session.visual.add(() => {
    pull.dispose();
    if (session.pull === pull) session.pull = null;
  });
}

/**
 * (Re)bind the opening pull's recognizer to the scroller that owns the scroll: the Stage's, or
 * the route's once it takes the scroll over (`promoteAdoption`). The recognizer reads its
 * scroller's offset to know it is at the top and writes its `touch-action`, so it must be the
 * one under the finger. Only rebound between gestures — promotion waits for a quiet hand.
 */
export function bindOpeningPullRecognizer(
  ctx: HeroControllerContext,
  session: OpeningSession,
  target: HTMLElement,
  scroller: HTMLElement,
  /** The offset the route was just parked at (see `HeroDismissGestureOptions`). */
  scrollTop?: number,
) {
  const pull = session.pull;
  // `bindOpeningDismiss` already gated `session.pull` creation on the pull-dismiss preference,
  // so avoid a synchronous `localStorage.getItem` mid-flight during `promoteAdoption`.
  if (!pull) return;
  session.pullRecognizer?.();
  session.pullRecognizer = bindHeroDismissGesture({
    target,
    // The Stage overlay is pointer-transparent by design, so listen wider.
    listenTarget: window,
    scroller,
    initialScrollTop: scrollTop,
    canStart: () => ctx.owns(session) && !session.reversing,
    onPull: (sample) => {
      if (ctx.owns(session)) pull.applyImmediate(sample);
    },
    onCandidate: (ready) => pull.prime(ready),
    onCancel: async ({ sample, velocity }: HeroPullRelease) => {
      await pull.settle(sample, velocity);
      // A fresh drag during the settle keeps the surface claimed.
      if (!pull.isActive) session.pullSeized = false;
      ctx.events.notify();
    },
    onCommit: ({ sample }: HeroPullRelease) => {
      heroProbeMark('hx:pull:commit');
      pull.commit(sample);
      void ctx.reverseOpening(session, false);
    },
  });
}

export function bindOpeningScroll(ctx: HeroControllerContext, session: OpeningSession, stage: HeroStageNodes) {
  const continuity = session.scrollContinuity ?? new HeroScrollContinuity(stage.scroller);
  continuity.replacePeers(stage.scroller);
  session.scrollContinuity = continuity;

  const bridge = createOpeningScrollBridge({
    stage,
    continuity,
    isOwned: () => ctx.owns(session),
    hasAdoption: () => Boolean(session.adoption),
    measureDestination: () => ctx.measureViewportDestination(session),
    onTargetResize: (measured) => ctx.handleViewportInvalidation(measured),
    onRelease: (releasedContinuity) => {
      if (session.scrollContinuity === releasedContinuity) session.scrollContinuity = null;
      if (session.scrollBridge === bridge) session.scrollBridge = null;
    },
  });
  session.scrollBridge = bridge;
}

export function startOpening(ctx: HeroControllerContext, intent: HeroOpenIntent, options: OpeningOptions = {}) {
  ctx.clearDetailFinalWarm?.();
  /* Measured before this method writes anything: the Stage's state attribute below dirties
     style, and a read after it forced a style pass inside the tap (~4ms of a 4×-throttled
     tap, traced) that the frame's own pass would otherwise have absorbed. */
  const sourceRect = getHeroRect(intent.source);
  // A picture opening owns focus from here; a card revealed by the last close or a stale
  // shield tap from a previous close no longer asks.
  ctx.cancelRevealFocus();
  ctx.cancelReplayShieldTap();
  const background = intent.background ?? ctx.runtime.background ?? currentBackground();
  intent.background = background;
  const armed = adoptArmed(ctx, intent);
  const adopted = armed?.id ?? null;
  const id = adopted ?? ++ctx.sessionSequence;
  const record =
    options.historyRecord ?? imageHeroHistory.createRecord(intent.snapshot, background, intent.detailHref, id);
  if (options.historyRecord) imageHeroHistory.remember(record);
  const inheritedBackgroundKey =
    options.collapseRecord?.backgroundKey ?? options.predecessor?.record?.backgroundKey ?? null;
  if (!record.backgroundKey && inheritedBackgroundKey) {
    record.backgroundKey = inheritedBackgroundKey;
  }

  const session: OpeningSession = {
    id,
    owner: Symbol(`hero-opening:${id}`),
    kind: 'opening',
    resuming: false,
    snapshot: intent.snapshot,
    intent,
    skipFlight: Boolean(options.skipFlight),
    abort: new AbortController(),
    shared: new ResourceScope(),
    visual: new ResourceScope(),
    motion: null,
    scrollContinuity: options.scrollContinuity ?? null,
    retired: false,
    reversing: false,
    pull: null,
    pullSeized: false,
    viewportBaseline: null,
    sourceRect,
    record,
    routeFloor: ctx.routes.currentEpoch,
    routeNavigationStarted: options.routeNavigationStarted ?? Boolean(intent.historyRestore),
    provisionalClaimed: Boolean(options.provisionalClaimed),
    historyRestore: Boolean(intent.historyRestore),
    collapseRecord: options.collapseRecord ?? null,
    collapsePromise: null,
    previousRoute: options.previousRoute ?? null,
    previousRouteScroll: options.previousRouteScroll ?? null,
    scrollBridge: null,
    handoffRoute: null,
    handoffVisual: null,
    handoffCommitted: false,
    allowExistingRoute: Boolean(options.allowExistingRoute),
    backgroundRecovery: null,
    prepared: armed && !options.collapseRecord && !options.predecessor ? armed.prepared : null,
    adoption: null,
    pullRecognizer: null,
    predecessor: options.predecessor ?? null,
    reverseTurn: null,
    follow: null,
  };
  if (armed?.prepared && session.prepared !== armed.prepared) armed.prepared.motion.dispose();
  claimArmedBackground(armed, session);
  if (session.skipFlight) releaseArmedBackground(session);
  // Ensure a retarget's predecessor is always released even if this opening aborts, reverses
  // or errors before `launchFlight` calls `takePredecessorSurface`.
  if (session.predecessor) session.shared.add(() => dropPredecessor(session));

  // Plant a same-URL history entry now: it is a synchronous Back barrier while
  // the App Router is still preparing its asynchronous route commit.
  const expectedBackground = normalizeHeroHref(backgroundHref(background));
  if (!session.historyRestore && !session.collapseRecord && !session.predecessor && !session.provisionalClaimed) {
    session.provisionalClaimed = imageHeroHistory.claim(record);
  } else if (session.collapseRecord && !session.historyRestore && !session.provisionalClaimed) {
    // If the superseded close already landed on `[1: gallery]`, claim synchronously inside the tap
    // handler with transient user activation; otherwise `runOpening` reuses `[2]` in place via
    // `collapseToProvisional` parallel with `opening.flight`.
    if (ctx.isRecordBackground(session.collapseRecord) && imageHeroHistory.claim(record)) {
      session.provisionalClaimed = true;
      imageHeroHistory.forget(session.collapseRecord);
    }
  } else if (session.predecessor && !session.historyRestore && !session.provisionalClaimed) {
    const predRecord = session.predecessor.record;
    const onPredProvisional =
      Boolean(predRecord) &&
      currentHeroHref() === expectedBackground &&
      imageHeroHistory.currentRole() === 'provisional' &&
      imageHeroHistory.currentMarker()?.token === predRecord!.token;
    const predReady =
      !session.predecessor.backgroundRecovery &&
      (!predRecord || ctx.isRecordBackground(predRecord) || onPredProvisional);
    if (predReady && imageHeroHistory.claim(record)) {
      session.provisionalClaimed = true;
      if (predRecord) imageHeroHistory.forget(predRecord);
      session.predecessor.unwind = Promise.resolve(true);
    }
  }

  ctx.foreground = session;
  ctx.currentSnapshot = intent.snapshot;

  // When the armed Stage is already registered and the opening can fly immediately, launch
  // synchronously BEFORE `setPhase` mutates `documentElement.dataset` or notifies React. That
  // skips an unnecessary microtask hop and keeps any unprepared geometry reads on clean layout.
  let launchedStage: HeroStageNodes | null = null;
  if (
    !session.skipFlight &&
    !session.collapseRecord &&
    !session.predecessor &&
    (session.historyRestore || session.routeNavigationStarted || session.provisionalClaimed) &&
    ctx.stage?.sessionId === session.id &&
    intent.source.isConnected &&
    session.snapshot.previewFrame
  ) {
    launchedStage = ctx.stage.nodes;
    try {
      launchFlight(ctx, session, launchedStage, session.snapshot.previewFrame);
    } catch (error) {
      dropPreparedFlight(session);
      launchedStage = null;
      console.error('[hero] synchronous opening launch failed', error);
    }
  }

  ctx.routes.sealAllExcept(null, session.owner);
  if (session.skipFlight) {
    ctx.setPhase('recovering', session, background, undefined, EMPTY_STAGE);
  } else {
    // Reuse the already-mounted Stage state when armed for the exact same session + snapshot
    // so `HeroStageActive` skips a redundant full-tree React re-render on click.
    const currentStage = ctx.runtime.stage;
    const keepMountedStage =
      adopted !== null && currentStage.sessionId === session.id && currentStage.snapshot === session.snapshot;
    const nextStage: ImageHeroStageState | undefined = keepMountedStage
      ? undefined
      : { phase: 'opening', snapshot: session.snapshot, sessionId: session.id };
    ctx.setPhase('opening.flight', session, background, undefined, nextStage);
  }
  heroProbeMark('hx:t:phase-set');
  void runOpening(ctx, session, launchedStage);
}

export async function runOpening(
  ctx: HeroControllerContext,
  session: OpeningSession,
  launchedStage: HeroStageNodes | null = null,
  pendingBackgroundRecovery: Promise<boolean> | null = null,
) {
  const { intent } = session;
  try {
    let collapse: Promise<boolean> | null = null;
    /** A retarget's or resumed open's own navigation. */
    let navigation: Promise<boolean> | null = null;
    if (session.resuming) {
      navigation = resumeOpeningNavigation(ctx, session, pendingBackgroundRecovery);
    } else if (session.collapseRecord) {
      if (session.provisionalClaimed) {
        collapse = Promise.resolve(true);
      } else {
        const collapseRecord = session.collapseRecord;
        const hasCollapseToProvisional = typeof imageHeroHistory.collapseToProvisional === 'function';
        const collapseOp = hasCollapseToProvisional
          ? imageHeroHistory.collapseToProvisional(collapseRecord, session.record, () => ctx.owns(session))
          : imageHeroHistory.ensureBackground(collapseRecord, () => ctx.owns(session));
        collapse = collapseOp.then((ok) => {
          if (ok && ctx.foreground === session) {
            if (hasCollapseToProvisional) session.provisionalClaimed = true;
            imageHeroHistory.forget(collapseRecord);
          }
          return ok;
        });
      }
      session.collapsePromise = collapse;
    } else if (session.predecessor) {
      const pred = session.predecessor;
      if (!session.provisionalClaimed && pred.record) {
        const predRecord = pred.record;
        const recovery = pred.backgroundRecovery;
        const hasCollapseToProvisional = typeof imageHeroHistory.collapseToProvisional === 'function';
        pred.unwind = (async () => {
          if (recovery) {
            let onBg = await recovery.catch(() => false);
            if (!ctx.owns(session)) return false;
            if (!onBg) {
              onBg = ctx.isRecordBackground(predRecord);
              if (!onBg) {
                const href = backgroundHref(session.intent.background!);
                session.intent.navigation.replace(href);
                onBg = await ctx.waitForRouterCommit(href, session.abort.signal);
                if (!ctx.owns(session) || !onBg) return false;
              }
            }
          }
          const ok = hasCollapseToProvisional
            ? await imageHeroHistory.collapseToProvisional(predRecord, session.record, () => ctx.owns(session))
            : await imageHeroHistory.ensureBackground(predRecord, () => ctx.owns(session));
          if (ok && ctx.foreground === session) {
            if (hasCollapseToProvisional) session.provisionalClaimed = true;
            imageHeroHistory.forget(predRecord);
          }
          return ok;
        })();
      }
    } else if (!session.historyRestore && !session.routeNavigationStarted) {
      /* Only the check here; the push itself waits for the flight's first frame (below). The
         flightless paths push the moment they run (`recoverOpeningWithoutFlight`). */
      if (!session.provisionalClaimed) {
        dropPreparedFlight(session);
        await ctx.reverseOpening(session, false);
        return;
      }
    }

    if (session.skipFlight) {
      dropPreparedFlight(session);
      if (session.predecessor && !navigation) {
        navigation = navigateAfterUnwind(ctx, session, session.predecessor.unwind);
      }
      if (navigation && !(await navigation)) {
        if (ctx.owns(session)) await ctx.reverseOpening(session, false);
        return;
      }
      await recoverOpeningWithoutFlight(ctx, session, collapse);
      return;
    }

    const stage =
      launchedStage ??
      (ctx.stage?.sessionId === session.id
        ? ctx.stage.nodes
        : await waitForSignal<HeroStageNodes>(ctx.events, {
            signal: session.abort.signal,
            timeout: 1000,
            read: () => (ctx.stage?.sessionId === session.id ? ctx.stage.nodes : null),
          }));
    if (!ctx.owns(session)) {
      dropPreparedFlight(session);
      return;
    }
    const frame = session.snapshot.previewFrame;
    if (!stage || !intent.source.isConnected || !frame) {
      dropPreparedFlight(session);
      dropPredecessor(session);
      if (session.predecessor && !navigation) {
        navigation = navigateAfterUnwind(ctx, session, session.predecessor.unwind);
      }
      if (navigation && !(await navigation)) {
        if (ctx.owns(session)) await ctx.reverseOpening(session, false);
        return;
      }
      await recoverOpeningWithoutFlight(ctx, session, collapse);
      return;
    }

    if (!session.motion) launchFlight(ctx, session, stage, frame);
    else if (!launchedStage) scheduleOpeningBindings(ctx, session, stage, session.motion);

    await session.motion!.landed;
    if (!ctx.owns(session)) return;
    ctx.setPhase('opening.landed', session, intent.background!);

    /* **Flight-first deferred route mount.** The press already prefetched the `/pic/[id]` RSC
       payload off-DOM (`lib/useHero.ts`) and claimed the provisional Back barrier (`startOpening`),
       while `watchImageHeroFlightUpgrade` sharpens the flyer directly from the `warmDetailFinal`
       probe. Holding `router.push` until `opening.flight` lands — and past any brief active
       scroll burst on the Stage, bounded by `HERO_LANDED_ROUTE_DEFER_MAX_MS` — keeps `<PicDetail>`
       mount, style/layout, and dual-overlay RenderPasses completely off the flight frames. */
    let deferElapsed = 0;
    if (!session.routeNavigationStarted && !navigation && !collapse && !session.predecessor) {
      if (!isHeroInteractionQuiet()) {
        const deferStart = performance.now();
        await waitForHeroInteractionQuiet(
          session.abort.signal,
          HERO_HANDOFF_SCROLL_QUIET_MS,
          HERO_LANDED_ROUTE_DEFER_MAX_MS,
        );
        deferElapsed = Math.max(0, performance.now() - deferStart);
        if (!ctx.owns(session) || session.reversing) return;
      }
      if (!startRouteNavigation(session)) {
        await ctx.reverseOpening(session, false);
        return;
      }
    }

    if (collapse && !(await commitParallelCollapse(ctx, session, collapse))) return;
    if (session.predecessor && !navigation) {
      navigation = navigateAfterUnwind(ctx, session, session.predecessor.unwind);
    }
    if (navigation && !(await navigation)) {
      if (ctx.owns(session)) await ctx.reverseOpening(session, false);
      return;
    }

    const route =
      ctx.findOpeningRoute(session, true) ??
      (await waitForSignal<HeroRoute>(ctx.events, {
        signal: session.abort.signal,
        // Post-landing: see HERO_DETAIL_ROUTE_TIMEOUT_MS. Reversing here would
        // undo a navigation the user has already seen complete.
        timeout: HERO_DETAIL_ROUTE_TIMEOUT_MS,
        read: () => ctx.findOpeningRoute(session, true),
      }));
    if (!ctx.owns(session)) return;
    if (!route) {
      await ctx.reverseOpening(session, false);
      return;
    }
    const followBudgetMs = Math.max(HERO_HANDOFF_SCROLL_QUIET_MS, HERO_HANDOFF_FOLLOW_MAX_MS - deferElapsed);
    await handoffOpening(ctx, session, route, stage, followBudgetMs);
  } catch (error) {
    dropPreparedFlight(session);
    if (session.abort.signal.aborted || !ctx.owns(session)) return;
    console.error('[hero] opening transaction failed', error);
    await ctx.reverseOpening(session, false);
  }
}

export function launchFlight(
  ctx: HeroControllerContext,
  session: OpeningSession,
  stage: HeroStageNodes,
  frame: FrameAsset,
) {
  const { intent } = session;
  heroProbeMark('hx:t:launch');
  const prepared = takePreparedFlight(session, stage);
  const { plane, targetRect, flight, motion } =
    prepared ??
    buildOpeningMotion(
      stage,
      frame,
      intent.source,
      session.sourceRect,
      session.id,
      session.snapshot.image.id,
      Boolean(session.collapseRecord),
      takePredecessorSurface(session),
      () => releaseArmedBackground(session),
    );
  session.visual.add(flight.release);
  /* The card's bitmap is sized for a card: repaint the flyer from the press's final probe (or
     routed final `<img>` fallback) the moment it decodes, mid-flight. It checks
     `canvas.isConnected` before every repaint, so disposal order does not matter.
     See `lib/hero/upgrade.ts`. */
  if (session.snapshot.mediaType === 'image') {
    session.visual.add(watchImageHeroFlightUpgrade(flight.image, session.snapshot.image));
  }
  session.visual.add(leaseHeroCardChrome(intent.source));
  session.visual.add(leaseHeroVisibility(intent.source, false));
  session.motion = motion;
  setStageReady(stage, true);
  if (prepared) releaseArmedBackground(session);
  motion.release();

  session.viewportBaseline = {
    destination: targetRect,
    planeWidth: plane.viewportWidth,
    planeHeight: plane.viewportHeight,
    scrollTop: plane.scrollTop,
  };
  heroProbeMark(prepared ? 'hx:t:motion-prepared' : 'hx:t:motion-built');
  scheduleOpeningBindings(ctx, session, stage, motion);
}

export function scheduleOpeningBindings(
  ctx: HeroControllerContext,
  session: OpeningSession,
  stage: HeroStageNodes,
  motion: HeroMotion,
) {
  /* **The picture's first frame before anything else.** Its tracks are created above and go
     to the compositor with the frame that ends this task; binding the scroll follow and the
     dismiss recognisers here put their peer animations, leases and listeners (~15ms at 4×
     CPU, traced) between the tap and that frame. Nothing they do is visible until the user
     scrolls or drags, so they bind in the task after the first frame instead — one frame
     during which the Stage's native scroll still works and only the follow lags. */
  session.shared.add(
    afterFirstFrame(() => {
      if (!ctx.owns(session) || session.reversing || session.motion !== motion) return;
      bindOpeningScroll(ctx, session, stage);
      bindOpeningDismiss(ctx, session, stage);
      heroProbeMark('hx:t:bound');
      ctx.events.notify();
    }),
  );
}

/** A new turn owns the existing journey's pixels and history; the old async flow loses ownership. */
export function resumeOpening(ctx: HeroControllerContext, previous: OpeningSession, intent: HeroOpenIntent) {
  if (ctx.foreground !== previous || !previous.reversing) return false;
  dropPreparedFlight(previous);
  const stage = ctx.stage?.sessionId === previous.id ? ctx.stage.nodes : null;
  const motion = previous.motion;
  const measured =
    motion && stage
      ? {
          destination: getHeroRect(stage.target),
          plane: getOpeningPlane(stage, stage.target),
          pose: motion.measurePose(),
          inputs: motion.readReverseInputs(),
        }
      : null;
  const pendingBackgroundRecovery = previous.backgroundRecovery;
  const session: OpeningSession = {
    ...previous,
    intent: { ...previous.intent, source: intent.source, navigation: intent.navigation },
    abort: new AbortController(),
    shared: new ResourceScope(),
    resuming: true,
    reversing: false,
    historyRestore: false,
    routeNavigationStarted: false,
    allowExistingRoute: true,
    backgroundRecovery: null,
    scrollBridge: null,
    scrollContinuity: null,
    pull: null,
    pullSeized: false,
    pullRecognizer: null,
    adoption: null,
    follow: null,
    handoffRoute: null,
    handoffVisual: null,
    handoffCommitted: false,
    reverseTurn: null,
    prepared: null,
  };
  // Re-claim the provisional barrier synchronously inside the tap handler when already back on
  // `[1: gallery]` so transient user activation is preserved and there is no unguarded window.
  if (!previous.collapsePromise && !previous.predecessor && !pendingBackgroundRecovery) {
    const marker = imageHeroHistory.currentMarker();
    const expectedBg = normalizeHeroHref(backgroundHref(previous.record.background));
    if (currentHeroHref() === expectedBg) {
      if (marker?.token === previous.record.token && marker.role === 'provisional') {
        session.provisionalClaimed = true;
      } else if (!marker && ctx.isRecordBackground(previous.record)) {
        session.provisionalClaimed = imageHeroHistory.claim(session.record);
      }
    }
  }
  previous.abort.abort();
  previous.scrollBridge?.release();
  previous.scrollContinuity?.release();
  previous.scrollContinuity = null;
  previous.pull?.reset(false);
  previous.shared.dispose();
  // Transfer, rather than release, the card and canvas leases.
  previous.visual = new ResourceScope();
  previous.motion = null;
  ctx.foreground = session;
  ctx.pendingOpen = null;
  if (motion && measured) {
    void motion.reverse(measured.destination, measured.plane, measured.pose, measured.inputs).catch(() => {
      if (ctx.owns(session)) void ctx.reverseOpening(session, false);
    });
    setStageReady(stage!, true);
    session.viewportBaseline = {
      destination: measured.destination,
      planeWidth: measured.plane.viewportWidth,
      planeHeight: measured.plane.viewportHeight,
      scrollTop: measured.plane.scrollTop,
    };
  }
  const currentStage = ctx.runtime.stage;
  const nextStage: ImageHeroStageState | undefined =
    currentStage.sessionId === session.id && currentStage.snapshot === session.snapshot
      ? undefined
      : { phase: 'opening', snapshot: session.snapshot, sessionId: session.id };
  ctx.setPhase('opening.flight', session, session.intent.background!, undefined, nextStage);
  void runOpening(ctx, session, null, pendingBackgroundRecovery);
  return true;
}

/** Reuse the current rung, or reclaim its original gallery entry after an in-flight collapse. */
async function resumeOpeningNavigation(
  ctx: HeroControllerContext,
  session: OpeningSession,
  pendingBackgroundRecovery: Promise<boolean> | null = null,
) {
  const pending = session.collapsePromise ?? session.predecessor?.unwind ?? pendingBackgroundRecovery;
  if (pending && !(await pending.catch(() => false))) return false;
  if (!(await imageHeroHistory.waitForStable()) || !ctx.owns(session)) return false;
  const href = currentHeroHref();
  const marker = imageHeroHistory.currentMarker();
  if (marker && marker.token !== session.record.token) return false;
  if (href === session.record.detailHref) {
    session.routeNavigationStarted = true;
  } else {
    if (href !== normalizeHeroHref(backgroundHref(session.record.background))) return false;
    if (marker?.role !== 'provisional' && !imageHeroHistory.claim(session.record)) return false;
    session.provisionalClaimed = true;
    startRouteNavigation(session);
  }
  const committed = await ctx.waitForRouterCommit(session.record.detailHref, session.abort.signal);
  if (!ctx.owns(session)) return false;
  session.resuming = false;
  return committed;
}

/** Push the detail URL, guarded by the provisional history barrier. */
function startRouteNavigation(session: OpeningSession) {
  if (!session.provisionalClaimed) return false;
  session.routeNavigationStarted = true;
  session.intent.navigation.push(session.intent.detailHref);
  return true;
}

/**
 * Finish collapsing the previously-open detail, then claim history for this
 * one. Shared by the flying and the flightless recovery paths.
 */
async function commitParallelCollapse(ctx: HeroControllerContext, session: OpeningSession, collapse: Promise<boolean>) {
  const collapsed = await collapse;
  if (!ctx.owns(session)) return false;
  if (!collapsed) {
    await failParallelOpen(ctx, session);
    return false;
  }
  if (!(await ctx.waitForRouterCommit(backgroundHref(session.collapseRecord!.background), session.abort.signal))) {
    await failParallelOpen(ctx, session);
    return false;
  }
  if (!ctx.owns(session)) return false;

  imageHeroHistory.forget(session.collapseRecord!);
  session.routeFloor = ctx.routes.currentEpoch;
  if (!session.provisionalClaimed) {
    session.provisionalClaimed = imageHeroHistory.claim(session.record);
  }
  if (!startRouteNavigation(session)) {
    await failParallelOpen(ctx, session);
    return false;
  }
  return true;
}

/**
 * The open being replaced leaves the foreground now and flies home on its own; the successor
 * starts in this same task. Its flyer is disposed once it has landed *and* the successor has
 * taken the Stage's surface off it (`takePredecessorSurface`) — whichever comes last — so the
 * surface never drops to its resting CSS between the two, and the card's thumbnail comes back
 * the moment the flyer sits on it.
 */
function handOffRetiringOpening(
  ctx: HeroControllerContext,
  opening: OpeningSession,
  motion: HeroMotion,
  landed: Promise<unknown>,
  intent: HeroOpenIntent,
) {
  ctx.retiringOpenings.add(opening);
  let hasLanded = false;
  let handedOver = false;
  const finish = () => {
    if (!hasLanded || !handedOver || !ctx.retiringOpenings.delete(opening)) return;
    motion.dispose();
    if (opening.motion === motion) opening.motion = null;
  };
  void landed
    .catch(() => undefined)
    .then(() => {
      hasLanded = true;
      opening.visual.dispose();
      finish();
    });
  ctx.foreground = null;
  ctx.startOpening(intent, {
    predecessor: {
      motion,
      unwind: Promise.resolve(true),
      token: opening.record.token,
      record: opening.record,
      backgroundRecovery: opening.backgroundRecovery,
      released: () => {
        handedOver = true;
        finish();
      },
    },
  });
}

/**
 * **A tap on another card while the open is already turning back** — the picture flying home
 * after a pull, an Escape, a Back — opens it at once: the reversal carries on flying home
 * untouched, its history rung is reused in place (or claimed synchronously on `[1: gallery]`),
 * and the new open takes the Stage's reversing surface over from wherever it is.
 */
export function retargetReversing(ctx: HeroControllerContext, opening: OpeningSession, intent: HeroOpenIntent) {
  if (
    ctx.foreground !== opening ||
    !opening.reversing ||
    opening.historyRestore ||
    opening.collapseRecord ||
    opening.predecessor ||
    !opening.reverseTurn ||
    ctx.stage?.sessionId !== opening.id
  ) {
    return false;
  }
  const motion = opening.motion;
  if (!motion) return false;
  const { landed } = opening.reverseTurn;
  opening.scrollBridge?.release();
  opening.scrollContinuity?.release();
  opening.scrollContinuity = null;
  handOffRetiringOpening(ctx, opening, motion, landed, intent);
  return true;
}

/** A retarget's navigation: push once the predecessor's history is unwound and committed. */
async function navigateAfterUnwind(ctx: HeroControllerContext, session: OpeningSession, unwind: Promise<boolean>) {
  const unwound = await unwind.catch(() => false);
  if (!ctx.owns(session) || !unwound) return false;
  const href = backgroundHref(session.intent.background!);
  if (ctx.observedHref !== normalizeHeroHref(href)) {
    if (!(await ctx.waitForRouterCommit(href, session.abort.signal))) return false;
    if (!ctx.owns(session)) return false;
  }
  session.routeFloor = ctx.routes.currentEpoch;
  if (!session.provisionalClaimed) {
    session.provisionalClaimed = imageHeroHistory.claim(session.record);
  }
  return startRouteNavigation(session);
}

/**
 * The predecessor's live surface, for this open's motion to grow on from: read and released in
 * the task that builds the new tracks, so no frame shows the Stage between the two.
 */
function takePredecessorSurface(session: OpeningSession) {
  const motion = session.predecessor?.motion;
  if (!motion || !session.predecessor) return null;
  session.predecessor.motion = null;
  const handover = motion.handOver();
  /* It flies home to the list now, which lies behind the new open: the same layer as a
     superseded close (`retiring`, under the Stage). Left in the foreground it kept the flight
     layer's z-index and its picture crossed over the new detail on its way back. */
  motion.setRole('retiring');
  /* It keeps flying home underneath, but it leaves the screen now: kept opaque it stood there
     as a second picture for the whole of the new open, over the detail that open was revealing
     (reported from 快速连续操作's 不同图片快速开关). The successor's tracks already wear the live
     pose read above, so this is a dissolve between two pictures, not a cut. */
  motion.fadeOutRetiring();
  session.predecessor.released();
  return handover;
}

/** A retarget that will not fly: the predecessor's surface freezes where it is. */
function dropPredecessor(session: OpeningSession) {
  const motion = session.predecessor?.motion;
  if (!motion || !session.predecessor) return;
  session.predecessor.motion = null;
  motion.retire();
  session.predecessor.released();
}

/**
 * Swap the Stage for the real route.
 *
 * The route is normally on screen and scrolling already (`adoptOpeningRoute`,
 * `promoteAdoption`), so the swap that remains — the flyer for the route's own picture, the
 * Stage's back for the route's — is one batched write with nothing to see and no scroll to
 * hand over.
 */
async function handoffOpening(
  ctx: HeroControllerContext,
  session: OpeningSession,
  route: HeroRoute,
  stage: HeroStageNodes,
  followBudgetMs = HERO_HANDOFF_FOLLOW_MAX_MS,
) {
  if (!ctx.owns(session) || !session.motion) return;
  ctx.setPhase('opening.handoff', session, session.intent.background!);

  if (session.pullSeized) {
    /* Bounded; on expiry the drag is reset rather than the handoff abandoned. A backstop —
       the recognizer does terminate reliably — but the one wait in the handoff that must
       have a ceiling, since everything downstream (route reveal, pointer shield,
       publication) is gated on reaching it. */
    const settled = await waitForSignal(ctx.events, {
      signal: session.abort.signal,
      timeout: HERO_ROUTE_TIMEOUT_MS,
      read: () => (session.pullSeized ? null : true),
    });
    if (!ctx.owns(session) || !session.motion) return;
    if (!settled) {
      session.pull?.reset();
      session.pullSeized = false;
    }
  }

  if (!(await establishOpeningGuard(ctx, session))) {
    if (ctx.owns(session)) await ctx.reverseOpening(session, false);
    return;
  }

  /* A route that resolved without media has no picture to take over from the flyer; it is
     revealed by the commit as it always was. Anything else is adopted now if the flight did
     not already — waiting for the hand where nothing can follow its stream. */
  if (session.adoption && session.adoption.route !== route) releaseAdoption(ctx, session);
  const adoptable = !route.resolvedWithoutMedia && Boolean(route.target);
  if (!session.adoption && adoptable) {
    if (!canFollowHeroScroll() && !isHeroInteractionQuiet()) {
      await waitForHeroInteractionQuiet(session.abort.signal, HERO_HANDOFF_SCROLL_QUIET_MS, followBudgetMs);
      if (!ctx.owns(session) || !session.motion) return;
    }
    await runScheduledFrame(session.abort.signal, {
      read: () => readOpeningScroll(stage, route),
      write: (scroll) => {
        if (ctx.owns(session) && !session.adoption) {
          adoptOpeningRoute(ctx, session, route, stage, false, scroll);
        }
      },
    });
    if (!ctx.owns(session) || !session.motion) return;
  }

  /* **A scroll the reader is in the middle of stays on the surface it started on**, followed by
     the route on the compositor; the route takes the input when the hand pauses
     (`watchPromotion`). The landing waits for that rather than handing a live stream over. */
  const pending = session.adoption;
  if (pending && !pending.owned && pending.canOwn) {
    await waitForSignal(ctx.events, {
      signal: session.abort.signal,
      timeout: followBudgetMs,
      read: () => (session.adoption !== pending || pending.owned ? true : null),
    });
    if (!ctx.owns(session) || !session.motion) return;
    if (session.adoption === pending && !pending.owned) {
      /* A stream that outlasted the bound: take over now and keep its input lease alive
         after the Stage leaves. Neither data publication nor the user waits for it. */
      await runScheduledFrame(session.abort.signal, {
        read: () => readOpeningScroll(pending.stage, pending.route),
        write: (scroll) => promoteAdoption(ctx, session, scroll),
      });
      if (!ctx.owns(session) || !session.motion) return;
    }
  }

  if (!session.adoption) {
    // The landing reveal (no adoption possible): the route tracks the Stage until the commit.
    session.scrollBridge?.addTarget(route.scroller, route.content);
    session.scrollBridge?.sync();
    if (!isHeroInteractionQuiet()) {
      await waitForHeroInteractionQuiet(
        session.abort.signal,
        HERO_HANDOFF_SCROLL_QUIET_MS,
        HERO_HANDOFF_SCROLL_DEFER_MAX_MS,
      );
      if (!ctx.owns(session) || !session.motion) return;
    }
  }

  const owned = Boolean(session.adoption?.owned);
  if (!(await revealOpeningHandoff(ctx, session, route, stage))) {
    if (ctx.owns(session)) await ctx.reverseOpening(session, false);
    return;
  }
  if (session.follow && !(await transferFollowedInput(ctx, session, route, followBudgetMs))) return;
  // An owned route already carries any remaining input through its independent lease.
  if (!owned && !(await ctx.waitForInputTransfer(session, () => session.scrollBridge?.sync()))) {
    return;
  }
  completeOpeningHandoff(ctx, session);
}

/**
 * The one write that makes the route the detail on screen: the flyer gives way to the route's
 * own picture, the Stage's floating back to the route's, and new input lands on the route. The
 * adoption's leases are released *before* the handoff's own is taken: both write the Stage's
 * `visibility`, `pointer-events`, and `data-image-hero-adopted`, and a lease restores what it found.
 */
async function revealOpeningHandoff(
  ctx: HeroControllerContext,
  session: OpeningSession,
  route: HeroRoute,
  stage: HeroStageNodes,
) {
  let revealed = false;
  await runScheduledFrame(session.abort.signal, {
    read: () =>
      session.adoption?.route === route
        ? null
        : { stageTop: stage.scroller.scrollTop, routeTop: route.scroller.scrollTop },
    write: (scroll) => {
      if (!ctx.owns(session)) return;
      const adoption = session.adoption?.route === route ? session.adoption : null;
      if (adoption) {
        session.adoption = null;
        session.shared.release(adoption.input);
        session.shared.release(adoption.lease);
        route.overlay.dataset.imageHeroRouteState = 'active';
      } else {
        if (session.follow) {
          session.shared.release(session.follow);
          session.follow = null;
        }
        if (scroll && scroll.routeTop !== scroll.stageTop) route.scroller.scrollTop = scroll.stageTop;
        if (!ctx.routes.reveal(route, session.owner)) return;
      }
      if (!session.follow && !adoption?.owned) {
        session.scrollBridge?.addTarget(route.scroller, route.content);
        session.scrollContinuity?.setInputTarget(route.scroller);
      }
      session.handoffRoute = route;
      revealed = true;
      const visual = combineHeroLeases(
        // Keep the Stage scroller transparent while it sits above the revealed route awaiting unmount.
        leaseAttribute(stage.overlay, 'data-image-hero-adopted', 'true'),
        leaseInlineStyles(stage.overlay, { pointerEvents: 'none' }),
        leaseInlineStyles(stage.scroller, { pointerEvents: 'none' }),
        leaseInlineStyles(stage.surface, { visibility: 'hidden' }),
        leaseInlineStyles(stage.content, { visibility: 'hidden' }),
        session.motion ? leaseInlineStyles(session.motion.flight.layer, { visibility: 'hidden' }) : null,
        stage.floatingBack
          ? leaseInlineStyles(stage.floatingBack, {
              visibility: 'hidden',
              pointerEvents: 'none',
            })
          : null,
      );
      session.handoffVisual = visual;
      session.shared.add(visual);
    },
  });
  return revealed && ctx.owns(session);
}

/**
 * Turn the follow into the route's own scroll offset, when the hand gives a moment for it: the
 * Stage's stream has paused (bounded), or fresh input lands on the route — the reader is
 * driving what they see now. The fresh-input listener is **not passive**, for its one event:
 * the fold must be written before that event's own scroll applies, or the browser scrolls the
 * route from the parked offset and the fold then takes the delta back.
 */
async function transferFollowedInput(
  ctx: HeroControllerContext,
  session: OpeningSession,
  route: HeroRoute,
  followBudgetMs = HERO_HANDOFF_FOLLOW_MAX_MS,
) {
  const follow = session.follow;
  if (!follow) return true;
  const scroller = route.scroller;
  const wait = new AbortController();
  const fresh = (event: Event) => {
    if (event instanceof WheelEvent && event.ctrlKey) return;
    wait.abort();
    commit();
  };
  const listeners = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
  const commit = () => {
    listeners.forEach((type) => scroller.removeEventListener(type, fresh, true));
    if (session.follow !== follow || !ctx.owns(session)) return;
    follow.commit();
    session.shared.release(follow);
    session.follow = null;
    session.scrollBridge?.addTarget(route.scroller, route.content);
    session.scrollBridge?.sync();
    session.scrollContinuity?.setInputTarget(route.scroller);
  };
  listeners.forEach((type) => scroller.addEventListener(type, fresh, { capture: true, passive: false }));
  const abortWait = () => wait.abort();
  session.abort.signal.addEventListener('abort', abortWait, { once: true });
  try {
    if (!isHeroInteractionQuiet()) {
      await waitForHeroInteractionQuiet(wait.signal, HERO_HANDOFF_SCROLL_QUIET_MS, followBudgetMs);
    }
  } finally {
    session.abort.signal.removeEventListener('abort', abortWait);
  }
  if (!ctx.owns(session)) {
    listeners.forEach((type) => scroller.removeEventListener(type, fresh, true));
    return false;
  }
  // `fresh` may have already folded the follow into the route scroller; skip the extra frame.
  if (session.follow === follow) {
    await runScheduledFrame(session.abort.signal, { read: () => null, write: commit });
  }
  listeners.forEach((type) => scroller.removeEventListener(type, fresh, true));
  return ctx.owns(session);
}

export function completeOpeningHandoff(ctx: HeroControllerContext, session: OpeningSession) {
  if (session.handoffCommitted || ctx.foreground !== session || session.reversing || !session.handoffRoute) {
    return false;
  }
  session.handoffCommitted = true;
  /* A close this open superseded may still be flying home or fading. Its layer sits at
     `--z-hero-retiring`, under the Stage but above `--z-detail-overlay`: once the route takes
     over from the Stage, that picture would paint on top of the new detail. The route covers
     it from here on, so it goes now rather than at the end of its own flight. */
  if (ctx.retiring) ctx.disposeRetiring(ctx.retiring);
  /* A pull on the route can complete the handoff early (`prepareRouteDismiss`): a follow still
     running is folded into the route's offset before the bridge goes, or it would snap back. */
  session.follow?.commit();
  session.follow = null;
  session.abort.abort();
  const continuity = session.scrollContinuity;
  const preserveInput = Boolean(continuity?.canCompleteReturn);
  session.scrollBridge?.release({ preserveInput });
  if (preserveInput) ctx.retainReturnInput(continuity);
  const settledRoute = session.handoffRoute;
  session.handoffRoute = null;
  if (ctx.stage?.sessionId === session.id) setStageReady(ctx.stage.nodes, false);
  // Keep `will-change: transform` on `[data-image-detail-background-visual]` across `detail-idle`
  // so Open settle avoids Blink's 1,168el stacking-context restyle and Close F1 stays pre-promoted.
  session.motion?.dispose({ keepBackgroundWillChange: true });
  session.motion = null;
  session.visual.dispose();
  ctx.clearBackgroundVisual({ keepWillChange: true });

  // The pointer shield outlives the transaction: it keeps the unmounting Stage
  // from swallowing the first tap on the freshly revealed route.
  if (session.handoffVisual && session.shared.take(session.handoffVisual)) {
    ctx.retainedStageVisuals.get(session.id)?.release();
    ctx.retainedStageVisuals.set(session.id, session.handoffVisual);
  }
  session.handoffVisual = null;

  ctx.detailRecord = session.record;
  ctx.currentSnapshot = session.snapshot;
  ctx.foreground = null;
  session.shared.dispose();
  ctx.setPhase('detail-idle', null, session.intent.background!, session.snapshot.image.id, EMPTY_STAGE);
  ctx.backgroundScroll.remember();
  ctx.scheduleDetailFinalWarm?.(settledRoute);
  return true;
}

/**
 * Install the base/guard history pair for this detail view. The guard entry is
 * what lets a browser Back run the closing animation before the URL changes.
 */
async function establishOpeningGuard(ctx: HeroControllerContext, session: OpeningSession) {
  let ready = session.historyRestore
    ? await ctx.restoreGuardStrict(session.record)
    : imageHeroHistory.install(session.record);
  if (!ctx.owns(session)) return false;

  if (!ready || !imageHeroHistory.isGuard(session.record)) {
    ctx.setPhase('recovering', session, session.intent.background!);
    const stable = await imageHeroHistory.waitForStable();
    if (!ctx.owns(session) || !stable) return false;
    ready = session.historyRestore
      ? await ctx.restoreGuardStrict(session.record)
      : imageHeroHistory.install(session.record);
  }

  const confirmed = ctx.owns(session) && ready && imageHeroHistory.isGuard(session.record);
  if (confirmed && ctx.runtime.phase === 'recovering') {
    ctx.setPhase('opening.handoff', session, session.intent.background!);
  }
  return confirmed;
}

/** No flyer (no stage, disconnected source, or a history restore): URL only. */
async function recoverOpeningWithoutFlight(
  ctx: HeroControllerContext,
  session: OpeningSession,
  collapse: Promise<boolean> | null,
) {
  if (!ctx.owns(session)) return;
  ctx.setPhase('recovering', session, session.intent.background!);

  if (collapse) {
    if (!(await commitParallelCollapse(ctx, session, collapse))) return;
  } else if (!session.routeNavigationStarted && !startRouteNavigation(session)) {
    await ctx.reverseOpening(session, false);
    return;
  }

  const committed = await waitForSignal(ctx.events, {
    signal: session.abort.signal,
    timeout: HERO_ROUTE_TIMEOUT_MS,
    read: () => (ctx.observedHref === normalizeHeroHref(session.intent.detailHref) ? true : null),
  });
  if (!ctx.owns(session)) return;
  if (!committed) {
    await ctx.reverseOpening(session, false);
    return;
  }

  session.scrollBridge?.release();
  session.scrollContinuity?.release();
  session.scrollContinuity = null;
  session.shared.dispose();
  session.visual.dispose();

  const onDetail = currentHeroHref() === session.record.detailHref;
  if (!(onDetail && (await establishOpeningGuard(ctx, session)))) {
    if (ctx.owns(session)) await ctx.reverseOpening(session, false);
    return;
  }

  const route =
    ctx.findOpeningRoute(session, false) ?? ctx.routes.findByImage(session.snapshot.image.id, currentHeroHref());
  if (route) ctx.routes.reveal(route, route.sealOwner);
  ctx.concealRetainedStage(session.id);
  ctx.detailRecord = session.record;
  ctx.currentSnapshot = session.snapshot;
  ctx.foreground = null;
  ctx.setPhase('detail-idle', null, session.intent.background!, session.snapshot.image.id, EMPTY_STAGE);
  ctx.backgroundScroll.remember();
}

/** The parallel collapse failed; fall back to whichever view still exists. */
async function failParallelOpen(ctx: HeroControllerContext, session: OpeningSession) {
  const reconciliation = imageHeroHistory.reconcileLocation();
  const oldDetail = session.collapseRecord?.detailHref;
  if (oldDetail && reconciliation.href === normalizeHeroHref(oldDetail)) {
    await ctx.reverseOpening(session, true, session.collapseRecord ?? undefined);
    return;
  }
  await ctx.reverseOpening(session, true);
}

export async function reverseOpening(
  ctx: HeroControllerContext,
  session: OpeningSession,
  navigationHandled: boolean,
  restoreRecord?: HeroHistoryRecord,
) {
  if (session.reversing || !ctx.owns(session)) return;

  // Freeze any in-flight WAAPI pull-settle spring at its analytical pose BEFORE measuring so
  // `motion.measurePose()` sees the live pull offset and `settle()`'s `fill: 'both'` tracks
  // cannot compete with the reversal or later fire `pull.reset()` mid-flight.
  session.pull?.cancelSettle(true);

  // Measure before flipping any state; the pose must reflect what is on screen
  // at the instant of the interruption for the reverse to be continuous.
  const source = session.intent.source.isConnected
    ? session.intent.source
    : findThumbnail(session.snapshot.image.id, session.snapshot.sourceKey);
  const adoptedOwner = session.adoption?.owned ? session.adoption : null;
  const adoptedScrollTop = adoptedOwner ? adoptedOwner.route.scroller.scrollTop : 0;
  const activeStage = ctx.stage?.sessionId === session.id ? ctx.stage.nodes : (adoptedOwner?.stage ?? null);
  const stageScrollLeft = activeStage ? activeStage.scroller.scrollLeft : 0;
  const stageScrollTop = activeStage ? activeStage.scroller.scrollTop : 0;
  const disownPreread = adoptedOwner
    ? {
        scrollTop: adoptedScrollTop,
        scrollHeight: adoptedScrollTop > 0 ? adoptedOwner.route.content.scrollHeight : 0,
        stageScrollTop,
      }
    : undefined;
  const inputSource = session.adoption?.route.scroller ?? session.handoffRoute?.scroller;
  const inputSourceScroll = inputSource
    ? {
        left: inputSource.scrollLeft,
        top: inputSource === adoptedOwner?.route.scroller ? adoptedScrollTop : inputSource.scrollTop,
      }
    : undefined;
  // `disown()` aligns `stage.scroller.scrollTop` to `adoptedScrollTop`; pass the resulting offset
  // into `returnToGallery()` so `addDeltaSource` never forces a post-`reverse()` layout read.
  const postDisownStageScroll = activeStage
    ? { left: stageScrollLeft, top: adoptedOwner ? adoptedScrollTop : stageScrollTop }
    : undefined;
  const galleryPlane = getGalleryScrollPlane();
  const measurement =
    session.motion && source
      ? {
          destination: getGalleryLandingRect(source),
          plane: galleryPlane ?? undefined,
          pose: session.motion.measurePose(),
          /* The reversal's own reads, here with the rest: `releaseAdoption` below writes to
             the tree, and read inside `reverse` after it they forced a style pass between the
             Back and the reversed leg's first frame. */
          inputs: session.motion.readReverseInputs(),
        }
      : null;

  session.reversing = true;
  session.abort.abort();
  // The drag is folded into the pose just measured; the reverse owns the flyer's offset now.
  session.pull?.releaseOffset();

  const willReverse = Boolean(session.motion && measurement);
  /* A route shown early hands the screen back to the Stage so the reverse below turns one
     surface around, in the pose it was in. Skip rebuilding forward Stage tracks, skip reparenting
     to Stage when `reverse()` is about to move the flyer straight to `galleryPlane`, and defer
     `inert` on the sealed route past frame 1. */
  releaseAdoption(ctx, session, disownPreread, {
    resumeStageTracks: !willReverse,
    replantToStage: !(willReverse && Boolean(measurement?.plane)),
    deferInert: willReverse,
  });

  /* The reversed leg starts before anything else in this task. Its first frame needs the main
     thread once, to hand the new animations to the compositor, and every write queued in front
     of it — the history supersede, the phase publication and the React render it schedules,
     the lease disposal — used to sit between the finger lifting and that frame: measured
     ~120ms of a frozen picture at 4× CPU after a committed pull. The work below touches
     nothing the reverse reads. */
  const reversal =
    session.motion && measurement
      ? session.motion.reverse(measurement.destination, measurement.plane, measurement.pose, measurement.inputs)
      : null;
  // Caught, not dropped: `finished` rejects on cancel and the await below is later.
  reversal?.catch(() => undefined);
  session.reverseTurn = {
    landed: reversal ?? Promise.resolve(),
    navigationHandled,
  };

  if (session.handoffRoute) {
    if (session.handoffVisual) {
      session.shared.release(session.handoffVisual);
      session.handoffVisual = null;
    }
    ctx.routes.seal(session.handoffRoute, session.owner, { deferInert: willReverse });
    session.handoffRoute = null;
  }

  const expectedBackground = normalizeHeroHref(backgroundHref(session.intent.background!));
  const currentHref = currentHeroHref();
  const currentRole = imageHeroHistory.currentRole();
  if (
    session.provisionalClaimed &&
    session.routeNavigationStarted &&
    navigationHandled &&
    currentRole !== 'base' &&
    currentRole !== 'guard' &&
    (currentHref === expectedBackground || currentHref === session.record.detailHref)
  ) {
    // Supersede the still-pending App Router replace immediately (after popstate dispatch when
    // triggered from our priority `popstate` listener so Next's trailing restore cannot drop it).
    const replaceHref = backgroundHref(session.intent.background!);
    imageHeroHistory.runAfterPopDispatch(() => {
      if (ctx.foreground === session && session.reversing) {
        session.intent.navigation.replace(replaceHref);
      }
    });
  }

  if (galleryPlane) {
    session.scrollBridge?.returnToGallery(
      galleryPlane.scroller,
      { left: galleryPlane.scrollLeft, top: galleryPlane.scrollTop },
      inputSource,
      inputSourceScroll,
      postDisownStageScroll,
    );
  }
  ctx.setPhase('reversing', session, session.intent.background!);
  session.shared.dispose();

  try {
    if (reversal) await reversal;
  } catch {
    // A canceled reverse still proceeds through deterministic cleanup.
  }
  if (ctx.foreground !== session) return;

  const onBackground = restoreRecord
    ? false
    : await returnToBackground(ctx, session, navigationHandled, () => ctx.foreground === session);
  if (ctx.foreground !== session) return;

  // An unclaimed touch still holds its flyer. A managed return can settle the pixels while
  // its input lease keeps carrying that finger independently of the old Stage.
  const continuity = session.scrollContinuity;
  const preserveInput = Boolean(onBackground && continuity?.canCompleteReturn);
  const released = preserveInput || (await waitForHeroInputRelease(ctx.lifecycleAbort.signal));
  if (!released || ctx.foreground !== session) return;

  ctx.concealRetainedStage(session.id);
  ctx.teardownSession(session, { preserveInput });

  const recordToRestore =
    restoreRecord ??
    (session.collapseRecord && currentHeroHref() === session.collapseRecord.detailHref ? session.collapseRecord : null);
  if (recordToRestore) {
    await restorePreviousDetail(ctx, session, recordToRestore);
    return;
  }

  if (ctx.foreground === session) ctx.foreground = null;
  if (onBackground) ctx.setPhase('gallery-idle', null, null, null, EMPTY_STAGE);
  else ctx.reconcileIdleLocation(true, EMPTY_STAGE);

  const pending = ctx.pendingOpen;
  ctx.pendingOpen = null;
  if (!pending) return;
  /* Wait for the gallery to be idle rather than testing once: the queued tap
     used to be dropped whenever a single-shot condition happened not to hold
     (background not reached, commit window missed, idle not current). */
  if (!onBackground) {
    ctx.queuePendingOpen(pending, ctx.waitForGalleryIdle());
    return;
  }
  ctx.queuePendingOpen(pending, ctx.waitForRouterCommit(backgroundHref(session.intent.background!)));
}

/**
 * Walk history back to the gallery. Which traversal applies depends on how far
 * the open actually got before it was interrupted, so each fallback is tried
 * in turn until one confirms we are standing on the background entry.
 */
export async function returnToBackground(
  ctx: HeroControllerContext,
  session: OpeningSession,
  navigationHandled: boolean,
  current: () => boolean = () => true,
) {
  // Wait for any in-flight predecessor or parallel-collapse transaction before inspecting location.
  if (session.predecessor && !session.routeNavigationStarted) {
    await session.predecessor.unwind.catch(() => false);
    if (!current()) return false;
  }
  if (session.collapsePromise && !session.routeNavigationStarted) {
    await session.collapsePromise.catch(() => false);
    if (!current()) return false;
  }

  let onBackground = session.backgroundRecovery
    ? (await session.backgroundRecovery) && ctx.isRecordBackground(session.record)
    : ctx.isRecordBackground(session.record);
  if (!current()) return false;

  // Recovery ran but did not land: re-check exact location before falling back to a URL replace.
  if (!onBackground && session.backgroundRecovery) {
    onBackground = ctx.isRecordBackground(session.record);
    if (!onBackground) {
      const href = backgroundHref(session.intent.background!);
      session.intent.navigation.replace(href);
      onBackground = await ctx.waitForRouterCommit(href);
      if (!current()) return false;
    }
  }

  if (!onBackground) {
    if (session.predecessor?.record && !session.provisionalClaimed && !session.routeNavigationStarted) {
      // Never claimed B: collapse the predecessor's remaining ladder directly to the gallery.
      onBackground = await imageHeroHistory.ensureBackground(session.predecessor.record, current);
      if (onBackground) imageHeroHistory.forget(session.predecessor.record);
    } else if (session.collapseRecord && !session.provisionalClaimed && !session.routeNavigationStarted) {
      // Never claimed B: collapse the superseded detail's remaining ladder to the gallery.
      onBackground = await imageHeroHistory.ensureBackground(session.collapseRecord, current);
      if (onBackground) imageHeroHistory.forget(session.collapseRecord);
    } else if (navigationHandled && session.provisionalClaimed) {
      // The browser moved us; collapse whatever ladder we managed to build.
      onBackground = await imageHeroHistory.ensureBackground(session.record, current);
    } else if (!navigationHandled && session.routeNavigationStarted) {
      // We moved ourselves and must undo it.
      onBackground =
        session.historyRestore || session.provisionalClaimed
          ? await imageHeroHistory.ensureBackground(session.record, current)
          : await imageHeroHistory.returnUnmarkedToBackground(
              session.intent.background!,
              session.record.token,
              current,
            );
    } else if (!navigationHandled && session.provisionalClaimed) {
      // Reversed before its deferred push (`runOpening`): only the barrier to take down.
      onBackground = await imageHeroHistory.ensureBackground(session.record, current);
    } else if (session.provisionalClaimed && imageHeroHistory.overshotBackground?.(session.record)) {
      onBackground = await imageHeroHistory.ensureBackground(session.record, current);
    }
  }
  return onBackground;
}

/** A parallel open failed: put the detail view it was replacing back. */
async function restorePreviousDetail(ctx: HeroControllerContext, session: OpeningSession, record: HeroHistoryRecord) {
  const route = session.previousRoute?.overlay.isConnected
    ? session.previousRoute
    : ctx.routes.findByImage(record.imageId, currentHeroHref());
  route?.pull?.reset();

  const restored = await ctx.restoreGuardStrict(record);
  if (ctx.foreground !== session) return;

  ctx.foreground = null;
  ctx.pendingOpen = null;

  if (!restored) {
    if (route) ctx.routes.seal(route, ctx.routes.idleOwner);
    ctx.reconcileIdleLocation(true, EMPTY_STAGE);
    return;
  }
  if (route) {
    if (session.previousRouteScroll) {
      route.scroller.scrollLeft = session.previousRouteScroll.left;
      route.scroller.scrollTop = session.previousRouteScroll.top;
    }
    ctx.routes.reveal(route, route.sealOwner);
  }
  ctx.detailRecord = record;
  ctx.currentSnapshot = record.snapshot;
  ctx.setPhase('detail-idle', null, record.background, record.imageId, EMPTY_STAGE);
  ctx.backgroundScroll.remember();
}

'use client';

import { isImeEvent } from '@/lib/ime';
import { armOpen, disarmOpen, prepareArmedFlight } from './armedOpen';
import { BackgroundScrollMemory } from './backgroundScroll';
import {
  abandonClosing,
  abandonToCollapse,
  bindRouteDismiss,
  cancelReplayShieldTap,
  cancelRevealFocus,
  disposeRetiring,
  prepareReturnClosePlan,
  releaseReturnedScroll,
  resolveClosing,
  resumeClosing,
  retainReturnInput,
  retireClosing,
  revealInList,
  reverseClosing,
  startClosing,
} from './closingFlow';
import {
  HERO_BACKGROUND_SELECTOR,
  HERO_INPUT_TRANSFER_MAX_MS,
  HERO_INPUT_TRANSFER_QUIET_MS,
  HERO_ROUTE_TIMEOUT_MS,
  SNAPSHOT_TTL,
} from './constants';
import {
  combineHeroLeases,
  getHeroBackgroundVisual,
  leaseAttribute,
  leaseHeroClosingFlightChrome,
  leaseInlineStyles,
  type DomLease,
} from './dom';
import {
  currentHeroHref,
  imageHeroHistory,
  normalizeHeroHref,
  type HeroHistoryNavigation,
  type HeroHistoryRecord,
} from './history';
import {
  currentDetailRecord,
  handleHistoryNavigation,
  isRecordBackground,
  observeRoute,
  reconcileIdleLocation,
  restoreGuardStrict,
  scheduleIdleRecovery,
  settleDetailSurface,
} from './historyReconcile';
import {
  hasActiveHeroInput,
  initializeHeroInput,
  isHeroInteractionQuiet,
  subscribeHeroInteraction,
  subscribeHeroViewportInvalidation,
  waitForHeroInteractionQuiet,
  type HeroInteractionQuietResult,
} from './input';
import { warmHeroDetailFinalFrame } from './frameCache';
import {
  clearInactiveHeroBackground,
  currentHeroMotionKey,
  scheduleDeferredHeroBackgroundRelease,
  type ClearHeroBackgroundOptions,
} from './motion';
import { guardRouteClicks, releaseAdoption } from './openingAdoption';
import {
  bindOpeningPullRecognizer,
  completeOpeningHandoff,
  resumeOpening,
  retargetReversing,
  reverseOpening,
  startOpening,
} from './openingFlow';
import { heroProbeMark } from './probe';
import { HeroRouteRegistry, type HeroRoute } from './routes';
import { bindImageHeroEngine, getImageHeroRuntime, publishImageHeroRuntime } from './runtime';
import { heroFrameScheduler } from './scheduler';
import type { HeroScrollContinuity } from './scroll';
import { HeroSignal, waitForFrame, waitForSignal, type Disposer } from './session';
import {
  backgroundHref,
  EMPTY_STAGE,
  setStageReady,
  type ArmedOpen,
  type ClosingSession,
  type HeroControllerContext,
  type HeroSession,
  type OpeningOptions,
  type OpeningSession,
  type PreparedClosePlan,
  type StageRegistration,
  type TeardownOptions,
  type ViewportMeasurement,
} from './sessionTypes';
import { DetailStepSync } from './stepSync';
import type {
  HeroCloseIntent,
  HeroControllerPhase,
  HeroDetailStepIntent,
  HeroNavigation,
  HeroOpenIntent,
  HeroRouteRegistration,
  HeroStageNodes,
  ImageHeroBackgroundLocation,
  ImageHeroCloseOutcome,
  ImageHeroRuntimeState,
  ImageHeroSnapshot,
  ImageHeroStageState,
} from './types';
import { handleViewportInvalidation, measureViewportDestination } from './viewportReaim';

/**
 * Owns every Hero transaction.
 *
 * At most one transaction is in the foreground; a superseded close may linger as
 * `retiring` so its flyer can fade under the new one. Each transaction runs as
 * an async flow that re-checks `owns()` after every await, so losing ownership
 * at any suspension point unwinds cleanly rather than racing the winner.
 *
 * Flow implementations live in cohesive sibling modules (`armedOpen`, `openingAdoption`,
 * `openingFlow`, `closingFlow`, `historyReconcile`, `viewportReaim`) operating against this
 * controller as `HeroControllerContext`.
 */
export class HeroController implements HeroControllerContext {
  private initialized = false;
  /** @internal */
  sessionSequence = 0;
  /** A press on a card mounted the Stage ahead of the click; see `armedOpen.ts`. */
  /** @internal */
  armed: ArmedOpen | null = null;
  /** @internal */
  readonly events = new HeroSignal();
  /** @internal */
  readonly routes = new HeroRouteRegistry(() => this.events.notify());
  /** @internal */
  stage: StageRegistration | null = null;
  /** @internal */
  readonly retainedStageVisuals = new Map<number, DomLease>();
  /** @internal */
  foreground: HeroSession | null = null;
  /** @internal */
  retiring: HeroSession | null = null;
  /** @internal */
  pendingOpen: HeroOpenIntent | null = null;
  /** `data-image-hero-leaving` on each detail surface a `back` leg is leaving. */
  private leavingLeases = new Map<HTMLElement, DomLease>();
  /** Direct `pointer-events: none` leases on leaving Stage scroller (`.pointer-events-auto`). */
  private leavingPointerLeases = new Map<HTMLElement, DomLease>();
  /** `data-image-hero-opening="true"` on registered overlays while `phase` starts with `opening`. */
  private openingLeases = new Map<HTMLElement, DomLease>();
  /** `data-image-hero-flight="true"` on registered overlays during active flights or armed Stages. */
  private flightLeases = new Map<HTMLElement, DomLease>();
  /** `data-image-hero-closing="true"` on `.os-slot-page` during `closing.flight`. */
  private closingLeases = new Map<HTMLElement, DomLease>();
  /** A close waiting for the list to bring its card into view (`startClosing`). */
  /** @internal */
  closePreparation: Promise<ImageHeroCloseOutcome> | null = null;
  /** A native stream may outlive the route and flight that handed it to the gallery. */
  /** @internal */
  returnedScroll: HeroScrollContinuity | null = null;
  /** The frame a card the list revealed is waiting in for the detail to leave (`focusRevealedCard`). */
  /** @internal */
  revealFocusFrame = 0;
  /** The frame a close-shield tap is waiting in for the gallery to become interactive (`replayShieldTap`). */
  /** @internal */
  replayShieldTapFrame = 0;
  /** @internal */
  detailRecord: HeroHistoryRecord | null = null;
  /** @internal */
  currentSnapshot: ImageHeroSnapshot | null = null;
  /** @internal */
  observedHref = '';
  /** Opens a retarget replaced, flying home on their own until they land (`retargetReversing`). */
  /** @internal */
  readonly retiringOpenings = new Set<OpeningSession>();
  /** @internal */
  router: HeroNavigation | null = null;
  private releaseHistory: Disposer | null = null;
  private releaseInteraction: Disposer | null = null;
  private releaseViewport: Disposer | null = null;
  /** @internal */
  readonly viewportFrameOwner = {};
  /** @internal */
  lifecycleAbort = new AbortController();
  /** @internal */
  readonly backgroundScroll = new BackgroundScrollMemory(() => this.runtime.phase === 'detail-idle');
  /** @internal */
  idleRecovery: Promise<void> | null = null;
  private cancelPendingFinalWarm: (() => void) | null = null;
  private cancelPendingCloseLayerWarm: (() => void) | null = null;
  private preparedClosePlan: PreparedClosePlan | null = null;
  private disposePreparedClosePlanListeners: (() => void) | null = null;
  private closeReadyLeases = new Map<HTMLElement, DomLease>();
  /** @internal */
  readonly stepSync = new DetailStepSync({
    canStart: (fromId) =>
      !this.foreground &&
      !this.closePreparation &&
      this.runtime.phase === 'detail-idle' &&
      this.runtime.imageId === fromId,
    getDetailRecord: () => this.detailRecord,
    setDetailRecord: (record) => {
      this.detailRecord = record;
    },
    onStepRequested: (toId, snapshot) => {
      this.clearDetailFinalWarm();
      this.currentSnapshot = snapshot;
      this.setPhase('detail-idle', null, this.runtime.background, toId);
    },
    onHistorySynced: () => {
      this.backgroundScroll.remember();
    },
    onSettled: () => {
      if (!this.foreground) this.reconcileIdleLocation();
    },
    onFailed: () => {
      this.reconcileIdleLocation();
    },
    onStateChange: () => {
      this.events.notify();
    },
    restoreGuardStrict: (record) => this.restoreGuardStrict(record),
  });

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  initialize(router?: HeroNavigation) {
    if (router) this.router = router;
    if (this.initialized || typeof window === 'undefined') return;
    this.initialized = true;
    initializeHeroInput();
    this.observedHref = currentHeroHref();
    this.releaseHistory = imageHeroHistory.initialize(this.onHistoryNavigation);
    /* `this.events.notify()` and nothing else. The published runtime must not fold in
       `interactionQuiet` — no consumer reads it, and every quiet↔active transition would
       re-render all three `useSyncExternalStore` subscribers, one of which lands in the task
       immediately preceding a press. Internal waiters get the signal via `events`. */
    this.releaseInteraction = subscribeHeroInteraction(() => {
      this.events.notify();
    });
    this.releaseViewport = subscribeHeroViewportInvalidation(this.onViewportInvalidation);
    window.addEventListener('pagehide', this.handlePageHide);
    window.addEventListener('pageshow', this.handlePageShow);
    window.addEventListener('keydown', this.handleEscape);
    this.reconcileIdleLocation();
  }

  /** Test/HMR seam; production keeps one controller for the document's life. */
  destroy() {
    /* Never initialised (a server render evaluates this module too, and a development reload
       rebinds there): nothing was attached, and `window` may not exist. */
    if (!this.initialized || typeof window === 'undefined') return;
    this.resetAllActiveState();
    this.releaseHistory?.();
    this.releaseHistory = null;
    this.releaseInteraction?.();
    this.releaseInteraction = null;
    this.releaseViewport?.();
    this.releaseViewport = null;
    window.removeEventListener('pagehide', this.handlePageHide);
    window.removeEventListener('pageshow', this.handlePageShow);
    window.removeEventListener('keydown', this.handleEscape);
    this.initialized = false;
  }

  // -------------------------------------------------------------------------
  // Observable state
  // -------------------------------------------------------------------------

  /** The published state lives in `./runtime`, so the shell can read it without the engine. */
  get runtime() {
    return getImageHeroRuntime();
  }

  getOrigin(imageId: number) {
    const snapshot = this.currentSnapshot;
    if (!snapshot || snapshot.image.id !== imageId) return null;
    return Date.now() - snapshot.createdAt < SNAPSHOT_TTL ? snapshot : null;
  }

  isRunning() {
    return Boolean(this.foreground || this.stepSync.promise);
  }

  /** A flight (or a pull's settle into one) owns the screen — the one thing a step waits for. */
  hasForeground() {
    return Boolean(this.foreground);
  }

  /** Resolves once no flight owns the screen (a step's own history half does not count). */
  waitForFlightIdle(signal?: AbortSignal) {
    return waitForSignal(this.events, {
      signal,
      read: () => (this.foreground === null ? true : null),
    }).then(Boolean);
  }

  waitForIdle(signal?: AbortSignal) {
    return waitForSignal(this.events, {
      signal,
      read: () =>
        this.foreground === null &&
        this.stepSync.promise === null &&
        (this.runtime.phase === 'gallery-idle' || this.runtime.phase === 'detail-idle')
          ? true
          : null,
    }).then(Boolean);
  }

  /**
   * Once a transaction has handed off, ordinary scrolling must not hold detail
   * data behind the transition gate. The flight itself still waits on input
   * quiet; this only gates publication after the route is stable.
   */
  isPublicationQuiet() {
    return this.runtime.phase === 'detail-idle' || this.runtime.phase === 'gallery-idle';
  }

  /** Tag values and rich content wait for settlement; actions and the regular tag heading do not.
   *  See docs/hero.md#data-and-handoff. */
  isDetailBodyPublishable() {
    return !this.runtime.phase.startsWith('opening.');
  }

  isDetailDataPublishable(imageId: number, hasPublished = false) {
    if (this.runtime.phase === 'gallery-idle') return true;
    if (this.runtime.phase === 'detail-idle') return this.runtime.imageId === imageId;
    // When a provisional or stale record is already published, defer pushing refreshed counts
    // until the opening flight settles so mid-flight frames stay free of React commits.
    if (hasPublished && this.runtime.phase.startsWith('opening.')) return false;
    return (
      this.runtime.phase.startsWith('opening.') &&
      this.foreground?.kind === 'opening' &&
      this.foreground.snapshot.image.id === imageId
    );
  }

  // -------------------------------------------------------------------------
  // Registration
  // -------------------------------------------------------------------------

  registerStage(sessionId: number, nodes: HeroStageNodes) {
    if (this.runtime.stage.sessionId !== sessionId) return () => {};
    const registration = { sessionId, nodes };
    heroProbeMark('hx:t:stage-registered');
    this.stage = registration;
    const session = this.foreground;
    setStageReady(nodes, Boolean(session?.id === sessionId && session.motion));
    this.syncOverlayAttributes();
    this.syncLeaving();
    // Touch arm determinism: if the microtask fired before `<HeroStageActive />` mounted and
    // registered `this.stage`, finish building the held flight now that the Stage is live.
    if (this.armed?.id === sessionId && this.armed.prepareFrame === -1) {
      this.armed.prepareFrame = 0;
      prepareArmedFlight(this, sessionId);
    }
    this.events.notify();
    return () => {
      this.releaseRetainedStageVisual(sessionId);
      if (this.stage !== registration) return;
      this.stage = null;
      this.syncOverlayAttributes();
      this.syncLeaving();
      this.events.notify();
    };
  }

  /**
   * A detail surface. Its `href` is the detail URL the surface presents — `/pic/<id>` — not the
   * location at the moment it mounted: a step swaps the picture on the same surface while the
   * URL is rewritten behind it, and a surface keyed on a location it had already left was found
   * by nothing (`findByImage`) and sealed as a stranger.
   */
  registerRoute(registration: HeroRouteRegistration) {
    this.initialize();
    const route = this.routes.register(registration, normalizeHeroHref(`/pic/${registration.imageId}`));
    if (this.preparedClosePlan?.imageId === route.imageId) this.clearPreparedClosePlan();
    const releaseClicks = guardRouteClicks(this, route);

    const foreground = this.foreground;
    if (foreground) {
      // During an opening, `handoffOpening` reveals the newly mounted route once paintable
      // (or unmounts it on reversal): omit `inert` completely so neither the deferred timer
      // nor `opening.handoff`'s reveal triggers a 120-element `UpdateLayoutTree`.
      this.routes.seal(route, foreground.owner, { omitInert: foreground.kind === 'opening' });
    } else if (this.runtime.phase === 'detail-idle') {
      const activeId = this.runtime.imageId;
      if (activeId !== null && route.imageId !== activeId) {
        this.routes.seal(route, this.routes.idleOwner);
      }
    } else {
      this.routes.seal(route, this.routes.idleOwner);
    }
    let releaseMirror: Disposer | null = null;
    if (foreground?.kind === 'closing' && foreground.record.imageId === route.imageId) {
      route.scroller.scrollLeft = foreground.routeScroll.left;
      route.scroller.scrollTop = foreground.routeScroll.top;
      foreground.route = route;
      const detach = foreground.motion?.attachMirror(route.overlay, route.floatingBack);
      const shared = foreground.shared;
      const visual = foreground.visual;
      const targetSeal = this.routes.sealTarget(route);
      const chromeLease =
        typeof leaseHeroClosingFlightChrome === 'function' ? leaseHeroClosingFlightChrome(route.overlay) : null;
      const mirror = detach ? { release: detach } : null;
      if (mirror) shared.add(mirror);
      if (chromeLease) shared.add(chromeLease);
      visual.add(targetSeal);
      releaseMirror = () => {
        if (mirror) shared.release(mirror);
        if (chromeLease) shared.release(chromeLease);
        visual.release(targetSeal);
      };
      if (foreground.reversing) this.routes.reveal(route, foreground.owner);
    }
    this.syncOverlayAttributes();
    this.syncLeaving();
    this.events.notify();
    return () => {
      releaseClicks();
      releaseMirror?.();
      const owner = this.foreground;
      if (owner?.kind === 'opening' && owner.adoption?.route === route) releaseAdoption(this, owner);
      if (this.preparedClosePlan?.route === route) this.clearPreparedClosePlan();
      this.releaseCloseReadyFor(route.overlay, route.floatingBack);
      this.routes.unregister(route);
      this.syncOverlayAttributes();
      this.syncLeaving();
    };
  }

  updateRouteTarget(surfaceId: string, target: HTMLElement | null) {
    const route = this.routes.get(surfaceId);
    if (!route) return;
    if (this.preparedClosePlan?.route === route && target !== this.preparedClosePlan.target) {
      this.clearPreparedClosePlan();
    }
    this.routes.setTarget(route, target);
    this.events.notify();
  }

  markRouteResolvedWithoutMedia(surfaceId: string) {
    const route = this.routes.get(surfaceId);
    if (!route || route.resolvedWithoutMedia) return;
    if (this.preparedClosePlan?.route === route) this.clearPreparedClosePlan();
    route.resolvedWithoutMedia = true;
    this.events.notify();
  }

  markRoutePreviewPaintable(surfaceId: string, target?: HTMLElement | null) {
    const route = this.routes.get(surfaceId);
    if (!route) return;
    if (this.preparedClosePlan?.route === route) this.clearPreparedClosePlan();
    if (target) this.routes.setTarget(route, target);
    route.previewPaintable = true;
    route.overlay.dataset.imageHeroPreview = 'paintable';
    this.events.notify();
  }

  observeRoute(href: string) {
    if (normalizeHeroHref(href) !== this.observedHref) this.clearPreparedClosePlan();
    observeRoute(this, href);
  }

  // -------------------------------------------------------------------------
  // Intents
  // -------------------------------------------------------------------------

  armOpen(snapshot: ImageHeroSnapshot, source: HTMLElement, pointerType = 'touch') {
    return armOpen(this, snapshot, source, pointerType);
  }

  disarmOpen(id?: number) {
    disarmOpen(this, id);
  }

  requestOpen(intent: HeroOpenIntent) {
    heroProbeMark('hx:t:request');
    this.initialize();
    this.router = intent.navigation;
    if (!intent.snapshot.canAnimate || !intent.source.isConnected) return false;
    this.releaseReturnedScroll();
    this.foreground?.scrollContinuity?.stopReturnInput();

    if (this.stepSync.promise) {
      this.queuePendingOpen(intent, this.stepSync.promise);
      return true;
    }

    const active = this.foreground;
    if (
      active?.snapshot.image.id === intent.snapshot.image.id &&
      (!active.snapshot.sourceKey || active.snapshot.sourceKey === intent.snapshot.sourceKey)
    ) {
      if (active.kind === 'opening') {
        if (!active.reversing) return true;
        return resumeOpening(this, active, intent);
      }
      if (!active.reversing) void this.reverseClosing(active);
      return true;
    }

    const phase = this.runtime.phase;
    if (phase === 'opening.flight' || phase === 'opening.landed' || phase === 'opening.handoff') {
      const opening = this.foreground;
      if (opening?.kind === 'opening') {
        /* Another card while one is opening: not a gesture anyone makes on purpose — it is a
           stray second tap. It is consumed and the open in flight carries on; switching the
           picture mid-open (a retarget) was dropped as a behaviour. */
        if (!opening.reversing) return true;
        intent.background = opening.intent.background;
      }
      this.pendingOpen = intent;
      return true;
    }
    if (phase === 'reversing' || phase === 'recovering') {
      // The same duplicate can land mid-unwind; the queued intent already covers
      // it, so do not replace a pending open for this image with a second copy.
      if (this.pendingOpen?.snapshot.image.id === intent.snapshot.image.id) return true;
      if (this.runtime.background) intent.background = this.runtime.background;
      const reversing = this.foreground;
      if (
        phase === 'reversing' &&
        reversing?.kind === 'opening' &&
        intent.source.isConnected &&
        retargetReversing(this, reversing, intent)
      ) {
        return true;
      }
      this.pendingOpen = intent;
      return true;
    }
    if (phase === 'closing.flight') {
      const closing = this.foreground;
      if (closing?.kind !== 'closing') {
        this.pendingOpen = intent;
        return true;
      }
      // Hand the outgoing close's history record, route and scroll continuity to
      // the new open so B can start flying while A is still on screen.
      const collapseRecord = closing.record;
      const previousRoute = closing.route;
      const previousRouteScroll = closing.routeScroll;
      const scrollContinuity = closing.scrollContinuity;
      closing.scrollContinuity = null;
      intent.background = collapseRecord.background;
      retireClosing(this, closing);
      this.startOpening(intent, {
        collapseRecord,
        previousRoute,
        previousRouteScroll,
        scrollContinuity,
      });
      return true;
    }
    if (phase !== 'gallery-idle') return false;
    this.startOpening(intent);
    return true;
  }

  requestClose(intent: HeroCloseIntent): Promise<ImageHeroCloseOutcome> {
    this.initialize();
    this.router = intent.navigation;
    if (this.closePreparation) return this.closePreparation;
    if (this.stepSync.promise) {
      // The picture about to be on screen is the one that closes: finish the swap now, then let
      // the (brief) history rewrite land — now, not at the next idle slice — before measuring.
      this.stepSync.flushSwap();
      this.stepSync.openGate();
      const retry = () =>
        this.requestClose({
          ...intent,
          imageId: this.runtime.imageId ?? intent.imageId,
        });
      return this.stepSync.promise.then(retry, retry);
    }
    const foreground = this.foreground;
    if (foreground?.kind === 'opening') {
      void this.reverseOpening(foreground, false);
      return Promise.resolve('handled');
    }
    if (foreground?.kind === 'closing') {
      if (foreground.reversing) return this.resumeClosing(foreground).closePromise;
      return foreground.closePromise;
    }
    if (this.runtime.phase !== 'detail-idle') return Promise.resolve('handled');
    return this.startClosing(intent);
  }

  requestDetailStep(intent: HeroDetailStepIntent): Promise<boolean> | false {
    this.initialize();
    return this.stepSync.request(intent);
  }

  leaveOrphanLadder(): { background: string; collapsed: Promise<boolean> } | null {
    const marker = imageHeroHistory.currentMarker();
    if (!marker || imageHeroHistory.recordForToken(marker.token)) return null;
    return {
      background: backgroundHref(marker.background),
      collapsed: imageHeroHistory.collapseOrphanMarker(marker),
    };
  }

  settleDetailStep(imageId: number) {
    this.stepSync.settleSwap(imageId);
  }

  interrupt(navigationHandled = false) {
    const foreground = this.foreground;
    if (!foreground) return false;
    if (foreground.kind === 'opening') {
      void this.reverseOpening(foreground, navigationHandled);
    } else if (foreground.reversing) {
      this.resumeClosing(foreground);
    }
    return true;
  }

  bindRouteDismiss(surfaceId: string, canStart: () => boolean, navigation: HeroNavigation) {
    return bindRouteDismiss(this, surfaceId, canStart, navigation);
  }

  /** Back always means the gallery. Overlay Escape handlers get the event before this fallback. */
  private handleEscape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented || isImeEvent(event)) return;
    if (this.interrupt()) event.preventDefault();
  };

  // -------------------------------------------------------------------------
  // Flow delegation (`HeroControllerContext`)
  // -------------------------------------------------------------------------

  /** @internal */
  startOpening(intent: HeroOpenIntent, options?: OpeningOptions) {
    startOpening(this, intent, options);
  }

  /** @internal */
  reverseOpening(session: OpeningSession, navigationHandled: boolean, restoreRecord?: HeroHistoryRecord) {
    return reverseOpening(this, session, navigationHandled, restoreRecord);
  }

  /** @internal */
  completeOpeningHandoff(session: OpeningSession) {
    return completeOpeningHandoff(this, session);
  }

  /** @internal */
  bindOpeningPullRecognizer(session: OpeningSession, target: HTMLElement, scroller: HTMLElement, scrollTop?: number) {
    bindOpeningPullRecognizer(this, session, target, scroller, scrollTop);
  }

  /** @internal */
  startClosing(intent: HeroCloseIntent) {
    return startClosing(this, intent);
  }

  /** @internal */
  abandonToCollapse(session: ClosingSession) {
    return abandonToCollapse(this, session);
  }

  /** @internal */
  resumeClosing(previous: ClosingSession) {
    return resumeClosing(this, previous);
  }

  /** @internal */
  reverseClosing(session: ClosingSession) {
    return reverseClosing(this, session);
  }

  /** @internal */
  abandonClosing(session: ClosingSession) {
    abandonClosing(this, session);
  }

  /** @internal */
  disposeRetiring(session: HeroSession) {
    disposeRetiring(this, session);
  }

  /** @internal */
  resolveClosing(session: ClosingSession, outcome: ImageHeroCloseOutcome) {
    resolveClosing(session, outcome);
  }

  /** @internal */
  revealInList(imageId: number) {
    return revealInList(this, imageId);
  }

  /** @internal */
  cancelRevealFocus() {
    cancelRevealFocus(this);
  }

  /** @internal */
  cancelReplayShieldTap() {
    cancelReplayShieldTap(this);
  }

  /** @internal */
  retainReturnInput(scroll: HeroScrollContinuity | null) {
    retainReturnInput(this, scroll);
  }

  /** @internal */
  releaseReturnedScroll() {
    releaseReturnedScroll(this);
  }

  /** @internal */
  isRecordBackground(record: HeroHistoryRecord) {
    return isRecordBackground(record);
  }

  /** @internal */
  currentDetailRecord(imageId: number, stableOnly = false) {
    return currentDetailRecord(imageId, stableOnly);
  }

  /** @internal */
  restoreGuardStrict(record: HeroHistoryRecord, current?: () => boolean) {
    return restoreGuardStrict(record, current);
  }

  /** @internal */
  reconcileIdleLocation(repairGuard = true, stage?: ImageHeroStageState) {
    reconcileIdleLocation(this, repairGuard, stage);
  }

  /** @internal */
  settleDetailSurface() {
    settleDetailSurface(this);
  }

  /** @internal */
  scheduleIdleRecovery() {
    scheduleIdleRecovery(this);
  }

  /** @internal */
  handleViewportInvalidation(measured?: ViewportMeasurement | null) {
    handleViewportInvalidation(this, measured);
  }

  /** @internal */
  measureViewportDestination(session: HeroSession) {
    return measureViewportDestination(this, session);
  }

  private onHistoryNavigation = (navigation: HeroHistoryNavigation) => {
    const keepForClosingBack =
      !navigation.programmatic &&
      navigation.previous === 'guard' &&
      navigation.position === 'base' &&
      navigation.record !== null &&
      navigation.record.token === this.preparedClosePlan?.recordToken;
    if (!keepForClosingBack) this.clearPreparedClosePlan();
    handleHistoryNavigation(this, navigation);
  };

  private onViewportInvalidation = () => {
    this.clearPreparedClosePlan();
    this.handleViewportInvalidation();
  };

  // -------------------------------------------------------------------------
  // Page lifecycle & session teardown
  // -------------------------------------------------------------------------

  /**
   * Single deterministic session teardown shared across closing settlement, fallback collapse,
   * reversal cleanup, retirement, abandonment, and pagehide/destroy so no path drifts and leaks.
   */
  /** @internal */
  teardownSession(
    session: HeroSession,
    {
      abort = false,
      sealRoute,
      resetPull = false,
      preserveInput = false,
      clearBackground = true,
      resolveClose,
    }: TeardownOptions = {},
  ) {
    if (abort) session.abort.abort();
    const bgOptions: ClearHeroBackgroundOptions | null = typeof clearBackground === 'object' ? clearBackground : null;
    const keepBgWillChange = Boolean(bgOptions?.keepWillChange || bgOptions?.deferWillChangeRelease);
    if (session.kind === 'closing') {
      if (this.foreground === session && this.closingLeases.size > 0) {
        this.closingLeases.forEach((lease) => lease.release());
        this.closingLeases.clear();
      }
      if (sealRoute) this.routes.seal(session.route, sealRoute);
      if (resetPull) session.route.pull?.reset(!keepBgWillChange);
    }
    session.motion?.dispose(keepBgWillChange ? { keepBackgroundWillChange: true } : undefined);
    session.motion = null;
    const continuity = session.scrollContinuity;
    if (session.kind === 'opening') {
      session.scrollBridge?.release({ preserveInput });
    }
    if (preserveInput) this.retainReturnInput(continuity);
    else continuity?.release();
    session.scrollContinuity = null;
    session.shared.dispose();
    session.visual.dispose();
    if (clearBackground) this.clearBackgroundVisual(bgOptions ?? undefined);
    if (session.kind === 'closing' && resolveClose) this.resolveClosing(session, resolveClose);
  }

  /** Deterministically tear down every active session, timer, rAF, and lease (pagehide / destroy). */
  private resetAllActiveState() {
    this.disarmOpen();
    this.clearDetailFinalWarm();
    this.cancelRevealFocus();
    this.cancelReplayShieldTap();
    this.backgroundScroll.dispose();
    this.releaseReturnedScroll();
    this.lifecycleAbort.abort();
    const foreground = this.foreground;
    if (foreground) {
      this.teardownSession(foreground, {
        abort: true,
        clearBackground: false,
        resolveClose: 'handled',
      });
    }
    if (this.retiring) this.disposeRetiring(this.retiring);
    for (const retiringOpening of [...this.retiringOpenings]) {
      this.retiringOpenings.delete(retiringOpening);
      this.teardownSession(retiringOpening, { abort: true, clearBackground: false });
    }
    this.retainedStageVisuals.forEach((visual) => visual.release());
    this.retainedStageVisuals.clear();
    this.leavingLeases.forEach((lease) => lease.release());
    this.leavingLeases.clear();
    this.leavingPointerLeases.forEach((lease) => lease.release());
    this.leavingPointerLeases.clear();
    this.openingLeases.forEach((lease) => lease.release());
    this.openingLeases.clear();
    this.flightLeases.forEach((lease) => lease.release());
    this.flightLeases.clear();
    this.closingLeases.forEach((lease) => lease.release());
    this.closingLeases.clear();
    this.releaseAllCloseReady();
    if (typeof this.routes.values === 'function') {
      for (const route of this.routes.values()) route.pull?.reset();
    }

    this.foreground = null;
    this.stage = null;
    this.stepSync.dispose();
    this.closePreparation = null;
    this.pendingOpen = null;
    this.setPhase('gallery-idle', null, null, null, EMPTY_STAGE);
    heroFrameScheduler.cancel(this.viewportFrameOwner);
    heroFrameScheduler.dispose();
    this.clearBackgroundVisual();
  }

  private handlePageHide = () => {
    this.resetAllActiveState();
  };

  private handlePageShow = (event: PageTransitionEvent) => {
    if (!event.persisted) return;
    this.lifecycleAbort = new AbortController();
    initializeHeroInput();
    this.observedHref = currentHeroHref();
    imageHeroHistory.reconcileLocation?.();
    this.reconcileIdleLocation();
  };

  // -------------------------------------------------------------------------
  // Shared helpers
  // -------------------------------------------------------------------------

  /** @internal */
  owns(session: HeroSession) {
    return this.foreground === session && !session.retired && !session.reversing;
  }

  /** @internal */
  findOpeningRoute(session: OpeningSession, requirePreview: boolean) {
    return this.routes.findForSession(session.snapshot.image.id, session.record.detailHref, {
      floor: session.routeFloor,
      requirePreview,
      allowExisting: session.allowExistingRoute,
    });
  }

  /** @internal */
  clearBackgroundVisual(options?: ClearHeroBackgroundOptions) {
    clearInactiveHeroBackground(getHeroBackgroundVisual(), options);
  }

  private releaseCloseReadyFor(...nodes: Array<HTMLElement | null | undefined>) {
    for (const node of nodes) {
      if (!node) continue;
      const lease = this.closeReadyLeases.get(node);
      if (!lease) continue;
      this.closeReadyLeases.delete(node);
      lease.release();
    }
  }

  private releaseAllCloseReady() {
    this.closeReadyLeases.forEach((lease) => lease.release());
    this.closeReadyLeases.clear();
  }

  /** @internal */
  clearPreparedClosePlan() {
    this.preparedClosePlan = null;
    const dispose = this.disposePreparedClosePlanListeners;
    this.disposePreparedClosePlanListeners = null;
    dispose?.();
  }

  private cachePreparedClosePlan(plan: PreparedClosePlan | null) {
    this.clearPreparedClosePlan();
    if (!plan) return;
    const invalidate = () => this.clearPreparedClosePlan();
    const listeners: Array<() => void> = [];
    const listen = (
      target:
        | {
            addEventListener?: EventTarget['addEventListener'];
            removeEventListener?: EventTarget['removeEventListener'];
          }
        | null
        | undefined,
      type: string,
    ) => {
      if (!target || typeof target.addEventListener !== 'function') return;
      target.addEventListener(type, invalidate, { passive: true });
      listeners.push(() => target.removeEventListener?.(type, invalidate));
    };
    const routeScroller = plan.route.scroller;
    const planeScroller = plan.plane.scroller;
    listen(routeScroller, 'scroll');
    if (planeScroller !== routeScroller) listen(planeScroller, 'scroll');
    if (typeof window !== 'undefined') {
      listen(window, 'resize');
      listen(window.visualViewport, 'resize');
    }
    this.preparedClosePlan = plan;
    this.disposePreparedClosePlanListeners = () => {
      for (const remove of listeners) remove();
    };
  }

  /** @internal */
  takePreparedClosePlan(imageId: number, route: HeroRoute, record: HeroHistoryRecord): PreparedClosePlan | null {
    const plan = this.preparedClosePlan;
    this.clearPreparedClosePlan();
    if (!plan || typeof currentHeroMotionKey !== 'function') return null;
    if (
      plan.imageId !== imageId ||
      plan.route !== route ||
      plan.recordToken !== record.token ||
      plan.recordDetailHref !== record.detailHref ||
      plan.sourceKey !== (record.snapshot.sourceKey ?? null) ||
      plan.choreography !== 'container' ||
      plan.motionKey !== currentHeroMotionKey() ||
      !plan.thumbnail.isConnected ||
      !plan.route.overlay.isConnected ||
      !plan.target.isConnected ||
      plan.route.target !== plan.target ||
      !plan.plane.anchor.isConnected ||
      !plan.plane.scroller.isConnected ||
      (plan.background !== null && !plan.background.isConnected) ||
      plan.route.floatingBack !== plan.floatingBack ||
      (plan.floatingBack !== null && !plan.floatingBack.isConnected) ||
      plan.route.pull?.isActive
    ) {
      return null;
    }
    return plan;
  }

  /** @internal */
  clearDetailFinalWarm() {
    this.cancelPendingFinalWarm?.();
    this.cancelPendingFinalWarm = null;
    this.cancelPendingCloseLayerWarm?.();
    this.cancelPendingCloseLayerWarm = null;
    this.clearPreparedClosePlan();
  }

  /** @internal */
  scheduleDetailFinalWarm(
    route:
      | HeroRoute
      | {
          imageId: number;
          target: HTMLElement | null;
          overlay?: HTMLElement;
          floatingBack?: HTMLElement | null;
        }
      | null,
  ) {
    this.clearDetailFinalWarm();
    if (!route) return;
    const settledImageId = route.imageId;
    const stillSettled = () =>
      this.runtime.phase === 'detail-idle' &&
      this.runtime.imageId === settledImageId &&
      !this.foreground &&
      !this.stepSync.isBusy;
    if (route.target && typeof warmHeroDetailFinalFrame === 'function') {
      this.cancelPendingFinalWarm = warmHeroDetailFinalFrame(route.target, stillSettled);
    }
    const overlay = route.overlay;
    if (overlay) {
      const floatingBack = route.floatingBack ?? null;
      let cancelled = false;
      let frame = 0;
      let idleId = 0;
      let timerId = 0;
      let remaining = 4;
      const cleanup = () => {
        cancelled = true;
        if (frame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
        if (idleId && typeof window !== 'undefined' && typeof window.cancelIdleCallback === 'function') {
          window.cancelIdleCallback(idleId);
        }
        if (timerId) window.clearTimeout(timerId);
        frame = 0;
        idleId = 0;
        timerId = 0;
      };
      const commit = () => {
        idleId = 0;
        timerId = 0;
        if (cancelled || !stillSettled() || !overlay.isConnected) return;
        // Read geometry and precompute return keyframes BEFORE writing `data-image-hero-close-ready`
        // so the idle slice never flushes its own `will-change` mutation.
        if (
          typeof prepareReturnClosePlan === 'function' &&
          'scroller' in route &&
          route.scroller &&
          route.target?.isConnected &&
          !route.pull?.isActive
        ) {
          const record = this.currentDetailRecord(settledImageId, true);
          if (record) this.cachePreparedClosePlan(prepareReturnClosePlan(route, record));
        }
        const wanted = new Set<HTMLElement>([overlay]);
        if (floatingBack?.isConnected) wanted.add(floatingBack);
        this.syncLeaseAttributeSet(this.closeReadyLeases, 'data-image-hero-close-ready', '', wanted);
      };
      const scheduleIdle = () => {
        if (cancelled) return;
        if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
          idleId = window.requestIdleCallback(commit, { timeout: 200 });
        } else if (typeof window !== 'undefined') {
          timerId = window.setTimeout(commit, 0);
        } else {
          commit();
        }
      };
      const stepFrame = () => {
        frame = 0;
        if (cancelled) return;
        if (!stillSettled()) return;
        remaining -= 1;
        if (remaining > 0 && typeof requestAnimationFrame === 'function') {
          frame = requestAnimationFrame(stepFrame);
          return;
        }
        scheduleIdle();
      };
      if (typeof requestAnimationFrame === 'function') {
        frame = requestAnimationFrame(stepFrame);
      } else {
        scheduleIdle();
      }
      this.cancelPendingCloseLayerWarm = cleanup;
    }
  }

  private releaseRetainedStageVisual(sessionId: number) {
    const visual = this.retainedStageVisuals.get(sessionId);
    if (!visual) return;
    this.retainedStageVisuals.delete(sessionId);
    visual.release();
  }

  /** Keep a departing Stage hidden and out of hit testing until React removes it. */
  /** @internal */
  concealRetainedStage(sessionId: number) {
    const stage = this.stage?.sessionId === sessionId ? this.stage.nodes : null;
    if (!stage) return;
    setStageReady(stage, false);
    const shield = combineHeroLeases(
      leaseInlineStyles(stage.overlay, { pointerEvents: 'none' }),
      leaseInlineStyles(stage.scroller, { pointerEvents: 'none' }),
    );
    this.retainedStageVisuals.get(sessionId)?.release();
    this.retainedStageVisuals.set(sessionId, shield);
  }

  /** Resolves as soon as nothing is flying and the gallery is the live view. */
  /** @internal */
  waitForGalleryIdle() {
    return waitForSignal(this.events, {
      timeout: HERO_ROUTE_TIMEOUT_MS,
      read: () =>
        this.lifecycleAbort.signal.aborted
          ? false
          : !this.foreground && this.runtime.phase === 'gallery-idle'
            ? true
            : null,
    });
  }

  /** @internal */
  queuePendingOpen(intent: HeroOpenIntent, gate: Promise<unknown>) {
    this.pendingOpen = intent;
    void gate
      .then(
        () => undefined,
        () => undefined,
      )
      .then(async () => {
        if (this.pendingOpen !== intent) return;
        /* The gate opening is not the same as the gallery being ready: a route commit can
           land a frame before the unwind finishes releasing the foreground, and a queued tap
           discarded there is a tap that did nothing. Wait the rest of the way out. */
        if (this.runtime.phase !== 'gallery-idle' || this.foreground) {
          if (!(await this.waitForGalleryIdle())) {
            if (this.pendingOpen === intent) this.pendingOpen = null;
            return;
          }
        }
        if (this.pendingOpen !== intent) return;
        this.pendingOpen = null;
        if (!intent.source.isConnected) return;
        this.startOpening(intent);
      });
  }

  /**
   * Wait until the browser has genuinely stopped delivering input to the old
   * scroller, then confirm across a frame. A wheel stream stays latched to its
   * original receiver, so releasing early makes the rest of that stream vanish.
   */
  /** @internal */
  async waitForInputTransfer(session: HeroSession, sync?: () => void) {
    const lifecycleSignal = this.lifecycleAbort.signal;
    const deadline = performance.now() + HERO_INPUT_TRANSFER_MAX_MS;
    while (this.owns(session)) {
      if (session.abort.signal.aborted || lifecycleSignal.aborted) return false;
      if (performance.now() >= deadline) return true;
      const continuity = session.scrollContinuity;
      if (session.kind === 'closing' && continuity?.canCompleteReturn) return true;
      // Only the OLD receiver needs a quiet window. Fresh input on the visible receiver
      // proves the browser has retargeted; waiting for that new scroll to stop held a close
      // open for two full timeout budgets and withheld detail content after an open.
      const waitAbort = new AbortController();
      const abortWait = () => waitAbort.abort();
      const signals = [session.abort.signal, lifecycleSignal];
      signals.forEach((signal) => signal.addEventListener('abort', abortWait, { once: true }));
      if (signals.some((signal) => signal.aborted)) abortWait();
      let outcome: HeroInteractionQuietResult | 'native';
      try {
        const quiet = waitForHeroInteractionQuiet(
          waitAbort.signal,
          HERO_INPUT_TRANSFER_QUIET_MS,
          deadline - performance.now(),
        );
        outcome = await (continuity
          ? Promise.race([
              quiet,
              continuity.waitForNativeInput(waitAbort.signal).then((transferred) =>
                // A released receiver did not receive native input. Keep the same quiet
                // wait: repeatedly racing an already-released receiver would spin here.
                transferred ? ('native' as const) : quiet,
              ),
            ])
          : quiet);
      } finally {
        waitAbort.abort();
        signals.forEach((signal) => signal.removeEventListener('abort', abortWait));
      }
      if (!this.owns(session) || session.abort.signal.aborted || lifecycleSignal.aborted || outcome === 'aborted') {
        return false;
      }
      if (outcome === 'expired') return true;
      sync?.();
      const frameConfirmed = await waitForFrame([session.abort.signal, lifecycleSignal], HERO_ROUTE_TIMEOUT_MS);
      if (!this.owns(session) || session.abort.signal.aborted || lifecycleSignal.aborted) return false;
      // Hidden documents can suspend rAF after input has already transferred. The frame
      // timeout is a completed handoff budget too, not permission to abandon a live session.
      if (!frameConfirmed) return true;
      if (continuity?.hasNativeInput || (isHeroInteractionQuiet() && !hasActiveHeroInput())) return true;
    }
    return false;
  }

  /** Resolve once the App Router has actually painted the expected location. */
  /** @internal */
  async waitForRouterCommit(expectedHref: string, signal?: AbortSignal, waitForPaint = false) {
    const expected = normalizeHeroHref(expectedHref);
    const lifecycleSignal = this.lifecycleAbort.signal;
    if (lifecycleSignal.aborted || signal?.aborted) return false;
    // `observeRoute` fires from React's post-commit `useEffect`; if the location already
    // committed before we entered, skip waiting for extra animation frames unless the caller
    // just triggered a history unmount (`waitForPaint`) that should finish painting before
    // `teardownSession` + `setPhase('gallery-idle')` runs.
    if (this.observedHref !== expected) {
      const observed = await waitForSignal(this.events, {
        signal,
        timeout: HERO_ROUTE_TIMEOUT_MS,
        read: () => (lifecycleSignal.aborted ? false : this.observedHref === expected ? true : null),
      });
      if (observed !== true || lifecycleSignal.aborted) return false;
    } else if (!waitForPaint) {
      return true;
    }
    // One frame (+ post-paint macrotask when `waitForPaint` is set) so the route unmount's
    // `BeginMainFrame` commits separately from `teardownSession` + `gallery-idle`. Hidden tabs
    // suspend rAF: a frame timeout while already committed is not a commit failure.
    const signals = signal ? [signal, lifecycleSignal] : [lifecycleSignal];
    const framed = await waitForFrame(signals, HERO_ROUTE_TIMEOUT_MS);
    if (waitForPaint && framed && !lifecycleSignal.aborted && !signal?.aborted) {
      await new Promise<void>((resolve) => {
        let done = false;
        let timer = 0;
        const finish = () => {
          if (done) return;
          done = true;
          if (timer) window.clearTimeout(timer);
          signals.forEach((s) => s.removeEventListener('abort', finish));
          resolve();
        };
        signals.forEach((s) => s.addEventListener('abort', finish, { once: true }));
        timer = window.setTimeout(finish, 0);
      });
    }
    return !lifecycleSignal.aborted && !signal?.aborted && this.observedHref === expected;
  }

  // -------------------------------------------------------------------------
  // Runtime publication & scoped overlay attributes
  // -------------------------------------------------------------------------

  /** @internal */
  exposeGallery(session: HeroSession) {
    if (!this.owns(session) || this.runtime.phase !== 'closing.flight' || this.runtime.galleryExposed) return;
    if (session.kind === 'closing') {
      session.applyRouteInert?.();
      session.applyRouteInert = null;
    }
    this.updateRuntime({ galleryExposed: true });
    this.syncLeaving();
  }

  /** @internal */
  setPhase(
    phase: HeroControllerPhase,
    session: HeroSession | null,
    background: ImageHeroBackgroundLocation | null,
    imageId = session?.snapshot.image.id ?? null,
    stage?: ImageHeroStageState,
  ) {
    const direction = phase.startsWith('opening')
      ? 'forward'
      : phase === 'closing.flight'
        ? 'back'
        : phase === 'reversing'
          ? session?.kind === 'closing'
            ? 'forward'
            : 'back'
          : null;
    const patch: Partial<ImageHeroRuntimeState> = {
      phase,
      direction,
      sessionId: session?.id ?? null,
      imageId,
      background,
      // Only a close holds the gallery back, and only until its flight is running.
      galleryExposed: phase !== 'closing.flight',
    };
    if (stage !== undefined) patch.stage = stage;
    if (typeof document !== 'undefined') {
      const root = document.documentElement;
      if (direction) root.dataset.imageHeroTransition = direction;
      else delete root.dataset.imageHeroTransition;
      root.dataset.imageHeroState = phase;
    }
    if (
      this.preparedClosePlan &&
      (phase !== 'detail-idle' || session !== null || this.preparedClosePlan.imageId !== imageId)
    ) {
      this.clearPreparedClosePlan();
    }
    this.updateRuntime(patch);
    heroProbeMark(`hero-phase:${phase}`);
    this.syncOverlayAttributes();
    this.syncLeaving();
    if (phase === 'detail-idle' && !session) this.settleDetailSurface();
    else if (phase === 'gallery-idle' && !session) {
      this.clearDetailFinalWarm();
      this.releaseAllCloseReady();
      scheduleDeferredHeroBackgroundRelease?.(getHeroBackgroundVisual());
    } else if (phase === 'recovering' && !session) this.scheduleIdleRecovery();
    this.events.notify();
  }

  private syncLeaseAttributeSet(
    leases: Map<HTMLElement, DomLease>,
    attribute: string,
    value: string,
    wanted: Set<HTMLElement>,
  ) {
    if (wanted.size === 0 && leases.size === 0) return;
    leases.forEach((lease, node) => {
      if (wanted.has(node)) return;
      lease.release();
      leases.delete(node);
    });
    wanted.forEach((node) => {
      if (!leases.has(node)) {
        leases.set(node, leaseAttribute(node, attribute, value));
      }
    });
  }

  /**
   * Mirror opening/flight state directly onto registered `[data-image-detail-overlay]` nodes so
   * Hero CSS rules stay scoped to the overlay subtree instead of invalidating `<html>` across the
   * gallery on every phase change.
   */
  /** @internal */
  syncOverlayAttributes() {
    if (typeof document === 'undefined') return;
    const isOpening = this.runtime.phase.startsWith('opening');
    const isFlight = this.runtime.direction !== null;
    const stageArmed = Boolean(
      this.runtime.phase === 'gallery-idle' &&
      this.stage &&
      (this.runtime.stage.phase === 'armed' || this.armed?.id === this.stage.sessionId),
    );
    const openingWanted = new Set<HTMLElement>();
    const flightWanted = new Set<HTMLElement>();
    if (isOpening || isFlight || stageArmed) {
      if (this.stage) {
        if (isOpening) openingWanted.add(this.stage.nodes.overlay);
        if (isFlight || stageArmed) flightWanted.add(this.stage.nodes.overlay);
      }
      if ((isOpening || isFlight) && typeof this.routes.values === 'function') {
        for (const route of this.routes.values()) {
          if (isOpening) openingWanted.add(route.overlay);
          if (isFlight) flightWanted.add(route.overlay);
        }
      }
    }
    this.syncLeaseAttributeSet(this.openingLeases, 'data-image-hero-opening', 'true', openingWanted);
    this.syncLeaseAttributeSet(this.flightLeases, 'data-image-hero-flight', 'true', flightWanted);
    const isClosing = this.runtime.phase === 'closing.flight';
    if (isClosing || this.closingLeases.size > 0) {
      const closingWanted = new Set<HTMLElement>();
      if (isClosing) {
        const bgVisual = getHeroBackgroundVisual();
        const bgParent = bgVisual?.parentElement ?? null;
        const main =
          bgParent && typeof bgParent.matches === 'function' && bgParent.matches(HERO_BACKGROUND_SELECTOR)
            ? bgParent
            : typeof document.querySelector === 'function'
              ? document.querySelector<HTMLElement>(HERO_BACKGROUND_SELECTOR)
              : null;
        if (main) {
          const slot = main.parentElement;
          if (slot?.classList?.contains('os-slot-page')) closingWanted.add(slot);
        }
      }
      this.syncLeaseAttributeSet(this.closingLeases, 'data-image-hero-closing', 'true', closingWanted);
    }
  }

  private syncLeasePointerNoneSet(leases: Map<HTMLElement, DomLease>, wanted: Set<HTMLElement>) {
    if (wanted.size === 0 && leases.size === 0) return;
    leases.forEach((lease, node) => {
      if (wanted.has(node)) return;
      lease.release();
      leases.delete(node);
    });
    wanted.forEach((node) => {
      if (!leases.has(node)) {
        leases.set(node, leaseInlineStyles(node, { pointerEvents: 'none' }));
      }
    });
  }

  /**
   * The detail surfaces a `back` leg is leaving take no pointer input, so a press lands on the
   * gallery that is already coming back (and an already-latched wheel stream still reaches the
   * old scroller, which relays it). Marked on each surface rather than keyed on `<html>`: that
   * flag under a universal descendant rule was invalidated by name, so every open and close
   * began with a style recalculation of the whole document, 1,474 elements (R12-009). On the
   * surface, the recalculation is bounded by the one subtree that is leaving anyway.
   */
  private syncLeaving() {
    if (typeof document === 'undefined') return;
    /* A close marks its surfaces once its flight runs (`exposeGallery`): the marker's
       leaving rule used to restyle the whole leaving detail (~230 nodes, 16–34ms at
       4× CPU), and the close shield already holds the pointer until then. */
    const active = this.runtime.direction === 'back' && this.runtime.galleryExposed;
    if (!active && this.leavingLeases.size === 0 && this.leavingPointerLeases.size === 0) return;
    const wanted = new Set<HTMLElement>();
    const pointerWanted = new Set<HTMLElement>();
    if (active) {
      if (this.stage) {
        wanted.add(this.stage.nodes.overlay);
        // Reversing an opening has no close-shield; lease pointer transparency directly on
        // Stage nodes so CSS needs no `[data-image-detail-overlay][data-image-hero-leaving]` rule.
        pointerWanted.add(this.stage.nodes.overlay);
        if (this.stage.nodes.scroller) pointerWanted.add(this.stage.nodes.scroller);
        if (this.stage.nodes.floatingBack) pointerWanted.add(this.stage.nodes.floatingBack);
      }
      if (typeof this.routes.values === 'function') {
        for (const route of this.routes.values()) {
          wanted.add(route.overlay);
          if (route.floatingBack) wanted.add(route.floatingBack);
        }
      }
    }
    this.syncLeaseAttributeSet(this.leavingLeases, 'data-image-hero-leaving', '', wanted);
    this.syncLeasePointerNoneSet(this.leavingPointerLeases, pointerWanted);
  }

  /** @internal */
  updateRuntime(patch: Partial<ImageHeroRuntimeState>) {
    const current = this.runtime;
    const next = { ...current, ...patch };
    if (
      next.phase === current.phase &&
      next.direction === current.direction &&
      next.sessionId === current.sessionId &&
      next.imageId === current.imageId &&
      next.stage === current.stage &&
      next.background === current.background &&
      next.galleryExposed === current.galleryExposed
    ) {
      return;
    }
    publishImageHeroRuntime(next);
  }
}

export const imageHeroController = new HeroController();

/* Acceptance probes only (`__HERO_PROBE__` set before the app loads): the controller and its
   history ladder, for tracing a race the DOM alone cannot show. */
if (typeof window !== 'undefined' && (globalThis as { __HERO_PROBE__?: boolean }).__HERO_PROBE__) {
  Object.assign(window, {
    __heroController: imageHeroController,
    __heroHistory: imageHeroHistory,
  });
}
bindImageHeroEngine(imageHeroController);

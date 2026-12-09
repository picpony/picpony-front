'use client';

import { LS_KEYS } from '@/lib/constants';
import type { BackgroundScrollMemory } from './backgroundScroll';
import {
  findImageHeroThumbnail,
  getHeroBackgroundVisual,
  getHeroRectWithoutAncestorTransform,
  type DomLease,
} from './dom';
import type { HeroFlight } from './flight';
import type { FrameAsset } from './frameCache';
import type { HeroScrollFollow } from './follow';
import type { HeroRect } from './geometry';
import type { HeroHistoryRecord } from './history';
import type { ClearHeroBackgroundOptions, HeroMotion, PrecomputedReturnTracks } from './motion';
import type { HeroScrollPlane } from './plane';
import type { HeroPullSurface } from './pull';
import type { HeroRoute, HeroRouteRegistry } from './routes';
import { INITIAL_HERO_RUNTIME } from './runtime';
import type { HeroScrollContinuity } from './scroll';
import type { OpeningScrollBridge } from './scrollBridge';
import type { HeroSignal, ResourceScope } from './session';
import type { DetailStepSync } from './stepSync';
import type {
  HeroCloseIntent,
  HeroControllerPhase,
  HeroNavigation,
  HeroOpenIntent,
  HeroStageNodes,
  ImageHeroBackgroundLocation,
  ImageHeroCloseOutcome,
  ImageHeroRuntimeState,
  ImageHeroSnapshot,
  ImageHeroStageState,
} from './types';

/** How long after a press made mid-flight its click may still arrive (`guardRouteClicks`). */
export const HERO_PRESS_TAIL_MS = 1000;
/**
 * The ceiling on a close waiting for the list to bring a stepped-to card into view. Only a
 * fallback: the wait is sized by the list itself, whose `reveal` resolves once the card is in the
 * DOM — a turned page of fifty cards takes a while to mount on a slow device (900ms was short for
 * one in development, and the close gave up and went flightless with the card a frame away).
 */
export const STEP_REVEAL_TIMEOUT_MS = 4000;
/** After the list says the card is there, how long it may take to scroll into view. */
export const STEP_REVEAL_SETTLE_MS = 500;
/**
 * How long a card the list revealed on a close may wait for the detail to leave before taking
 * focus (`focusRevealedCard`). A ceiling only: the detail is gone within one closing flight.
 */
export const REVEAL_FOCUS_TIMEOUT_MS = 3000;

/* The store's own idle stage, so an idle update compares equal to the initial state. */
export const EMPTY_STAGE: ImageHeroStageState = INITIAL_HERO_RUNTIME.stage;

export type StageRegistration = {
  sessionId: number;
  nodes: HeroStageNodes;
};

/**
 * The routed detail shown in the Stage's place before the handoff — mid-flight, the moment it can
 * paint the flyer's picture, or at the landing. The Stage still owns the input, the flyer and the
 * history; the route is what the reader sees: it wears the Stage's shared tracks
 * (`HeroMotion.attachMirror`), follows its scroll on the compositor, and keeps its own picture
 * hidden under the flyer until the landing reveals it (`revealOpeningHandoff`).
 */
export type OpeningAdoption = {
  route: HeroRoute;
  stage: HeroStageNodes;
  /** What the adoption put on the DOM for the Stage's sake; released first in the reveal write. */
  lease: DomLease;
  /**
   * Who takes new input. Following: the route is pointer-transparent and the Stage's scroller,
   * whose stream the route follows on the compositor, keeps it. Owned (`promoteAdoption`): the
   * Stage is pointer-transparent and the route scrolls natively, carrying the flyer.
   */
  input: DomLease;
  /** The route owns the scroll, the input and the flyer's plane — see `promoteAdoption`. */
  owned: boolean;
  /** Whether the route carries the anchor matching its sticky/stacked layout. */
  canOwn: boolean;
};

/**
 * What a viewport re-aim needs, measured in one read: the landing box, the plane it lives in and
 * the pose to continue from — see `handleViewportInvalidation`.
 */
export type ViewportMeasurement = {
  destination: HeroRect;
  plane: HeroScrollPlane;
  pose: ReturnType<HeroMotion['measurePose']>;
};

export type ViewportBaseline = {
  destination: HeroRect;
  planeWidth: number;
  planeHeight: number;
  /**
   * The plane scroller's offset when `destination` was read. A screen box moves when the reader
   * scrolls the Stage mid-flight, while the landing box in the scroller's own coordinates does
   * not, so the comparison adds it back — a scroll is not a reason to re-aim.
   */
  scrollTop: number;
};

export type PreparedFlight = {
  plane: HeroScrollPlane;
  targetRect: HeroRect;
  flight: HeroFlight;
  motion: HeroMotion;
  sourceRect: HeroRect;
  stage: HeroStageNodes;
  viewport: { width: number; height: number };
};

/**
 * Pure in-memory return close plan cached after `detail-idle` settles (4 rAFs + idle).
 * Holds no live flight layer, shield DOM node, or WAAPI animation; invalidated immediately on
 * detail/gallery scroll, resize, step swap, route/record change, motion-preference drift, or teardown.
 */
export type PreparedClosePlan = {
  imageId: number;
  recordToken: string;
  recordDetailHref: string;
  sourceKey: string | null;
  route: HeroRoute;
  target: HTMLElement;
  floatingBack: HTMLElement | null;
  thumbnail: HTMLElement;
  plane: HeroScrollPlane;
  background: HTMLElement | null;
  backgroundPivot: number | undefined;
  from: HeroRect;
  to: HeroRect;
  cardRadius: number;
  host: HeroRect;
  routeScroll: { left: number; top: number };
  detailRect: HeroRect;
  opacities: Map<HTMLElement, number>;
  choreography: 'container';
  motionKey: string;
  precomputed: PrecomputedReturnTracks;
  visualMedia: HTMLImageElement | null;
  visualMediaSrc: string;
  liveAsset: FrameAsset | null;
};

export type ArmedOpen = {
  id: number;
  snapshot: ImageHeroSnapshot;
  source: HTMLElement;
  /** Pre-measured card box from the arming `pointerdown` so touch preparation avoids a second read. */
  sourceRect: HeroRect | null;
  timer: number;
  prepareFrame: number;
  prepared: PreparedFlight | null;
};

export type HeroSessionBase = {
  id: number;
  owner: symbol;
  kind: 'opening' | 'closing';
  snapshot: ImageHeroSnapshot;
  abort: AbortController;
  /** Released when the transaction ends, successfully or not. */
  shared: ResourceScope;
  /** Released only once the flyer is gone; outlives `shared` on a handoff. */
  visual: ResourceScope;
  motion: HeroMotion | null;
  scrollContinuity: HeroScrollContinuity | null;
  retired: boolean;
  reversing: boolean;
  pull: HeroPullSurface | null;
  pullSeized: boolean;
  viewportBaseline: ViewportBaseline | null;
};

/** What a retargeted open inherits from the open it replaced — see `retargetReversing`. */
export type HeroPredecessor = {
  /** Still wearing the Stage's shared tracks until `takePredecessorSurface`. */
  motion: HeroMotion | null;
  /** The replaced open's history, back on the background or reused in place for the successor. */
  unwind: Promise<boolean>;
  /** Its record's token: the unwind's own traversal is not a user's Back. */
  token: string;
  /** The replaced open's history record, when its ladder may still need collapsing or in-place reuse. */
  record?: HeroHistoryRecord;
  /** Any in-flight skipped-background recovery already running on the replaced open. */
  backgroundRecovery?: Promise<boolean> | null;
  /** Told once the successor took the surface (or will not): the motion may be disposed. */
  released: () => void;
};

export type OpeningSession = HeroSessionBase & {
  kind: 'opening';
  /** The same journey is reversing forward while its existing navigation reconciles. */
  resuming: boolean;
  intent: HeroOpenIntent;
  /** No flyer available; reconcile the URL only. */
  skipFlight: boolean;
  sourceRect: HeroRect;
  record: HeroHistoryRecord;
  /** Routes registered at or below this epoch predate the session. */
  routeFloor: number;
  routeNavigationStarted: boolean;
  provisionalClaimed: boolean;
  historyRestore: boolean;
  /** A detail view being closed as part of this same open (parallel handoff). */
  collapseRecord: HeroHistoryRecord | null;
  collapsePromise: Promise<boolean> | null;
  previousRoute: HeroRoute | null;
  previousRouteScroll: { left: number; top: number } | null;
  scrollBridge: OpeningScrollBridge | null;
  handoffRoute: HeroRoute | null;
  handoffVisual: DomLease | null;
  handoffCommitted: boolean;
  allowExistingRoute: boolean;
  backgroundRecovery: Promise<boolean> | null;
  /** The armed press's held flyer and motion, until the launch adopts or drops it. */
  prepared: PreparedFlight | null;
  /** The route shown in the Stage's place ahead of the handoff — see `OpeningAdoption`. */
  adoption: OpeningAdoption | null;
  /**
   * The route's compositor follow of the Stage's scroll (`lib/hero/follow.ts`). Outlives the
   * adoption: the handoff reveals the route at the landing but keeps it following a stream still
   * latched to the Stage until that stream pauses or fresh input lands on the route.
   */
  follow: HeroScrollFollow | null;
  /** The opening pull's recognizer, bound to whichever scroller owns the scroll right now. */
  pullRecognizer: (() => void) | null;
  /**
   * A retargeted open's predecessor: its motion still wears the Stage's shared tracks until this
   * open's own motion takes them over, and its history unwinds in parallel with this flight —
   * this open claims history and navigates once it has.
   */
  predecessor: HeroPredecessor | null;
  /** The reversal in flight (`reverseOpening`), for a tap that opens beside it. */
  reverseTurn: { landed: Promise<unknown>; navigationHandled: boolean } | null;
};

export type ClosingSession = HeroSessionBase & {
  kind: 'closing';
  intent: HeroCloseIntent;
  record: HeroHistoryRecord;
  route: HeroRoute;
  thumbnail: HTMLElement;
  closePromise: Promise<ImageHeroCloseOutcome>;
  resolveClose: ((outcome: ImageHeroCloseOutcome) => void) | null;
  retirement: Promise<void> | null;
  routeScroll: { left: number; top: number };
  /** Resting media box survives a browser Back that unmounts the routed surface. */
  detailRect: HeroRect;
  /** Disables interaction on the leaving route (`aria-hidden` + close-shield when `deferInert` is set, or `inert` otherwise); deferred until `exposeGallery`. */
  applyRouteInert?: (() => void) | null;
  routeFreeze?: DomLease | null;
};

export type HeroSession = OpeningSession | ClosingSession;

export type OpeningOptions = {
  collapseRecord?: HeroHistoryRecord;
  previousRoute?: HeroRoute;
  historyRecord?: HeroHistoryRecord;
  provisionalClaimed?: boolean;
  routeNavigationStarted?: boolean;
  allowExistingRoute?: boolean;
  skipFlight?: boolean;
  previousRouteScroll?: { left: number; top: number };
  scrollContinuity?: HeroScrollContinuity | null;
  predecessor?: HeroPredecessor;
};

export type TeardownOptions = {
  abort?: boolean;
  sealRoute?: symbol | null;
  resetPull?: boolean;
  preserveInput?: boolean;
  clearBackground?: boolean | ClearHeroBackgroundOptions;
  resolveClose?: ImageHeroCloseOutcome;
};

export type DisownPreread = {
  scrollTop: number;
  scrollHeight: number;
  stageScrollTop?: number;
};

/**
 * Shared controller contract passed into cohesive flow modules so each module stays acyclic and
 * unit-test stubs placed on a `HeroController` instance are respected transparently.
 */
export interface HeroControllerContext {
  sessionSequence: number;
  armed: ArmedOpen | null;
  readonly events: HeroSignal;
  readonly routes: HeroRouteRegistry;
  stage: StageRegistration | null;
  readonly retainedStageVisuals: Map<number, DomLease>;
  foreground: HeroSession | null;
  retiring: HeroSession | null;
  pendingOpen: HeroOpenIntent | null;
  closePreparation: Promise<ImageHeroCloseOutcome> | null;
  returnedScroll: HeroScrollContinuity | null;
  revealFocusFrame: number;
  replayShieldTapFrame: number;
  detailRecord: HeroHistoryRecord | null;
  currentSnapshot: ImageHeroSnapshot | null;
  observedHref: string;
  readonly retiringOpenings: Set<OpeningSession>;
  router: HeroNavigation | null;
  readonly viewportFrameOwner: object;
  lifecycleAbort: AbortController;
  readonly backgroundScroll: BackgroundScrollMemory;
  readonly stepSync: DetailStepSync;
  idleRecovery: Promise<void> | null;
  readonly runtime: ImageHeroRuntimeState;

  initialize(router?: HeroNavigation): void;
  owns(session: HeroSession): boolean;
  isPublicationQuiet(): boolean;
  findOpeningRoute(session: OpeningSession, requirePreview: boolean): HeroRoute | null;
  clearBackgroundVisual(options?: ClearHeroBackgroundOptions): void;
  scheduleDetailFinalWarm(route: HeroRoute | null): void;
  clearDetailFinalWarm(): void;
  clearPreparedClosePlan(): void;
  takePreparedClosePlan(imageId: number, route: HeroRoute, record: HeroHistoryRecord): PreparedClosePlan | null;
  concealRetainedStage(sessionId: number): void;
  waitForInputTransfer(session: HeroSession, sync?: () => void): Promise<boolean>;
  waitForRouterCommit(expectedHref: string, signal?: AbortSignal, waitForPaint?: boolean): Promise<boolean>;
  waitForGalleryIdle(): Promise<boolean | null>;
  queuePendingOpen(intent: HeroOpenIntent, gate: Promise<unknown>): void;
  exposeGallery(session: HeroSession): void;
  setPhase(
    phase: HeroControllerPhase,
    session: HeroSession | null,
    background: ImageHeroBackgroundLocation | null,
    imageId?: number | null,
    stage?: ImageHeroStageState,
  ): void;
  updateRuntime(patch: Partial<ImageHeroRuntimeState>): void;
  syncOverlayAttributes(): void;
  teardownSession(session: HeroSession, options?: TeardownOptions): void;
  disarmOpen(id?: number): void;
  startOpening(intent: HeroOpenIntent, options?: OpeningOptions): void;
  reverseOpening(session: OpeningSession, navigationHandled: boolean, restoreRecord?: HeroHistoryRecord): Promise<void>;
  completeOpeningHandoff(session: OpeningSession): boolean;
  bindOpeningPullRecognizer(
    session: OpeningSession,
    target: HTMLElement,
    scroller: HTMLElement,
    scrollTop?: number,
  ): void;
  startClosing(intent: HeroCloseIntent): Promise<ImageHeroCloseOutcome>;
  requestClose(intent: HeroCloseIntent): Promise<ImageHeroCloseOutcome>;
  resumeClosing(previous: ClosingSession): ClosingSession;
  reverseClosing(session: ClosingSession): Promise<void>;
  abandonClosing(session: ClosingSession): void;
  disposeRetiring(session: HeroSession): void;
  resolveClosing(session: ClosingSession, outcome: ImageHeroCloseOutcome): void;
  revealInList(imageId: number): Promise<boolean>;
  cancelRevealFocus(): void;
  cancelReplayShieldTap(): void;
  retainReturnInput(scroll: HeroScrollContinuity | null): void;
  releaseReturnedScroll(): void;
  isRecordBackground(record: HeroHistoryRecord): boolean;
  currentDetailRecord(imageId: number, stableOnly?: boolean): HeroHistoryRecord | null;
  restoreGuardStrict(record: HeroHistoryRecord, current?: () => boolean): Promise<boolean>;
  reconcileIdleLocation(repairGuard?: boolean, stage?: ImageHeroStageState): void;
  settleDetailSurface(): void;
  scheduleIdleRecovery(): void;
  handleViewportInvalidation(measured?: ViewportMeasurement | null): void;
  measureViewportDestination(session: HeroSession): ViewportMeasurement | null;
}

export function isDetailMobilePullDismissEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    return localStorage.getItem(LS_KEYS.detailMobilePullDismiss) !== 'false';
  } catch {
    return true;
  }
}

export function unionHeroRects(a: HeroRect, b: HeroRect): HeroRect {
  const top = Math.min(a.top, b.top);
  const left = Math.min(a.left, b.left);
  return {
    top,
    left,
    width: Math.max(a.left + a.width, b.left + b.width) - left,
    height: Math.max(a.top + a.height, b.top + b.height) - top,
  };
}

export function findThumbnail(imageId: number, sourceKey?: string | null) {
  return sourceKey
    ? (findImageHeroThumbnail(imageId, sourceKey) ?? findImageHeroThumbnail(imageId))
    : findImageHeroThumbnail(imageId);
}

export function backgroundHref(background: ImageHeroBackgroundLocation) {
  return `${background.pathname}${background.search}`;
}

export function currentBackground(): ImageHeroBackgroundLocation {
  return { pathname: window.location.pathname, search: window.location.search };
}

export function defaultNavigation(): HeroNavigation {
  return {
    push: (href) => window.location.assign(href),
    replace: (href) => window.location.replace(href),
  };
}

/**
 * Measure a gallery element as if the background sink were at rest, so the
 * flyer lands on the box the thumbnail will occupy once the sink unwinds.
 */
export function getGalleryLandingRect(element: HTMLElement) {
  return getHeroRectWithoutAncestorTransform(element, getHeroBackgroundVisual());
}

/** A laid-out Stage paints only after its tracks are installed; hide it before cancelling them. */
export function setStageReady(nodes: HeroStageNodes, ready: boolean) {
  nodes.overlay.toggleAttribute('data-image-hero-stage-ready', ready);
  nodes.floatingBack?.toggleAttribute('data-image-hero-stage-ready', ready);
}

/** Read the flyer's primary WAAPI `Animation` without forcing a `getAnimations()` style recalc. */
export function getPrimaryFlightAnimation(motion: HeroMotion | null): Animation | null {
  return motion?.getPrimaryAnimation() ?? null;
}

/** The element carrying the pull-to-dismiss transform on a routed detail. */
export function getPullTransformBoundary(route: HeroRoute): HTMLElement {
  return route.pull?.pullTarget ?? route.content;
}

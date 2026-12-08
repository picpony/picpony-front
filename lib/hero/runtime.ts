'use client';

import type { HeroNavigation, HeroStageNodes, ImageHeroRuntimeState, ImageHeroStageState } from './types';

/**
 * The part of the hero system the **shell** needs on every route, and nothing else: the runtime
 * store the shell renders from (phase, direction, image, stage, background) and the handful of
 * calls it forwards (route observation, the Stage's registration, an interrupt).
 *
 * **The engine is not imported here, and that is the point of the file.** The controller, the
 * flight, the container transform and the geometry solver are ~30KB brotli; imported by the
 * shell they landed in the first document of every route, including the many that never open a
 * picture. The engine binds itself to this module when its own module evaluates — which happens
 * wherever a picture can be opened (a gallery card's `useHeroLink`, the detail route's
 * `PicDetail`), so it is resident before any press can need it. Until then every forwarded call
 * is the no-flight answer: nothing is running, nothing to interrupt, no Stage to register.
 *
 * History handling needs no warm-up either: a ladder entry reached before the engine exists is
 * reconciled from the location when the engine binds, which is the same thing the engine does
 * on its own first load.
 */

const EMPTY_STAGE: ImageHeroStageState = { phase: 'idle', snapshot: null, sessionId: null };

export const INITIAL_HERO_RUNTIME: ImageHeroRuntimeState = {
  phase: 'gallery-idle',
  direction: null,
  sessionId: null,
  imageId: null,
  stage: EMPTY_STAGE,
  background: null,
  galleryExposed: false,
};

let runtime = INITIAL_HERO_RUNTIME;
let stepAnimating = false;
const runtimeListeners = new Set<() => void>();
const stageListeners = new Set<() => void>();

function notifyListeners(set: Set<() => void>) {
  set.forEach((listener) => {
    try {
      listener();
    } catch {
      // Runtime subscriptions are external; one throwing must not starve the rest.
    }
  });
}

export function getImageHeroRuntime() {
  return runtime;
}

export function subscribeImageHeroRuntime(listener: () => void) {
  runtimeListeners.add(listener);
  return () => {
    runtimeListeners.delete(listener);
  };
}

export function getImageHeroStage() {
  return runtime.stage;
}

export function subscribeImageHeroStage(listener: () => void) {
  stageListeners.add(listener);
  return () => {
    stageListeners.delete(listener);
  };
}

/**
 * Engine only: replace the published state atomically and notify only the
 * subscriber sets whose slice actually changed. Stage-only arm/disarm writes
 * never wake shell/detail runtime listeners, and phase/exposure changes never
 * wake `HeroStage`.
 */
export function publishImageHeroRuntime(next: ImageHeroRuntimeState) {
  const prev = runtime;
  const stageChanged = prev.stage !== next.stage;
  const runtimeChanged =
    prev.phase !== next.phase ||
    prev.direction !== next.direction ||
    prev.sessionId !== next.sessionId ||
    prev.imageId !== next.imageId ||
    prev.background !== next.background ||
    prev.galleryExposed !== next.galleryExposed;
  if (!stageChanged && !runtimeChanged) return;
  runtime = next;
  if (stageChanged) notifyListeners(stageListeners);
  if (runtimeChanged) notifyListeners(runtimeListeners);
}

/** True while an in-place detail step (`useDetailStep`) is actively animating. */
export function isImageHeroStepAnimating() {
  return stepAnimating;
}

/**
 * Publish whether an in-place detail step is actively animating so `OverlayScrollbars`,
 * `FollowHeight`, and `DetailStepSync` stay off its frames without pulling the step engine
 * into the shell.
 */
export function setImageHeroStepAnimating(active: boolean) {
  const next = Boolean(active);
  if (stepAnimating === next) return;
  stepAnimating = next;
  notifyListeners(runtimeListeners);
}

/** What the engine exposes to the shell. */
export interface HeroEngineBinding {
  initialize(router?: HeroNavigation): void;
  destroy(): void;
  observeRoute(href: string): void;
  registerStage(sessionId: number, nodes: HeroStageNodes): () => void;
  interrupt(navigationHandled?: boolean): boolean;
  isRunning(): boolean;
  waitForIdle(signal?: AbortSignal): Promise<unknown>;
  isDetailDataPublishable(imageId: number, hasPublished?: boolean): boolean;
}

let engine: HeroEngineBinding | null = null;
let router: HeroNavigation | undefined;

/**
 * Called once by the engine's module as it evaluates. A second binding is a development
 * hot-reload of the controller: the previous instance is torn down first, or its listeners
 * would keep answering beside the new one's.
 */
export function bindImageHeroEngine(next: HeroEngineBinding) {
  /* A server render evaluates the engine's module as well; there is no document to bind to,
     and a module-scope binding there would be shared by every concurrent request. */
  if (typeof window === 'undefined') return;
  if (engine && engine !== next) engine.destroy();
  engine = next;
  next.initialize(router);
}

export function initializeImageHeroHistory(nextRouter?: HeroNavigation) {
  if (nextRouter) router = nextRouter;
  engine?.initialize(nextRouter);
}

/**
 * The app router the shell handed over, for a gallery card's navigation and its intent warm. A
 * card must not call `useRouter()` itself: that hook reads `LayoutRouterContext`, a new object on
 * every router change, so every mounted card re-rendered on every URL write — each `?page=`,
 * `?view=` and `?tab=` — around 150ms of React per write with a hundred cards in development.
 */
export function getImageHeroNavigation(): HeroNavigation | undefined {
  return router;
}

export function observeImageHeroClientNavigation(href: string) {
  engine?.observeRoute(href);
}

export function registerImageHeroStage(sessionId: number, nodes: HeroStageNodes) {
  return engine ? engine.registerStage(sessionId, nodes) : () => {};
}

/** Request the gallery during a running transition. Returns false if none was. */
export function interruptImageHero(navigationHandled = false) {
  return engine?.interrupt(navigationHandled) ?? false;
}

export function isImageHeroTransitionRunning() {
  return engine?.isRunning() ?? false;
}

export function waitForImageHeroTransition(signal?: AbortSignal) {
  return engine ? engine.waitForIdle(signal).then(() => undefined) : Promise.resolve();
}

/** True when `imageId`'s detail data may publish without disturbing an active flight. */
export function isImageHeroDetailDataPublishable(imageId: number, hasPublished = false) {
  return engine ? engine.isDetailDataPublishable(imageId, hasPublished) : true;
}

/* The Stage's active renderer lives behind a dynamic import in `components/HeroStage.tsx` so
   routes that never open a picture do not ship detail-stage components in their first document.
   The Stage registers its chunk warmer here at shell mount so gallery hooks can warm it without
   creating a `lib/ -> components/` edge. */
let stageWarmer: (() => Promise<unknown>) | null = null;

export function registerImageHeroStageWarmer(warmer: () => Promise<unknown>) {
  stageWarmer = warmer;
  return () => {
    if (stageWarmer === warmer) stageWarmer = null;
  };
}

export function warmImageHeroStage(): Promise<unknown> {
  return stageWarmer ? stageWarmer() : Promise.resolve();
}

/* The open overlay's own 返回, for chrome that asks the same thing: the drawer row of the very
   page the overlay covers. The detail's overlay presentation registers it while it is mounted,
   so the shell reaches it without importing the engine. */
let detailClose: (() => void) | null = null;

export function registerImageDetailClose(close: () => void) {
  detailClose = close;
  return () => {
    if (detailClose === close) detailClose = null;
  };
}

/** Close the open image-detail overlay exactly as its 返回 does. False when none is mounted. */
export function requestImageDetailClose() {
  if (!detailClose) return false;
  detailClose();
  return true;
}

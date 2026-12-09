'use client';

import { afterFirstFrame } from '@/lib/afterFirstFrame';
import { revealInImageSequence } from '@/lib/imageSequence';
import { HERO_DETAIL_ROUTE_TIMEOUT_MS, HERO_INPUT_TRANSFER_QUIET_MS } from './constants';
import {
  combineHeroLeases,
  findImageHeroCardLink,
  getHeroBackgroundVisual,
  getHeroCornerRadius,
  getHeroRect,
  getHeroRectWithoutAncestorTransform,
  getVisualMedia,
  isHeroThumbnailInView,
  isVolatileVisualMedia,
  leaseHeroCardChrome,
  leaseHeroClosingFlightChrome,
  leaseHeroVisibility,
} from './dom';
import { createHeroFlight } from './flight';
import { captureHeroFrame, isHeroFrameAlive, type FrameAsset } from './frameCache';
import type { HeroRect } from './geometry';
import { releaseSpeedAlong } from './geometry';
import { bindHeroDismissGesture, type HeroPullRelease } from './gestures';
import { currentHeroHref, imageHeroHistory, type HeroHistoryRecord } from './history';
import { hasActiveHeroInput, isHeroInteractionQuietFor } from './input';
import {
  HeroMotion,
  precomputeReturnMotionTracks,
  readHeroBackgroundAmount,
  readHeroOverlayOpacities,
  syncIdleHeroBackgroundOrigin,
} from './motion';
import { getGalleryScrollPlane, type HeroScrollPlane } from './plane';
import { HeroPullSurface } from './pull';
import type { HeroRoute } from './routes';
import { HeroScrollContinuity } from './scroll';
import { ResourceScope, waitForSignal } from './session';
import {
  backgroundHref,
  findThumbnail,
  getGalleryLandingRect,
  getPrimaryFlightAnimation,
  getPullTransformBoundary,
  REVEAL_FOCUS_TIMEOUT_MS,
  STEP_REVEAL_SETTLE_MS,
  STEP_REVEAL_TIMEOUT_MS,
  type ClosingSession,
  type HeroControllerContext,
  type HeroSession,
  type PreparedClosePlan,
} from './sessionTypes';
import type { HeroCloseIntent, HeroNavigation, ImageHeroCloseOutcome } from './types';

export function bindRouteDismiss(
  ctx: HeroControllerContext,
  surfaceId: string,
  canStart: () => boolean,
  navigation: HeroNavigation,
) {
  const route = ctx.routes.get(surfaceId);
  if (!route) return () => {};

  const pull = new HeroPullSurface(
    { overlay: route.overlay, floatingBack: route.floatingBack },
    { acquireLease: () => leaseRouteThumbnail(ctx, route) },
  );
  route.pull = pull;

  const active = () => ctx.runtime.phase === 'detail-idle' && ctx.runtime.imageId === route.imageId;
  const foreground = ctx.foreground;
  const freshSealedOpening =
    foreground?.kind === 'opening' &&
    !foreground.resuming &&
    !foreground.historyRestore &&
    !foreground.allowExistingRoute &&
    foreground.adoption?.route !== route &&
    foreground.handoffRoute !== route;
  const release = bindHeroDismissGesture({
    target: route.scroller,
    scroller: route.scroller,
    // A freshly mounted sealed route during an opening is guaranteed at scrollTop 0; skip the
    // double-rAF `scrollTop` read that otherwise forces a style pass mid-flight.
    initialScrollTop: freshSealedOpening ? 0 : undefined,
    canStart: () => prepareRouteDismiss(ctx, route) && canStart(),
    onPull: (sample) => {
      // The recognizer has already coalesced this into the scheduler's write phase.
      if (active()) {
        ctx.clearPreparedClosePlan?.();
        pull.applyImmediate(sample);
      }
    },
    onCandidate: (ready) => pull.prime(ready),
    onCancel: ({ sample, velocity }: HeroPullRelease) => pull.settle(sample, velocity),
    onCommit: ({ sample, velocity, velocityX }: HeroPullRelease) => {
      ctx.clearPreparedClosePlan?.();
      pull.commit(sample);
      void ctx.requestClose({
        imageId: route.imageId,
        navigation,
        backgroundMode: 'continue',
        cause: 'dismiss',
        releaseVelocity: { x: velocityX, y: velocity },
      });
    },
  });

  return () => {
    release();
    pull.dispose();
    if (route.pull === pull) route.pull = null;
  };
}

/** Hide the gallery card the detail will collapse back into. */
function leaseRouteThumbnail(ctx: HeroControllerContext, route: HeroRoute) {
  const record = ctx.detailRecord;
  const thumbnail = findThumbnail(
    route.imageId,
    record?.imageId === route.imageId ? record.snapshot.sourceKey : undefined,
  );
  if (!thumbnail) return null;
  return combineHeroLeases(leaseHeroCardChrome(thumbnail), leaseHeroVisibility(thumbnail, false));
}

/**
 * A drag on a route that is still mid-handoff means the user has already
 * accepted it; commit the handoff so the gesture acts on a settled surface.
 */
function prepareRouteDismiss(ctx: HeroControllerContext, route: HeroRoute) {
  const foreground = ctx.foreground;
  if (ctx.runtime.phase === 'opening.handoff' && foreground?.kind === 'opening' && foreground.handoffRoute === route) {
    ctx.completeOpeningHandoff(foreground);
  }
  return ctx.runtime.phase === 'detail-idle' && ctx.runtime.imageId === route.imageId;
}

type ClosingPreread = {
  plan?: PreparedClosePlan | null;
  plane?: HeroScrollPlane | null;
  to?: HeroRect | null;
  background?: HTMLElement | null;
};

function readThumbnailVisibility(thumbnail: HTMLElement | null) {
  const background = thumbnail ? getHeroBackgroundVisual() : null;
  const plane = thumbnail ? getGalleryScrollPlane(background?.parentElement) : null;
  const to = thumbnail ? getHeroRectWithoutAncestorTransform(thumbnail, background) : null;
  const inView = thumbnail ? isHeroThumbnailInView(thumbnail, { cardRect: to, host: plane?.host, background }) : false;
  return { background, plane, to, inView };
}

/**
 * Snapshot settled detail/gallery geometry and pre-compute return keyframes entirely in memory
 * (no flight layer, shield DOM node, or WAAPI animation attached). Also keeps a retained idle
 * background visual's `transform-origin` aligned after the read pass finishes.
 */
export function prepareReturnClosePlan(route: HeroRoute, record: HeroHistoryRecord): PreparedClosePlan | null {
  if (typeof precomputeReturnMotionTracks !== 'function') return null;
  const target = route.target;
  if (!route.overlay.isConnected || !target?.isConnected || route.pull?.isActive) return null;
  const sourceKey = record.snapshot.sourceKey ?? null;
  const thumbnail = findThumbnail(route.imageId, sourceKey);
  const background = getHeroBackgroundVisual();
  const plane = getGalleryScrollPlane(background?.parentElement);
  const backgroundPivot =
    plane && background?.parentElement === plane.scroller ? plane.scrollTop + plane.viewportHeight / 2 : undefined;
  const syncOrigin = () => {
    if (background && backgroundPivot !== undefined) syncIdleHeroBackgroundOrigin?.(background, backgroundPivot);
  };
  if (!thumbnail?.isConnected || !plane) {
    syncOrigin();
    return null;
  }
  const to = getHeroRectWithoutAncestorTransform(thumbnail, background);
  if (!isHeroThumbnailInView(thumbnail, { cardRect: to, host: plane.host, background })) {
    syncOrigin();
    return null;
  }
  const from = getHeroRect(target);
  const host = getHeroRect(route.overlay);
  if (from.width <= 0 || from.height <= 0 || to.width <= 0 || to.height <= 0 || host.width <= 0 || host.height <= 0) {
    syncOrigin();
    return null;
  }
  const cardRadius = getHeroCornerRadius(thumbnail);
  const routeScroll = { left: route.scroller.scrollLeft, top: route.scroller.scrollTop };
  const floatingBack = route.floatingBack ?? null;
  const opacities = readHeroOverlayOpacities(
    { overlay: route.overlay, floatingBack, choreography: 'container' },
    'back',
  );
  const rawMedia = getVisualMedia(target);
  let visualMedia: HTMLImageElement | null = null;
  let visualMediaSrc = '';
  let liveAsset: FrameAsset | null = null;
  if (
    typeof HTMLImageElement !== 'undefined' &&
    rawMedia instanceof HTMLImageElement &&
    rawMedia.dataset?.imageDetailLayer === 'final' &&
    !(typeof isVolatileVisualMedia === 'function' && isVolatileVisualMedia(rawMedia)) &&
    rawMedia.complete &&
    rawMedia.naturalWidth > 0 &&
    rawMedia.currentSrc
  ) {
    const captured = captureHeroFrame(rawMedia);
    if (isHeroFrameAlive(captured)) {
      visualMedia = rawMedia;
      visualMediaSrc = rawMedia.currentSrc;
      liveAsset = captured;
    }
  }
  const precomputed = precomputeReturnMotionTracks({
    overlay: route.overlay,
    plane,
    from,
    to,
    cardRadius,
    host,
  });
  syncOrigin();
  return {
    imageId: route.imageId,
    recordToken: record.token,
    recordDetailHref: record.detailHref,
    sourceKey,
    route,
    target,
    floatingBack,
    thumbnail,
    plane,
    background,
    backgroundPivot,
    from,
    to,
    cardRadius,
    host,
    routeScroll,
    detailRect: from,
    opacities,
    choreography: 'container',
    motionKey: precomputed.motionKey,
    precomputed,
    visualMedia,
    visualMediaSrc,
    liveAsset,
  };
}

export function startClosing(ctx: HeroControllerContext, intent: HeroCloseIntent): Promise<ImageHeroCloseOutcome> {
  // Already waiting for the list (a Back arriving during a button's close): one close.
  if (ctx.closePreparation) return ctx.closePreparation;
  // A step still mid-transition swaps now: the close measures the picture about to be shown.
  ctx.stepSync.flushSwap();
  const record = ctx.currentDetailRecord(intent.imageId, true);
  if (!record) {
    ctx.clearDetailFinalWarm?.();
    /* A viewer with no ladder (opened without a flight) closes by history alone, and there is
       nothing to land on — but the list still follows it to the picture on screen, turning its
       own page after the close if 上一张 / 下一张 carried the viewer past it. Not awaited:
       with no flight to aim, the close has no reason to wait for the list. */
    void ctx.revealInList(intent.imageId);
    ctx.detailRecord = null;
    ctx.currentSnapshot = null;
    window.history.back();
    return Promise.resolve('handled');
  }

  const route = ctx.routes.findByImage(intent.imageId, currentHeroHref());
  const plan =
    route && intent.cause !== 'dismiss' && !intent.releaseVelocity
      ? (ctx.takePreparedClosePlan?.(intent.imageId, route, record) ?? null)
      : null;
  ctx.clearDetailFinalWarm?.();
  if (plan && route) {
    return beginClosing(ctx, intent, record, route, plan.thumbnail, { plan });
  }

  const findCard = () => findThumbnail(intent.imageId, record.snapshot.sourceKey);
  const thumbnail = route?.target ? findCard() : null;
  if (!route?.target) {
    return beginClosing(ctx, intent, record, route, thumbnail);
  }
  const initial = readThumbnailVisibility(thumbnail);
  if (initial.inView) {
    return beginClosing(ctx, intent, record, route, thumbnail, {
      plane: initial.plane,
      to: initial.to,
      background: initial.background,
    });
  }

  /* The card is off screen or not in the list at all — after 上一张 / 下一张 it usually is
     (the list stayed on the page it was opened from). Ask the list to bring it into view first;
     it turns its own page under the overlay and resolves once the card is in the DOM, which is
     what the wait is sized by. The ceiling only bounds a list that never answers: that costs a
     flightless close, never a hang. */
  const preparation = (async (): Promise<ImageHeroCloseOutcome> => {
    const revealed = await Promise.race([
      ctx.revealInList(intent.imageId),
      new Promise<boolean>((resolve) => window.setTimeout(() => resolve(false), STEP_REVEAL_TIMEOUT_MS)),
    ]);
    // In the DOM is not yet on screen: the list's own scroll to it may still be settling.
    let shown = revealed ? findCard() : null;
    let visibility = readThumbnailVisibility(shown);
    const settleBy = performance.now() + STEP_REVEAL_SETTLE_MS;
    while (revealed && !visibility.inView && performance.now() < settleBy) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      shown = findCard();
      visibility = readThumbnailVisibility(shown);
    }
    if (
      ctx.foreground ||
      ctx.runtime.phase !== 'detail-idle' ||
      ctx.currentDetailRecord(intent.imageId, true) !== record
    ) {
      return 'handled';
    }
    return beginClosing(
      ctx,
      intent,
      record,
      route,
      visibility.inView ? shown : null,
      visibility.inView ? { plane: visibility.plane, to: visibility.to, background: visibility.background } : undefined,
    );
  })();
  ctx.closePreparation = preparation;
  void preparation.finally(() => {
    if (ctx.closePreparation === preparation) ctx.closePreparation = null;
  });
  return preparation;
}

/**
 * Asks the list to show the picture on screen as the viewer closes (`revealInImageSequence`),
 * and hands that card focus once the detail has gone.
 *
 * After 上一张 / 下一张 carried the viewer past the page it was opened from, the overlay's own
 * focus return (`useOverlayLayer`) can run before the list has turned its page: it falls back to
 * the card the viewer was opened from, and the page turn then unmounts that card, leaving focus
 * on the document.
 */
export function revealInList(ctx: HeroControllerContext, imageId: number): Promise<boolean> {
  const reveal = revealInImageSequence(imageId).catch(() => false);
  void reveal.then((revealed) => {
    if (revealed) focusRevealedCard(ctx, imageId);
  });
  return reveal;
}

/**
 * The revealed card takes focus without scrolling — the reveal owns the position — and only
 * while focus is lost: a choice made in the list meanwhile, or a dialog, keeps it. Until the
 * detail has gone, focus is the overlay's and the list under it is inert, so this waits for it.
 */
export function focusRevealedCard(ctx: HeroControllerContext, imageId: number) {
  cancelRevealFocus(ctx);
  const deadline = performance.now() + REVEAL_FOCUS_TIMEOUT_MS;
  const attempt = () => {
    ctx.revealFocusFrame = 0;
    if (performance.now() > deadline) return;
    const detailMounted = [...ctx.routes.values()].some((route) => route.overlay.isConnected);
    if (ctx.foreground || ctx.runtime.phase !== 'gallery-idle' || detailMounted) {
      ctx.revealFocusFrame = requestAnimationFrame(attempt);
      return;
    }
    const active = document.activeElement;
    /* A landing is not a choice: the overlay's fallback (`focusPageLanding`) may have put the
       focus on the page's heading — marked `data-route-focus` — while the list was still turning
       to this card, and the card the reader left is where it belongs. A focus the reader placed
       in the list meanwhile carries no marker and stays. */
    const chosen =
      active instanceof HTMLElement &&
      active !== document.body &&
      active.isConnected &&
      !active.hasAttribute('data-route-focus');
    if (chosen) return;
    const link = findImageHeroCardLink(imageId);
    if (link?.closest('[inert]')) {
      ctx.revealFocusFrame = requestAnimationFrame(attempt);
      return;
    }
    if (link) link.focus({ preventScroll: true });
  };
  ctx.revealFocusFrame = requestAnimationFrame(attempt);
}

export function cancelRevealFocus(ctx: HeroControllerContext) {
  if (ctx.revealFocusFrame) cancelAnimationFrame(ctx.revealFocusFrame);
  ctx.revealFocusFrame = 0;
}

/**
 * A tap the close's shield caught (`watchShieldTap`), delivered to the card under it once the
 * gallery takes input again: the card's own click then does what a tap there always does — the
 * picture flying home turns round (`requestOpen` → `reverseClosing`), another card opens. Only a
 * card is replayed; a tap anywhere else during those frames meant nothing.
 */
export function replayShieldTap(ctx: HeroControllerContext, x: number, y: number) {
  cancelReplayShieldTap(ctx);
  const deadline = performance.now() + 400;
  const attempt = () => {
    ctx.replayShieldTapFrame = 0;
    // Stop immediately if a new opening started or the viewer settled back to detail-idle.
    if (ctx.foreground?.kind === 'opening' || ctx.runtime.phase === 'detail-idle') return;
    const hits = document.elementsFromPoint(x, y);
    let link: HTMLAnchorElement | null = null;
    for (const hit of hits) {
      if (hit.hasAttribute('data-image-hero-close-shield')) continue;
      if (ctx.runtime.galleryExposed && hit.closest('[data-image-hero-leaving]')) continue;
      link = hit.closest<HTMLAnchorElement>('a.image-hero-card-link');
      if (link || hit.closest('[data-image-detail-overlay]')) break;
    }
    if (link && !link.closest('[inert]')) {
      link.click();
      return;
    }
    /* Still under the shield, or the gallery's `inert` not lifted yet: next frame. */
    if (performance.now() < deadline) ctx.replayShieldTapFrame = requestAnimationFrame(attempt);
  };
  attempt();
}

export function cancelReplayShieldTap(ctx: HeroControllerContext) {
  if (ctx.replayShieldTapFrame) cancelAnimationFrame(ctx.replayShieldTapFrame);
  ctx.replayShieldTapFrame = 0;
}

/** A new navigation or Hero intent supersedes the settled surface's remaining input. */
export function releaseReturnedScroll(ctx: HeroControllerContext) {
  const scroll = ctx.returnedScroll;
  ctx.returnedScroll = null;
  scroll?.release();
}

export function retainReturnInput(ctx: HeroControllerContext, scroll: HeroScrollContinuity | null) {
  if (!scroll) return;
  if (!scroll.canCompleteReturn) {
    scroll.release();
    return;
  }
  releaseReturnedScroll(ctx);
  ctx.returnedScroll = scroll;
  scroll.retire(() => {
    if (ctx.returnedScroll === scroll) ctx.returnedScroll = null;
  });
}

function resolveClosingLiveAsset(
  plan: PreparedClosePlan | null,
  route: HeroRoute | null,
  thumbnail: HTMLElement | null,
  record: HeroHistoryRecord,
): FrameAsset | null {
  if (
    plan?.liveAsset &&
    plan.visualMedia?.isConnected &&
    plan.target.contains(plan.visualMedia) &&
    plan.visualMedia.complete &&
    plan.visualMedia.naturalWidth > 0 &&
    plan.visualMedia.currentSrc === plan.visualMediaSrc &&
    isHeroFrameAlive(plan.liveAsset)
  ) {
    return plan.liveAsset;
  }
  if (!route?.target) return null;
  return (
    captureHeroFrame(getVisualMedia(route.target)) ??
    (isHeroFrameAlive(record.snapshot.previewFrame) ? record.snapshot.previewFrame : null) ??
    (thumbnail ? captureHeroFrame(getVisualMedia(thumbnail)) : null)
  );
}

async function beginClosing(
  ctx: HeroControllerContext,
  intent: HeroCloseIntent,
  record: HeroHistoryRecord,
  route: HeroRoute | null,
  thumbnail: HTMLElement | null,
  cached?: ClosingPreread,
): Promise<ImageHeroCloseOutcome> {
  // Freeze any in-flight WAAPI pull-settle spring before trusting a cached plan or measuring.
  if (route) route.pull?.cancelSettle(true);
  const pullActive = Boolean(route?.pull?.isActive);
  const plan = !pullActive && route?.target && cached?.plan && cached.plan.target === route.target ? cached.plan : null;
  const background = plan
    ? plan.background
    : cached?.background !== undefined
      ? cached.background
      : thumbnail
        ? getHeroBackgroundVisual()
        : null;
  const plane = plan
    ? plan.plane
    : cached?.plane !== undefined
      ? cached.plane
      : thumbnail
        ? getGalleryScrollPlane(background?.parentElement)
        : null;
  const liveAsset = resolveClosingLiveAsset(plan, route, thumbnail, record);

  // Nothing to fly between: fall back to an ordinary history collapse.
  if (!route?.target || !thumbnail || !plane || !liveAsset) {
    releaseReturnedScroll(ctx);
    const closed = await imageHeroHistory.ensureBackground(record);
    if (closed && ctx.isRecordBackground(record)) return 'closed';
    return (await ctx.restoreGuardStrict(record)) ? 'restored' : 'handled';
  }

  // Batch remaining reads before the first DOM write; a warm idle close plan bypasses them.
  const choreography = plan ? plan.choreography : intent.cause === 'dismiss' ? 'dismiss' : 'container';
  const continueBackground = intent.backgroundMode === 'continue' || pullActive;
  let measured: Pick<
    PreparedClosePlan,
    'from' | 'to' | 'cardRadius' | 'host' | 'routeScroll' | 'detailRect' | 'backgroundPivot' | 'opacities'
  >;
  if (plan) {
    measured = plan;
  } else {
    const from = getHeroRect(route.target);
    const to = !pullActive && cached?.to ? cached.to : getHeroRectWithoutAncestorTransform(thumbnail, background);
    const cardRadius = getHeroCornerRadius(thumbnail);
    const host = getHeroRect(route.overlay);
    const routeScroll = { left: route.scroller.scrollLeft, top: route.scroller.scrollTop };
    const pullPose = pullActive && route.pull?.pullTarget.contains(route.target) ? route.pull.getPose() : null;
    const detailRect = pullPose
      ? { top: from.top - pullPose.distance, left: from.left - pullPose.x, width: from.width, height: from.height }
      : intent.cause === 'dismiss' || pullActive
        ? getHeroRectWithoutAncestorTransform(route.target, getPullTransformBoundary(route))
        : from;
    const backgroundPivot =
      background?.parentElement === plane.scroller ? plane.scrollTop + plane.viewportHeight / 2 : undefined;
    const opacities = readHeroOverlayOpacities(
      { overlay: route.overlay, floatingBack: route.floatingBack, choreography },
      'back',
    );
    measured = { from, to, cardRadius, host, routeScroll, detailRect, backgroundPivot, opacities };
  }
  const { from, to, cardRadius, host, routeScroll, detailRect, backgroundPivot, opacities } = measured;
  const backgroundAmount = continueBackground && background ? readHeroBackgroundAmount(background) : undefined;

  const scrollContinuity = new HeroScrollContinuity(plane.scroller, {
    left: plane.scrollLeft,
    top: plane.scrollTop,
  });
  // An opening may already have removed the original wheel receiver. Carry its lease into
  // this close before trying the route itself; see docs/hero.md#input.
  const inheritedInput = ctx.returnedScroll;
  ctx.returnedScroll = null;
  inheritedInput?.transferInputTo(scrollContinuity);
  scrollContinuity.addDeltaSource(route.scroller, routeScroll);
  scrollContinuity.takeOverReturnInput(route.scroller);

  const snapshot = { ...record.snapshot, previewFrame: liveAsset, createdAt: Date.now() };
  const id = ++ctx.sessionSequence;

  let resolveClose!: (outcome: ImageHeroCloseOutcome) => void;
  const closePromise = new Promise<ImageHeroCloseOutcome>((resolve) => {
    resolveClose = resolve;
  });

  const session: ClosingSession = {
    id,
    owner: Symbol(`hero-closing:${id}`),
    kind: 'closing',
    snapshot,
    intent,
    abort: new AbortController(),
    shared: new ResourceScope(),
    visual: new ResourceScope(),
    motion: null,
    scrollContinuity,
    retired: false,
    reversing: false,
    pull: null,
    pullSeized: false,
    viewportBaseline: {
      destination: to,
      planeWidth: plane.viewportWidth,
      planeHeight: plane.viewportHeight,
      scrollTop: plane.scrollTop,
    },
    record,
    route,
    thumbnail,
    closePromise,
    resolveClose,
    retirement: null,
    routeScroll,
    detailRect,
  };

  ctx.foreground = session;
  /* The leaving detail lets go of input in the same task as the gallery gets it back, and both
     wait for the flight to be running (`exposeGallery`): a shield takes the pointer at once,
     while `aria-hidden`/`pointer-events` on the detail and the lift of the gallery's `inert`
     land together under the moving picture. Set phase and shield BEFORE `createHeroFlight` /
     `new HeroMotion` so `closing.flight` is already published when `flyer.animate()` runs; all
     geometry and computed-style reads are already batched above via `preread`. */
  // Release any unstarted pull-prime lease (e.g. a finger nudged <6px before Escape/Back)
  // before `new HeroMotion` takes over `background.style.willChange = 'transform'`, so a
  // trailing `pointerup` cannot demote the gallery layer mid-close.
  if (!pullActive) route.pull?.prime(false);
  freezeClosingRoute(ctx, session, plane);
  ctx.setPhase('closing.flight', session, record.background);

  try {
    const flight = createHeroFlight({
      asset: liveAsset,
      treatment: thumbnail,
      treatmentRadius: cardRadius,
      plane,
      from,
      to,
      direction: 'back',
      sessionId: session.id,
      imageId: session.snapshot.image.id,
    });
    if (typeof leaseHeroClosingFlightChrome === 'function') {
      session.shared.add(leaseHeroClosingFlightChrome(route.overlay));
    }
    session.visual.add(flight.release);
    session.visual.add(ctx.routes.sealTarget(route));
    session.visual.add(leaseHeroCardChrome(thumbnail));
    session.visual.add(leaseHeroVisibility(thumbnail, false));

    session.motion = new HeroMotion({
      flight,
      from,
      to,
      direction: 'back',
      background,
      preread: {
        planeScroll: { top: plane.scrollTop, left: plane.scrollLeft },
        backgroundPivot,
        backgroundAmount,
        opacities,
      },
      precomputed: plan?.precomputed ?? null,
      overlay: route.overlay,
      floatingBack: route.floatingBack,
      continueBackground,
      container: { card: to, cardRadius, host },
      // A swipe-down keeps the finger's content pose inside the returning window.
      choreography,
      // Defer `ScrollTimeline` window-scroll follow until `exposeGallery` (Frame 2) or first
      // gallery scroll so Close Frame 1 avoids a second Blink lifecycle pass and full-scroller
      // layer promotion while the close-shield still covers the gallery.
      deferWindowScroll: true,
      speed: releaseSpeedAlong(session.intent.releaseVelocity, from, to),
    });

    scheduleExposeGallery(ctx, session, getPrimaryFlightAnimation(session.motion));
    void finishClosing(ctx, session);
    return closePromise;
  } catch (error) {
    await failClosing(ctx, session, error);
    return closePromise;
  }
}

/**
 * Release the gallery under the moving return flight once its first frame is presented,
 * with a 250ms timer backstop so hidden tabs (where rAF suspends) never leave the shield up.
 */
export function scheduleExposeGallery(ctx: HeroControllerContext, session: ClosingSession, flyer?: Animation | null) {
  let done = false;
  let exposeFallback = 0;
  let cancelFrame: (() => void) | null = null;
  const cleanup = () => {
    if (exposeFallback) {
      window.clearTimeout(exposeFallback);
      exposeFallback = 0;
    }
    cancelFrame?.();
    cancelFrame = null;
  };
  const expose = () => {
    if (done) return;
    done = true;
    cleanup();
    ctx.exposeGallery(session);
  };
  exposeFallback = window.setTimeout(expose, 250);
  session.shared.add(cleanup);
  if (flyer) {
    void flyer.ready.then(() => {
      if (done) return;
      cancelFrame = afterFirstFrame(expose);
    }, expose);
  } else {
    cancelFrame = afterFirstFrame(expose);
  }
}

/** Complete only the still-owned backward turn; the flyer may have changed direction meanwhile. */
async function finishClosing(ctx: HeroControllerContext, session: ClosingSession) {
  try {
    await session.motion?.landed;
    if (!(await guardClosing(ctx, session))) return;

    // Only pay the input-transfer wait + confirmation frame when input actually occurred
    // inside the wheel/touch quiet window; an already-quiet close proceeds immediately.
    const needsInputTransfer = () => hasActiveHeroInput() || !isHeroInteractionQuietFor(HERO_INPUT_TRANSFER_QUIET_MS);

    if (needsInputTransfer() && !(await ctx.waitForInputTransfer(session))) {
      if (session.retired) await ensureRetirement(ctx, session);
      return;
    }

    const alreadyBackground = ctx.isRecordBackground(session.record);
    const closed =
      alreadyBackground || (await imageHeroHistory.ensureBackground(session.record, () => ctx.owns(session)));
    if (!(await guardClosing(ctx, session))) return;
    if (!closed || !ctx.isRecordBackground(session.record)) {
      await ctx.reverseClosing(session);
      return;
    }

    const committed = await ctx.waitForRouterCommit(
      backgroundHref(session.record.background),
      session.abort.signal,
      !alreadyBackground,
    );
    if (!(await guardClosing(ctx, session))) return;
    if (!committed) {
      await ctx.reverseClosing(session);
      return;
    }
    if (needsInputTransfer() && !(await ctx.waitForInputTransfer(session))) {
      if (session.retired) await ensureRetirement(ctx, session);
      return;
    }

    // Seal before cancelling the window, so the route cannot flash its resting full-page pose.
    // Defer releasing `will-change: transform` on the gallery background past `gallery-idle`
    // settle frames so Blink's 1,168-element stacking-context restyle stays off Close settle.
    ctx.teardownSession(session, {
      sealRoute: session.owner,
      resetPull: true,
      preserveInput: true,
      clearBackground: { deferWillChangeRelease: true },
    });

    ctx.foreground = null;
    ctx.currentSnapshot = null;
    ctx.detailRecord = session.record;
    ctx.setPhase('gallery-idle', null, null);
    ctx.resolveClosing(session, 'closed');
  } catch (error) {
    await failClosing(ctx, session, error);
  }
}

async function failClosing(ctx: HeroControllerContext, session: ClosingSession, error: unknown) {
  if (session.retired || session.abort.signal.aborted || !ctx.owns(session)) {
    ctx.resolveClosing(session, 'handled');
    return;
  }
  console.error('[hero] closing transaction failed', error);
  await ctx.reverseClosing(session);
}

/** Release an unusable flight or failed reopening before falling back to history navigation. */
export async function abandonToCollapse(ctx: HeroControllerContext, session: ClosingSession) {
  if (ctx.foreground !== session) return;
  // No flight to run under: hand the gallery back now rather than after the collapse.
  ctx.exposeGallery(session);
  ctx.teardownSession(session, {
    abort: true,
    sealRoute: session.owner,
    resetPull: true,
    clearBackground: { deferWillChangeRelease: true },
  });
  ctx.foreground = null;
  const sequence = ctx.sessionSequence;
  const lifecycle = ctx.lifecycleAbort.signal;
  const current = () => ctx.foreground === null && ctx.sessionSequence === sequence && !lifecycle.aborted;
  ctx.events.notify();
  const closed = await imageHeroHistory.ensureBackground(session.record, current);
  if (!current()) {
    ctx.resolveClosing(session, 'handled');
    return;
  }
  if (closed && ctx.isRecordBackground(session.record)) {
    ctx.setPhase('gallery-idle', null, null);
    ctx.resolveClosing(session, 'closed');
    return;
  }
  ctx.reconcileIdleLocation();
  ctx.resolveClosing(session, 'handled');
}

/** True while the close may still proceed; handles retirement bookkeeping. */
async function guardClosing(ctx: HeroControllerContext, session: ClosingSession) {
  if (session.retired) {
    await ensureRetirement(ctx, session);
    ctx.resolveClosing(session, 'handled');
    return false;
  }
  if (!ctx.owns(session)) return false;
  return true;
}

function freezeClosingRoute(ctx: HeroControllerContext, session: ClosingSession, scrollPlane?: HeroScrollPlane) {
  if (session.routeFreeze) session.shared.release(session.routeFreeze);
  const freeze = ctx.routes.freeze(session.route, session.owner, {
    deferInert: true,
    scrollPlane,
    onShieldTap: (x, y) => replayShieldTap(ctx, x, y),
    shieldFallbackMs: () => Math.max(360, (session.motion?.getLegDuration?.() ?? 308) + 60),
  });
  session.routeFreeze = freeze;
  session.shared.add(freeze);
  session.applyRouteInert = freeze.applyInert;
}

/** Back during a reopening close reverses that same flight again. */
export function resumeClosing(ctx: HeroControllerContext, previous: ClosingSession): ClosingSession {
  if (ctx.foreground !== previous || !previous.reversing) return previous;
  const motion = previous.motion;
  const routeScroll = { left: previous.route.scroller.scrollLeft, top: previous.route.scroller.scrollTop };
  const measured = motion
    ? {
        destination: previous.thumbnail.isConnected ? getGalleryLandingRect(previous.thumbnail) : undefined,
        plane: getGalleryScrollPlane() ?? undefined,
        pose: motion.measurePose(),
        inputs: motion.readReverseInputs(),
      }
    : null;
  const plane = measured?.plane ?? motion?.flight.plane;
  const continuity = plane ? new HeroScrollContinuity(plane.scroller) : null;
  continuity?.addDeltaSource(previous.route.scroller, routeScroll);
  continuity?.takeOverReturnInput(previous.route.scroller);
  const session: ClosingSession = {
    ...previous,
    abort: new AbortController(),
    scrollContinuity: continuity,
    reversing: false,
    routeScroll,
    intent: { ...previous.intent, cause: 'interrupt', backgroundMode: 'continue' },
  };
  previous.abort.abort();
  previous.motion = null;
  previous.shared = new ResourceScope();
  previous.visual = new ResourceScope();
  previous.scrollContinuity?.release();
  previous.scrollContinuity = null;
  previous.resolveClose = null;
  ctx.foreground = session;
  ctx.pendingOpen = null;
  freezeClosingRoute(ctx, session, measured?.plane ?? motion?.flight.plane);
  if (motion && measured) {
    void motion
      .reverse(measured.destination, measured.plane, measured.pose, measured.inputs)
      .catch((error) => failClosing(ctx, session, error));
  }
  ctx.setPhase('closing.flight', session, session.record.background);
  scheduleExposeGallery(ctx, session, getPrimaryFlightAnimation(motion));
  void finishClosing(ctx, session);
  return session;
}

export async function reverseClosing(ctx: HeroControllerContext, session: ClosingSession) {
  if (session.retired || session.reversing || !ctx.owns(session)) {
    if (session.retired) ctx.resolveClosing(session, 'handled');
    return;
  }
  const routeTarget = session.route.target;
  const measurement = session.motion
    ? {
        // A cancelled dismiss lands at the resting slot, without the finger's translation.
        destination: routeTarget?.isConnected
          ? getHeroRectWithoutAncestorTransform(routeTarget, getPullTransformBoundary(session.route))
          : session.detailRect,
        pose: session.motion.measurePose(),
        // Before the phase write below, which would otherwise force these reads' style pass.
        inputs: session.motion.readReverseInputs(),
      }
    : null;

  session.reversing = true;
  session.abort.abort();
  // The measured flyer and opacities carry the visible pose across this synchronous reset.
  session.route.pull?.reset(false);
  if (session.routeFreeze) session.shared.release(session.routeFreeze);
  session.routeFreeze = null;
  session.applyRouteInert = null;
  ctx.routes.reveal(session.route, session.owner);
  ctx.setPhase('reversing', session, session.record.background);
  // Restore the Back barrier alongside the visual turn, before another Back can pass the base.
  const restoring = ctx.restoreGuardStrict(session.record, () => ctx.foreground === session);

  try {
    if (session.motion && measurement) {
      await session.motion.reverse(measurement.destination, undefined, measurement.pose, measurement.inputs);
    }
  } catch {
    // Continue restoring the real route even if the visual reverse was cut.
  }
  if (ctx.foreground !== session) {
    ctx.resolveClosing(session, 'handled');
    return;
  }

  const restored = await restoring;
  if (ctx.foreground !== session) {
    ctx.resolveClosing(session, 'handled');
    return;
  }

  if (restored) {
    const route = await waitForSignal<HeroRoute | false>(ctx.events, {
      timeout: HERO_DETAIL_ROUTE_TIMEOUT_MS,
      signal: ctx.lifecycleAbort.signal,
      read: () => {
        if (ctx.foreground !== session) return false;
        const current = ctx.routes.findByImage(session.record.imageId, session.record.detailHref);
        return current && (current.resolvedWithoutMedia || (current.previewPaintable && current.target))
          ? current
          : null;
      },
    });
    if (ctx.foreground !== session) return;
    if (!route) {
      await abandonToCollapse(ctx, session);
      return;
    }
    session.route = route;
  }

  ctx.teardownSession(session, { resetPull: true });
  if (ctx.foreground === session) ctx.foreground = null;
  ctx.events.notify();

  if (restored) {
    session.route.scroller.scrollLeft = session.routeScroll.left;
    session.route.scroller.scrollTop = session.routeScroll.top;
    ctx.routes.reveal(session.route, session.owner);
    ctx.currentSnapshot = session.record.snapshot;
    ctx.detailRecord = session.record;
    ctx.setPhase('detail-idle', null, session.record.background, session.record.imageId);
    ctx.backgroundScroll.remember();
    ctx.resolveClosing(session, 'restored');
    return;
  }
  ctx.routes.seal(session.route, ctx.routes.idleOwner);
  ctx.reconcileIdleLocation();
  ctx.resolveClosing(session, 'handled');
}

/**
 * Demote a close so a new open can start immediately. The old flyer keeps
 * flying underneath and fades out; both are on screen at once by design.
 */
export function retireClosing(ctx: HeroControllerContext, session: ClosingSession) {
  if (!ctx.owns(session)) return;
  if (ctx.retiring) ctx.disposeRetiring(ctx.retiring);
  session.retired = true;
  session.abort.abort();
  session.shared.dispose();
  ctx.routes.seal(session.route, session.owner);
  session.motion?.retire();
  // The incoming open owns the background sink now.
  session.route.pull?.reset(false);
  ctx.retiring = session;
  ctx.foreground = null;
  ctx.events.notify();
  ctx.resolveClosing(session, 'handled');
  void ensureRetirement(ctx, session);
}

function ensureRetirement(ctx: HeroControllerContext, session: ClosingSession) {
  if (session.retirement) return session.retirement;
  const motion = session.motion;
  /* **Fading from the moment it is superseded, not after its own leg lands.** Waiting for
     `motion.landed` kept the previous picture at full opacity for the 150–270ms the new flight
     needs to reach its reveal — a second picture apparently left on the detail page while the
     next one opens (reported from 快速连续操作's 不同图片快速开关, both by hand and in the run).
     The retire is the old picture *leaving*: it fades on the motion table's own
     "leaves the screen" row (fastEffects, ~140ms) while it keeps flying home underneath, so the
     two pictures are on screen together for about as long as one cross-fade, which is the
     intent; standing there opaque is not. */
  session.retirement = (motion ? motion.fadeRetiring() : Promise.resolve())
    .catch(() => undefined)
    .then(() => finishRetiring(ctx, session));
  return session.retirement;
}

export function finishRetiring(ctx: HeroControllerContext, session: HeroSession) {
  ctx.teardownSession(session, { clearBackground: false });
  if (ctx.retiring === session) ctx.retiring = null;
}

export function disposeRetiring(ctx: HeroControllerContext, session: HeroSession) {
  session.abort.abort();
  if (session.kind === 'closing') ctx.resolveClosing(session, 'handled');
  finishRetiring(ctx, session);
}

/** The location moved somewhere unrelated; drop the close without animating. */
export function abandonClosing(ctx: HeroControllerContext, session: ClosingSession) {
  if (ctx.foreground !== session) return;
  ctx.teardownSession(session, {
    abort: true,
    sealRoute: ctx.routes.idleOwner,
    resetPull: true,
    resolveClose: 'handled',
  });
  ctx.foreground = null;
  ctx.events.notify();
  ctx.reconcileIdleLocation();
}

export function resolveClosing(session: ClosingSession, outcome: ImageHeroCloseOutcome) {
  const resolve = session.resolveClose;
  if (!resolve) return;
  session.resolveClose = null;
  resolve(outcome);
}

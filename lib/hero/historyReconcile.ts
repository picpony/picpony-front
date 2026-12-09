'use client';

import { DETAIL_PATHNAME } from './backgroundScroll';
import { getVisualMedia } from './dom';
import { captureHeroFrame, isHeroFrameAlive } from './frameCache';
import {
  currentHeroHref,
  imageHeroHistory,
  normalizeHeroHref,
  type HeroHistoryNavigation,
  type HeroHistoryRecord,
} from './history';
import { backgroundHref, defaultNavigation, findThumbnail, type HeroControllerContext } from './sessionTypes';
import type { HeroOpenIntent, ImageHeroStageState } from './types';

export function observeRoute(ctx: HeroControllerContext, href: string) {
  ctx.initialize();
  const normalized = normalizeHeroHref(href);
  if (normalized === ctx.observedHref) return;
  // Any route change invalidates an armed press so its hidden Stage does not linger across routes.
  ctx.disarmOpen();
  ctx.releaseReturnedScroll();
  ctx.observedHref = normalized;
  imageHeroHistory.noteObservedLocation?.();
  ctx.routes.bumpEpoch();
  ctx.events.notify();

  /* A step owns the state it is producing: the URL it rewrote commits before the detail has
     swapped its picture, and reconciling there would seal the surface still showing the old
     one. Whichever of the two halves finishes last reconciles (`stepSync`). */
  if (ctx.stepSync.isBusy) return;
  const foreground = ctx.foreground;
  if (!foreground) {
    ctx.reconcileIdleLocation();
    ctx.backgroundScroll.applyPending();
    ctx.backgroundScroll.remember();
    return;
  }
  if (foreground.kind === 'opening') {
    const expected = foreground.record.detailHref;
    if (normalized === expected) return;
    const background = normalizeHeroHref(backgroundHref(foreground.intent.background!));
    if (normalized === background) {
      // The previous turn's restore may commit after this turn has resumed the same image.
      // Native Back is handled by the history observer, independently of this commit.
      if (foreground.resuming) return;
      // A close-A/open-B handoff deliberately traverses to the gallery before
      // pushing B. Every other observation of the opening background is a user
      // Back (including Safari's interactive edge swipe) and owns the reverse
      // even if popstate is delayed or coalesced.
      if (foreground.collapseRecord && !foreground.routeNavigationStarted) return;
      // So does a retarget, unwinding the open it replaced before pushing its own.
      if (foreground.predecessor && !foreground.routeNavigationStarted) return;
    }
    // A retarget's predecessor's detail URL committing late is superseded by the unwind.
    if (foreground.predecessor && !foreground.routeNavigationStarted) return;
    void ctx.reverseOpening(foreground, true);
    return;
  }
  const detail = foreground.record.detailHref;
  const background = normalizeHeroHref(backgroundHref(foreground.record.background));
  if (normalized === detail || normalized === background) return;
  ctx.abandonClosing(foreground);
}

export function handleHistoryNavigation(ctx: HeroControllerContext, navigation: HeroHistoryNavigation) {
  // A history traversal supersedes any armed press so its hidden Stage never lingers.
  ctx.disarmOpen();
  const foreground = ctx.foreground;

  if (foreground?.kind === 'opening') {
    if (navigation.programmatic && foreground.resuming && navigation.programmaticToken === foreground.record.token) {
      return;
    }
    const background = normalizeHeroHref(backgroundHref(foreground.intent.background!));

    // Check Navigation API exact overshoot BEFORE the `navigation.href === background` early
    // return, catching even a same-URL preceding entry `[0: /user/1]` behind `[1: /user/1]`.
    if (!navigation.programmatic && imageHeroHistory.overshotBackground?.(foreground.record)) {
      foreground.backgroundRecovery = imageHeroHistory.recoverSkippedBackground(foreground.record);
      void ctx.reverseOpening(foreground, true);
      return;
    }

    if (navigation.href === background) {
      const ownsParallelCollapse = Boolean(
        navigation.programmatic &&
        !foreground.routeNavigationStarted &&
        ((foreground.collapseRecord && navigation.programmaticToken === foreground.collapseRecord.token) ||
          (foreground.predecessor && navigation.programmaticToken === foreground.predecessor.token)),
      );
      if (!ownsParallelCollapse) void ctx.reverseOpening(foreground, true);
      return;
    }
    if (
      navigation.programmatic &&
      foreground.predecessor &&
      navigation.programmaticToken === foreground.predecessor.token
    ) {
      return;
    }
    if (!navigation.programmatic) {
      if (
        navigation.position === 'background' &&
        navigation.href !== background &&
        navigation.href !== foreground.record.detailHref
      ) {
        // Back overshot past the gallery entry from any rung or during reversal; recover `[1]`.
        foreground.backgroundRecovery = imageHeroHistory.recoverSkippedBackground(foreground.record);
      }
      void ctx.reverseOpening(foreground, true);
    }
    return;
  }

  if (navigation.programmatic) {
    // A timed-out traversal can land after its session finalized. Reconcile the
    // observable location rather than leaving a stale detail-idle runtime on
    // the gallery, which would poison the next rapid open.
    if (navigation.late && !ctx.stepSync.promise) ctx.reconcileIdleLocation();
    return;
  }
  /* The picture on screen as the traversal arrived: a step's target from its press on. */
  const onScreen = ctx.stepSync.targetImageId ?? (ctx.runtime.phase === 'detail-idle' ? ctx.runtime.imageId : null);
  if (ctx.stepSync.promise) {
    /* The user's own traversal overtook a step whose ladder rewrite had not landed: the ladder
       still names the picture the step left, while the viewer shows its target. A Back closes
       the viewer as the ladder has it — without a flight, since nothing on screen is that
       picture — and the list still follows the viewer to the picture on screen. */
    const shown = ctx.stepSync.targetImageId;
    ctx.stepSync.abort();
    if (
      shown !== null &&
      navigation.previous === 'guard' &&
      navigation.position === 'base' &&
      navigation.record &&
      navigation.record.imageId !== shown
    ) {
      imageHeroHistory.runAfterPopDispatch(() => {
        void ctx.revealInList(shown);
      });
    }
  }

  if (foreground?.kind === 'closing') {
    const sameRecord = navigation.record?.token === foreground.record.token;
    if (sameRecord && navigation.position === 'guard') {
      void ctx.reverseClosing(foreground);
      return;
    }
    if (
      navigation.position === 'background' &&
      navigation.href === normalizeHeroHref(backgroundHref(foreground.record.background))
    ) {
      if (foreground.reversing) ctx.resumeClosing(foreground);
      return;
    }
    if (sameRecord && (navigation.position === 'base' || navigation.position === 'provisional')) {
      if (foreground.reversing) ctx.resumeClosing(foreground);
      return;
    }
    ctx.abandonClosing(foreground);
    return;
  }

  if (
    !foreground &&
    !ctx.closePreparation &&
    navigation.record &&
    navigation.position === 'provisional' &&
    (navigation.previous === 'base' || navigation.previous === 'guard')
  ) {
    /* Left for the list past the ladder's own close: the traversal landed on the provisional
       rung under the detail. A Back the browser resolved while a step's rewrite stood on the
       base does that — landing after the rewrite's writes, or ahead of them (which then write
       nothing: `retarget`) — and so does a jump of two entries from the history menu. The
       router has already put the list back; it follows the viewer to the picture last on
       screen, and the rung is stepped off, or the next Back would land on the list's own
       entry at the same URL and seem to do nothing. */
    if (onScreen !== null) {
      imageHeroHistory.runAfterPopDispatch(() => {
        void ctx.revealInList(onScreen);
      });
    }
    void imageHeroHistory.ensureBackground(navigation.record);
    ctx.reconcileIdleLocation();
    return;
  }

  if (!navigation.record) {
    // Refresh/BFCache can retain marker state without a live record. Collapse
    // the pair as ordinary navigation; never invent an animation for it.
    if (navigation.marker) {
      if (navigation.previous === 'guard' && navigation.position === 'base') {
        void imageHeroHistory.collapseOrphanMarker(navigation.marker);
      }
      return;
    }
    // A detail with no ladder, re-entered from another route: its list remounts under it.
    if (DETAIL_PATHNAME.test(window.location.pathname)) {
      ctx.backgroundScroll.scheduleRestore();
    } else if (ctx.runtime.phase === 'detail-idle' && ctx.runtime.imageId !== null) {
      // Back out of such a viewer: the list follows it to the picture last on screen.
      // Defer past `popstate` dispatch (capturing `shown` before `reconcileIdleLocation` clears it)
      // so `revealInList`'s `history.replaceState` never lands ahead of Next.js's `ACTION_RESTORE`.
      const shown = ctx.runtime.imageId;
      imageHeroHistory.runAfterPopDispatch(() => {
        void ctx.revealInList(shown);
      });
    }
    ctx.reconcileIdleLocation();
    return;
  }

  // Back from the guard entry: the user asked to close, so animate it.
  if (navigation.previous === 'guard' && navigation.position === 'base') {
    ctx.detailRecord = navigation.record;
    ctx.currentSnapshot = navigation.record.snapshot;
    void ctx.startClosing({
      imageId: navigation.record.imageId,
      navigation: ctx.router ?? defaultNavigation(),
      cause: 'history',
    });
    return;
  }

  // Forward into a detail entry: replay the open.
  const arrivingFromGallery = navigation.previous === 'background' || navigation.previous === 'unknown';
  const enteringDetail =
    navigation.position === 'base' || navigation.position === 'guard' || navigation.position === 'provisional';
  if (!arrivingFromGallery || !enteringDetail) return;
  if (navigation.position === 'guard') {
    /* Back from a route the viewer was left for (a tag, an artist): the viewer returns as it
       was, and so must the list under it, which the router remounts at whatever offset the
       scroller was left with (R12-017). Applied once that commit lands (`observeRoute`). */
    ctx.backgroundScroll.scheduleRestore();
    ctx.reconcileIdleLocation();
    return;
  }
  replayHistoryOpen(ctx, navigation);
}

export function replayHistoryOpen(ctx: HeroControllerContext, navigation: HeroHistoryNavigation) {
  const record = navigation.record!;
  const source = findThumbnail(record.imageId, record.snapshot.sourceKey);
  /* A ladder a step rewrote may carry no frame (the list never painted that picture); the card
     being flown from has one now. */
  const kept = isHeroFrameAlive(record.snapshot.previewFrame) ? record.snapshot.previewFrame : null;
  const frame = kept ?? (source ? captureHeroFrame(getVisualMedia(source)) : null);
  const snapshot =
    frame === record.snapshot.previewFrame ? record.snapshot : { ...record.snapshot, previewFrame: frame };
  const provisional = navigation.position === 'provisional';
  const intent: HeroOpenIntent = {
    snapshot,
    source: source ?? document.documentElement,
    detailHref: record.detailHref,
    background: record.background,
    navigation: ctx.router ?? defaultNavigation(),
    historyRestore: provisional ? undefined : true,
  };
  const options = {
    historyRecord: record,
    provisionalClaimed: provisional,
    allowExistingRoute: true,
    // Without a thumbnail there is nothing to fly from.
    skipFlight: !source || !frame,
  };

  if (!provisional) {
    ctx.startOpening(intent, options);
    return;
  }

  // A provisional entry is only half a navigation; wait for the router to
  // settle before deciding which way this actually went.
  void ctx.waitForRouterCommit(navigation.href).then((committed) => {
    if (!committed) return;
    const marker = imageHeroHistory.currentMarker();
    if (ctx.foreground || ctx.stepSync.promise || marker?.token !== record.token) return;

    const role = imageHeroHistory.currentRole();
    const href = currentHeroHref();
    const galleryHref = normalizeHeroHref(backgroundHref(record.background));
    if (role === 'guard') {
      ctx.reconcileIdleLocation();
      return;
    }
    if (role === 'base' && href === record.detailHref) {
      ctx.startOpening(
        { ...intent, historyRestore: true },
        { ...options, provisionalClaimed: false, routeNavigationStarted: true },
      );
      return;
    }
    if (role !== 'provisional' || (href !== galleryHref && href !== record.detailHref)) return;
    ctx.startOpening(intent, {
      ...options,
      routeNavigationStarted: href === record.detailHref,
    });
  });
}

export function isRecordBackground(record: HeroHistoryRecord) {
  if (typeof imageHeroHistory.isAtRecordBackground === 'function') {
    return imageHeroHistory.isAtRecordBackground(record);
  }
  return (
    currentHeroHref() === normalizeHeroHref(backgroundHref(record.background)) &&
    imageHeroHistory.currentMarker() === null
  );
}

export function currentDetailRecord(imageId: number, stableOnly = false) {
  const marker = imageHeroHistory.currentMarker();
  if (!marker || marker.imageId !== imageId) return null;
  const record = imageHeroHistory.recordForToken(marker.token);
  if (
    !record ||
    record.imageId !== imageId ||
    normalizeHeroHref(marker.detailHref) !== record.detailHref ||
    currentHeroHref() !== record.detailHref
  ) {
    return null;
  }
  if (stableOnly) {
    const role = imageHeroHistory.currentRole();
    if (role !== 'base' && role !== 'guard') return null;
  }
  return record;
}

/** Reinstate the guard entry, retrying once history settles. */
export async function restoreGuardStrict(record: HeroHistoryRecord, current: () => boolean = () => true) {
  if (!current()) return false;
  // Queue even when the guard is current: a previous turn may already be traversing away.
  if ((await imageHeroHistory.restoreGuard(record, current)) && current() && imageHeroHistory.isGuard(record)) {
    return true;
  }
  if (!(await imageHeroHistory.waitForStable()) || !current()) return false;
  if (imageHeroHistory.isGuard(record)) return true;
  return (await imageHeroHistory.restoreGuard(record, current)) && current() && imageHeroHistory.isGuard(record);
}

/**
 * Derive phase purely from the observable location, with no session running.
 * When `repairGuard` is false (last resort after a failed idle recovery), presents the
 * location's detail as plain without re-entering `recovering`.
 */
export function reconcileIdleLocation(ctx: HeroControllerContext, repairGuard = true, stage?: ImageHeroStageState) {
  const detailMatch = window.location.pathname.match(DETAIL_PATHNAME);
  if (!detailMatch) {
    imageHeroHistory.reconcileLocation?.();
    ctx.detailRecord = null;
    ctx.currentSnapshot = null;
    ctx.routes.sealAllExcept(null);
    ctx.setPhase('gallery-idle', null, null, null, stage);
    return;
  }

  const activeId = Number(detailMatch[1]);
  const record = ctx.currentDetailRecord(activeId);
  if (repairGuard && record?.imageId === activeId && !imageHeroHistory.isGuard(record)) {
    // On a detail URL but without the guard entry: a transaction is still
    // reconciling, so do not present this as a settled detail view.
    ctx.detailRecord = record;
    ctx.currentSnapshot = record.snapshot;
    ctx.routes.sealAllExcept(null);
    ctx.setPhase('recovering', null, record.background, activeId, stage);
    return;
  }

  if (repairGuard && record?.imageId === activeId) {
    ctx.detailRecord = record;
    ctx.currentSnapshot = record.snapshot;
  } else {
    ctx.detailRecord = null;
    ctx.currentSnapshot = null;
  }
  const activeRoute = ctx.routes.findByImage(activeId, currentHeroHref());
  if (activeRoute) ctx.routes.reveal(activeRoute, activeRoute.sealOwner);
  ctx.routes.sealAllExcept(activeRoute);
  ctx.setPhase('detail-idle', null, record?.background ?? null, activeId, stage);
}

/**
 * **A settled detail is a visible, interactive detail — whoever got it there.**
 *
 * Every path that ends in `detail-idle` revealed "its" route: the one its session recorded, with
 * its session's seal owner. Under repeated open / Back that route is often not the live one: a
 * close that had already collapsed the ladder and is then turned around (a re-tap of the card
 * flying home) walks history forward again, the router mounts the overlay afresh, and the new
 * registration — arriving while the phase is `reversing` — is sealed by the idle owner.
 *
 * So the phase itself enforces it: with no session running, the live route of the picture the
 * runtime names is revealed and released from any interaction lease, and every other route is
 * sealed. Owner checks exist so that two *running* sessions cannot steal surfaces from each
 * other; with none running there is nobody to steal from.
 */
export function settleDetailSurface(ctx: HeroControllerContext) {
  if (ctx.foreground || ctx.stepSync.isBusy) return;
  const imageId = ctx.runtime.imageId;
  if (imageId === null) return;
  if (!DETAIL_PATHNAME.test(window.location.pathname)) return;
  const route = ctx.routes.findByImage(imageId, currentHeroHref());
  if (!route) return; // Not mounted yet: `registerRoute` leaves it unsealed in `detail-idle`.
  ctx.routes.reveal(route, null);
  ctx.routes.sealAllExcept(route);
  ctx.syncOverlayAttributes();
  ctx.scheduleDetailFinalWarm?.(route);
}

/**
 * `recovering` with no session is a state nothing leaves on its own: `reconcileIdleLocation`
 * enters it when the location is a detail whose ladder is present but not on its guard (a
 * traversal that landed on the base or the provisional rung in the middle of a burst of Back
 * and re-taps). Every route is sealed there, a tap on a card only queues behind it, and the
 * screen is dead until the next navigation. Once history is quiet, settle it from the ladder:
 * put the guard back and show the detail, or failing that collapse to the list.
 */
export function scheduleIdleRecovery(ctx: HeroControllerContext) {
  if (ctx.idleRecovery) return;
  const run = (async () => {
    const stable = await imageHeroHistory.waitForStable();
    /* A frame for the router: the traversal that put us here may still be committing. */
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    if (ctx.foreground || ctx.stepSync.promise || ctx.runtime.phase !== 'recovering') return;
    /* **Never wait for stability twice.** A queue that timed out once (a `go` whose popstate
       never came) used to end the recovery here, and nothing else ever starts one: the screen
       stayed `recovering` for good — every later tap queued behind it, so opens and closes
       simply stopped animating (stress run: fast tap/Esc on one picture). Unstable after the
       wait, the location is the only truth left: present it below, repairing nothing. */
    if (!stable) {
      ctx.reconcileIdleLocation(false);
      return;
    }
    const match = window.location.pathname.match(DETAIL_PATHNAME);
    const record = match ? ctx.currentDetailRecord(Number(match[1])) : null;
    if (!record) {
      ctx.reconcileIdleLocation();
      return;
    }
    const role = imageHeroHistory.currentRole();
    if (role === 'provisional') {
      /* Under the detail: the list is where the user was heading. */
      if (await imageHeroHistory.ensureBackground(record)) {
        if (!ctx.foreground && ctx.runtime.phase === 'recovering') ctx.reconcileIdleLocation();
        return;
      }
    } else if (await ctx.restoreGuardStrict(record)) {
      if (ctx.foreground || ctx.runtime.phase !== 'recovering') return;
      ctx.detailRecord = record;
      ctx.currentSnapshot = record.snapshot;
      ctx.setPhase('detail-idle', null, record.background, record.imageId);
      ctx.backgroundScroll.remember();
      return;
    }
    if (ctx.foreground || ctx.runtime.phase !== 'recovering') return;
    /* The ladder could not be repaired: present what the location shows, as a plain detail. */
    ctx.reconcileIdleLocation(false);
  })();
  ctx.idleRecovery = run;
  void run.finally(() => {
    if (ctx.idleRecovery === run) ctx.idleRecovery = null;
    drainPendingOpen(ctx);
  });
}

/** A tap queued while the screen was unsettled, once nothing is running any more. */
export function drainPendingOpen(ctx: HeroControllerContext) {
  const pending = ctx.pendingOpen;
  if (!pending || ctx.foreground || ctx.stepSync.promise) return;
  if (ctx.runtime.phase !== 'gallery-idle') return;
  ctx.pendingOpen = null;
  if (pending.source.isConnected) ctx.startOpening(pending);
}

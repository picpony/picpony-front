'use client';

import { HERO_ARM_TTL_MS } from './constants';
import { getHeroBackgroundVisual, getHeroCornerRadius, getHeroRect, leaseInlineStyles, type DomLease } from './dom';
import { createHeroFlight } from './flight';
import type { FrameAsset } from './frameCache';
import { heroRectsEqual, type HeroRect } from './geometry';
import { getTrackedViewportSize } from './input';
import {
  cancelDeferredHeroBackgroundRelease,
  HeroMotion,
  holdHeroMotion,
  scheduleDeferredHeroBackgroundRelease,
} from './motion';
import { heroProbeDisabled, heroProbeMark } from './probe';
import { getOpeningPlane } from './scrollBridge';
import {
  EMPTY_STAGE,
  unionHeroRects,
  type ArmedOpen,
  type HeroControllerContext,
  type OpeningSession,
} from './sessionTypes';
import type { HeroOpenIntent, HeroStageNodes, ImageHeroSnapshot } from './types';

/**
 * Pre-promotes `[data-image-detail-background-visual]` (`will-change: transform`) while a card
 * press is armed so Chromium rasterizes/promotes the tall gallery layer during finger-down dwell
 * instead of stalling Frame 1. Handed off directly to `HeroMotion` at launch (zero mid-flight
 * demotion) and released cleanly on disarm, TTL expiry, mismatch, or session teardown.
 */
const armedBackgroundLeases = new WeakMap<ArmedOpen, DomLease>();
const sessionBackgroundLeases = new WeakMap<OpeningSession, DomLease>();

function releaseArmedLease(armed: ArmedOpen) {
  const lease = armedBackgroundLeases.get(armed);
  if (!lease) return;
  armedBackgroundLeases.delete(armed);
  lease.release();
}

/** Transfer an armed press's background promotion lease onto its opening session. */
export function claimArmedBackground(armed: ArmedOpen | null, session: OpeningSession) {
  if (!armed) return;
  const lease = armedBackgroundLeases.get(armed);
  if (!lease) return;
  armedBackgroundLeases.delete(armed);
  sessionBackgroundLeases.set(session, lease);
  session.shared.add(() => releaseArmedBackground(session));
}

/** Release an opening session's armed background lease right as `HeroMotion` takes over or aborts. */
export function releaseArmedBackground(session: OpeningSession) {
  const lease = sessionBackgroundLeases.get(session);
  if (!lease) return;
  sessionBackgroundLeases.delete(session);
  lease.release();
}

/**
 * The opening's flyer and motion: the plane, the landing box, the flyer, and every track.
 * Shared by the click (`launchFlight`) and by a press building it ahead of the click inside
 * the still-hidden Stage (`prepareArmedFlight`), where the tracks are held at frame 0.
 */
export function buildOpeningMotion(
  stage: HeroStageNodes,
  frame: FrameAsset,
  source: HTMLElement,
  sourceRect: HeroRect,
  sessionId: number,
  imageId: number,
  continueBackground: boolean,
  handover: ReturnType<HeroMotion['handOver']> | null = null,
  onBeforeMotion?: () => void,
) {
  /* Every read before the flight's first DOM write: `createHeroFlight` inserts the flight
     layer, and a read after it (the card's corner, the overlay's box) forced a whole style and
     layout pass in front of the picture's first frame. */
  const plane = getOpeningPlane(stage, stage.target);
  const targetRect = getHeroRect(stage.target);
  const sourceRadius = getHeroCornerRadius(source);
  const hostRect = getHeroRect(stage.overlay);
  /* The sink's pivot, on the same clean layout as the reads above (see `preread`). */
  const background = getHeroBackgroundVisual();
  const backgroundScroller = background?.parentElement ?? null;
  const backgroundPivot = backgroundScroller
    ? backgroundScroller.scrollTop + backgroundScroller.clientHeight / 2
    : undefined;
  heroProbeMark('hx:t:rects');
  const flight = createHeroFlight({
    asset: frame,
    treatment: source,
    treatmentRadius: sourceRadius,
    plane,
    from: sourceRect,
    to: targetRect,
    direction: 'forward',
    sessionId,
    imageId,
  });
  heroProbeMark('hx:t:flight-built');
  onBeforeMotion?.();
  try {
    const motion = new HeroMotion({
      flight,
      from: sourceRect,
      to: targetRect,
      direction: 'forward',
      background,
      preread: { planeScroll: { top: plane.scrollTop, left: plane.scrollLeft }, backgroundPivot },
      overlay: stage.overlay,
      floatingBack: stage.floatingBack,
      continueBackground: continueBackground || Boolean(handover),
      // The container grows from the card itself, not from the picture's landing box:
      // `_rectTween.end = Offset.zero & navSize` — the whole surface, not the media slot.
      // A retarget's grows on from the window its predecessor had open (`handOver`).
      container: handover?.window
        ? {
            /* On from the window the predecessor had open — widened to take in this card,
               which the tap landed outside of: the flyer rides inside the window, and a card
               outside it would launch clipped away. */
            card: unionHeroRects(handover.window.rect, sourceRect),
            cardRadius: Math.max(handover.window.radius, sourceRadius),
            host: hostRect,
          }
        : {
            card: sourceRect,
            cardRadius: sourceRadius,
            host: hostRect,
          },
      choreography: 'container',
      sharedFrom: handover?.shared,
    });
    return { plane, targetRect, flight, motion };
  } catch (error) {
    flight.release();
    throw error;
  }
}

/**
 * **The press lays out the Stage; the click only reveals it.** Between a finger landing on a
 * card and the click that follows it there are 50–150ms in which nothing used to happen; the
 * click then had to render the Stage (React), lay the whole document out to read the landing
 * box, and only then could the flight start — ~30ms of a ~90ms click task at 4× CPU. Here the
 * press mounts the Stage behind an empty clip under the session id the open will use,
 * and the next frame lays it out for free. A click on the same card adopts it (`startOpening`);
 * anything else — a scroll's `pointercancel`, a press on another card, the timeout — unmounts it.
 * Nothing is fetched or decoded here: this is layout, not media warm-up.
 */
export function armOpen(
  ctx: HeroControllerContext,
  snapshot: ImageHeroSnapshot,
  source: HTMLElement,
  pointerType = 'touch',
) {
  ctx.initialize();
  if (
    !snapshot.canAnimate ||
    !source.isConnected ||
    ctx.foreground ||
    ctx.stepSync.promise ||
    ctx.closePreparation ||
    ctx.runtime.phase !== 'gallery-idle' ||
    heroProbeDisabled('arm')
  ) {
    return false;
  }
  const current = ctx.armed;
  if (current && current.snapshot === snapshot && current.source === source) {
    window.clearTimeout(current.timer);
    current.timer = window.setTimeout(() => disarmOpen(ctx, current.id), HERO_ARM_TTL_MS);
    return true;
  }
  disarmOpen(ctx);
  // Reuse `sourceRect` from `prepareImageHero` when available, or capture it for touch while
  // layout is still clean ahead of mounting `<HeroStageActive />` so `prepareArmedFlight` does
  // not call `getBoundingClientRect()` twice in the same `pointerdown` task.
  const premeasuredRect = snapshot.sourceRect ?? (pointerType !== 'mouse' ? getHeroRect(source) : null);
  // Pre-promote the gallery background visual layer during finger-down dwell, batched before
  // `<HeroStageActive />` mounts so opening launch uses a pre-promoted layer (`docs/hero.md#opening`).
  // If a prior close's deferred `will-change` release is still counting down, cancel it and keep
  // a release fallback so disarming without launching still releases `will-change` cleanly.
  const background = getHeroBackgroundVisual();
  const cancelledDeferred = background ? cancelDeferredHeroBackgroundRelease?.(background) : false;
  const backgroundLease: DomLease | null = background
    ? cancelledDeferred && background.style.willChange === 'transform'
      ? {
          release: () => {
            scheduleDeferredHeroBackgroundRelease?.(background);
          },
        }
      : leaseInlineStyles(background, { willChange: 'transform' })
    : null;
  const id = ++ctx.sessionSequence;
  const armed: ArmedOpen = {
    id,
    snapshot,
    source,
    sourceRect: premeasuredRect,
    timer: window.setTimeout(() => disarmOpen(ctx, id), HERO_ARM_TTL_MS),
    prepareFrame: 0,
    prepared: null,
  };
  if (backgroundLease) armedBackgroundLeases.set(armed, backgroundLease);
  ctx.armed = armed;
  ctx.updateRuntime({ stage: { phase: 'armed', snapshot, sessionId: id } });
  ctx.syncOverlayAttributes();
  /* Right after the press's own handler has committed the Stage. A mouse press gets a task of
     its own; a touch cannot: until Blink knows whether a touch is a scroll it holds back
     timers, posted tasks and frames alike (measured: none ran in 110ms of a held finger), so
     the build runs in a microtask behind the press — after React commits the Stage, before
     the finger lifts. If React has not mounted the Stage yet when the microtask runs, keeping
     `prepareFrame === -1` lets `registerStage()` finish the preparation deterministically. */
  if (pointerType === 'mouse') {
    armed.prepareFrame = window.setTimeout(() => {
      armed.prepareFrame = 0;
      prepareArmedFlight(ctx, id);
    }, 0);
  } else {
    armed.prepareFrame = -1;
    queueMicrotask(() => {
      if (ctx.armed !== armed || armed.prepareFrame !== -1) return;
      if (ctx.stage?.sessionId !== id) return;
      armed.prepareFrame = 0;
      prepareArmedFlight(ctx, id);
    });
  }
  return true;
}

/** Unmount an armed Stage (all of them, or only session `id`). */
export function disarmOpen(ctx: HeroControllerContext, id?: number) {
  const armed = ctx.armed;
  if (!armed || (id !== undefined && armed.id !== id)) return;
  window.clearTimeout(armed.timer);
  if (armed.prepareFrame > 0) window.clearTimeout(armed.prepareFrame);
  armed.prepareFrame = 0;
  armed.prepared?.motion.dispose();
  releaseArmedLease(armed);
  ctx.armed = null;
  const stage = ctx.runtime.stage;
  if (stage.phase === 'armed' && stage.sessionId === armed.id) {
    ctx.updateRuntime({ stage: EMPTY_STAGE });
  }
  ctx.syncOverlayAttributes();
}

/** The armed session id, iff the open about to start is the press that armed it. */
export function adoptArmed(ctx: HeroControllerContext, intent: HeroOpenIntent) {
  const armed = ctx.armed;
  if (!armed) return null;
  ctx.armed = null;
  window.clearTimeout(armed.timer);
  if (armed.prepareFrame > 0) window.clearTimeout(armed.prepareFrame);
  armed.prepareFrame = 0;
  const stage = ctx.runtime.stage;
  if (
    stage.phase === 'armed' &&
    stage.sessionId === armed.id &&
    armed.source === intent.source &&
    armed.snapshot.image.id === intent.snapshot.image.id &&
    armed.snapshot.sourceKey === intent.snapshot.sourceKey &&
    !intent.historyRestore
  ) {
    return armed;
  }
  armed.prepared?.motion.dispose();
  releaseArmedLease(armed);
  if (stage.phase === 'armed') {
    ctx.updateRuntime({ stage: EMPTY_STAGE });
    ctx.syncOverlayAttributes();
  }
  return null;
}

/**
 * Build the armed press's opening in its hidden Stage, tracks held at frame 0, a frame after
 * the Stage mounted (its layout is clean by then, so the reads are free). Pure geometry and
 * animation setup on the card's own captured frame: nothing is fetched or decoded, the card
 * is not touched (its leases wait for the click), and a press that never becomes a click
 * disposes all of it (`disarmOpen`).
 */
export function prepareArmedFlight(ctx: HeroControllerContext, id: number) {
  heroProbeMark('hx:t:prep-enter');
  const armed = ctx.armed;
  const stage = ctx.stage;
  if (
    !armed ||
    armed.id !== id ||
    armed.prepared ||
    stage?.sessionId !== id ||
    ctx.foreground ||
    ctx.runtime.phase !== 'gallery-idle' ||
    !armed.source.isConnected
  ) {
    return;
  }
  const frame = armed.snapshot.previewFrame;
  if (!frame) return;
  try {
    const sourceRect = armed.sourceRect ?? getHeroRect(armed.source);
    const viewport = getTrackedViewportSize();
    let built: ReturnType<typeof buildOpeningMotion> | null = null;
    const motion = holdHeroMotion(() => {
      built = buildOpeningMotion(stage.nodes, frame, armed.source, sourceRect, id, armed.snapshot.image.id, false);
      return built.motion;
    });
    const result = built as ReturnType<typeof buildOpeningMotion> | null;
    if (!result) return;
    armed.prepared = {
      ...result,
      motion,
      sourceRect,
      stage: stage.nodes,
      viewport,
    };
  } catch {
    // The click builds it the ordinary way.
  }
}

/** The press's prepared opening, iff it still describes the geometry the click sees. */
export function takePreparedFlight(session: OpeningSession, stage: HeroStageNodes) {
  const prepared = session.prepared;
  session.prepared = null;
  if (!prepared) return null;
  /* The landing box is not re-read: the held tracks already hold the window at the card, so
     a read now measures the scaled-down box. Nothing can have moved it without moving the
     viewport (a resize or orientation change, which replaces the tracked reference), or the
     card, which is checked. */
  if (
    prepared.stage === stage &&
    prepared.viewport === getTrackedViewportSize() &&
    heroRectsEqual(prepared.sourceRect, session.sourceRect, 0.5)
  ) {
    return prepared;
  }
  heroProbeMark('hx:t:prepared-stale');
  prepared.motion.dispose();
  return null;
}

export function dropPreparedFlight(session: OpeningSession) {
  session.prepared?.motion.dispose();
  session.prepared = null;
}

'use client';

import { motionTier } from '@/lib/appearance';
import { HERO_CONTENT_SELECTOR, HERO_HANDOFF_SCROLL_QUIET_MS, HERO_REVEAL_SELECTOR } from './constants';
import { combineHeroLeases, leaseAttribute, leaseInlineStyles } from './dom';
import { canFollowHeroScroll, type HeroScrollFollow } from './follow';
import { isHeroInteractionQuiet, readHeroScrollInput, waitForHeroInteractionQuiet } from './input';
import { heroProbeMark } from './probe';
import type { HeroRoute } from './routes';
import { readOpeningScroll, type OpeningScrollMeasurement } from './scrollBridge';
import { runScheduledFrame, waitForSignal, type Disposer } from './session';
import {
  HERO_PRESS_TAIL_MS,
  type DisownPreread,
  type HeroControllerContext,
  type OpeningSession,
} from './sessionTypes';
import type { HeroStageNodes } from './types';

/**
 * Show the route in the Stage's place while the picture is still flying, as soon as it can
 * paint the flyer's picture — the destination arriving *during* the transition, as a Flutter
 * route's page does, instead of a skeleton held until the landing.
 *
 * Only while the container transform is running (the mirror needs its tracks), and only where
 * the take-over needs no main-thread scroll: a quiet hand (the route simply takes the scroll —
 * `promoteAdoption`), or a stream in progress the route can follow on the compositor. Without
 * scroll-driven animations a stream in progress is waited out. Waits out a pull the hand has
 * seized: the gesture owns the shared tracks then.
 */
export function watchEarlyReveal(ctx: HeroControllerContext, session: OpeningSession, stage: HeroStageNodes) {
  const motion = session.motion;
  if (!motion || motionTier('image') !== 'standard') return;
  let landed = false;
  void motion.landed.then(() => {
    landed = true;
    ctx.events.notify();
  });
  const eligible = () =>
    !landed &&
    ctx.owns(session) &&
    session.motion === motion &&
    !session.adoption &&
    !session.pullSeized &&
    ctx.runtime.phase === 'opening.flight';
  void waitForSignal<HeroRoute | false>(ctx.events, {
    signal: session.abort.signal,
    read: () => {
      if (landed || !ctx.owns(session) || session.motion !== motion || session.adoption) {
        return false;
      }
      if (session.pullSeized || ctx.runtime.phase !== 'opening.flight') return null;
      if (!session.scrollBridge) return null;
      const route = ctx.findOpeningRoute(session, true);
      return route && !route.resolvedWithoutMedia && route.target ? route : null;
    },
  }).then(async (route) => {
    if (!route) return;
    if (!canFollowHeroScroll() && !isHeroInteractionQuiet()) {
      // No compositor follow: the take-over waits for the hand, never mirrors a stream.
      await waitForHeroInteractionQuiet(session.abort.signal, HERO_HANDOFF_SCROLL_QUIET_MS);
      if (!eligible()) return;
    }
    void runScheduledFrame(session.abort.signal, {
      read: () => readOpeningScroll(stage, route),
      write: (scroll) => {
        if (!eligible()) return;
        if (!adoptOpeningRoute(ctx, session, route, stage, true, scroll)) return;
        heroProbeMark('hx:t:early-reveal');
        /* The flyer was aimed at the Stage's landing box. The route's is the same box unless
           its record has already changed the header above the picture: re-aim from the
           route's own target, through the path a viewport change takes. */
        ctx.handleViewportInvalidation();
      },
    });
  });
}

/**
 * Make the route the visible surface: revealed, wearing the shared tracks (mid-flight), its
 * picture hidden under the flyer, the Stage's own surface and content hidden behind it. Runs
 * inside a scheduler write. False leaves everything as it was.
 *
 * **Who scrolls is decided by the hand, never by a main-thread mirror.** With the hand quiet the
 * route takes the scroll at once (`promoteAdoption`). With a touch or wheel stream in progress
 * the stream stays latched to the Stage's scroller — a browser never moves a gesture between
 * scrollers — so the route follows it on the compositor (`lib/hero/follow.ts`) and takes over
 * the moment the hand pauses (`watchPromotion`). Without scroll-driven animations there is no
 * follow, so a stream in progress refuses the adoption; the caller waits for the hand.
 */
export function adoptOpeningRoute(
  ctx: HeroControllerContext,
  session: OpeningSession,
  route: HeroRoute,
  stage: HeroStageNodes,
  midFlight: boolean,
  scroll: OpeningScrollMeasurement,
) {
  const bridge = session.scrollBridge;
  const node = route.content.querySelector<HTMLElement>(HERO_CONTENT_SELECTOR);
  if (!bridge || !node || !route.target) return false;
  const sticky = scroll.sticky;
  const canOwn = Boolean(sticky ? route.fixedAnchor?.isConnected : route.anchor?.isConnected);
  const ownNow = canOwn && isHeroInteractionQuiet();
  if (!ownNow && !canFollowHeroScroll()) return false;
  let follow: HeroScrollFollow | null = null;
  // Scroll setters can force layout too. Align the still-sealed route before installing
  // animations, and skip an already-correct offset (the usual unscrolled opening).
  if (ownNow) {
    const parked = Math.max(0, Math.min(scroll.top, scroll.routeRange));
    if (scroll.routeTop !== parked) route.scroller.scrollTop = parked;
    scroll = { ...scroll, routeTop: parked };
  } else {
    /* In split mode the left media pane is sticky, so translating the whole cross-fade block
       would move the route's picture away from the stationary flyer; follow only the scrolling
       right-column blocks instead. */
    const revealNodes = sticky ? [...route.content.querySelectorAll<HTMLElement>(HERO_REVEAL_SELECTOR)] : [];
    const followTarget: HTMLElement | readonly HTMLElement[] = revealNodes.length > 0 ? revealNodes : node;
    follow = bridge.follow(route.scroller, route.content, followTarget, {
      source: scroll.top,
      target: scroll.routeTop,
      range: scroll.range,
    });
    if (!follow) return false;
  }
  const detachMirror = midFlight ? (session.motion?.attachMirror(route.overlay) ?? null) : null;
  if (midFlight && !detachMirror) {
    follow?.release();
    return false;
  }
  if (!ctx.routes.reveal(route, session.owner)) {
    detachMirror?.();
    follow?.release();
    return false;
  }
  const lease = combineHeroLeases(
    leaseAttribute(route.overlay, 'data-image-hero-route-state', 'adopted'),
    // Keep the adopted Stage scroller transparent over the live route surface.
    leaseAttribute(stage.overlay, 'data-image-hero-adopted', 'true'),
    // The Stage's floating back stays the one on screen until the landing.
    route.floatingBack ? leaseInlineStyles(route.floatingBack, { visibility: 'hidden', pointerEvents: 'none' }) : null,
    ctx.routes.sealTarget(route),
    leaseInlineStyles(stage.surface, { visibility: 'hidden' }),
    leaseInlineStyles(stage.content, { visibility: 'hidden' }),
    detachMirror ? { release: detachMirror } : null,
  );
  const input = leaseInlineStyles(route.overlay, { pointerEvents: 'none' });
  session.adoption = { route, stage, lease, input, owned: false, canOwn };
  session.shared.add(lease);
  session.shared.add(input);
  if (follow) {
    session.follow?.release();
    session.follow = follow;
    session.shared.add(follow);
    if (canOwn) watchPromotion(ctx, session);
  } else {
    promoteAdoption(ctx, session, scroll);
  }
  return true;
}

/**
 * **The route takes the scroll over**: its own scroller at the Stage's offset (the follow
 * folded into it, or a plain copy when nothing followed), the flyer replanted into the route's
 * plane so the route's native scroll carries it exactly as the Stage's did, new input landing
 * on the route, the opening pull rebound to it. One native scroller now carries the page and
 * picture. A still-latched stream is relayed until native takeover or its real quiet window;
 * that input lease outlives the visual handoff. See docs/hero.md#input.
 *
 * Runs inside a scheduler write, normally after input quiets. At the handoff deadline the
 * original input lease carries the remaining stream; the arriving recognizer handles new
 * gestures only.
 */
export function promoteAdoption(ctx: HeroControllerContext, session: OpeningSession, scroll: OpeningScrollMeasurement) {
  const adoption = session.adoption;
  if (!adoption || adoption.owned || !ctx.owns(session)) return false;
  const { route, stage } = adoption;
  const motion = session.motion;
  const layerParent = motion?.flight.layer.parentElement ?? null;
  const onStageFixed = Boolean(stage.fixedAnchor && layerParent === stage.fixedAnchor);
  const onStageScroll = layerParent === stage.anchor;
  const targetAnchor = onStageFixed ? route.fixedAnchor : route.anchor;
  if (!targetAnchor?.isConnected) return false;
  const follow = session.follow;
  const parked = Math.max(0, Math.min(scroll.top, scroll.routeRange));
  if (follow) {
    follow.commit({ source: parked, target: scroll.routeTop });
    session.shared.release(follow);
    session.follow = null;
  } else if (scroll.routeTop !== parked) {
    route.scroller.scrollTop = parked;
  }
  if (motion && (onStageFixed || onStageScroll)) {
    const plane = motion.flight.plane;
    const planeScroller = onStageFixed ? route.overlay : route.scroller;
    // Same host box and origin, the route at the Stage's offset: every keyframe stays true.
    motion.replant({
      ...plane,
      anchor: targetAnchor,
      scroller: planeScroller,
      host: { ...plane.host, element: planeScroller },
    });
  }
  session.shared.release(adoption.input);
  adoption.input = combineHeroLeases(
    leaseInlineStyles(stage.overlay, { pointerEvents: 'none' }),
    leaseInlineStyles(stage.scroller, { pointerEvents: 'none' }),
  );
  session.shared.add(adoption.input);
  adoption.owned = true;
  // Once the route owns both the visible pixels and the replanted flyer, pause the hidden
  // Stage's container/corner/content tracks so it stops ticking off-screen.
  if (motion && !stage.overlay.contains(motion.flight.layer)) {
    motion.setStageTracksPaused(true);
  }
  // A wheel may pause past its active flag while the browser still owns the same stream.
  // Preserve that stream independently of the Stage's visual lifetime.
  const input = readHeroScrollInput();
  session.scrollBridge?.own(
    route.scroller,
    route.content,
    Boolean(input.wheel || input.touches.length),
    { left: scroll.routeLeft, top: parked },
    { left: 0, top: scroll.top },
  );
  ctx.bindOpeningPullRecognizer(session, route.overlay, route.scroller, parked);
  heroProbeMark('hx:t:promote');
  ctx.events.notify();
  return true;
}

/** Keep a press's intent across turns and handoff; see docs/hero.md#input. */
export function guardRouteClicks(ctx: HeroControllerContext, route: HeroRoute): Disposer {
  let held: { id: number; at: number } | null = null;
  const inContent = (target: EventTarget | null) => target instanceof Node && route.scroller.contains(target);
  const press = (event: PointerEvent) => {
    held = !ctx.isPublicationQuiet() && inContent(event.target) ? { id: event.pointerId, at: performance.now() } : null;
  };
  const cancel = (event: PointerEvent) => {
    if (held?.id === event.pointerId) held = null;
  };
  const handle = (event: MouseEvent) => {
    // Back lives outside the scroller and must remain available during a reopening turn.
    if (!inContent(event.target)) return;
    const tail =
      event.detail !== 0 &&
      held !== null &&
      performance.now() - held.at <= HERO_PRESS_TAIL_MS &&
      (!(event instanceof PointerEvent) || event.pointerId === held.id);
    held = null;
    if (ctx.isPublicationQuiet() && !tail) return;
    event.preventDefault();
    event.stopPropagation();
  };
  // Route lifetime, not session lifetime: the same DOM survives reversals and final handoff.
  route.overlay.addEventListener('click', handle, true);
  route.overlay.addEventListener('pointerdown', press, true);
  route.overlay.addEventListener('pointercancel', cancel, true);
  return () => {
    route.overlay.removeEventListener('click', handle, true);
    route.overlay.removeEventListener('pointerdown', press, true);
    route.overlay.removeEventListener('pointercancel', cancel, true);
  };
}

/** A followed adoption is promoted the moment the hand pauses — mid-flight or after. */
export function watchPromotion(ctx: HeroControllerContext, session: OpeningSession) {
  const adoption = session.adoption;
  if (!adoption) return;
  void waitForHeroInteractionQuiet(session.abort.signal, HERO_HANDOFF_SCROLL_QUIET_MS).then((outcome) => {
    if (outcome === 'aborted' || session.adoption !== adoption || adoption.owned) return;
    void runScheduledFrame(session.abort.signal, {
      read: () => readOpeningScroll(adoption.stage, adoption.route),
      write: (scroll) => {
        if (session.adoption !== adoption || adoption.owned) return;
        /* A new stream started between the quiet and this frame: keep following and look
             again — never move a gesture in progress. */
        if (!isHeroInteractionQuiet()) {
          watchPromotion(ctx, session);
          return;
        }
        promoteAdoption(ctx, session, scroll);
      },
    });
  });
}

/**
 * Hand the screen back to the Stage, in the pose the route was in: a reversal, a route that
 * unmounted, a session torn down. A route that owned the scroll gives the Stage its offset and
 * the flyer back first, and resumes Stage container/content tracks unless an immediate
 * `motion.reverse()` is about to replace them. When `motion.reverse()` is immediately moving
 * the flyer to `galleryPlane`, `replantToStage: false` avoids redundant DOM reparenting and
 * `deferInert: true` keeps the sealed route's `inert` recalc off frame 1.
 */
export function releaseAdoption(
  ctx: HeroControllerContext,
  session: OpeningSession,
  preread?: DisownPreread,
  {
    resumeStageTracks = true,
    replantToStage = true,
    deferInert = false,
  }: { resumeStageTracks?: boolean; replantToStage?: boolean; deferInert?: boolean } = {},
) {
  const adoption = session.adoption;
  if (!adoption) return;
  session.adoption = null;
  const { route, stage } = adoption;
  if (adoption.owned) {
    session.scrollBridge?.disown(preread);
    if (replantToStage) {
      const motion = session.motion;
      const layerParent = motion?.flight.layer.parentElement ?? null;
      const onRouteFixed = Boolean(route.fixedAnchor && layerParent === route.fixedAnchor);
      const onRouteScroll = Boolean(route.anchor && layerParent === route.anchor);
      if (motion && (onRouteFixed || onRouteScroll)) {
        const nextAnchor = onRouteFixed ? stage.fixedAnchor : stage.anchor;
        const nextScroller = onRouteFixed ? stage.overlay : stage.scroller;
        if (nextAnchor?.isConnected) {
          const plane = motion.flight.plane;
          motion.replant({
            ...plane,
            anchor: nextAnchor,
            scroller: nextScroller,
            host: { ...plane.host, element: nextScroller },
          });
        }
      }
    }
    // A reversal ends the pull; anything else keeps it, on the Stage again.
    if (!session.reversing && ctx.owns(session)) {
      ctx.bindOpeningPullRecognizer(session, stage.overlay, stage.scroller);
    }
  }
  if (resumeStageTracks) session.motion?.setStageTracksPaused(false);
  // `release` on the scope runs the lease once and forgets it.
  session.shared.release(adoption.input);
  session.shared.release(adoption.lease);
  if (session.follow) {
    session.shared.release(session.follow);
    session.follow = null;
  }
  if (route.overlay.isConnected) ctx.routes.seal(route, session.owner, { deferInert });
}

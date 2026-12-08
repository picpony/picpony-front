'use client';

import { HERO_VIEWPORT_REBUILD_EPSILON_PX } from './constants';
import { getHeroRestingDetailRect } from './dom';
import { heroRectsEqual } from './geometry';
import { getGalleryScrollPlane } from './plane';
import { heroFrameScheduler } from './scheduler';
import { getOpeningPlane } from './scrollBridge';
import {
  getGalleryLandingRect,
  type HeroControllerContext,
  type HeroSession,
  type ViewportMeasurement,
} from './sessionTypes';

/**
 * Re-aim a live flight after a real viewport size change.
 *
 * Measurement happens in the scheduler's read phase and the rebuild in its write phase, and an
 * unchanged destination is skipped entirely, so a resize storm cannot turn into a per-frame
 * spring restart. A caller that is **already inside a clean layout** (a ResizeObserver delivery,
 * which runs after layout) measures first and passes the result: reading the same boxes in the
 * next frame's read phase forced the just-committed detail's style recalc (~330 elements, 9ms
 * — one dropped frame per open on a first mount), and the rebuild then dirtied the same styles
 * for the frame's own pass to redo.
 */
export function handleViewportInvalidation(ctx: HeroControllerContext, measured?: ViewportMeasurement | null) {
  const session = ctx.foreground;
  if (!session?.motion) return;
  if (measured !== undefined) {
    // Cancel any redundant scheduled measurement queued earlier in the same frame.
    heroFrameScheduler.cancel(ctx.viewportFrameOwner);
    applyViewportMeasurement(ctx, session, measured);
    return;
  }
  heroFrameScheduler.request(ctx.viewportFrameOwner, {
    read: () => measureViewportDestination(ctx, session),
    write: (measurement) => applyViewportMeasurement(ctx, session, measurement),
  });
}

/** The re-aim's boxes, in one read. Cheap only while the layout is clean — see the caller. */
export function measureViewportDestination(
  ctx: HeroControllerContext,
  session: HeroSession,
): ViewportMeasurement | null {
  const motion = session.motion;
  if (!motion) return null;
  if (session.kind === 'opening') {
    const stage = ctx.stage?.sessionId === session.id ? ctx.stage.nodes : null;
    if (!stage?.target.isConnected) return null;
    const adopted = session.adoption?.route;
    let target = stage.target;
    let overlay = stage.overlay;
    if (adopted?.target?.isConnected) {
      target = adopted.target;
      overlay = adopted.overlay;
    }
    /* A route that owns the scroll carries the flyer in its own plane (`promoteAdoption`); a
       re-aim must stay there or it moves the flyer back under a scroller that no longer moves. */
    const owner = session.adoption?.owned ? session.adoption.route : null;
    const plane = owner?.anchor?.isConnected
      ? getOpeningPlane(
          {
            overlay: owner.overlay,
            scroller: owner.scroller,
            anchor: owner.anchor,
            fixedAnchor: owner.fixedAnchor,
          },
          target,
        )
      : getOpeningPlane(stage, target);
    return {
      destination: getHeroRestingDetailRect(target, overlay),
      plane,
      pose: motion.measurePose(),
    };
  }
  const plane = getGalleryScrollPlane();
  if (!session.thumbnail.isConnected || !plane) return null;
  return {
    destination: getGalleryLandingRect(session.thumbnail),
    plane,
    pose: motion.measurePose(),
  };
}

export function applyViewportMeasurement(
  ctx: HeroControllerContext,
  session: HeroSession,
  measurement: ViewportMeasurement | null,
) {
  if (!measurement || !ctx.owns(session) || !session.motion) return;
  const baseline = session.viewportBaseline;
  const scrollTop = measurement.plane.scrollTop;
  if (
    baseline &&
    baseline.planeWidth === measurement.plane.viewportWidth &&
    baseline.planeHeight === measurement.plane.viewportHeight &&
    heroRectsEqual(
      { ...baseline.destination, top: baseline.destination.top + baseline.scrollTop },
      { ...measurement.destination, top: measurement.destination.top + scrollTop },
      HERO_VIEWPORT_REBUILD_EPSILON_PX,
    )
  ) {
    return;
  }
  session.viewportBaseline = {
    destination: measurement.destination,
    planeWidth: measurement.plane.viewportWidth,
    planeHeight: measurement.plane.viewportHeight,
    scrollTop,
  };
  session.motion.rebuild(measurement.destination, measurement.plane, measurement.pose);
}

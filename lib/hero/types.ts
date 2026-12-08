'use client';

import type { ImagePreview } from '@/lib/types/image';
import type { FrameAsset } from './frameCache';
import type { HeroRect } from './geometry';

export type HeroDirection = 'forward' | 'back';

/**
 * `opening.*` and `closing.flight` are the only phases with a live flyer.
 * `reversing` covers an interrupted flight of either kind; `recovering` covers a
 * transaction that lost its flight and is reconciling the URL instead.
 */
export type HeroControllerPhase =
  | 'gallery-idle'
  | 'opening.flight'
  | 'opening.landed'
  | 'opening.handoff'
  | 'detail-idle'
  | 'closing.flight'
  | 'reversing'
  | 'recovering';

export type ImageHeroBackgroundLocation = {
  pathname: string;
  search: string;
};

/** Everything captured at activation, before any network work. */
export type ImageHeroSnapshot = {
  image: ImagePreview;
  previewSrc: string;
  /**
   * The bitmap a flight takes off from. Always present on a snapshot a press made; a step's
   * (上一张 / 下一张) may have none when the list never painted that picture — it needs one only
   * if the viewer later closes by flying, and the close captures the live frame first.
   */
  previewFrame: FrameAsset | null;
  sourceKey: string | null;
  /** Source thumbnail box measured during `prepareImageHero` so `armOpen` skips a duplicate layout read. */
  sourceRect?: HeroRect;
  mediaType: 'image' | 'video';
  canAnimate: boolean;
  createdAt: number;
};

export type ImageHeroStageState = {
  phase: 'idle' | 'armed' | 'opening' | 'landed';
  snapshot: ImageHeroSnapshot | null;
  sessionId: number | null;
};

export type ImageHeroRuntimeState = {
  phase: HeroControllerPhase;
  /** Actual direction, including a reversal toward either the gallery or the detail. */
  direction: HeroDirection | null;
  sessionId: number | null;
  imageId: number | null;
  /* No `interactionQuiet` here: it was published and never read, and every quiet↔active
     transition would re-render the runtime's subscribers — see `subscribeHeroInteraction`
     in the controller. */
  stage: ImageHeroStageState;
  background: ImageHeroBackgroundLocation | null;
  /**
   * A close has put its flight on the compositor, so the shell may hand the gallery back
   * (lift `inert`, show its scrollbar). Until then the list stays exactly as it was under the
   * detail — see `HeroController.exposeGallery`.
   */
  galleryExposed: boolean;
};

export type ImageHeroCloseOutcome = 'closed' | 'handled' | 'restored';

/** The DOM a detail surface is built from. */
export type HeroSurfaceNodes = {
  overlay: HTMLElement;
  scroller: HTMLElement;
  content: HTMLElement;
  surface: HTMLElement;
  floatingBack: HTMLElement | null;
};

export type HeroRouteRegistration = HeroSurfaceNodes & {
  surfaceId: string;
  imageId: number;
  target: HTMLElement | null;
  /**
   * The flight's plane inside the route's scroller, for an open whose route takes the scroll
   * over before the picture lands. Absent on a page presentation and in older registrations.
   */
  anchor?: HTMLElement | null;
  /**
   * Non-scrolling plane inside `[data-image-detail-unclip]` outside the scroller, used when the
   * media target is `position: sticky` in the split layout so scrolling the right feed mid-flight
   * never drags the flyer off its stationary landing box.
   */
  fixedAnchor?: HTMLElement | null;
  /** The route can paint the same pixels the flyer is showing. */
  previewPaintable: boolean;
  /**
   * The route has finished resolving and has **no** hero media — the failure state. The
   * handoff requires a paintable preview and a target, and only `DetailImage`/`DetailVideo`
   * set either, so without this flag the wait ran to `HERO_DETAIL_ROUTE_TIMEOUT_MS` and a
   * missing image left the error page sealed and the screen blank for 30 seconds.
   */
  resolvedWithoutMedia: boolean;
};

export type HeroStageNodes = HeroSurfaceNodes & {
  target: HTMLElement;
  /** Positions the flight layer inside the stage scroller's own coordinates. */
  anchor: HTMLElement;
  /** Positions the flight layer in the overlay's own non-scrolling coordinates for sticky split targets. */
  fixedAnchor?: HTMLElement | null;
};

export type HeroNavigation = {
  push: (href: string) => void;
  replace: (href: string) => void;
  /** Warm a route's payload ahead of the press (the card's intent ladder). */
  prefetch?: (href: string) => void;
};

export type HeroOpenIntent = {
  snapshot: ImageHeroSnapshot;
  source: HTMLElement;
  detailHref: string;
  background?: ImageHeroBackgroundLocation;
  navigation: HeroNavigation;
  /** Replaying a history entry rather than starting a fresh navigation. */
  historyRestore?: boolean;
};

/**
 * Which of the two exit choreographies a close runs.
 *
 * Both return an opaque window to the thumbnail. `container` fades the stationary content;
 * `dismiss` continues the fade at the position and opacity the finger left it at.
 */
export type HeroChoreography = 'container' | 'dismiss';

export type HeroCloseIntent = {
  imageId: number;
  navigation: HeroNavigation;
  backgroundMode?: 'fresh' | 'continue';
  cause?: 'button' | 'history' | 'dismiss' | 'interrupt';
  /** A dismiss drag's finger velocity at release, px/ms; the close leaves at that speed. */
  releaseVelocity?: { x: number; y: number };
};

/**
 * 上一张 / 下一张 inside an open viewer: an in-place change of the picture, never a navigation.
 * `flush` completes the detail's own visual swap immediately — a close or an interruption that
 * arrives mid-transition must measure the picture that is about to be on screen.
 */
export type HeroDetailStepIntent = {
  fromId: number;
  toId: number;
  snapshot: ImageHeroSnapshot;
  flush: () => void;
};

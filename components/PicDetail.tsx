'use client';

import {
  startTransition,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import dynamic from 'next/dynamic';
import { useParams, useRouter } from 'next/navigation';
import { useOffline } from 'next/offline';
import Button from '@/components/Button';
import DetailBack from '@/components/DetailBack';
import DetailHeader from '@/components/DetailHeader';
import DetailImage from '@/components/DetailImage';
import DetailVideo from '@/components/DetailVideo';
import EmptyState from '@/components/EmptyState';
import ErrorRetry from '@/components/ErrorRetry';
import IconButton from '@/components/IconButton';
import { CHEVRON_LEFT, CHEVRON_RIGHT } from '@/components/icons/common';
import { StepGlyph, type StepGlyphHandle } from '@/components/icons/StepGlyph';
import PageBack from '@/components/PageBack';
import ScrollArea from '@/components/ScrollArea';
import SignInRequired from '@/components/SignInRequired';
import Skeleton from '@/components/Skeleton';
import { MediaLoadingPlaceholder, PageLoadingIndicator } from '@/components/LoadingIndicator';
import { showToast } from '@/components/Toast';
import DetailActions from '@/components/detail/DetailActions';
import DetailActionsBar from '@/components/detail/DetailActionsBar';
import DetailBodyTail from '@/components/detail/DetailBodyTail';
import DetailTagSkeleton from '@/components/detail/DetailTagSections';
import DetailVotes from '@/components/detail/DetailVotes';
import ImageTranslationStatus from '@/components/detail/ImageTranslationStatus';
import { warmMarkdownDocument } from '@/components/MarkdownRenderer';
import { apiErrorMessage, isNotFound, isRetryable } from '@/lib/api/errors';
import { addBrowsingHistory } from '@/lib/api/picpony';
import { scaledMs } from '@/lib/appearance';
import { useBackOrParent } from '@/lib/backNavigation';
import {
  detailStillPreview,
  mediaFacts,
  peekImageDetail,
  peekImageDetailError,
  prefetchImageDetail,
  primeImageDetailFromRow,
  seedImageDetail,
  subscribeImageDetail,
} from '@/lib/detail';
import { historyPreviewUrl, useDetailViewer } from '@/lib/detailAccess';
import { downloadOriginal, startParallelOriginal, type OriginalRequest } from '@/lib/download';
import { describeImage } from '@/lib/imageDescription';
import { isAnimatedImage } from '@/lib/mediaSize';
import { useDetailImageSize, useDetailVideoSize } from '@/lib/mediaSizeStore';
import { useMediaUrl } from '@/lib/mediaSizeContext';
import { HERO_DURATIONS, HERO_RETURN_FADE, HIDE_CONTENT_DURATION_MS } from '@/lib/hero/constants';
import { getHeroMediaStyle } from '@/lib/hero/mediaBox';
import { useDetailStep, type StepDirection } from '@/lib/hero/useDetailStep';
import { findDetailOriginLink, opensFromDetailOrigin, playDetailEntrance } from '@/lib/detailTransit';
import {
  bindImageHeroDismissGesture,
  findImageHeroCardLink,
  getImageHeroOrigin,
  getImageHeroRuntime,
  interruptImageHero,
  isImageHeroDetailBodyPublishable,
  isImageHeroDetailDataPublishable,
  isImageHeroPublicationQuiet,
  leaveImageHeroOrphanLadder,
  markImageHeroRoutePreviewPaintable,
  markImageHeroRouteResolvedWithoutMedia,
  publishWhenHeroSettled,
  registerImageDetailClose,
  registerImageHeroRoute,
  requestImageHeroClose,
  subscribeImageHeroRuntime,
  updateImageHeroRouteTarget,
} from '@/lib/hero';
import { heroProbeMark } from '@/lib/hero/probe';
import { isImageHeroStepAnimating } from '@/lib/hero/runtime';
import { useEscapeBack, useHashEntityId, useSession } from '@/lib/hooks';
import { isImeEvent } from '@/lib/ime';
import { useMounted, useOverlayLayer } from '@/lib/overlay';
import { translateSwitch } from '@/lib/resources';
import { useSyncedSetting } from '@/lib/settingsSync';
import { useImageTranslation } from '@/lib/translation';
import type { DetailSeed, RestrictedDetail } from '@/lib/types/image';
import { cn, runWhenIdle } from '@/lib/utils';
import { supportsWebmVideo } from '@/lib/videoFormat';

/* The whole lightbox — core, plugins and stylesheet — behind one boundary (see `PicLightbox`).
   `loading` keeps the first open from suspending to the route's boundary, which would replace
   the whole detail with the route skeleton while the chunk arrives. */
const DetailLightbox = dynamic(() => import('@/components/detail/DetailLightbox'), {
  ssr: false,
  loading: () => null,
});

/**
 * The detail's lazy code a first open would otherwise fetch mid-flight — the description's
 * Markdown renderer. Called by the gallery's idle warm (`lib/useHero.ts`) once this module is in;
 * the lightbox keeps its own intent ladder (`warmLightbox`).
 */
export function warmDetailDeferredCode() {
  return warmMarkdownDocument();
}

let lightboxWarmed = false;

/** Fetched on deliberate non-touch intent — mouse press, deliberate pointer movement, or focus. */
function warmLightbox() {
  if (lightboxWarmed) return;
  lightboxWarmed = true;
  void import('@/components/detail/DetailLightbox');
}

const LIGHTBOX_HOVER_MOVE_PX = 4;
/** Base delay before pruning lower overlay body during a container return: past both content and floating-chrome fades. */
const CLOSE_PRUNE_BASE_MS = Math.max(HIDE_CONTENT_DURATION_MS, Math.ceil(HERO_DURATIONS.back * HERO_RETURN_FADE.end));
const LIGHTBOX_IDLE_WARM_MS = 400;

type PicDetailProps = {
  presentation?: 'page' | 'overlay';
  /**
   * A direct load's record, read on the server (`lib/detail.server.ts`) — `null` when that read
   * did not land in time. Page presentation only.
   */
  seed?: DetailSeed | RestrictedDetail | null;
};

function getServerDetail() {
  return null;
}

let lastHeroOpeningSessionId: number | null = null;

function readHeroOpeningSessionId() {
  const runtime = getImageHeroRuntime();
  if (runtime.phase.startsWith('opening') && runtime.sessionId !== null) {
    lastHeroOpeningSessionId = runtime.sessionId;
  }
  return lastHeroOpeningSessionId;
}

function getServerHeroOpeningSessionId() {
  return null;
}

function subscribeTranslateSwitch(listener: () => void) {
  return translateSwitch.subscribe({}, listener);
}

function readTranslateSwitch() {
  return translateSwitch.peek({}).data;
}

function serverTranslateSwitch() {
  return undefined;
}

/** The media fills the sized box so the Hero landing target measures exactly that box. */
const MEDIA_FILL: CSSProperties = { position: 'absolute', inset: 0, width: '100%', height: '100%' };

// ---------------------------------------------------------------------------
// The loading placeholder, shared with the route's streaming fallback
// ---------------------------------------------------------------------------

/**
 * The detail's shape while its record is on the way: the two metadata rows, a media well, and
 * the body under it. Also the direct load's streaming fallback (`DetailPageFallback`), so the
 * first byte and the client's own placeholder are one shape.
 */
function DetailSkeleton({ gutter = '', page = false }: { gutter?: string; page?: boolean }) {
  return (
    <div
      data-page-loading={page ? '' : undefined}
      className={cn('image-detail-page mx-auto max-w-5xl', page && 'page-back-room-5xl', gutter)}
    >
      <div className="image-detail-shell image-detail-shell-loading flex flex-col rounded-md bg-transparent">
        {/* `DetailHeader`'s real shape: a `label-l` byline (20px line box) and a `body-s` caption
            (18px line box) — stacked and centred on a narrow frame, one row edge to edge from 48rem. */}
        <div className="image-detail-header image-detail-header-route px-4 py-3 sm:px-6">
          <div className="image-detail-header-rows">
            <div className="image-detail-header-byline flex min-h-5 min-w-0 max-w-full items-center justify-center gap-x-2 text-label-l">
              <Skeleton className="h-4 w-24 max-w-full" delay={60} />
              <Skeleton className="h-4 w-28 max-w-full" delay={120} />
            </div>
            <div className="image-detail-header-caption flex min-h-[18px] min-w-0 max-w-full items-center justify-center gap-x-2 text-body-s">
              <Skeleton className="h-3 w-24 max-w-full" delay={90} />
              <Skeleton className="h-3 w-12 max-w-full" delay={150} />
              <Skeleton className="h-3 w-8 max-w-full" delay={210} />
            </div>
          </div>
        </div>
        <div
          data-image-detail-media-pane
          className="image-detail-media-pane relative flex min-h-[32dvh] w-full items-start justify-center px-4 pt-2 pb-4 sm:px-6 md:min-h-[48dvh]"
        >
          {/* Inset matches the pane's own `px-4 pt-2 pb-4 sm:px-6` padding. */}
          <MediaLoadingPlaceholder
            variant="contained"
            size="md"
            className="image-detail-media-skeleton absolute inset-x-4 top-2 bottom-4 rounded-lg bg-surface-container-low sm:inset-x-6"
          />
        </div>
        <div className="image-detail-body image-detail-stage-body flex flex-col bg-transparent p-4 sm:p-6">
          <div className="image-detail-body-inner mx-auto flex w-full max-w-5xl flex-col gap-5">
            <DetailActions passive center={<DetailVotes image={null} pending />} />
            <DetailTagSkeleton />
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * A direct load's first byte while the server reads the picture (up to its 2.5s bound): the
 * detail's own placeholder and its back affordance — drawn in every state, loading included.
 */
export function DetailPageFallback() {
  const back = useBackOrParent('/');
  useEscapeBack(back);
  return (
    <div className="relative">
      <PageBack onClick={back} label="返回图片列表" />
      <DetailSkeleton page />
    </div>
  );
}

// ---------------------------------------------------------------------------
// The detail
// ---------------------------------------------------------------------------

export default function PicDetail({ presentation = 'page', seed = null }: PicDetailProps) {
  const params = useParams();
  const routeImageId = Number(params.id);
  const routePathname = typeof params.id === 'string' ? `/pic/${params.id}` : undefined;
  const targetCommentId = useHashEntityId('comment-', routePathname);
  const [steppedForRoute, setSteppedForRoute] = useState<number | null>(null);
  const [stepPrunedId, setStepPrunedId] = useState<number | null>(null);
  const [closingPruned, setClosingPruned] = useState(false);
  const router = useRouter();
  const session = useSession();
  const viewer = useDetailViewer(session.token);
  const overlayRef = useRef<HTMLElement>(null);
  const overlayScrollerRef = useRef<HTMLDivElement>(null);
  /** What the step's shared axis moves: the overlay's cross-fade block, or the page's column. */
  const stepContentRef = useRef<HTMLDivElement>(null);
  /** Whether something layered over the detail owns input — read at event time by the step. */
  const stepBlockedRef = useRef<() => boolean>(() => false);
  const stepImageIdRef = useRef<number>(routeImageId);
  /* The picture on screen is the step's, not the route's: 上一张 / 下一张 change it in place,
     and the route (and its `[id]`) stays the one the viewer opened on — see `useDetailStep`. */
  const {
    imageId,
    neighbours: stepNeighbours,
    loading: stepLoading,
    step: stepTo,
    bindSwipe,
    isStepping,
  } = useDetailStep({
    routeId: Number(params.id),
    contentRef: stepContentRef,
    rootRef: presentation === 'overlay' ? overlayRef : stepContentRef,
    scrollerRef: presentation === 'overlay' ? overlayScrollerRef : null,
    isBlocked: () => stepBlockedRef.current(),
    onError: (error) => showToast(apiErrorMessage(error), 'error'),
    onStepAnimatingChange: (active) => overlayRef.current?.toggleAttribute('data-image-detail-stepping', active),
    onPrepareSwap: () => {
      const leavingId = stepImageIdRef.current;
      startTransition(() => setStepPrunedId(leavingId));
    },
  });
  useLayoutEffect(() => {
    stepImageIdRef.current = imageId;
  }, [imageId]);
  useEffect(() => {
    if (imageId === routeImageId || steppedForRoute === routeImageId) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) setSteppedForRoute(routeImageId);
    });
    return () => {
      cancelled = true;
    };
  }, [imageId, routeImageId, steppedForRoute]);
  /** The two arrows' glyphs, and any strike waiting for a page-boundary spinner to hand its glyph
     back. An accepted press whose neighbour is already in hand strikes immediately in the click
     turn (alongside `playStepExit`, rather than waiting for `imageId` to commit); a press that had
     to load the next page strikes on the commit that replaces the spinner with the arrow; a
     refused press or failed load nudges nothing. */
  const previousGlyph = useRef<StepGlyphHandle>(null);
  const nextGlyph = useRef<StepGlyphHandle>(null);
  const pendingArrowStrike = useRef<StepDirection | null>(null);
  const stepLoadingRef = useRef<StepDirection | null>(stepLoading);
  const strikeArrow = (direction: StepDirection) => {
    const handle = direction === -1 ? previousGlyph.current : nextGlyph.current;
    if (handle) {
      pendingArrowStrike.current = null;
      handle.strike();
      return;
    }
    if (stepLoadingRef.current === direction) {
      pendingArrowStrike.current = direction;
    }
  };
  const stepFromArrow = (direction: StepDirection) => {
    void stepTo(direction).then((started) => {
      if (started) {
        strikeArrow(direction);
      } else if (pendingArrowStrike.current === direction) {
        pendingArrowStrike.current = null;
      }
    });
  };
  useLayoutEffect(() => {
    stepLoadingRef.current = stepLoading;
    if (stepLoading !== null) return;
    const direction = pendingArrowStrike.current;
    if (direction === null) return;
    pendingArrowStrike.current = null;
    (direction === -1 ? previousGlyph.current : nextGlyph.current)?.strike();
  }, [stepLoading]);
  /* Latch the last opening session id alone: `closing.flight`, `reversing`, `detail-idle` and
     `gallery-idle` never produce a new origin snapshot for a mounted detail, so skipping those
     publishes avoids synchronously re-rendering this tree on Close Frame 1 and on settle. */
  const heroSessionId = useSyncExternalStore(
    subscribeImageHeroRuntime,
    readHeroOpeningSessionId,
    getServerHeroOpeningSessionId,
  );
  const routeInstanceId = useId();
  const surfaceId = useMemo(() => `hero-route:${imageId}:${routeInstanceId}`, [imageId, routeInstanceId]);
  // Latch the seed for this route id: a live read would flip to null when the module
  // snapshot expires and remount the media mid-view. Re-read on a new runtime session,
  // when a fresh controller-owned snapshot may exist for this otherwise stable route id.
  const heroSeed = useMemo(() => {
    void heroSessionId;
    return getImageHeroOrigin(imageId);
  }, [imageId, heroSessionId]);

  /* A direct load's server-read record. Installed in the record cache during render — the
     resource layer's own `initial` precedent: idempotent (an entry already there is left alone),
     browser-only, and an effect would be a frame late for the hydrating pass that must not
     disagree with the server's HTML. */
  const initial = presentation === 'page' && seed?.id === imageId ? seed : null;
  const pageSeed = initial && 'image' in initial ? initial : null;
  const restricted = initial && 'requiredFilter' in initial ? initial : null;
  const gate = restricted ? (session.ready ? viewer.check(restricted) : 'checking') : 'allowed';
  const seedImage = pageSeed?.image ?? null;
  const seedNotFound = pageSeed !== null && pageSeed.image === null;
  if (seedImage && pageSeed) seedImageDetail(seedImage, pageSeed.generatedAt);
  /* The flight's row, when it is a whole record, is the first paint of this one (idempotent, and
     a record already read is kept): see `primeImageDetailFromRow`. Same render-phase precedent. */
  if (heroSeed?.image.id === imageId) primeImageDetailFromRow(heroSeed.image);

  const subscribeDetail = useCallback((listener: () => void) => subscribeImageDetail(imageId, listener), [imageId]);
  const readDetail = useCallback(() => peekImageDetail(imageId), [imageId]);
  const readDetailError = useCallback(() => peekImageDetailError(imageId), [imageId]);
  const prefetchedDetail = useSyncExternalStore(subscribeDetail, readDetail, getServerDetail);
  const recordError = useSyncExternalStore(subscribeDetail, readDetailError, getServerDetail);
  // Only the server-approved seed can paint before hydration. Recheck every cache/preview handoff
  // before exposing a record to history, translation, actions, the lightbox or the media elements.
  const rawRecord = session.ready ? (prefetchedDetail?.image ?? seedImage) : seedImage;
  const candidate = rawRecord ?? (session.ready ? (heroSeed?.image ?? null) : null);
  const access = gate === 'allowed' && candidate && session.ready ? viewer.check(candidate) : gate;
  const record = access === 'allowed' ? rawRecord : null;
  const image = access === 'allowed' ? candidate : null;
  const unrated = access === 'unrated' && Boolean(rawRecord || restricted);
  const denied = access === 'filtered' || access === 'login' || access === 'error' || unrated;
  /**
   * The media box is latched per route id, seeded once per image, so the width source
   * (hero seed record vs detail record) never switches under it and the box cannot
   * resize a beat after landing.
   *
   * Set during render rather than in an effect, so a new route id never paints a frame at
   * the previous image's aspect ratio.
   */
  const [latchedMedia, setLatchedMedia] = useState<{
    id: number;
    width: number;
    height: number;
  } | null>(null);
  const seedWidth = heroSeed?.image.width || image?.width || 0;
  const seedHeight = heroSeed?.image.height || image?.height || 0;
  const latchedMediaBox =
    latchedMedia?.id === imageId
      ? latchedMedia
      : seedWidth > 0 && seedHeight > 0
        ? { id: imageId, width: seedWidth, height: seedHeight }
        : null;
  useEffect(() => {
    if (seedWidth <= 0 || seedHeight <= 0 || latchedMedia?.id === imageId) return;
    let cancelled = false;
    const nextBox = { id: imageId, width: seedWidth, height: seedHeight };
    queueMicrotask(() => {
      if (!cancelled) setLatchedMedia((current) => (current?.id === imageId ? current : nextBox));
    });
    return () => {
      cancelled = true;
    };
  }, [imageId, latchedMedia?.id, seedHeight, seedWidth]);

  const [revealedHeroSeedAt, setRevealedHeroSeedAt] = useState<number | null>(null);
  const [finalReadyId, setFinalReadyId] = useState<number | null>(null);
  // Publish tag values after the flight (or on the next frame after an in-place step swap);
  // actions and the regular `标签` heading frame stay mounted and stable throughout.
  const [deferredBodyId, setDeferredBodyId] = useState<number | null>(() =>
    heroSeed || (presentation === 'overlay' && opensFromDetailOrigin(imageId)) ? null : imageId,
  );
  // Defer mounting `DetailActionsBar` behind the zero-hook passive copy during initial Hero
  // overlay landing; direct `/pic/[id]` loads and non-Hero overlays mount interactive immediately.
  const [actionsMounted, setActionsMounted] = useState(() => !(presentation === 'overlay' && Boolean(heroSeed)));

  /* Keyed by image id, like `finalReadyId`: the route is reused across detail↔detail
     navigations, so a per-image answer must not outlive its image. */
  const [previewFailedId, setPreviewFailedId] = useState<number | null>(null);
  const [mediaUnavailableId, setMediaUnavailableId] = useState<number | null>(null);
  const previewFailed = previewFailedId === imageId;
  const mediaUnavailable = mediaUnavailableId === imageId;
  /* A failed preview must not mask a paintable final during the opening handoff. */
  const isHeroPreview = Boolean(
    heroSeed?.image.id === imageId && heroSeed.createdAt !== revealedHeroSeedAt && !previewFailed,
  );
  const finalReady = finalReadyId === imageId;
  const deferredBodyReady = deferredBodyId === imageId;
  /* Once the viewer has settled past an opening flight (`deferredBodyId !== null`), keep
     `DetailActionsBar`'s favourites index subscribed across in-place steps while `<TagList>`
     chips still defer past `commitSwap`'s synchronous `flushSync`. */
  const actionsBodyReady = deferredBodyId !== null;

  /* What the screen is: the picture, a picture that does not exist, a read that failed, or the
     read still on its way. A deleted picture is not an outage — it gets no 重试. */
  const notFound = !image && (seedNotFound || (recordError !== null && isNotFound(recordError)));
  const loadFailed = !image && !notFound && recordError !== null;
  const isLoading = !image && !notFound && !loadFailed;
  /** The list's row is on screen but the record behind it could not be read. */
  const bodyError = image !== null && record === null && recordError !== null ? recordError : null;
  /* Offline, a record still on its way is not "loading" — nothing will arrive until the network
     does, so its placeholders give way to saying so, and the read runs again on reconnect. */
  const offline = useOffline();
  const recordPending = record === null && recordError === null && !offline;

  const mobilePullDismiss = useSyncedSetting('detailMobilePullDismiss');
  const mobileSwipeStep = useSyncedSetting('detailMobileSwipeStep');
  const [downloads, setDownloads] = useState<{ id: number; request: OriginalRequest | null }[]>([]);
  const downloading = downloads.find((item) => item.id === imageId);
  const [lightbox, setLightbox] = useState<'single' | 'slideshow' | OriginalRequest | null>(null);
  if (!image && lightbox !== null) setLightbox(null);
  const opened = typeof lightbox === 'object' ? lightbox : null;
  const transfer = opened && 'forSave' in opened ? opened : null;
  useEffect(() => {
    if (!transfer) return;
    // On a cache miss in native mode, start the preload even if the lazy viewer is still loading.
    void transfer.result.then((source) => {
      if (typeof source === 'string') {
        setLightbox((current) => (current === transfer ? { raw: transfer.raw, nativeUrl: source } : current));
      }
    });
    return () => transfer.release();
  }, [transfer]);
  const isLightboxOpen = lightbox !== null;
  const [actionsLayered, setActionsLayered] = useState(false);
  const [tailLayered, setTailLayered] = useState(false);
  const [replyActive, setReplyActive] = useState(false);
  const cancelReplyRef = useRef<(() => boolean) | null>(null);

  const overlayContentRef = useRef<HTMLDivElement>(null);
  const overlayAnchorRef = useRef<HTMLDivElement>(null);
  const overlayFixedAnchorRef = useRef<HTMLDivElement>(null);
  const overlaySurfaceRef = useRef<HTMLDivElement>(null);
  const overlayBackRef = useRef<HTMLButtonElement>(null);
  const detailTargetRef = useRef<HTMLDivElement>(null);
  const previewSurfaceRef = useRef<string | null>(null);

  const heroNavigation = useMemo(
    () => ({
      push: (href: string) => router.push(href, { scroll: false }),
      replace: (href: string) => router.replace(href, { scroll: false }),
    }),
    [router],
  );

  const handleDetailTargetChange = useCallback(
    (ownerSurfaceId: string, target: HTMLDivElement | null) => {
      if (ownerSurfaceId !== surfaceId) return;
      detailTargetRef.current = target;
      updateImageHeroRouteTarget(surfaceId, target);
    },
    [surfaceId],
  );

  const handlePreviewPaintable = useCallback(
    (ownerSurfaceId: string, target: HTMLDivElement) => {
      if (ownerSurfaceId !== surfaceId) return;
      previewSurfaceRef.current = surfaceId;
      detailTargetRef.current = target;
      markImageHeroRoutePreviewPaintable(surfaceId, target);
    },
    [surfaceId],
  );

  /* Both are overlay-only in practice, and that is a property of `surfaceId`: it is passed
     down only in the overlay presentation, and the media components will not report a
     failure without one — the failure they answer is a flight stranded waiting for a
     paintable layer. The id comparison keeps a stale surface's report off the live one. */
  const handlePreviewFailed = useCallback(
    (ownerSurfaceId: string) => {
      if (ownerSurfaceId !== surfaceId) return;
      setPreviewFailedId(imageId);
    },
    [imageId, surfaceId],
  );

  const handleMediaUnavailable = useCallback(
    (ownerSurfaceId: string) => {
      if (ownerSurfaceId !== surfaceId) return;
      setMediaUnavailableId(imageId);
    },
    [imageId, surfaceId],
  );

  useLayoutEffect(() => {
    if (presentation !== 'overlay') return;
    const overlay = overlayRef.current;
    const scroller = overlayScrollerRef.current;
    const content = overlayContentRef.current;
    const surface = overlaySurfaceRef.current;
    if (!overlay || !scroller || !content || !surface) return;
    return registerImageHeroRoute({
      surfaceId,
      imageId,
      overlay,
      scroller,
      content,
      surface,
      target: detailTargetRef.current,
      floatingBack: overlayBackRef.current,
      anchor: overlayAnchorRef.current,
      fixedAnchor: overlayFixedAnchorRef.current,
      previewPaintable: previewSurfaceRef.current === surfaceId,
      resolvedWithoutMedia: false,
    });
  }, [imageId, presentation, surfaceId]);

  /* An open nothing flew into — from a history row, a link in a comment, Forward — still arrives:
     out of the row it was pressed in, or with the plain arrival (`lib/detailTransit.ts`). Before
     the first paint, and once per overlay: a step to the next picture keeps this one, and the
     picture is read off the overlay's own route id, which a step does not change. */
  useLayoutEffect(() => {
    if (presentation !== 'overlay' || !overlayRef.current) return;
    return playDetailEntrance(overlayRef.current);
  }, [presentation]);

  /**
   * Tell the controller there will never be anything to hand off to, so the container
   * transform can finish and the failure surface in its place — otherwise a failed load
   * leaves the flight waiting out a 30s timeout with this page sealed behind it. A withheld
   * picture has no media target either.
   */
  const resolvedWithoutMedia = presentation === 'overlay' && (denied || notFound || loadFailed || mediaUnavailable);
  useEffect(() => {
    if (!resolvedWithoutMedia) return;
    markImageHeroRouteResolvedWithoutMedia(surfaceId);
  }, [resolvedWithoutMedia, surfaceId]);

  /* The picture's name in the tab while the viewer is open over the list (the list's own title
     comes back on close). A direct load's title is the route's metadata. */
  useEffect(() => {
    if (presentation !== 'overlay') return;
    const previous = document.title;
    document.title = `#${imageId} - PicPony`;
    return () => {
      document.title = previous;
    };
  }, [imageId, presentation]);

  /* One visit per picture, once its record is in (a profile's row has no uploader yet). The
     mounted detail records it, so a prefetch alone never does. */
  const recordedVisitRef = useRef<number | null>(null);
  useEffect(() => {
    const token = session.token;
    if (!token || !record || recordedVisitRef.current === record.id) return;
    recordedVisitRef.current = record.id;
    void addBrowsingHistory(token, {
      image_id: record.id,
      preview_url: historyPreviewUrl(record),
      uploader: record.uploader || '匿名用户',
    }).catch(() => {});
  }, [record, session.token]);

  // ---- The record, and the body under the picture ----
  /* The read starts (or joins the one a hover started) on the first render; a failure lands in
     the record cache's error slot, which the screen reads. Not re-run on the answer: after a
     failure, re-running would retry in a loop. A server that answered 404 is taken at its word. */
  useEffect(() => {
    if (seedNotFound || gate !== 'allowed') return;
    void prefetchImageDetail(imageId).catch(() => {});
  }, [imageId, seedNotFound, gate]);

  const retryRecord = useCallback(() => {
    void prefetchImageDetail(imageId).catch(() => {});
  }, [imageId]);

  /* Back online: a read that failed for want of a network tries again by itself. */
  const recordFailedRetryably = gate === 'allowed' && recordError !== null && isRetryable(recordError);
  useEffect(() => {
    if (!recordFailedRetryably) return;
    window.addEventListener('online', retryRecord);
    return () => window.removeEventListener('online', retryRecord);
  }, [recordFailedRetryably, retryRecord]);

  // Upgrade the landing passive actions bar to the live `DetailActionsBar` one frame after
  // `detail-idle`, strictly independent of record arrival so primary actions become interactive
  // right after handoff without inflating the `opening.landed` commit.
  useEffect(() => {
    if (actionsMounted) return;
    let cancelled = false;
    let frame = 0;
    const clearFrame = () => {
      if (!frame) return;
      cancelAnimationFrame(frame);
      frame = 0;
    };
    const isReady = () => getImageHeroRuntime().phase === 'detail-idle';
    const sync = () => {
      if (cancelled) return;
      if (!isReady()) {
        clearFrame();
        return;
      }
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (cancelled || !isReady()) return;
        startTransition(() => setActionsMounted(true));
      });
    };
    sync();
    const unsub = subscribeImageHeroRuntime(sync);
    return () => {
      cancelled = true;
      clearFrame();
      unsub();
    };
  }, [actionsMounted]);

  // Only values and rich content wait for the flight. On an in-place step from an already-settled
  // picture, wait until `playStepEnter` settles before mounting `<TagList>` chips so step frames
  // stay clean while header, media, actions and the `标签` heading remain stable.
  // Fixed chrome stays visible throughout; see docs/hero.md#data-and-handoff.
  useEffect(() => {
    if (deferredBodyId === imageId) return;
    let cancelled = false;
    let frame = 0;
    let unsubStep: (() => void) | null = null;
    let cancelSettle: (() => void) | null = null;
    const canPublishBody = () =>
      !isImageHeroStepAnimating() && isImageHeroDetailDataPublishable(imageId) && isImageHeroDetailBodyPublishable();
    const publish = () => {
      if (cancelled) return;
      heroProbeMark('hx:t:body-publish');
      startTransition(() => {
        setDeferredBodyId(imageId);
        setStepPrunedId(null);
      });
    };
    const armSettle = () => {
      if (cancelled || cancelSettle) return;
      cancelSettle = publishWhenHeroSettled(publish, {
        idle: true,
        canPublish: canPublishBody,
      });
    };
    const scheduleStepPublish = () => {
      if (cancelled || frame) return;
      if (isImageHeroStepAnimating()) {
        if (!unsubStep) {
          unsubStep = subscribeImageHeroRuntime(() => {
            if (isImageHeroStepAnimating()) return;
            unsubStep?.();
            unsubStep = null;
            scheduleStepPublish();
          });
        }
        return;
      }
      if (!canPublishBody()) {
        armSettle();
        return;
      }
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (cancelled) return;
        if (isImageHeroStepAnimating()) {
          scheduleStepPublish();
          return;
        }
        if (!canPublishBody()) {
          armSettle();
          return;
        }
        publish();
      });
    };
    if (deferredBodyId !== null) {
      scheduleStepPublish();
    } else {
      armSettle();
    }
    return () => {
      cancelled = true;
      if (frame) cancelAnimationFrame(frame);
      unsubStep?.();
      unsubStep = null;
      cancelSettle?.();
    };
  }, [deferredBodyId, imageId]);

  /* If a step pruned `<DetailBodyTail>` late in `playStepExit` and was then reverted or cancelled
     back to the same `imageId`, restore it as soon as step motion settles — including when stepping
     already settled before this effect subscribed. */
  useEffect(() => {
    if (stepPrunedId === null) return;
    let cancelled = false;
    const clearIfQuiet = () => {
      if (cancelled || isImageHeroStepAnimating()) return;
      startTransition(() => setStepPrunedId(null));
    };
    const unsub = subscribeImageHeroRuntime(clearIfQuiet);
    if (!isImageHeroStepAnimating()) queueMicrotask(clearIfQuiet);
    return () => {
      cancelled = true;
      unsub();
    };
  }, [stepPrunedId]);

  /* During a container return at the top of the detail, `[data-image-detail-crossfade]` fades out
     over `HERO_RETURN_FADE` (0..30% of the leg) and floating chrome over `HIDE_CONTENT_DURATION_MS`.
     Pruning the lower body (`<DetailActionsBar>`, `<DetailBodyTail>`, placeholder) and floating
     step arrows once those fades finish (scaled with the `image` motion clock) keeps
     `<DetailHeader>` and `<DetailImage>`/`<DetailVideo>` (`route.target`) unshifted while moving
     heavy Fiber unmount off `ensureBackground`'s synchronous `popstate` commit at landing;
     reversing restores them. Pull-to-dismiss fades `[data-image-detail-reveal]` across the entire
     leg (`buildDismissAnimations`), so skip mid-flight pruning whenever a pull surface or dismiss
     gesture owns the closing flight. */
  useEffect(() => {
    if (presentation !== 'overlay') return;
    let timer = 0;
    let closingDismiss = false;
    const isPullDismissActive = () =>
      Boolean(
        overlayRef.current?.hasAttribute('data-image-hero-pulling') ||
        (typeof document !== 'undefined' && document.documentElement.hasAttribute('data-image-hero-dismiss-gesture')),
      );
    const clear = () => {
      if (!timer) return;
      window.clearTimeout(timer);
      timer = 0;
    };
    const sync = () => {
      const runtime = getImageHeroRuntime();
      if (runtime.phase === 'closing.flight' && runtime.direction === 'back') {
        if (isPullDismissActive()) {
          closingDismiss = true;
          clear();
          return;
        }
        if (closingDismiss || timer) return;
        const delay = Math.ceil(scaledMs(CLOSE_PRUNE_BASE_MS, 'image'));
        if (delay <= 0) return;
        timer = window.setTimeout(() => {
          timer = 0;
          const live = getImageHeroRuntime();
          if (live.phase !== 'closing.flight' || live.direction !== 'back' || isPullDismissActive()) return;
          const scroller = overlayScrollerRef.current;
          if (scroller && scroller.scrollTop > 0.5) return;
          startTransition(() => setClosingPruned(true));
        }, delay);
        return;
      }
      closingDismiss = false;
      clear();
      if (runtime.phase !== 'gallery-idle') {
        setClosingPruned((current) => (current ? false : current));
      }
    };
    sync();
    const unsub = subscribeImageHeroRuntime(sync);
    return () => {
      unsub();
      clear();
    };
  }, [presentation]);

  // ---- Lightbox & gated warmup ----
  const pointerEnterPosRef = useRef<{ x: number; y: number } | null>(null);
  const cancelLightboxWarmRef = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      cancelLightboxWarmRef.current?.();
      cancelLightboxWarmRef.current = null;
    },
    [],
  );

  const canWarmLightbox = useCallback(
    () =>
      !lightboxWarmed &&
      isImageHeroPublicationQuiet() &&
      !isStepping() &&
      (typeof document === 'undefined' || !document.documentElement.hasAttribute('data-image-hero-dismiss-gesture')),
    [isStepping],
  );

  const handleMediaPointerEnter = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'touch' || lightboxWarmed) return;
    /* Record entry coordinates without warming immediately: a stationary cursor left over the
       viewport during a desktop open fires synthetic `pointerenter` right on `detail-idle`. */
    pointerEnterPosRef.current = { x: event.clientX, y: event.clientY };
  }, []);

  const handleMediaPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.pointerType === 'touch' || lightboxWarmed || cancelLightboxWarmRef.current) return;
      const origin = pointerEnterPosRef.current;
      if (!origin) {
        pointerEnterPosRef.current = { x: event.clientX, y: event.clientY };
        return;
      }
      if (Math.hypot(event.clientX - origin.x, event.clientY - origin.y) < LIGHTBOX_HOVER_MOVE_PX) return;
      if (!canWarmLightbox()) return;
      cancelLightboxWarmRef.current = runWhenIdle(() => {
        cancelLightboxWarmRef.current = null;
        if (canWarmLightbox()) warmLightbox();
      }, LIGHTBOX_IDLE_WARM_MS);
    },
    [canWarmLightbox],
  );

  const handleMediaPointerLeave = useCallback(() => {
    pointerEnterPosRef.current = null;
    cancelLightboxWarmRef.current?.();
    cancelLightboxWarmRef.current = null;
  }, []);

  const handleMediaPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      /* Never evaluate the 53 KB lightbox chunk on touch pointerdown (which starts pull-to-dismiss
         and swipe-step gestures) or while a Hero/step transition is active. */
      if (event.pointerType === 'touch' || !canWarmLightbox()) return;
      cancelLightboxWarmRef.current?.();
      cancelLightboxWarmRef.current = null;
      warmLightbox();
    },
    [canWarmLightbox],
  );

  const handleMediaFocus = useCallback(() => {
    if (!canWarmLightbox()) return;
    cancelLightboxWarmRef.current?.();
    cancelLightboxWarmRef.current = null;
    warmLightbox();
  }, [canWarmLightbox]);

  const handleOpenSlideshow = useCallback(() => {
    if (isStepping() || !isImageHeroPublicationQuiet()) return;
    warmLightbox();
    setLightbox('slideshow');
  }, [isStepping]);

  const handleCloseLightbox = useCallback(() => setLightbox(null), []);

  const handleFinalReady = useCallback(
    (ownerSurfaceId?: string) => {
      if (presentation === 'overlay' && ownerSurfaceId !== surfaceId) return;
      setFinalReadyId(imageId);
    },
    [imageId, presentation, surfaceId],
  );

  useEffect(() => {
    if (!finalReady) return;
    return publishWhenHeroSettled(
      () => {
        if (heroSeed) setRevealedHeroSeedAt(heroSeed.createdAt);
      },
      { idle: false, canPublish: () => isImageHeroDetailDataPublishable(imageId) },
    );
  }, [finalReady, heroSeed, imageId]);

  // ---- Navigation ----
  const backOrParent = useBackOrParent('/');
  const handleBackToGallery = useCallback(() => {
    if (interruptImageHero()) return;

    if (presentation === 'page') {
      /* A page is either a cold entry — back through history when the entry behind is the
         app's, otherwise up to the gallery in place of this entry, never a push (R4-041) — or
         a reload of an open overlay, whose ladder is still in history with nothing behind it:
         that collapses to the list it was opened from, its search and page intact (R10-003). */
      const orphan = leaveImageHeroOrphanLadder();
      if (!orphan) {
        backOrParent();
        return;
      }
      void orphan.collapsed.then((landed) => {
        if (!landed) router.replace(orphan.background, { scroll: false });
      });
      return;
    }
    void requestImageHeroClose({ imageId, navigation: heroNavigation, cause: 'button' });
  }, [backOrParent, heroNavigation, imageId, presentation, router]);

  /* **Modal to the list, not to the app.** The overlay covers the content area and nothing else:
     the list beneath goes `inert` once the picture has landed, while the app bar and the drawer
     stay live beside it — exactly as they are on the detail's own page, where a direct visit
     always had them. Making them inert as well left a docked drawer and an app bar on screen that
     no click reached. So focus enters on open and returns to the card on close, but Tab may leave
     for the chrome (`containFocus: false`), and the section is a non-modal dialog. */
  useOverlayLayer(presentation === 'overlay' && !isLightboxOpen, overlayRef, {
    containFocus: false,
    onClose: () => {
      if (cancelReplyRef.current?.()) return;
      handleBackToGallery();
    },
    /* The card of the picture on screen, in the active pane (a profile keeps uploads and
       favourites both mounted, and the same picture can be in each). A card still on a page
       the list has yet to turn to is not here: the controller focuses it once revealed. */
    returnFocus: () => findImageHeroCardLink(imageId) ?? findDetailOriginLink(imageId),
  });

  /* The drawer row of the very page this overlay covers means 返回 (`SidebarNav`'s reselect):
     the shell reaches this 返回 through the runtime, since it must not import the engine. */
  useEffect(() => {
    if (presentation !== 'overlay') return;
    return registerImageDetailClose(handleBackToGallery);
  }, [handleBackToGallery, presentation]);

  /* An arrow a step made unavailable (the list's true end) cannot keep focus, and the browser
     would drop it on the document at the next frame: hand it to the other arrow first. */
  const prevStepDisabled = stepNeighbours.previous === null && !stepNeighbours.canLoadPrevious;
  const nextStepDisabled = stepNeighbours.next === null && !stepNeighbours.canLoadNext;
  useLayoutEffect(() => {
    if (!prevStepDisabled && !nextStepDisabled) return;
    const active = document.activeElement;
    if (!(active instanceof HTMLButtonElement) || !active.disabled) return;
    const group = active.closest<HTMLElement>('[data-image-detail-step]');
    if (!group) return;
    const sibling = [...group.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button !== active && !button.disabled,
    );
    (sibling ?? overlayRef.current)?.focus({ preventScroll: true });
  }, [imageId, nextStepDisabled, prevStepDisabled, stepNeighbours.inSequence]);

  // Stable dismiss bind: rebinding on isLoading/modal state disposed the gesture
  // mid-pull and made pull-to-dismiss feel random.
  const dismissCanStartRef = useRef<() => boolean>(() => true);
  const layered = Boolean(image) && (isLightboxOpen || actionsLayered || tailLayered);

  useLayoutEffect(() => {
    stepBlockedRef.current = () => layered;
    /* A step moving the content (or a finger paging it) and a pull are two hands on one
       surface: whichever started first keeps it. */
    dismissCanStartRef.current = () => !layered && !isStepping();
  }, [isStepping, layered]);

  useEffect(() => {
    if (presentation !== 'overlay' || !mobilePullDismiss) return;
    return bindImageHeroDismissGesture(surfaceId, () => dismissCanStartRef.current(), heroNavigation);
  }, [heroNavigation, mobilePullDismiss, presentation, surfaceId]);

  /* Escape leaves the screen — unless something is layered over it, which owns the key and
     closes itself first; a reply in progress is dropped before the screen is left. */
  useEscapeBack(handleBackToGallery, !layered && !replyActive);
  useEffect(() => {
    if (!replyActive || layered) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !isImeEvent(event)) {
        cancelReplyRef.current?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [layered, replyActive]);

  // ---- The one-click image translation (decision 15) ----
  const mounted = useMounted();
  const mediaUrl = useMediaUrl();
  const detailSize = useDetailImageSize();
  const detailVideoSize = useDetailVideoSize();
  const preferWebm = !mounted || supportsWebmVideo();
  const facts = image ? mediaFacts(image, { preferWebm, detailSize, detailVideoSize }) : null;
  const routeFinal = (src: string) => (facts?.smallSource ? src : mediaUrl(src));
  // A medium or large alias is already the original. Reuse its host and native cache mode for Save too.
  const sameFile = facts && !facts.isVideo && facts.fullSrc === facts.imageSrc;
  /* The service keys its cache on the original's canonical URL. */
  const translationSource = facts && !facts.isVideo && image?.view_url ? image.view_url : null;
  const translationEnabled = useSyncExternalStore(subscribeTranslateSwitch, readTranslateSwitch, serverTranslateSwitch);
  const translateOff = translationEnabled === false;
  const [switchCheck, setSwitchCheck] = useState<{ imageId: number; source: string; start: () => void } | null>(null);
  if (switchCheck && (switchCheck.imageId !== imageId || switchCheck.source !== translationSource))
    setSwitchCheck(null);
  const imageTranslation = useImageTranslation(translateOff ? null : translationSource, {
    onFinished: () => showToast('翻译完成，已显示译图', 'success'),
    onBroken: () => showToast('译图暂时无法显示，已恢复原图', 'error'),
  });
  const translationBusy =
    switchCheck !== null ||
    imageTranslation.phase === 'requesting' ||
    imageTranslation.phase === 'translating' ||
    imageTranslation.phase === 'loading';
  // The setting read is shared; the intent to start a job belongs to this visit to this picture only.
  useLayoutEffect(() => {
    if (!switchCheck) return;
    let current = true;
    void translateSwitch.read({}).then(
      (enabled) => {
        if (!current) return;
        setSwitchCheck(null);
        if (enabled) switchCheck.start();
        else showToast('图片翻译暂未开放', 'info');
      },
      (error: unknown) => {
        if (!current) return;
        setSwitchCheck(null);
        showToast(apiErrorMessage(error, '图片翻译暂时不可用'), 'error');
      },
    );
    return () => {
      current = false;
    };
  }, [switchCheck]);
  const handleTranslate = () => {
    if (!translationSource || translationBusy) return;
    if (imageTranslation.phase !== 'idle') imageTranslation.toggle();
    else setSwitchCheck({ imageId, source: translationSource, start: imageTranslation.toggle });
  };

  // ---- Download (shared by DetailActionsBar and PicLightbox) ----
  const handleDownload = (onSaved?: () => void) => {
    if (!image || downloading) return;
    const source = {
      id: image.id,
      url: facts?.fullSrc ?? '',
      format: image.format,
      width: image.width,
      height: image.height,
      size: image.size,
      sha512_hash: image.sha512_hash,
    };
    if (!source.url) {
      showToast('原图地址缺失，无法下载', 'error');
      return;
    }
    // Save can precede zoom, or vice versa. Keep only the in-flight jobs for this detail.
    const current = opened?.raw === source.url ? opened : null;
    const request =
      current ??
      (sameFile ? { raw: source.url, nativeUrl: routeFinal(source.url) } : startParallelOriginal(source.url, source));
    const job = { id: image.id, request };
    const done = () => setDownloads((current) => current.filter((item) => item !== job));
    setDownloads((current) => [...current, job]);
    void downloadOriginal(source, undefined, request).then(
      () => {
        done();
        // The browser has received the save request, not a file-system completion signal.
        onSaved?.();
      },
      () => {
        done();
        showToast('原图下载失败', 'error', {
          action: {
            label: '在新标签页打开',
            viewerSafe: true,
            /* Open the canonical original URL directly in a new tab on a fresh gesture. */
            onClick: () => window.open(source.url, '_blank', 'noopener,noreferrer'),
          },
        });
      },
    );
  };

  /* The overlay's own horizontal inset, and only where there is not one already: in the
     `page` presentation `[data-page-content]` already insets. Horizontal only — a geometry
     contract: `HeroStage` renders the landing target inside `image-detail-page mx-auto
     max-w-5xl px-2 sm:px-4` with no vertical padding, and the Stage and this must produce
     pixel-identical boxes or the handoff visibly shifts. If this gains vertical padding, the
     Stage gains the same padding in the same commit. */
  const overlayGutter = presentation === 'overlay' ? 'px-2 sm:px-4' : '';

  /**
   * `centred` threads the `StatusView fill` chain: `fill` is `flex-1`, so every box
   * between the block and the scroller must be a flex column or the `1` has nothing to
   * divide.
   */
  const renderDetailShell = (content: ReactNode, centred = false) => {
    if (presentation === 'page') {
      return (
        <div
          ref={stepContentRef}
          tabIndex={-1}
          className={cn('relative focus-visible:outline-hidden', centred && 'flex flex-1 flex-col')}
        >
          <PageBack onClick={handleBackToGallery} label="返回图片列表" />
          {content}
        </div>
      );
    }

    return (
      <section
        ref={overlayRef}
        data-image-detail-overlay
        data-image-hero-route-id={String(imageId)}
        data-image-hero-surface-id={surfaceId}
        role="dialog"
        aria-label="图片详情"
        tabIndex={-1}
        className="image-detail-route absolute inset-0 z-detail-overlay overflow-hidden"
      >
        {/* The dialog's first element, so it is the first Tab stop — it is the first thing on
            screen (R10-008). Absolutely placed, so nothing moves; outside the window and
            counter-scale below, so the container transform never scales it. No
            `data-image-detail-reveal`: its entrance is the `floatingBack` branch of
            `buildOverlayAnimations`, and the pull gesture reaches it by a compound selector. */}
        <DetailBack
          ref={overlayBackRef}
          data-image-detail-back-button
          data-image-detail-floating-back="route"
          data-image-hero-route-id={String(imageId)}
          aria-keyshortcuts="Escape"
          title="返回图片列表（Esc）"
          onClick={handleBackToGallery}
          className="image-detail-back"
        />
        {/* Keep the pair outside the sliding content. The split info header reserves its
            trailing edge for them so neither scrolling nor changing aspect ratio moves a
            button under the pointer. */}
        {stepNeighbours.inSequence && !closingPruned && (
          <div data-image-detail-step data-image-detail-chrome className="image-detail-step">
            <IconButton
              variant="quiet"
              size="md"
              icon={<StepGlyph ref={previousGlyph} d={CHEVRON_LEFT} direction={-1} />}
              data-image-detail-step-arrow
              aria-label="上一张"
              disabled={prevStepDisabled}
              loading={stepLoading === -1}
              onClick={() => stepFromArrow(-1)}
            />
            <IconButton
              variant="quiet"
              size="md"
              icon={<StepGlyph ref={nextGlyph} d={CHEVRON_RIGHT} direction={1} />}
              data-image-detail-step-arrow
              aria-label="下一张"
              disabled={nextStepDisabled}
              loading={stepLoading === 1}
              onClick={() => stepFromArrow(1)}
            />
          </div>
        )}
        {/* The container transform's window and counter-scale, structurally identical
            to `HeroStage`'s pair (the handoff depends on that), inert until
            `buildContainerAnimations` drives them. */}
        <div data-image-detail-clip className="image-detail-clip absolute inset-0">
          <div data-image-detail-unclip className="image-detail-unclip absolute inset-0">
            <div ref={overlaySurfaceRef} data-image-detail-surface className="absolute inset-0 bg-surface" />
            <ScrollArea
              axis="y"
              defer
              className="os-detail-slot absolute inset-0 z-10 flex"
              viewportRef={overlayScrollerRef}
              viewportClassName={cn(
                'image-detail-overlay-scroll main-scrollbar relative h-full w-full min-h-0 flex-1 overflow-y-auto overscroll-contain',
                mobilePullDismiss && 'touch-pan-x touch-pan-y touch-pinch-zoom',
              )}
            >
              <div
                ref={overlayContentRef}
                className={cn('image-detail-overlay-content relative min-h-full w-full', centred && 'flex flex-col')}
              >
                {/* The container transform's cross-fade block — see HERO_CONTENT_SELECTOR — and
                    what a step's shared axis moves (`useDetailStep`); the two never run together. */}
                <div
                  ref={stepContentRef}
                  data-image-detail-crossfade
                  className={cn('w-full', centred && 'flex flex-1 flex-col')}
                  style={closingPruned ? { visibility: 'hidden' } : undefined}
                >
                  {content}
                </div>
              </div>
              {/* The flight's plane once the route owns an open's scroll: the flyer is planted
                  here and rides the route's own native scroll (`HeroController.promoteAdoption`),
                  as on the Stage's anchor before it. Empty otherwise; the controller owns it. */}
              <div
                ref={overlayAnchorRef}
                data-image-hero-route-anchor
                aria-hidden="true"
                className="image-hero-stage-anchor"
              />
            </ScrollArea>
            {/* Non-scrolling plane for sticky split targets — mirrors `HeroStage`'s copy so
                `promoteAdoption` can replant a mid-flight flyer without leaving sticky space. */}
            <div
              ref={overlayFixedAnchorRef}
              data-image-hero-fixed-anchor
              aria-hidden="true"
              className="image-hero-stage-anchor"
            />
          </div>
        </div>
      </section>
    );
  };

  // --- Loading ---
  if (access === 'checking') {
    return renderDetailShell(<PageLoadingIndicator delay={100} holdFooter label="正在确认查看权限…" />);
  }
  if (access === 'error') {
    return renderDetailShell(<ErrorRetry fill title="查看权限确认失败" onRetry={viewer.refresh} />, true);
  }
  if (access === 'login') {
    return renderDetailShell(<SignInRequired fill description="登录并满足内容分级要求后，即可查看此图片" />, true);
  }
  if (access === 'filtered' || unrated) {
    return renderDetailShell(
      <EmptyState
        fill
        title="图片受限"
        description={unrated ? '无法确认此图片的内容分级' : '当前的内容筛选设置不允许查看此图片'}
      />,
      true,
    );
  }

  if (isLoading) {
    /* Never a landing target — the flight is over before this can mount — so it is free to
       carry the vertical padding the real render must not. */
    return renderDetailShell(<DetailSkeleton gutter={overlayGutter} page={presentation === 'page'} />);
  }

  // --- A picture that does not exist, or a read that failed ---
  if (notFound || loadFailed || !image || !facts) {
    /* `fill`, because this block is the whole screen in both presentations. The list's own
       exits stay offered: step past a picture that is gone. */
    const canPrevious = stepNeighbours.previous !== null || stepNeighbours.canLoadPrevious;
    const canNext = stepNeighbours.next !== null || stepNeighbours.canLoadNext;
    /* Offline, the read runs again by itself on reconnect: no 重试 to press meanwhile. */
    const retryable = loadFailed && !offline && isRetryable(recordError);
    const stepActions = stepNeighbours.inSequence && (canPrevious || canNext);
    const actions =
      stepActions || retryable ? (
        <div className="flex flex-wrap justify-center gap-3">
          {retryable && (
            <Button variant="filled" onClick={retryRecord}>
              重试
            </Button>
          )}
          {stepActions && canPrevious && (
            <Button variant="tonal" loading={stepLoading === -1} onClick={() => void stepTo(-1)}>
              上一张
            </Button>
          )}
          {stepActions && canNext && (
            <Button variant="tonal" loading={stepLoading === 1} onClick={() => void stepTo(1)}>
              下一张
            </Button>
          )}
        </div>
      ) : undefined;
    return renderDetailShell(
      notFound ? (
        <EmptyState fill title="图片不存在" description="该图片可能已被删除" action={actions} />
      ) : (
        <ErrorRetry
          fill
          title="图片加载失败"
          message={offline ? '网络不可用，恢复后自动加载' : apiErrorMessage(recordError)}
          action={actions}
        />
      ),
      true,
    );
  }

  const detailHeroStyle = getHeroMediaStyle(latchedMediaBox ?? { width: image.width, height: image.height });
  /* A direct load has no card to borrow a bitmap from: the record's thumbnail stands in until
     the full picture is decoded (a still — an animated thumbnail would restart the animation). */
  const directPreview = heroSeed ? undefined : detailStillPreview(image);
  const previewSrc = heroSeed?.previewSrc ?? directPreview;
  const nativeUrl =
    opened && 'nativeUrl' in opened && opened.raw === facts.fullSrc && !imageTranslation.shown
      ? opened.nativeUrl
      : undefined;
  const handleOpenLightbox = () => {
    if (!isImageHeroPublicationQuiet()) return;
    warmLightbox();
    if (facts.isVideo || imageTranslation.shown || !facts.fullSrc) {
      setLightbox('single');
      return;
    }
    // Decide once per open. A preference change in another tab must not restart a live image.
    const raw = facts.fullSrc;
    const canShare = !sameFile && !isAnimatedImage(image);
    const existing = downloading?.request;
    const shared = canShare && existing?.raw === raw ? existing : null;
    const request = shared ?? (canShare ? startParallelOriginal(raw, image, typeof ImageDecoder === 'function') : null);
    setLightbox(request ?? { raw, nativeUrl: sameFile ? routeFinal(raw) : mediaUrl(raw) });
  };
  const canTranslate = Boolean(translationSource) && !translateOff;
  const activeTargetCommentId = imageId === routeImageId && steppedForRoute !== routeImageId ? targetCommentId : null;

  return renderDetailShell(
    <div
      className={cn(
        'image-detail-page mx-auto max-w-5xl',
        presentation === 'page' && 'page-back-room-5xl',
        overlayGutter,
      )}
    >
      <div className="image-detail-shell flex flex-col rounded-md bg-transparent">
        {/* Title and measurements. The back affordance is `renderDetailShell`'s, both
            presentations — an inline copy would be a second one. Updated in place across steps. */}
        <DetailHeader
          image={image}
          layout={presentation}
          pending={recordPending}
          referenceNow={pageSeed?.generatedAt ?? null}
        />

        {/* The picture. No minimum height: the box already has the picture's aspect ratio, and a
            floor under a small picture was a band of empty well. The Stage's well matches. */}
        <div
          data-image-detail-media-pane
          className="image-detail-media-pane relative flex w-full items-start justify-center px-4 pt-2 pb-4 sm:px-6"
        >
          {/* The picture's box, and where a finger pages (decision 19) when mobile swipe is enabled.
              It takes the hero geometry — an in-flow flex item exactly like the Stage's landing
              target — and the media fills it. While swipe stepping is on, it leaves `pan-x` out of
              its touch action so the browser never claims a horizontal drag (pull-down and pinch
              keep theirs); when disabled, the browser keeps native horizontal panning. A video
              pages too, except from the band along its bottom edge, where its own controls take
              the drag. */}
          <div
            ref={mobileSwipeStep ? bindSwipe : undefined}
            data-image-detail-media
            className={cn('relative flex-none', mobileSwipeStep && 'touch-pan-y touch-pinch-zoom')}
            style={detailHeroStyle}
            onPointerEnter={handleMediaPointerEnter}
            onPointerMove={handleMediaPointerMove}
            onPointerLeave={handleMediaPointerLeave}
            onPointerDown={handleMediaPointerDown}
            onFocus={handleMediaFocus}
          >
            {facts.isVideo ? (
              <DetailVideo
                key={`${image.id}:${heroSeed?.createdAt ?? 0}`}
                imageId={image.id}
                previewSrc={heroSeed?.previewSrc || undefined}
                previewKind={heroSeed?.mediaType}
                previewFrame={heroSeed?.previewFrame}
                posterSrc={facts.videoPosterSrc ?? undefined}
                finalSrc={routeFinal(facts.videoSrc)}
                fallbackSrc={facts.videoFallbackSrc ? routeFinal(facts.videoFallbackSrc) : undefined}
                alt={describeImage(image)}
                style={MEDIA_FILL}
                heroActive={isHeroPreview && !deferredBodyReady}
                surfaceId={presentation === 'overlay' ? surfaceId : undefined}
                onTargetChange={handleDetailTargetChange}
                onPreviewReady={handlePreviewPaintable}
                onFinalReady={handleFinalReady}
                onPreviewFailed={handlePreviewFailed}
                onMediaUnavailable={handleMediaUnavailable}
              />
            ) : (
              <DetailImage
                key={`${image.id}:${heroSeed?.createdAt ?? 0}`}
                imageId={image.id}
                previewSrc={previewSrc}
                finalSrc={routeFinal(facts.imageSrc)}
                alt={describeImage(image)}
                width={image.width}
                height={image.height}
                style={MEDIA_FILL}
                heroActive={isHeroPreview && !deferredBodyReady}
                surfaceId={presentation === 'overlay' ? surfaceId : undefined}
                onTargetChange={handleDetailTargetChange}
                onPreviewReady={handlePreviewPaintable}
                onFinalReady={handleFinalReady}
                onPreviewFailed={handlePreviewFailed}
                onMediaUnavailable={handleMediaUnavailable}
                onOpen={handleOpenLightbox}
                translationSrc={imageTranslation.url}
                showTranslation={imageTranslation.shown}
                onTranslationError={imageTranslation.reportBroken}
              />
            )}
          </div>
        </div>

        {/* The body: the picture's actions (with votes centred inside), its description and
            sources, its tags, and the comments — in that order on screen and for the keyboard. */}
        <div
          data-image-detail-reveal="body"
          className="image-detail-body image-detail-deferred flex min-h-[var(--image-detail-body-min-height)] flex-col bg-transparent p-4 sm:p-6"
          // Ordinary painted content, deliberately: skipping or containing this subtree made
          // the first scroll after a handoff reveal blank space (see the deferred-body rule in
          // globals.css). Stated inline so no utility can reintroduce the isolation.
          style={{ contentVisibility: 'visible', contain: 'none' }}
        >
          <div className="image-detail-body-inner mx-auto flex w-full max-w-5xl flex-col gap-5">
            {!closingPruned && (
              <>
                <div>
                  {actionsMounted ? (
                    <>
                      <DetailActionsBar
                        imageId={imageId}
                        image={image}
                        record={record}
                        recordPending={recordPending}
                        deferredBodyReady={actionsBodyReady}
                        downloading={Boolean(downloading)}
                        canTranslate={canTranslate}
                        translationShown={imageTranslation.shown}
                        translationBusy={translationBusy}
                        onDownload={handleDownload}
                        onSlideshow={
                          facts.fullSrc && stepNeighbours.inSequence && !(prevStepDisabled && nextStepDisabled)
                            ? handleOpenSlideshow
                            : undefined
                        }
                        onTranslate={handleTranslate}
                        onLayeredChange={setActionsLayered}
                      />
                      {canTranslate && <ImageTranslationStatus translation={imageTranslation} />}
                    </>
                  ) : (
                    <DetailActions
                      imageId={image.id}
                      passive
                      isVideo={Boolean(facts?.isVideo)}
                      canTranslate={canTranslate}
                      center={
                        recordPending ||
                        (typeof record?.upvotes === 'number' && typeof record?.downvotes === 'number') ? (
                          <DetailVotes image={record} pending={recordPending} />
                        ) : undefined
                      }
                    />
                  )}
                </div>
                {(deferredBodyReady && stepPrunedId !== imageId) ||
                bodyError !== null ||
                (record === null && offline) ? (
                  <DetailBodyTail
                    imageId={imageId}
                    image={image}
                    record={record}
                    recordPending={recordPending}
                    bodyError={bodyError}
                    offline={offline}
                    deferredBodyReady={deferredBodyReady}
                    presentation={presentation}
                    seedGlossary={pageSeed?.id === imageId ? pageSeed.glossary : null}
                    scrollerRef={presentation === 'overlay' ? overlayScrollerRef : null}
                    targetCommentId={activeTargetCommentId}
                    isStepping={isStepping}
                    onRetryRecord={retryRecord}
                    onLayeredChange={setTailLayered}
                    onReplyActiveChange={setReplyActive}
                    cancelReplyRef={cancelReplyRef}
                  />
                ) : (
                  <DetailTagSkeleton />
                )}
              </>
            )}
          </div>
        </div>
      </div>
      {/* Start the exact <img> request in parallel with the lazy viewer, only after a confirmed open. */}
      {nativeUrl && <link rel="preload" as="image" href={nativeUrl} fetchPriority="high" />}
      {isLightboxOpen && (
        <DetailLightbox
          image={image}
          checkAccess={viewer.check}
          originalSrc={nativeUrl}
          transfer={transfer?.raw === facts.fullSrc ? transfer : null}
          translated={imageTranslation.shown ? imageTranslation.url : null}
          slideshow={lightbox === 'slideshow'}
          close={handleCloseLightbox}
          onDownload={handleDownload}
        />
      )}
    </div>,
  );
}

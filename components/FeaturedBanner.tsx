'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type SyntheticEvent } from 'react';
import Link from 'next/link';
import { SKIP, useResource } from '@/lib/resource';
import { featuredImage, useBrowsingFingerprint } from '@/lib/resources';
import { MdPerson, MdVisibilityOff, MdBrokenImage } from '@/components/icons/shell';
import { MdThumbUp, MdComment, MdRefresh } from '@/components/icons/common';
import FadeInImage from '@/components/FadeInImage';
import { useSsrImageLine } from '@/components/ImageLineProvider';
import Badge from '@/components/Badge';
import Button from '@/components/Button';
import { MediaLoadingPlaceholder } from '@/components/LoadingIndicator';
import { useHeroLink } from '@/lib/useHero';
import { ICON } from '@/lib/icons';
import { useSession } from '@/lib/hooks';
import { useMotionTier } from '@/lib/appearance';
import { parseBrowsingFingerprint } from '@/lib/searchQuery';
import { useMounted } from '@/lib/overlay';
import { currentBlockFilters } from '@/lib/blockFilters';
import { isWithheldBy } from '@/lib/imageFilters';
import { useSpoilerMatch } from '@/lib/spoilers';
import { describeImage } from '@/lib/imageDescription';
import { descriptionTeaser } from '@/lib/plainText';
import { saveDataRequested } from '@/lib/imageLoader';
import { derpiMp4Url, derpiVideoPosterUrl, isVideoCodecError, supportsWebmVideo } from '@/lib/videoFormat';
import { clearImageSequence } from '@/lib/imageSequence';
import { GALLERY_BLOCK_SIZES } from '@/lib/masonry';
import { formatCount } from '@/lib/format';
import { useTagNames } from '@/components/subscriptions/useTagNames';
import { cn } from '@/lib/utils';
import type { FeaturedSeed } from '@/lib/feed.server';

/* The banner's scrims are drawn over photography, so they must be black in both
   schemes — but "black" should still come from the token, not from a literal,
   or a change to `scrim` silently skips these two gradients. */
const scrim = (alpha: number) => `rgb(var(--md-sys-color-scrim-rgb) / ${alpha})`;

/**
 * Fixed slot height shared by the placeholder, live banner and failure plate so the gallery grid
 * beneath never shifts regardless of the featured artwork's aspect ratio (`max(220px, ...)`
 * prevents flat strips on landscape phones).
 */
const BANNER_HEIGHT = 'max(220px, min(42dvh, 460px))';

/**
 * The banner's placeholder, shared with the home page's Suspense fallback.
 *
 * It has to be reachable from outside: the fallback stands in for a tree in
 * which `FeaturedBanner` has not mounted at all, so its own `loading` branch
 * cannot run. The gallery therefore came up as a bare grid with the banner's
 * slot missing, then grew by ~400px and pushed the whole grid down the moment
 * the real banner arrived.
 */
export function FeaturedBannerSkeleton({ paused = false }: { paused?: boolean }) {
  return (
    <div className="mb-6 sm:mb-8 overflow-hidden rounded-lg" aria-hidden="true">
      <div className="relative w-full" style={{ paddingBottom: BANNER_HEIGHT }}>
        <MediaLoadingPlaceholder variant="contained" size="md" paused={paused} className="rounded-lg" />
      </div>
    </div>
  );
}

/**
 * 近日推荐 — Derpibooru's featured picture, at the top of the gallery.
 *
 * **In the first byte.** The server reads the anonymous featured picture beside the feed
 * (`readFeatured`) and hands it down, so the banner — the page's largest element and the
 * phone's LCP — is painted before hydration, requested eagerly at high priority. A signed-in
 * visitor with a Derpibooru key re-reads with the key over it (the key must not reach a shared
 * server cache), keeping the seeded picture on screen meanwhile.
 *
 * **The device's settings apply** (R4-025): a picture the content filter, a ban toggle, a hidden
 * tag or only-pony would keep out of the grid is not shown above it — the slot is simply not
 * there — and a spoilered one wears the grid's own cover.
 *
 * **Every state keeps the slot**: loading is the skeleton in the banner's own height, and a
 * failed read is a plate in the same geometry with 重试, so the grid below never jumps (it
 * collapsed by the banner's height when the read failed, R4-021).
 */
export default function FeaturedBanner({
  seed,
  reloadKey = 0,
  enabled = true,
}: {
  seed?: FeaturedSeed | null;
  reloadKey?: number;
  /** False while the gallery waits to be shown (a deep link to the forum tab). */
  enabled?: boolean;
}) {
  const heroElementRef = useRef<HTMLDivElement>(null);
  const linkRef = useRef<HTMLAnchorElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const { user, ready } = useSession();
  const apiKey = typeof user?.derpiApiKey === 'string' && user.derpiApiKey ? user.derpiApiKey : undefined;

  /* **The server's settings for the hydrating render, the device's from then on** — the same
     hand-off the feed makes with its fingerprint, so the first key agrees with the seed's and
     the first verdict with the server's HTML. The device's settings are read from the browsing
     fingerprint, a store: a client-side mount (coming back to the gallery) judges the banner in
     its first render, so a picture the device withholds is never painted for a frame and then
     removed — which, from inside the grid, moved every card under the viewer by the banner's
     height (scroll anchoring holds nothing there). A settings change re-renders through it too. */
  const mounted = useMounted();
  const fingerprint = useBrowsingFingerprint();
  const device = useMemo(() => parseBrowsingFingerprint(fingerprint), [fingerprint]);
  const contentFilter = mounted ? device.contentFilter : (seed?.contentFilter ?? 'safe');

  /* Before the session is known, only a seeded read may start — the anonymous one the server
     already made. Without a seed the read waits for the session, so a signed-in visitor with a
     key does not pay for an anonymous read first. */
  const args = !enabled ? SKIP : ready ? { apiKey, contentFilter } : seed ? { apiKey: undefined, contentFilter } : SKIP;
  const read = useResource(featuredImage, args, {
    initial: seed ? { key: seed.key, data: seed.data, generatedAt: seed.generatedAt } : undefined,
    /* A keyed re-read keeps the anonymous picture up meanwhile; a filter change does not. */
    keepPrevious: contentFilter,
  });
  const featured = read.data ?? null;
  const loading = read.data === undefined && !read.error;
  /* A refresh that fails leaves the picture on screen rather than replacing
     something correct with an error — the resource keeps the last good value
     beside the error. */
  const failed = Boolean(read.error) && read.data === undefined;

  /* The home feed's 重试 reloads the banner alongside the 信息流. It skips the TTL, because the
     point of pressing 重试 is that you do not believe what is on screen. */
  const lastReload = useRef(reloadKey);
  useEffect(() => {
    if (lastReload.current === reloadKey) return;
    lastReload.current = reloadKey;
    read.refresh();
  }, [reloadKey, read]);

  const spoilers = useSpoilerMatch(featured?.tags);
  const [revealed, setRevealed] = useState<number | null>(null);
  const [loadedVideoUrl, setLoadedVideoUrl] = useState<string | null>(null);
  const [settledVideoUrl, setSettledVideoUrl] = useState<string | null>(null);
  const [loadedPosterUrl, setLoadedPosterUrl] = useState<string | null>(null);
  const [mp4FallbackFor, setMp4FallbackFor] = useState<string | null>(null);
  const ssrLine = useSsrImageLine();
  const bannerTags = useMemo(() => (featured?.tags ?? []).slice(0, 6), [featured?.tags]);
  const tagName = useTagNames(bannerTags);
  const covered = spoilers.length > 0 && revealed !== featured?.id;
  const tier = useMotionTier('image');
  /* Decorative playback only at the standard tier and without Data Saver (R4-045). Not in the
     hydrating render: the server renders the still, like a device that asked for less. */
  const playAllowed = mounted && tier === 'standard' && !saveDataRequested();

  const fullUrl = featured?.representations?.full || featured?.view_url || '';
  const imgFormat = (featured?.format || fullUrl.split(/[?#]/)[0].split('.').pop() || '').toLowerCase();
  const isVideo = imgFormat === 'webm' || imgFormat === 'mp4';
  const displayImageUrl =
    featured?.representations?.large ||
    featured?.representations?.medium ||
    featured?.representations?.small ||
    featured?.representations?.thumb_small ||
    fullUrl;
  const displayVideoUrl =
    featured?.representations?.medium ||
    featured?.representations?.small ||
    featured?.representations?.thumb_small ||
    featured?.representations?.thumb ||
    fullUrl;
  const videoLine = mounted ? undefined : (ssrLine ?? 'picpony');
  const posterRawUrl = isVideo ? derpiVideoPosterUrl(featured, { raw: true }) : null;
  const mp4VideoUrl = isVideo ? derpiMp4Url(displayVideoUrl, { line: videoLine }) : null;
  const useMp4 = Boolean(mp4VideoUrl && ((mounted && !supportsWebmVideo()) || mp4FallbackFor === displayVideoUrl));
  const resolvedVideoUrl = useMp4 && mp4VideoUrl ? mp4VideoUrl : displayVideoUrl;
  const usePosterOnly = isVideo && !playAllowed && Boolean(posterRawUrl);
  const {
    sourceKey: heroSourceKey,
    onClick: heroClick,
    ...heroLinkProps
  } = useHeroLink({
    image: featured,
    sourceRef: heroElementRef,
    previewSrc: isVideo ? (usePosterOnly && posterRawUrl ? posterRawUrl : resolvedVideoUrl) : displayImageUrl,
    canAnimate: !covered,
    kind: 'featured',
    onActivate: () => clearImageSequence(),
  });

  const videoSrc = isVideo ? (playAllowed ? resolvedVideoUrl : `${resolvedVideoUrl}#t=0.1`) : '';
  const videoFrameReady = isVideo && !usePosterOnly && loadedVideoUrl === videoSrc;
  const posterReady = Boolean(posterRawUrl && loadedPosterUrl === posterRawUrl);
  const videoSettled = isVideo && settledVideoUrl === videoSrc;
  const videoReady = videoFrameReady || posterReady || videoSettled;

  useLayoutEffect(() => {
    /* Cached frames may decode before React attaches listeners (or across remounts); check
       synchronously before paint so the video never stays hidden behind its placeholder. */
    if (!isVideo || usePosterOnly || !videoSrc) return;
    const video = videoRef.current;
    if (!video) return;
    if (video.readyState >= 2 && !video.error) {
      setLoadedVideoUrl(videoSrc);
    } else if (video.error) {
      setSettledVideoUrl(videoSrc);
    }
  }, [isVideo, usePosterOnly, videoSrc]);

  useEffect(() => {
    if (!isVideo || !playAllowed || !videoSrc) return;
    const video = videoRef.current;
    if (!video) return;
    const promise = video.play();
    if (promise && typeof promise.catch === 'function') {
      void promise.catch((error: unknown) => {
        /* iOS Low Power Mode / autoplay policy blocked play(): settle so the poster shows and
           the loading indicator never spins indefinitely. */
        if (error instanceof DOMException && error.name === 'AbortError') return;
        setSettledVideoUrl(videoSrc);
      });
    }
  }, [isVideo, playAllowed, videoSrc]);

  if (!enabled && !featured) return <FeaturedBannerSkeleton paused />;
  if (loading) return <FeaturedBannerSkeleton />;
  if (failed) return <FeaturedFailure onRetry={read.refresh} />;
  if (!featured) return null;
  /* Withheld by the device's settings: the server's verdict until the device's is known. */
  const withheld = mounted
    ? isWithheldBy(featured.tags, device, currentBlockFilters())
    : Boolean(seed?.hidden && seed.data?.id === featured.id);
  if (withheld) return null;

  const name = describeImage(featured);
  const teaser = descriptionTeaser(featured.description);
  const markVideoReady = (event: SyntheticEvent<HTMLVideoElement>) => {
    const video = event.currentTarget;
    if (video === videoRef.current && video.readyState >= 2) {
      setLoadedVideoUrl(videoSrc);
    }
  };
  const handleVideoError = (event: SyntheticEvent<HTMLVideoElement>) => {
    const code = event.currentTarget.error?.code;
    if (
      isVideoCodecError(code) &&
      mp4VideoUrl &&
      mp4FallbackFor !== displayVideoUrl &&
      resolvedVideoUrl !== mp4VideoUrl
    ) {
      setMp4FallbackFor(displayVideoUrl);
      return;
    }
    setSettledVideoUrl(videoSrc);
  };

  /* Not a list: opening the banner walks no sequence, so a stale one from a grid is dropped. */
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      clearImageSequence();
    }
    heroClick(event);
  };

  /* Focus to the link before the cover turns inert — see `ImageCard`'s reveal. */
  const handleReveal = () => {
    const link = linkRef.current;
    if (link) {
      link.inert = false;
      link.focus({ preventScroll: true });
    }
    setRevealed(featured.id);
  };

  return (
    /* 16dp, the gallery tile's step, on all of this component's layers — they
       were the 12dp card step, one smaller than the tiles under it. It is a grid
       entry, not the shape table's 28dp "large media" row (that row means the
       detail surface). It also matters to the flight: the flyer reads the
       source's computed radius and morphs it to the target 16, so at 16 the
       corner morph is a no-op and the handoff is continuous. All layers are
       coincident, so they must move together — including the skeleton's two,
       or the placeholder stops matching what it replaces. */
    <div className="relative mb-6 sm:mb-8">
      <Link
        {...heroLinkProps}
        ref={linkRef}
        onClick={handleClick}
        aria-label={`近日推荐：${name}`}
        inert={covered}
        draggable={false}
        className="image-hero-card-link rounded-lg relative group block select-none [-webkit-touch-callout:none]"
      >
        {/* Media only — hero hides this while the flyer flies. */}
        <div
          ref={heroElementRef}
          data-image-hero-role="thumbnail"
          data-image-hero-id={featured.id}
          data-image-hero-source-key={heroSourceKey}
          className="relative w-full overflow-hidden rounded-lg bg-surface-container-high"
          style={{ paddingBottom: BANNER_HEIGHT }}
        >
          <div className="absolute inset-0">
            {isVideo ? (
              usePosterOnly && posterRawUrl ? (
                <FadeInImage
                  src={posterRawUrl}
                  alt={name}
                  eager
                  shimmer={!covered}
                  placeholderVariant="contained"
                  placeholderSize="md"
                  fetchPriority="high"
                  width={featured.width || 1}
                  height={featured.height || 1}
                  quality={88}
                  draggable={false}
                  className="h-full w-full object-cover"
                  sizes={GALLERY_BLOCK_SIZES}
                />
              ) : (
                <div className="relative h-full w-full overflow-hidden">
                  {!covered && (
                    <MediaLoadingPlaceholder
                      variant="contained"
                      size="md"
                      paused={videoReady}
                      settled={videoReady}
                      className={cn(
                        'rounded-lg transition-opacity spring-default-effects',
                        videoReady ? 'pointer-events-none opacity-0' : 'opacity-100',
                      )}
                    />
                  )}
                  {/* Kept ahead of the underlay `<img>` in DOM order so `getVisualMedia` captures a
                      decoded video frame first and falls back to the poster bitmap when blocked. */}
                  <video
                    key={`${playAllowed ? 'play' : 'still'}:${videoSrc}`}
                    ref={videoRef}
                    src={videoSrc}
                    autoPlay={playAllowed}
                    loop={playAllowed}
                    muted
                    playsInline
                    disablePictureInPicture
                    aria-hidden="true"
                    tabIndex={-1}
                    /* The still costs its first frame, not the file. */
                    preload={playAllowed ? 'auto' : 'metadata'}
                    onLoadedData={markVideoReady}
                    onCanPlay={markVideoReady}
                    onSeeked={markVideoReady}
                    onLoadedMetadata={playAllowed ? undefined : () => setSettledVideoUrl(videoSrc)}
                    onError={handleVideoError}
                    className={cn(
                      'relative z-10 h-full w-full object-cover transition-opacity spring-default-effects',
                      videoFrameReady || (!posterRawUrl && videoSettled) ? 'opacity-100' : 'opacity-0',
                    )}
                  />
                  {posterRawUrl && (
                    <div className="absolute inset-0 z-0">
                      <FadeInImage
                        src={posterRawUrl}
                        alt={name}
                        eager
                        shimmer={false}
                        fetchPriority="high"
                        width={featured.width || 1}
                        height={featured.height || 1}
                        quality={88}
                        draggable={false}
                        className="h-full w-full object-cover"
                        sizes={GALLERY_BLOCK_SIZES}
                        onLoad={() => setLoadedPosterUrl(posterRawUrl)}
                      />
                    </div>
                  )}
                </div>
              )
            ) : (
              <FadeInImage
                src={displayImageUrl}
                alt={name}
                /* The page's LCP element: requested at once and ahead of the cards. `eager`
                   also paints it as it decodes rather than after a fade — a transparent image
                   is not a paint. (`preload` would add a head `<link>`, but a component that
                   renders inside a streamed boundary cannot put one in the head; the preload
                   scanner finds the eager `<img>` in the HTML anyway.) */
                eager
                shimmer={!covered}
                placeholderVariant="contained"
                placeholderSize="md"
                fetchPriority="high"
                width={featured.width || 1}
                height={featured.height || 1}
                quality={88}
                draggable={false}
                className="w-full h-full object-cover"
                sizes={GALLERY_BLOCK_SIZES}
              />
            )}
          </div>
        </div>

        {/* Labels stay in the original card slot and simply fade via CSS. */}
        <div
          data-image-hero-chrome
          className="pointer-events-none absolute inset-0 z-20 overflow-hidden rounded-lg"
          aria-hidden="true"
        >
          <div
            className="absolute inset-0 rounded-lg"
            style={{
              backgroundImage: [
                `linear-gradient(to right, ${scrim(0.18)} 0%, transparent 55%)`,
                `linear-gradient(to top, ${scrim(0.64)} 0%, ${scrim(0.28)} 42%, transparent 72%)`,
              ].join(', '),
            }}
          />
          <div className="absolute bottom-0 left-0 right-0 p-4 sm:p-6 md:p-8">
            <Badge
              size="md"
              colors="bg-primary text-on-primary"
              className="mb-2 sm:mb-3"
              icon={
                <svg fill="currentColor" viewBox="0 0 20 20">
                  <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
                </svg>
              }
            >
              近日推荐
            </Badge>
            {teaser && (
              /* A plain-text pass over the description's markup (R4-054): the first readable
                 paragraph, spoilers dropped, cut at 150 characters. */
              <p className="text-body-m text-on-media-variant sm:text-body-l mb-2 line-clamp-1 max-w-2xl sm:mb-3 sm:line-clamp-2">
                {teaser}
              </p>
            )}
            {bannerTags.length > 0 && (
              <div className="mb-2 flex max-w-2xl flex-nowrap items-center gap-1.5 overflow-hidden sm:mb-3">
                {bannerTags.map((tag, tagIndex) => (
                  <Badge
                    key={tag}
                    tone="media"
                    className={tagIndex >= 4 ? 'max-w-36 shrink-0 max-sm:hidden' : 'max-w-36 shrink-0'}
                  >
                    {tagName(tag) || tag}
                  </Badge>
                ))}
                {(featured.tags?.length ?? 0) > 4 && (
                  <span className="text-body-s text-on-media-variant shrink-0 px-2 py-0.5 tabular-nums sm:hidden">
                    +{(featured.tags?.length ?? 0) - 4}
                  </span>
                )}
                {(featured.tags?.length ?? 0) > 6 && (
                  <span className="text-body-s text-on-media-variant hidden shrink-0 px-2 py-0.5 tabular-nums sm:inline">
                    +{(featured.tags?.length ?? 0) - 6}
                  </span>
                )}
              </div>
            )}
            <div className="text-body-s text-on-media-variant sm:text-body-m flex items-center gap-3 tabular-nums sm:gap-4">
              <div className="flex shrink-0 items-center gap-1">
                <MdThumbUp size={ICON.dense} className="shrink-0" />
                <span>{formatCount(featured.score ?? 0)}</span>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <MdComment size={ICON.dense} className="shrink-0" />
                <span>{formatCount(featured.comment_count ?? 0)}</span>
              </div>
              {featured.uploader && (
                <div className="flex min-w-0 items-center gap-1">
                  <MdPerson size={ICON.dense} className="shrink-0" />
                  <span className="truncate">{featured.uploader}</span>
                </div>
              )}
            </div>
          </div>
        </div>
      </Link>

      {spoilers.length > 0 && (
        /* The grid's spoiler cover, in the banner's geometry (C2): opaque, named, one press or
           Enter reveals the picture already mounted underneath, and focus moves to the link
           first. A sibling of the link, never inside it. */
        <button
          type="button"
          onClick={handleReveal}
          data-ripple=""
          inert={!covered}
          aria-label={`显示剧透图片：${spoilers.join('、')}`}
          className={`state-layer absolute inset-0 z-30 flex cursor-pointer touch-manipulation flex-col items-center justify-center gap-2 rounded-lg bg-surface-container-highest px-6 text-center text-on-surface-variant select-none focus-visible:outline-hidden focus-visible:ring-2 focus-ring forced-boundary transition-opacity spring-fast-effects ${
            covered ? 'opacity-100' : 'pointer-events-none opacity-0'
          }`}
        >
          <MdVisibilityOff size={ICON.large} aria-hidden="true" />
          <span className="text-title-m text-on-surface">近日推荐含剧透内容</span>
          <span className="line-clamp-2 max-w-md text-body-m break-words">{spoilers.join('、')}</span>
          <span className="text-label-l">点按显示</span>
        </button>
      )}
    </div>
  );
}

/**
 * A failed featured read, in the banner's own fixed height (`BANNER_HEIGHT`) — so the grid under
 * it does not move — with a way to try again.
 */
function FeaturedFailure({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="mb-6 sm:mb-8 overflow-hidden rounded-lg">
      <div className="relative w-full" style={{ paddingBottom: BANNER_HEIGHT }}>
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-surface-container-high px-6 text-center text-on-surface-variant">
          <MdBrokenImage size={ICON.large} aria-hidden="true" />
          <p className="text-title-m text-on-surface">近日推荐加载失败</p>
          <Button variant="tonal" icon={<MdRefresh />} onClick={onRetry}>
            重试
          </Button>
        </div>
      </div>
    </div>
  );
}

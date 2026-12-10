'use client';

import { memo, useCallback, useDeferredValue, useRef, useState, type MouseEvent } from 'react';
import Link from 'next/link';
import { MdVisibilityOff, MdBrokenImage } from '@/components/icons/shell';
import { MdArrowUpward, MdComment, MdPlayArrow, MdRefresh } from '@/components/icons/common';
import FadeInImage from './FadeInImage';
import ImageCardVideo from './ImageCardVideo';
import Button from './Button';
import { MediaLoadingPlaceholder } from './LoadingIndicator';
import type { ImagePreview } from '@/lib/types/image';
import { useHeroLink } from '@/lib/useHero';
import { ICON } from '@/lib/icons';
import Badge, { MediaBadge } from './Badge';
import { useSpoilerMatch } from '@/lib/spoilers';
import { describeImage } from '@/lib/imageDescription';
import { openFromSequence, type ImageSequenceSource } from '@/lib/imageSequence';
import { saveDataRequested } from '@/lib/imageLoader';
import {
  ANIMATED_MAX_DENSITY,
  galleryImageSource,
  galleryStillSource,
  galleryVideoSource,
  IMAGE_QUALITY,
  imageFormatOf,
  isAnimatedImage,
  isVideoImage,
  shouldBypassGalleryOptimizer,
} from '@/lib/mediaSize';
import { useGalleryImageSize } from '@/lib/mediaSizeStore';
import { useMotionTier } from '@/lib/appearance';
import { MEDIA } from '@/lib/constants';
import { useMediaQuery } from '@/lib/hooks';
import { derpiVideoPosterUrl } from '@/lib/videoFormat';
import { formatCount } from '@/lib/format';
import { clampedCardAspect, estimateCardWidth, MASONRY_CARD_SIZES, MASONRY_MAX_RATIO } from '@/lib/masonry';
import { useMounted } from '@/lib/overlay';

interface ImageCardProps {
  image: ImagePreview;
  /** Position in the list, from 0 — the first screen's cards are the only ones the server paints. */
  index: number;
  /** The list 上一张 / 下一张 walk through once this card is opened (`lib/imageSequence.ts`). */
  sequence: ImageSequenceSource;
  /** PicPony's own comment count, shown beside Derpibooru's as `+n`. */
  siteComments?: number;
}

/**
 * How many cards the server renders an `<img>` for. The rest render their frame (the aspect box
 * and its shimmer) and mount the picture after hydration.
 *
 * On a slow phone the seeded page used to start 49 card images before the first-document JS had
 * arrived, taking the link from the scripts that make the page usable and from the banner that
 * is the page's LCP (R12-002). Eight is two rows at four columns and four at two — past the
 * first screen at every width, where the banner above takes most of the viewport.
 */
const SERVER_PAINTED_CARDS = 8;

export default memo(function ImageCard({ image, index, sequence, siteComments }: ImageCardProps) {
  const heroElementRef = useRef<HTMLDivElement>(null);
  const linkRef = useRef<HTMLAnchorElement>(null);
  const gallerySize = useGalleryImageSize();
  const thumbUrl = galleryStillSource(image, gallerySize);
  const mediaUrl = galleryVideoSource(image, gallerySize);
  const format = imageFormatOf(image);
  const isVideo = isVideoImage(image, format);
  const animated = isAnimatedImage(image, format);
  const bypassOptimizer = shouldBypassGalleryOptimizer(animated, gallerySize);
  const name = describeImage(image);

  /* **Covered from the very first render when the server knew to cover it** — the cookie
     mirror of the device's spoiler tags (`lib/spoilers.ts`) — so a cold load never paints a
     picture the user asked to hide, and the live list takes over after hydration. */
  const spoilers = useSpoilerMatch(image.tags);
  const [revealed, setRevealed] = useState(false);
  const covered = spoilers.length > 0 && !revealed;

  /* The server paints the first screen's pictures; the rest — and every animated one, whose
     rendition depends on this device's width and density — mount once the page has hydrated,
     in a deferred render so fifty `<img>`s do not land in one task. A client-mounted card (a
     page turn, a navigation) is past hydration and shows its picture at once. */
  const mounted = useMounted();
  const hydrated = useDeferredValue(mounted);
  const paintMedia = hydrated || (index < SERVER_PAINTED_CARDS && !animated);
  /* Touch / coarse pointer, reduced motion, or Save-Data cards never hover-preview a video:
     render Derpicdn's lightweight `.gif` poster in `FadeInImage` instead of mounting `<video
     preload="metadata">`, avoiding iOS Safari's 15s `readyState < 2` timeout and cutting mobile
     bandwidth while letting Hero capture the `<img>` bitmap natively. */
  const pointerCoarse = useMediaQuery(MEDIA.pointerCoarse, false);
  const pointerFine = useMediaQuery(MEDIA.pointerFine, true);
  const motionImageTier = useMotionTier('image');
  const videoPosterUrl = isVideo ? derpiVideoPosterUrl(image) : null;
  const hoverVideoAllowed =
    mounted && !pointerCoarse && pointerFine && motionImageTier === 'standard' && !saveDataRequested();
  const usePosterCard = isVideo && mounted && !hoverVideoAllowed && Boolean(videoPosterUrl);

  /* A failed picture is re-tried from the top by remounting it. */
  const [attemptKey, setAttemptKey] = useState(0);
  const [failed, setFailed] = useState(false);
  const [posterLoadedKey, setPosterLoadedKey] = useState<string | null>(null);
  const posterCardKey = `${attemptKey}:${videoPosterUrl ?? ''}`;
  const posterCardLoaded = posterLoadedKey === posterCardKey;
  const markFailed = useCallback(() => setFailed(true), []);
  const retry = () => {
    setFailed(false);
    setAttemptKey((key) => key + 1);
  };

  /* Two statements rather than one conditional with a fallback inside it: that shape is one the
     React Compiler cannot lower, and it skipped the whole card for it — so every re-render of a
     card (a router update reaches all fifty through `useHeroLink`) rebuilt its whole subtree,
     about 18ms a card at 4× CPU (R12-010). */
  const animatedTargetWidth =
    animated && hydrated
      ? estimateCardWidth(window.innerWidth) * Math.min(window.devicePixelRatio || 1, ANIMATED_MAX_DENSITY)
      : 0;
  const animatedSrc =
    animated && hydrated
      ? galleryImageSource(image, { animated: true, targetWidth: animatedTargetWidth, size: gallerySize })
      : thumbUrl;

  const {
    sourceKey: heroSourceKey,
    onClick: heroClick,
    ...heroLinkProps
  } = useHeroLink({
    image,
    sourceRef: heroElementRef,
    canAnimate: !covered,
    kind: 'card',
    onActivate: () => openFromSequence(sequence),
  });

  /* **Every activation names the list first**, synchronously and before the hero launches, so
     the detail's 上一张 / 下一张 walk this list. A click is every activation there is: a tap, a
     press and Enter on the link all arrive as one. A modified click opens a new tab and leaves
     this one's list alone. */
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      openFromSequence(sequence);
    }
    heroClick(event);
  };

  /* Focus moves to the link *before* the cover goes: the cover is the focused element, and a
     control that turns inert drops focus to the page body (R4-024). The link is itself inert
     until this render commits, so it is released first — the value the render then writes. */
  const handleReveal = () => {
    const link = linkRef.current;
    if (link) {
      link.inert = false;
      link.focus({ preventScroll: true });
    }
    setRevealed(true);
  };

  const aspectW = image.width || 1;
  const aspectH = image.height || 1;
  const cardRatio = clampedCardAspect(aspectW, aspectH);
  const croppedTall = aspectH / aspectW > MASONRY_MAX_RATIO;
  const intrinsicH = Math.round(300 * cardRatio);
  const comments = typeof image.comment_count === 'number' ? image.comment_count : null;
  const onSite = siteComments && siteComments > 0 ? siteComments : 0;
  /* Stamp format badge only when the format changes behaviour (video, animation, vector);
     skip stamping PNG/JPG/JPEG/WEBP on ordinary still cards to keep the artwork clean. */
  const showFormatBadge = isVideo || animated || format === 'SVG';

  return (
    <div className="image-card relative w-full" style={{ containIntrinsicSize: `auto ${intrinsicH}px` }}>
      <Link
        {...heroLinkProps}
        ref={linkRef}
        onClick={handleClick}
        /* Named by what is in the picture (R11-001, R11-002): the video branch has no `<img>` to
           lend it a name, and the image branch's `alt` was the upload's file name. */
        aria-label={isVideo ? `视频：${name}` : name}
        /* Covered, the link is out of reach entirely: the cover is the one control, and Enter
           on a link hidden under it opened the very picture it hides. */
        inert={covered}
        draggable={false}
        className="image-hero-card-link block relative rounded-lg group bg-surface-container-high w-full text-left cursor-pointer select-none [-webkit-touch-callout:none]"
      >
        {/* Media only — hero hides this node while the flyer flies. */}
        <div
          ref={heroElementRef}
          data-image-hero-role="thumbnail"
          data-image-hero-id={image.id}
          data-image-hero-source-key={heroSourceKey}
          className="relative w-full overflow-hidden rounded-lg"
          style={{ aspectRatio: `1 / ${cardRatio}` }}
        >
          {covered ? null : isVideo ? (
            !mounted ? (
              /* Wait for mount to choose poster `FadeInImage` vs hover `<video>` without hydration drift. */
              <MediaLoadingPlaceholder quiet />
            ) : usePosterCard && videoPosterUrl ? (
              <>
                <FadeInImage
                  key={posterCardKey}
                  src={videoPosterUrl}
                  alt={name}
                  width={aspectW}
                  height={aspectH}
                  unoptimized
                  className={croppedTall ? 'size-full object-cover object-top' : 'size-full object-cover'}
                  draggable={false}
                  sizes={MASONRY_CARD_SIZES}
                  fetchPriority={index < 4 ? undefined : 'low'}
                  onLoad={() => setPosterLoadedKey(posterCardKey)}
                  onGiveUp={markFailed}
                />
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute inset-0 flex [container-type:size] items-center justify-center transition-opacity spring-fast-effects ${
                    posterCardLoaded && !failed ? 'opacity-100' : 'opacity-0'
                  }`}
                >
                  <span
                    data-card-badge="center"
                    className="card-video-play flex size-10 items-center justify-center rounded-full bg-media-plate text-on-media"
                  >
                    <MdPlayArrow size={ICON.standard} />
                  </span>
                </span>
              </>
            ) : (
              <ImageCardVideo
                key={attemptKey}
                src={mediaUrl}
                poster={videoPosterUrl ?? undefined}
                onGiveUp={markFailed}
              />
            )
          ) : paintMedia ? (
            <FadeInImage
              key={`${attemptKey}:${animatedSrc}`}
              src={animatedSrc}
              alt={name}
              /* Fall back to the card's own aspect box rather than 0 — `0` is
                 not a valid next/image dimension, and the API omits width and
                 height on some records. */
              width={aspectW}
              height={aspectH}
              quality={IMAGE_QUALITY}
              className={croppedTall ? 'size-full object-cover object-top' : 'size-full object-cover'}
              draggable={false}
              sizes={MASONRY_CARD_SIZES}
              /* Below the first row the picture is not what the page is waiting for. */
              fetchPriority={index < 4 ? undefined : 'low'}
              /* Animated renditions and `large` (高清) cards bypass the optimizer directly. */
              unoptimized={bypassOptimizer}
              onGiveUp={markFailed}
            />
          ) : (
            /* The quiet frame the server paints for a picture it leaves to the client. */
            <MediaLoadingPlaceholder quiet />
          )}
        </div>

        {/* Stay at the card slot; CSS fades when the sibling thumb is hero-locked. */}
        <div data-image-hero-chrome className="pointer-events-none absolute inset-0 z-2 rounded-lg" aria-hidden="true">
          <div className="media-hover-scrim absolute inset-0 rounded-lg" />
          {showFormatBadge && <MediaBadge corner="top-right">{format}</MediaBadge>}
          {/* Both bottom counts share one row so narrow cards (140-162px) truncate rather than
              overlapping each other, while keeping their concentric outer 8dp corners. */}
          {(typeof image.score === 'number' || comments !== null || onSite > 0) && (
            <div className="absolute inset-x-2 bottom-2 flex items-center justify-between gap-1.5">
              {typeof image.score === 'number' && (
                <Badge
                  tone="media"
                  size="sm"
                  icon={<MdArrowUpward />}
                  data-card-badge="bottom-left"
                  className="rounded-bl-sm"
                >
                  {formatCount(image.score)}
                </Badge>
              )}
              {(comments !== null || onSite > 0) && (
                /* Derpibooru's count, then PicPony's own as `+n` — the original front end's
                   reading, and the one the detail's merged comment list adds up to. */
                <Badge
                  tone="media"
                  size="sm"
                  icon={<MdComment />}
                  data-card-badge="bottom-right"
                  className="ms-auto rounded-br-sm"
                >
                  {formatCount(comments ?? 0)}
                  {onSite > 0 && `+${formatCount(onSite)}`}
                </Badge>
              )}
            </div>
          )}
        </div>
      </Link>

      {failed && !covered && (
        /* The give-up plate is drawn here rather than inside the image: a 重试 control inside
           the card's link would be a button nested in an anchor. The plate itself passes the
           pointer through, so a press anywhere else still opens the picture. */
        <div className="card-failure pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-lg bg-surface-container-high px-2 text-center text-on-surface-variant">
          <div data-card-badge="center" className="card-failure-body flex flex-col items-center justify-center gap-2">
            <MdBrokenImage size={ICON.standard} className="shrink-0" aria-hidden="true" />
            <span className="card-failure-caption text-label-m">图片加载失败</span>
            <Button
              variant="tonal"
              size="xs"
              icon={<MdRefresh />}
              onClick={retry}
              aria-label="重新加载图片"
              className="pointer-events-auto"
            >
              重试
            </Button>
          </div>
        </div>
      )}

      {spoilers.length > 0 && (
        /* The spoiler cover (C2): opaque, so nothing of the picture shows through it (a 55%
           tint over a two-pixel blur left every character recognisable, R4-023); it names the
           tags that caused it; one press or Enter mounts and reveals the picture (kept unmounted
           while covered so hidden media is never fetched early); and focus stays on the card.

           A sibling of the link, never a child: interactive content nested inside an `<a>` is
           invalid, and as a `<div onClick>` inside it Enter used to navigate straight to the
           hidden picture. Kept mounted through the reveal so it can fade on the effects clock;
           `inert` then takes it out of the tab order and the accessibility tree together. */
        <button
          type="button"
          onClick={handleReveal}
          data-ripple=""
          inert={revealed}
          aria-label={`显示剧透图片：${spoilers.join('、')}`}
          className={`card-spoiler state-layer absolute inset-0 z-20 flex cursor-pointer touch-manipulation flex-col items-center justify-center gap-1 rounded-lg bg-surface-container-highest px-3 text-center text-on-surface-variant select-none focus-visible:outline-hidden focus-visible:inset-ring-2 focus-visible:focus-ring-inset forced-boundary transition-opacity spring-fast-effects ${
            revealed ? 'pointer-events-none opacity-0' : 'opacity-100'
          }`}
        >
          <span data-card-badge="center" className="flex w-full flex-col items-center justify-center gap-1">
            <MdVisibilityOff size={ICON.standard} aria-hidden="true" />
            <span className="text-label-l text-on-surface">剧透</span>
            <span className="card-spoiler-tags line-clamp-2 max-w-full text-body-s break-words">
              {spoilers.join('、')}
            </span>
            <span className="card-spoiler-hint text-label-m">点按显示</span>
          </span>
        </button>
      )}
    </div>
  );
});

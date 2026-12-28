'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import Lightbox, { stopNavigationEventsPropagation, useLightboxState } from 'yet-another-react-lightbox';
import Zoom from 'yet-another-react-lightbox/plugins/zoom';
import Counter from 'yet-another-react-lightbox/plugins/counter';
import Fullscreen from 'yet-another-react-lightbox/plugins/fullscreen';
import Download from 'yet-another-react-lightbox/plugins/download';
import Video from 'yet-another-react-lightbox/plugins/video';
import type { ControllerRef, Slide } from 'yet-another-react-lightbox';
/* The library's stylesheet travels with this module — it is only ever needed once the viewer is
   open, and this module is the lazily loaded one. */
import 'yet-another-react-lightbox/styles.css';
import 'yet-another-react-lightbox/plugins/counter.css';
import LoadingIndicator from '@/components/LoadingIndicator';
import { SLIDESHOW_LOOKAHEAD, SlideshowButton, SlideFrame } from '@/components/LightboxSlideshow';
import Slider from '@/components/Slider';
import Spinner from '@/components/Spinner';
import { lightboxToastSlot } from '@/components/Toast';
import { MOTION_SPEED_SCALE, useMotionScale, useMotionTier } from '@/lib/appearance';
import { COMPONENT_SPRING_MS, SPRING_MS, springLinear } from '@/lib/spring';
import { useHistoryLayer } from '@/lib/historyLayers';
import { directMediaUrl } from '@/lib/mediaRoute';
import { useMediaUrl } from '@/lib/mediaSizeContext';
import { speculationAllowed } from '@/lib/resource';

/** Keep the viewer, plugins and CSS behind the same lazy boundary (docs/transitions.md#fullscreen-image-viewer). */
export type PicLightboxSlide = Slide;

// Native selection only requests a fallback on failure. After the first candidate, stay on the CDN.
function videoSources(slide: Extract<Slide, { type: 'video' }>, mediaUrl: (src: string) => string) {
  const sources = slide.sources.map((source) => ({ ...source, src: directMediaUrl(source.src) }));
  const first = sources[0];
  if (first) {
    const src = mediaUrl(first.src);
    if (src !== first.src) sources.unshift({ ...first, src });
  }
  return sources;
}

function SlideshowInterval({ seconds, onChange }: { seconds: number; onChange: (seconds: number) => void }) {
  const { currentSlide } = useLightboxState();
  return (
    <div
      {...stopNavigationEventsPropagation()}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') event.stopPropagation();
      }}
      className={`absolute inset-x-4 mx-auto flex max-w-xs items-center gap-2 rounded-full bg-media-plate px-5 py-1 text-label-l text-on-media forced-boundary ${
        currentSlide?.type === 'video' ? 'bottom-20' : 'bottom-[max(1rem,env(safe-area-inset-bottom))]'
      }`}
    >
      <span className="shrink-0">切换间隔</span>
      <Slider
        size="compact"
        aria-label="切换间隔"
        min={1}
        max={30}
        step={1}
        value={seconds}
        valueText={(value) => `${value} 秒`}
        onValueChange={onChange}
      />
      <span className="w-10 shrink-0 text-right tabular-nums">{seconds} 秒</span>
    </div>
  );
}

// One shell depth lease per viewer, including overlapping viewer departures.
// See docs/transitions.md#fullscreen-image-viewer.
const backgroundOwners = new WeakMap<HTMLElement, Set<object>>();
const backdropOwners = new Set<object>();

function sinkBackground() {
  const root = document.querySelector<HTMLElement>('[data-app-root]');
  if (!root) return { acquireDepth: () => {}, releaseDepth: () => {}, releaseBackdrop: () => {} };
  const owners = backgroundOwners.get(root) ?? new Set<object>();
  const owner = {};
  owners.add(owner);
  backgroundOwners.set(root, owners);
  backdropOwners.add(owner);
  root.setAttribute('data-lightbox-depth', '');
  /* Dark stage behind the shrinking shell so light mode recedes into cinema black instead of
     exposing a pale cream margin around the rounded 92% root. Held through exit until the shell
     is back to full bleed. */
  document.body.setAttribute('data-lightbox-backdrop', '');
  return {
    acquireDepth: () => {
      owners.add(owner);
      root.setAttribute('data-lightbox-depth', '');
    },
    releaseDepth: () => {
      owners.delete(owner);
      if (!owners.size) root.removeAttribute('data-lightbox-depth');
    },
    releaseBackdrop: () => {
      backdropOwners.delete(owner);
      if (!backdropOwners.size) document.body.removeAttribute('data-lightbox-backdrop');
    },
  };
}

export default function PicLightbox({
  open,
  close,
  slides: canonicalSlides,
  originalState,
  originalSrc,
  index = 0,
  onDownload,
  slideshow = false,
  onView,
  hasEarlierSlides = false,
  hasMoreSlides = false,
  onSlideshowStart,
  onSlideshowStop,
}: {
  open: boolean;
  close: () => void;
  slides: PicLightboxSlide[];
  /** The single-image preload and viewer must use the same resolved URL. */
  originalSrc?: string;
  originalState?: 'loading' | 'failed';
  /** The slide it opens on — a post's third picture opens on the third, with the rest beside it. */
  index?: number;
  /** Save the original — the detail's own download. Without it the control is not drawn. */
  onDownload?: () => void;
  /** Explicitly requested playback; the normal image viewer never advances on its own. */
  slideshow?: boolean;
  onView?: (index: number) => void;
  /** A finite slideshow can reach the edge of its loaded window before the list ends. */
  hasEarlierSlides?: boolean;
  hasMoreSlides?: boolean;
  onSlideshowStart?: () => void;
  onSlideshowStop?: () => void;
}) {
  const mediaUrl = useMediaUrl();
  // Derive codec alternatives from canonical URLs first, then route every viewer at one boundary.
  const slides = useMemo(
    () =>
      canonicalSlides.map((slide) => {
        if (slide.type === 'video') {
          return {
            ...slide,
            poster: slide.poster && directMediaUrl(slide.poster),
            sources: videoSources(slide, mediaUrl),
          };
        }
        return {
          ...slide,
          src: originalSrc ?? mediaUrl(slide.src),
          srcSet: slide.srcSet?.map((source) => ({ ...source, src: mediaUrl(source.src) })),
        };
      }),
    [canonicalSlides, mediaUrl, originalSrc],
  );
  const scale = useMotionScale('image');
  const standard = useMotionTier('image') === 'standard';
  const portalId = useId();
  const releaseBackground = useRef<{
    acquireDepth: () => void;
    releaseDepth: () => void;
    releaseBackdrop: () => void;
  } | null>(null);
  const closeTurn = useRef(0);
  const exitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      closeTurn.current += 1;
      if (exitTimer.current !== null) clearTimeout(exitTimer.current);
      releaseBackground.current?.releaseDepth();
      releaseBackground.current?.releaseBackdrop();
      releaseBackground.current = null;
    },
    [open],
  );

  const finishClose = async () => {
    const turn = ++closeTurn.current;
    const animations = document.getElementById(portalId)?.getAnimations() ?? [];
    // YARL skips its lifetime on OS reduced motion. Keep the controlled portal mounted
    // through the app's remaining departure, including an explicit standard preference.
    if (animations.length) {
      await Promise.race([
        Promise.allSettled(animations.map((animation) => animation.finished)),
        new Promise<void>((resolve) => {
          exitTimer.current = setTimeout(resolve, SPRING_MS.defaultEffects * MOTION_SPEED_SCALE.slow);
        }),
      ]);
      if (turn !== closeTurn.current) return;
      if (exitTimer.current !== null) clearTimeout(exitTimer.current);
      exitTimer.current = null;
    }
    if (turn === closeTurn.current) {
      releaseBackground.current?.releaseDepth();
      releaseBackground.current?.releaseBackdrop();
      releaseBackground.current = null;
      close();
    }
  };

  /* Back closes the viewer and nothing under it (docs/transitions.md#fullscreen-image-viewer).
     Release the history entry when departure starts, alongside the shell's return. */
  const controller = useRef<ControllerRef>(null);
  const [seconds, setSeconds] = useState(5);
  const [exiting, setExiting] = useState(false);
  useHistoryLayer(open && !exiting, () => {
    if (controller.current) controller.current.close();
    else close();
  });

  return (
    <Lightbox
      open={open}
      close={finishClose}
      className="pic-lightbox"
      portal={{ container: { id: portalId } }}
      slides={slides}
      index={index}
      controller={{ ref: controller }}
      on={{
        view: ({ index }) => onView?.(index),
        entering: () => {
          closeTurn.current += 1;
          if (exitTimer.current !== null) clearTimeout(exitTimer.current);
          if (!releaseBackground.current) releaseBackground.current = sinkBackground();
          else releaseBackground.current.acquireDepth();
          setExiting(false);
        },
        exiting: () => {
          releaseBackground.current?.releaseDepth();
          setExiting(true);
        },
        slideshowStart: onSlideshowStart,
        slideshowStop: onSlideshowStop,
      }}
      /* A counter reading 1 / 1 says nothing, and neither does a download control with nothing
         behind it. */
      plugins={[Zoom, ...(slides.length > 1 ? [Counter] : []), Fullscreen, ...(onDownload ? [Download] : []), Video]}
      toolbar={
        slideshow
          ? {
              buttons: [
                <SlideshowButton key="slideshow" seconds={seconds} exiting={exiting} hasMore={hasMoreSlides} />,
                'fullscreen',
                'zoom',
                'close',
              ],
            }
          : undefined
      }
      /* These numbers also drive the library's JS lifetime and zoom/swipe
         tracks. A CSS-only fade left slow exits cut off at 250ms and kept an
         invisible portal blocking input under the off tier. */
      animation={{
        /* YARL's lifetime follows departure. CSS splits fullscreen arrival into SlowSpatial
           travel and SlowEffects opacity; departure uses DefaultEffects for both. */
        fade: SPRING_MS.defaultEffects * scale,
        /* YARL reads the OS preference, not the app's image tier. Its swipe clock also
           decides whether a finger flick commits. Preserve that gesture under reduced motion,
           but cut automatic, button and keyboard turns and discrete zooms. */
        swipe: COMPONENT_SPRING_MS.pager * scale,
        navigation: standard ? COMPONENT_SPRING_MS.pager * scale : 0,
        zoom: standard ? SPRING_MS.layout * scale : 0,
        easing: {
          fade: springLinear('defaultEffects'),
          swipe: springLinear('layout'),
          navigation: springLinear('layout'),
        },
      }}
      zoom={{
        maxZoomPixelRatio: 3,
        scrollToZoom: true,
      }}
      counter={{ separator: ' / ', container: { className: 'rounded-full bg-media-plate' } }}
      labels={{
        Lightbox: '图片查看器',
        'Photo gallery': '图片',
        Carousel: '轮播',
        Slide: '图片',
        '{index} of {total}': '第 {index} 张，共 {total} 张',
        Previous: '上一张',
        Next: '下一张',
        /* No `(Esc)` in a name: it is spoken, parenthesis and all. */
        Close: '关闭',
        Download: '下载原图',
        'Zoom in': '放大',
        'Zoom out': '缩小',
        'Enter Fullscreen': '全屏',
        'Exit Fullscreen': '退出全屏',
        Play: '开始放映',
        Pause: '暂停放映',
      }}
      carousel={{
        finite: true,
        ...(slideshow ? { preload: speculationAllowed() ? SLIDESHOW_LOOKAHEAD : 1 } : null),
        ...(slideshow && onView
          ? {
              imageProps: (slide: Slide) => ({
                fetchPriority: slide === slides[index] ? 'high' : slide === slides[index + 1] ? 'auto' : 'low',
              }),
            }
          : null),
      }}
      /* Replace the library's own loading ring with the M3E media loading indicator (`on-media`
         tone over the dark media stage) so fullscreen media loading matches detail and card wells. */
      render={{
        controls: () => (
          <>
            {/* Clear the toolbar even during the toast's 16dp arrival. */}
            <div ref={lightboxToastSlot} className="contents [--toast-top:5.5rem]" />
            {slideshow && <SlideshowInterval seconds={seconds} onChange={setSeconds} />}
          </>
        ),
        slideContainer: (props) =>
          originalState === 'failed' ? (
            <span className="text-body-m text-on-media" role="status">
              原图加载失败，请关闭后重试
            </span>
          ) : originalState === 'loading' ? (
            <LoadingIndicator variant="contained" size="md" tone="on-media" label="正在加载原图" />
          ) : (
            <SlideFrame {...props} slideshow={slideshow} />
          ),
        iconPrev: hasEarlierSlides && index === 0 ? () => <Spinner tone="inherit" label="正在加载上一张" /> : undefined,
        iconNext:
          hasMoreSlides && index === slides.length - 1
            ? () => <Spinner tone="inherit" label="正在加载下一张" />
            : undefined,
        iconLoading: () => <LoadingIndicator variant="contained" size="md" tone="on-media" label="正在加载图片" />,
        /* One picture has nowhere to go: the library would still draw both arrows,
           disabled, at the two edges (R4-034). */
        ...(slides.length <= 1 && !hasEarlierSlides && !hasMoreSlides
          ? { buttonPrev: () => null, buttonNext: () => null }
          : null),
      }}
      download={{
        download: () => onDownload?.(),
      }}
    />
  );
}

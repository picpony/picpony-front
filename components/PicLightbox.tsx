'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import Lightbox, { stopNavigationEventsPropagation, useLightboxState } from 'yet-another-react-lightbox';
import Zoom from 'yet-another-react-lightbox/plugins/zoom';
import Counter from 'yet-another-react-lightbox/plugins/counter';
import Fullscreen from 'yet-another-react-lightbox/plugins/fullscreen';
import Download from 'yet-another-react-lightbox/plugins/download';
import Video from 'yet-another-react-lightbox/plugins/video';
import Slideshow from 'yet-another-react-lightbox/plugins/slideshow';
import type { ControllerRef, Slide, SlideshowRef } from 'yet-another-react-lightbox';
/* The library's stylesheet travels with this module — it is only ever needed once the viewer is
   open, and this module is the lazily loaded one. */
import 'yet-another-react-lightbox/styles.css';
import 'yet-another-react-lightbox/plugins/counter.css';
import LoadingIndicator from '@/components/LoadingIndicator';
import Slider from '@/components/Slider';
import Spinner from '@/components/Spinner';
import { MOTION_SPEED_SCALE, useMotionScale } from '@/lib/appearance';
import { COMPONENT_SPRING_MS, SPRING_MS, springLinear } from '@/lib/spring';
import { useHistoryLayer } from '@/lib/historyLayers';
import { useMediaUrl } from '@/lib/mediaSizeContext';

/** Keep the viewer, plugins and CSS behind the same lazy boundary (docs/transitions.md#fullscreen-image-viewer). */
export type PicLightboxSlide = Slide;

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
            poster: slide.poster && mediaUrl(slide.poster),
            sources: slide.sources.map((source) => ({ ...source, src: mediaUrl(source.src) })),
          };
        }
        return {
          ...slide,
          src: mediaUrl(slide.src),
          srcSet: slide.srcSet?.map((source) => ({ ...source, src: mediaUrl(source.src) })),
        };
      }),
    [canonicalSlides, mediaUrl],
  );
  const scale = useMotionScale('image');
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
  const slideshowController = useRef<SlideshowRef>(null);
  const resumePlayback = useRef(false);
  const [seconds, setSeconds] = useState(5);
  const [exiting, setExiting] = useState(false);
  useHistoryLayer(open && !exiting, () => {
    if (controller.current) controller.current.close();
    else close();
  });

  const changeInterval = (value: number) => {
    if (value === seconds) return;
    // YARL reads delay when scheduling, not when it changes. Re-arm the current slide's
    // timer after the new delay commits, without restarting a manually paused show.
    const player = slideshowController.current;
    if (player?.playing) {
      resumePlayback.current = true;
      player.pause();
    }
    setSeconds(value);
  };

  useEffect(() => {
    if (!open || !slideshow || exiting) {
      resumePlayback.current = false;
      return;
    }
    const visibility = () => {
      const player = slideshowController.current;
      if (document.hidden) {
        if (player?.playing) resumePlayback.current = true;
        player?.pause();
      } else if (resumePlayback.current && player) {
        if (player.disabled && hasMoreSlides) return;
        resumePlayback.current = false;
        if (!player.disabled) player.play();
      }
    };
    visibility();
    document.addEventListener('visibilitychange', visibility);
    // The plugin clears its scheduler on unmount. Pausing here would also pause autoplay
    // during Strict Mode's effect replay, even though the viewer remains open.
    return () => document.removeEventListener('visibilitychange', visibility);
  }, [open, slideshow, exiting, seconds, slides, index, hasMoreSlides]);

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
          resumePlayback.current = false;
          slideshowController.current?.pause();
          setExiting(true);
        },
        slideshowStart: () => {
          if (document.hidden) {
            resumePlayback.current = true;
            slideshowController.current?.pause();
          } else if (!slideshowController.current?.disabled) {
            onSlideshowStart?.();
          }
        },
        slideshowStop: () => {
          // Only an automatic stop at a pending page edge should continue on arrival.
          if (slideshowController.current?.disabled && hasMoreSlides) resumePlayback.current = true;
          onSlideshowStop?.();
        },
      }}
      /* A counter reading 1 / 1 says nothing, and neither does a download control with nothing
         behind it. */
      plugins={[
        Zoom,
        ...(slides.length > 1 ? [Counter] : []),
        Fullscreen,
        ...(onDownload ? [Download] : []),
        Video,
        ...(slideshow ? [Slideshow] : []),
      ]}
      slideshow={{ autoplay: slideshow, delay: seconds * 1000, ref: slideshowController }}
      /* These numbers also drive the library's JS lifetime and zoom/swipe
         tracks. A CSS-only fade left slow exits cut off at 250ms and kept an
         invisible portal blocking input under the off tier. */
      animation={{
        /* YARL's lifetime follows departure. CSS splits fullscreen arrival into SlowSpatial
           travel and SlowEffects opacity; departure uses DefaultEffects for both. */
        fade: SPRING_MS.defaultEffects * scale,
        /* A slide is a pager turning: `PAGER_SPRING`, Compose's `HorizontalPager` snap (ζ1 k400) —
           the same spring the tab strip pages on, so the app's two pagers turn alike. A zoom step
           docks to its new scale on the layout spring. Both critically damped, so a picture never
           swings past its slot and back. */
        swipe: COMPONENT_SPRING_MS.pager * scale,
        zoom: SPRING_MS.layout * scale,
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
        ...(slideshow ? { preload: 1 } : null),
      }}
      /* Replace the library's own loading ring with the M3E media loading indicator (`on-media`
         tone over the dark media stage) so fullscreen media loading matches detail and card wells. */
      render={{
        controls: slideshow ? () => <SlideshowInterval seconds={seconds} onChange={changeInterval} /> : undefined,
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

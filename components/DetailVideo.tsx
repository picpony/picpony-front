'use client';

import Image from 'next/image';
import {
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type SyntheticEvent,
} from 'react';
import { MediaLoadingPlaceholder } from './LoadingIndicator';
import ErrorRetry from './ErrorRetry';
import {
  useDetailMediaHeroBridge,
  type DetailMediaReadyCallback,
  type DetailMediaTargetCallback,
} from './detail/useDetailMediaHeroBridge';
import { SPRING_MS } from '@/lib/spring';
import { MOTION_SPEED_SCALE } from '@/lib/appearance';
import { directMediaUrl } from '@/lib/mediaRoute';
import { isVideoCodecError } from '@/lib/videoFormat';
import { cn } from '@/lib/utils';

type DetailVideoProps = {
  imageId: number;
  previewSrc?: string;
  previewKind?: 'image' | 'video';
  /** Static Derpicdn `.gif` poster URL applied to `<video poster>`. */
  posterSrc?: string;
  finalSrc: string;
  /** Optional `.mp4` fallback URL retried once when `finalSrc` fails with a codec error (code 3/4). */
  fallbackSrc?: string;
  alt: string;
  style: CSSProperties;
  heroActive: boolean;
  surfaceId?: string;
  onTargetChange?: DetailMediaTargetCallback;
  onPreviewReady?: DetailMediaReadyCallback;
  onFinalReady?: DetailMediaReadyCallback;
  /** The preview will never paint. Lets the route drop `heroActive` and show the final. */
  onPreviewFailed?: (surfaceId: string) => void;
  /** Neither layer will ever paint. The terminal answer the handoff waits for. */
  onMediaUnavailable?: (surfaceId: string) => void;
};

type VideoFrameElement = HTMLVideoElement & {
  requestVideoFrameCallback?: (callback: () => void) => number;
  cancelVideoFrameCallback?: (id: number) => void;
};

type VideoFrameLease = {
  video: HTMLVideoElement;
  cancel: () => void;
};

function afterVideoFrame(video: HTMLVideoElement, callback: () => void) {
  const frameVideo = video as VideoFrameElement;
  let settled = false;
  let videoFrame: number | null = null;
  let firstFrame: number | null = null;
  let secondFrame: number | null = null;

  const cancelScheduled = () => {
    if (videoFrame !== null) {
      frameVideo.cancelVideoFrameCallback?.(videoFrame);
      videoFrame = null;
    }
    if (firstFrame !== null) {
      cancelAnimationFrame(firstFrame);
      firstFrame = null;
    }
    if (secondFrame !== null) {
      cancelAnimationFrame(secondFrame);
      secondFrame = null;
    }
  };
  const finish = () => {
    if (settled) return;
    settled = true;
    cancelScheduled();
    callback();
  };

  if (frameVideo.requestVideoFrameCallback) {
    videoFrame = frameVideo.requestVideoFrameCallback(finish);
  }
  firstFrame = requestAnimationFrame(() => {
    firstFrame = null;
    secondFrame = requestAnimationFrame(finish);
  });

  return () => {
    if (settled) return;
    settled = true;
    cancelScheduled();
  };
}

export default function DetailVideo({
  imageId,
  previewSrc: preview,
  previewKind = 'image',
  posterSrc: poster,
  finalSrc,
  fallbackSrc,
  alt,
  style,
  heroActive,
  surfaceId,
  onTargetChange,
  onPreviewReady,
  onFinalReady,
  onPreviewFailed,
  onMediaUnavailable,
}: DetailVideoProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const previewVideoRef = useRef<HTMLVideoElement>(null);
  const previewImgRef = useRef<HTMLImageElement>(null);
  const previewSrc = previewKind === 'video' && preview ? directMediaUrl(preview) : preview;
  const posterSrc = poster && directMediaUrl(poster);
  const [fallback, setFallback] = useState<{ source: string; url: string } | null>(null);
  const activeFinalSrc = fallback?.source === finalSrc ? fallback.url : finalSrc;
  const propFinalSrcRef = useRef(finalSrc);
  const finalFrameLeaseRef = useRef<VideoFrameLease | null>(null);
  const previewFrameLeaseRef = useRef<VideoFrameLease | null>(null);
  const hasPreview = Boolean(previewSrc);
  /* A retry is a fresh element: a `<video>` that errored keeps its error state. */
  const [reload, setReload] = useState(0);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const finalFailed = failedSrc === finalSrc;
  /* Whether a frame is on screen — the placeholder holds until then (see `DetailImage`). */
  const [paintedSrc, setPaintedSrc] = useState<string | null>(null);
  const isPainted = paintedSrc === finalSrc;
  const [placeholderGone, setPlaceholderGone] = useState<string | null>(null);
  useLayoutEffect(() => {
    propFinalSrcRef.current = finalSrc;
  }, [finalSrc]);
  useLayoutEffect(() => {
    const finalEl = videoRef.current;
    const previewVid = previewVideoRef.current;
    const previewImg = previewImgRef.current;
    const ready = Boolean(
      (finalEl && finalEl.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && !finalEl.error) ||
      (previewVid && previewVid.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && !previewVid.error) ||
      (previewImg && previewImg.complete && previewImg.naturalWidth > 0),
    );
    if (ready) {
      setPaintedSrc(finalSrc);
      setPlaceholderGone(finalSrc);
    }
  }, [activeFinalSrc, previewSrc, finalSrc, previewKind, reload]);
  useEffect(() => {
    if (!isPainted) return;
    const timer = window.setTimeout(
      () => startTransition(() => setPlaceholderGone(finalSrc)),
      SPRING_MS.defaultEffects * MOTION_SPEED_SCALE.slow,
    );
    return () => window.clearTimeout(timer);
  }, [finalSrc, isPainted]);
  const showFailure = finalFailed;
  const showPlaceholder = placeholderGone !== finalSrc && !finalFailed && !(heroActive && hasPreview);

  const cancelFinalReady = useCallback((owner?: HTMLVideoElement) => {
    const lease = finalFrameLeaseRef.current;
    if (!lease || (owner && lease.video !== owner)) return;
    finalFrameLeaseRef.current = null;
    lease.cancel();
  }, []);

  const cancelPreviewReady = useCallback((owner?: HTMLVideoElement) => {
    const lease = previewFrameLeaseRef.current;
    if (!lease || (owner && lease.video !== owner)) return;
    previewFrameLeaseRef.current = null;
    lease.cancel();
  }, []);

  const handlePreviewMarkedReady = useCallback(() => {
    setPaintedSrc(propFinalSrcRef.current);
  }, []);

  const handleFinalMarkedReady = useCallback(() => {
    setPaintedSrc(propFinalSrcRef.current);
  }, []);

  const handleFinalMarkedFailed = useCallback(() => {
    cancelFinalReady();
    setFailedSrc(propFinalSrcRef.current);
  }, [cancelFinalReady]);

  const {
    targetRef,
    sourceRef,
    finalReadyRef,
    publishFinalReady,
    markPreviewReady,
    markPreviewFailed,
    markFinalReady: markFinalPaintable,
    markFinalFailed,
    resetFinalReady,
    resetFinalFailed,
  } = useDetailMediaHeroBridge({
    previewSrc,
    finalSrc: activeFinalSrc,
    surfaceId,
    onTargetChange,
    onPreviewReady,
    onFinalReady,
    onPreviewFailed,
    onMediaUnavailable,
    onPreviewMarkedReady: handlePreviewMarkedReady,
    onFinalMarkedReady: handleFinalMarkedReady,
    onBeforePreviewFailed: cancelPreviewReady,
    onFinalMarkedFailed: handleFinalMarkedFailed,
    onPreviewSourceChange: cancelPreviewReady,
    onFinalSourceChange: cancelFinalReady,
  });

  const setFinalVideoRef = useCallback(
    (video: HTMLVideoElement | null) => {
      const previous = videoRef.current;
      if (previous && previous !== video) {
        cancelFinalReady(previous);
        previous.pause();
      }
      videoRef.current = video;
      if (!video) resetFinalReady();
    },
    [cancelFinalReady, resetFinalReady],
  );

  const setPreviewVideoRef = useCallback(
    (video: HTMLVideoElement | null) => {
      const previous = previewVideoRef.current;
      if (previous && previous !== video) {
        cancelPreviewReady(previous);
        previous.pause();
      }
      previewVideoRef.current = video;
    },
    [cancelPreviewReady],
  );

  const handleFinalError = useCallback(
    (event: SyntheticEvent<HTMLVideoElement>) => {
      const video = event.currentTarget;
      if (video !== videoRef.current) return;
      // A Worker error can look like a codec failure. Try the same file directly first.
      const direct = directMediaUrl(activeFinalSrc);
      const next =
        direct !== activeFinalSrc
          ? direct
          : isVideoCodecError(video.error?.code) && fallbackSrc
            ? directMediaUrl(fallbackSrc)
            : null;
      if (!next || next === activeFinalSrc) {
        markFinalFailed();
        return;
      }
      cancelFinalReady();
      resetFinalReady();
      setFallback({ source: finalSrc, url: next });
    },
    [activeFinalSrc, cancelFinalReady, fallbackSrc, finalSrc, markFinalFailed, resetFinalReady],
  );

  const retryFinal = useCallback(() => {
    resetFinalFailed();
    setFailedSrc(null);
    setReload((value) => value + 1);
  }, [resetFinalFailed]);

  const markFinalReady = useCallback(
    (video: HTMLVideoElement) => {
      if (sourceRef.current.finalSrc !== activeFinalSrc || videoRef.current !== video) return;
      if (finalReadyRef.current) {
        publishFinalReady();
        return;
      }
      cancelFinalReady();
      const loadedSrc = video.currentSrc;
      let cancel = () => {};
      cancel = afterVideoFrame(video, () => {
        if (finalFrameLeaseRef.current?.cancel === cancel) finalFrameLeaseRef.current = null;
        if (
          sourceRef.current.finalSrc !== activeFinalSrc ||
          videoRef.current !== video ||
          !video.isConnected ||
          video.currentSrc !== loadedSrc ||
          video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA
        ) {
          return;
        }
        markFinalPaintable();
      });
      finalFrameLeaseRef.current = { video, cancel };
    },
    [activeFinalSrc, cancelFinalReady, finalReadyRef, markFinalPaintable, publishFinalReady, sourceRef],
  );

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (heroActive) {
      video.pause();
    } else {
      if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) markFinalReady(video);
      void video.play().catch((error: unknown) => {
        /* Low Power Mode / autoplay policy blocked play(): reveal the poster + native controls
           so the reader can tap Play instead of hitting an invisible `pointer-events: none` layer. */
        if (error instanceof DOMException && error.name === 'AbortError') return;
        if (videoRef.current === video && video.isConnected && !video.error) {
          markFinalPaintable();
        }
      });
    }
    return () => {
      cancelFinalReady(video);
      video.pause();
    };
  }, [activeFinalSrc, cancelFinalReady, heroActive, markFinalPaintable, markFinalReady, reload]);

  useEffect(() => {
    const previewVideo = previewVideoRef.current;
    if (!previewVideo) return;
    if (!heroActive) previewVideo.pause();
    return () => {
      cancelPreviewReady(previewVideo);
      previewVideo.pause();
    };
  }, [previewSrc, cancelPreviewReady, heroActive, previewKind]);

  const handleFinalLoaded = useCallback(
    (event: SyntheticEvent<HTMLVideoElement>) => {
      markFinalReady(event.currentTarget);
    },
    [markFinalReady],
  );

  const handlePreviewVideoLoaded = useCallback(
    (event: SyntheticEvent<HTMLVideoElement>) => {
      const video = event.currentTarget;
      if (sourceRef.current.previewSrc !== previewSrc || previewVideoRef.current !== video) return;
      const loadedSrc = video.currentSrc;
      cancelPreviewReady();
      let cancel = () => {};
      cancel = afterVideoFrame(video, () => {
        if (previewFrameLeaseRef.current?.cancel === cancel) previewFrameLeaseRef.current = null;
        if (
          sourceRef.current.previewSrc !== previewSrc ||
          previewVideoRef.current !== video ||
          !video.isConnected ||
          video.currentSrc !== loadedSrc ||
          video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA
        ) {
          return;
        }
        markPreviewReady();
      });
      previewFrameLeaseRef.current = { video, cancel };
    },
    [previewSrc, cancelPreviewReady, markPreviewReady, sourceRef],
  );

  const handlePreviewImageLoaded = useCallback(
    (event: SyntheticEvent<HTMLImageElement>) => {
      const image = event.currentTarget;
      const loadedSrc = image.currentSrc;
      void image
        .decode()
        .catch(() => undefined)
        .then(() => {
          requestAnimationFrame(() => {
            if (
              sourceRef.current.previewSrc === previewSrc &&
              image.isConnected &&
              image.currentSrc === loadedSrc &&
              image.naturalWidth > 0
            ) {
              markPreviewReady();
            }
          });
        });
    },
    [previewSrc, markPreviewReady, sourceRef],
  );

  return (
    <div
      ref={targetRef}
      data-image-hero-role="detail"
      data-image-hero-id={imageId}
      data-image-detail-hero-active={heroActive ? 'true' : 'false'}
      className="group relative flex-none cursor-default overflow-hidden rounded-lg bg-surface-container-low"
      style={style}
    >
      {showPlaceholder && (
        <MediaLoadingPlaceholder
          variant="contained"
          size="md"
          paused={isPainted}
          settled={isPainted}
          className={cn(
            'rounded-lg bg-surface-container-low transition-opacity spring-default-effects',
            isPainted ? 'opacity-0' : 'opacity-100',
          )}
        />
      )}
      {activeFinalSrc && !finalFailed && (
        /* **Muted, on every entry path.** It played with sound after a hero flight (the tap is
           the activation that allows it) and not at all on a direct load, where the autoplay
           policy refuses sound — the same picture behaved two ways depending on how it was
           reached. The controls carry the volume, so sound is one press away. */
        <video
          key={`${reload}:${activeFinalSrc}`}
          ref={setFinalVideoRef}
          src={activeFinalSrc}
          poster={posterSrc || undefined}
          aria-label={heroActive ? undefined : alt}
          aria-hidden={heroActive ? 'true' : undefined}
          controls={!heroActive}
          autoPlay={!heroActive}
          loop
          muted
          playsInline
          preload="auto"
          onLoadedData={handleFinalLoaded}
          onError={handleFinalError}
          data-image-detail-layer="final"
          className={cn(
            'image-detail-final absolute inset-0 z-0 block h-full w-full object-contain',
            !previewSrc && 'transition-opacity spring-default-effects',
          )}
        />
      )}
      {showFailure && (
        <div className="absolute inset-0 z-20 scrollbar-hide flex flex-col overflow-auto [&>*]:my-auto [&>*]:shrink-0 bg-surface-container-low p-2">
          <ErrorRetry size="inline" title="视频加载失败" onRetry={retryFinal} />
        </div>
      )}
      {previewSrc &&
        (previewKind === 'video' ? (
          <video
            key={previewSrc}
            ref={setPreviewVideoRef}
            src={previewSrc}
            poster={posterSrc || undefined}
            aria-hidden="true"
            muted
            playsInline
            preload="auto"
            onLoadedData={handlePreviewVideoLoaded}
            onError={markPreviewFailed}
            data-image-detail-layer="preview"
            className="image-detail-preview-native pointer-events-none absolute inset-0 z-10 block h-full w-full object-contain transition-opacity spring-fast-effects"
          />
        ) : (
          <Image
            ref={previewImgRef}
            src={previewSrc}
            alt=""
            aria-hidden="true"
            fill
            loading="eager"
            fetchPriority={heroActive ? 'low' : 'high'}
            unoptimized
            onLoad={handlePreviewImageLoaded}
            onError={markPreviewFailed}
            data-image-detail-layer="preview"
            className="image-detail-preview-native pointer-events-none absolute inset-0 z-10 block h-full w-full object-contain transition-opacity spring-fast-effects"
          />
        ))}
    </div>
  );
}

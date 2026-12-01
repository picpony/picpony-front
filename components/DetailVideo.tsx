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
import { getHeroMediaPreviewSizes } from '@/lib/hero/geometry';
import { HERO_PREVIEW_FALLBACK_MS } from '@/lib/hero/constants';
import { SPRING_MS } from '@/lib/spring';
import { MOTION_SPEED_SCALE } from '@/lib/appearance';
import { cn } from '@/lib/utils';

const HERO_MEDIA_PREVIEW_SIZES = getHeroMediaPreviewSizes();

type DetailMediaTargetCallback = (surfaceId: string, target: HTMLDivElement | null) => void;

type DetailMediaReadyCallback = (surfaceId: string, target: HTMLDivElement) => void;

type DetailVideoProps = {
  imageId: number;
  previewSrc?: string;
  previewKind?: 'image' | 'video';
  /** Static Derpicdn `.gif` poster URL applied to `<video poster>`. */
  posterSrc?: string;
  finalSrc: string;
  /** Optional `.mp4` fallback URL retried once when `finalSrc` fails with a codec error (code 3/4). */
  fallbackSrc?: string;
  /** Optional `.mp4` fallback URL retried once when a video `previewSrc` fails with a codec error. */
  previewFallbackSrc?: string;
  alt: string;
  style: CSSProperties;
  heroActive: boolean;
  preloadFinal?: boolean;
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
  previewSrc,
  previewKind = 'image',
  posterSrc,
  finalSrc,
  fallbackSrc,
  previewFallbackSrc,
  alt,
  style,
  heroActive,
  preloadFinal = false,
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
  const targetRef = useRef<HTMLDivElement>(null);
  /* Runtime codec-error fallback (code 3/4) retries Derpicdn's `.mp4` twin once before failing. */
  const [fallbackForFinal, setFallbackForFinal] = useState<string | null>(null);
  const [fallbackForPreview, setFallbackForPreview] = useState<string | null>(null);
  const activeFinalSrc =
    fallbackForFinal === finalSrc && fallbackSrc && fallbackSrc !== finalSrc ? fallbackSrc : finalSrc;
  const activePreviewSrc =
    previewKind === 'video' &&
    fallbackForPreview === previewSrc &&
    previewFallbackSrc &&
    previewFallbackSrc !== previewSrc
      ? previewFallbackSrc
      : previewSrc;
  const sourceRef = useRef({ previewSrc: activePreviewSrc, finalSrc: activeFinalSrc, propFinalSrc: finalSrc });
  const surfaceIdRef = useRef(surfaceId);
  const onPreviewReadyRef = useRef(onPreviewReady);
  const onFinalReadyRef = useRef(onFinalReady);
  const onPreviewFailedRef = useRef(onPreviewFailed);
  const onMediaUnavailableRef = useRef(onMediaUnavailable);
  const previewReadyRef = useRef(false);
  const finalReadyRef = useRef(false);
  const previewFailedRef = useRef(false);
  const finalFailedRef = useRef(false);
  const previewFallbackRef = useRef<number | null>(null);
  const publishedPreviewSurfaceRef = useRef<string | null>(null);
  const publishedFinalSurfaceRef = useRef<string | null>(null);
  const finalFrameLeaseRef = useRef<VideoFrameLease | null>(null);
  const previewFrameLeaseRef = useRef<VideoFrameLease | null>(null);
  const hasPreview = Boolean(activePreviewSrc);
  // Mirror DetailImage: while the hero flyer owns the screen, do not mount the
  // final video. Preview alone drives handoff readiness.
  const mountFinal = !heroActive || !hasPreview || preloadFinal;
  /* A retry is a fresh element: a `<video>` that errored keeps its error state. */
  const [reload, setReload] = useState(0);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const finalFailed = failedSrc === finalSrc;
  /* Whether a frame is on screen — the placeholder holds until then (see `DetailImage`). */
  const [paintedSrc, setPaintedSrc] = useState<string | null>(null);
  const isPainted = paintedSrc === finalSrc;
  const [placeholderGone, setPlaceholderGone] = useState<string | null>(null);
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
  }, [activeFinalSrc, activePreviewSrc, finalSrc, previewKind, mountFinal, reload]);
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

  const setFinalVideoRef = useCallback(
    (video: HTMLVideoElement | null) => {
      const previous = videoRef.current;
      if (previous && previous !== video) {
        cancelFinalReady(previous);
        previous.pause();
      }
      videoRef.current = video;
      if (!video) {
        finalReadyRef.current = false;
        publishedFinalSurfaceRef.current = null;
        targetRef.current?.removeAttribute('data-image-detail-final-ready');
      }
    },
    [cancelFinalReady],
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

  const publishPreviewReady = useCallback(() => {
    const readySurfaceId = surfaceIdRef.current;
    const target = targetRef.current;
    const callback = onPreviewReadyRef.current;
    if (!readySurfaceId || !target || !callback || publishedPreviewSurfaceRef.current === readySurfaceId) {
      return;
    }
    publishedPreviewSurfaceRef.current = readySurfaceId;
    callback(readySurfaceId, target);
  }, []);

  const publishFinalReady = useCallback(() => {
    const readySurfaceId = surfaceIdRef.current;
    const target = targetRef.current;
    const callback = onFinalReadyRef.current;
    if (!readySurfaceId || !target || !callback || publishedFinalSurfaceRef.current === readySurfaceId) {
      return;
    }
    publishedFinalSurfaceRef.current = readySurfaceId;
    callback(readySurfaceId, target);
  }, []);

  const clearPreviewFallback = useCallback(() => {
    if (previewFallbackRef.current === null) return;
    window.clearTimeout(previewFallbackRef.current);
    previewFallbackRef.current = null;
  }, []);

  const markPreviewReady = useCallback(() => {
    clearPreviewFallback();
    previewReadyRef.current = true;
    publishPreviewReady();
    setPaintedSrc(sourceRef.current.propFinalSrc);
  }, [clearPreviewFallback, publishPreviewReady]);

  /** Same contract as `DetailImage`'s — see the docstring there. */
  const markPreviewFailed = useCallback(() => {
    clearPreviewFallback();
    if (previewFailedRef.current) return;
    previewFailedRef.current = true;
    targetRef.current?.setAttribute('data-image-detail-hero-active', 'false');
    cancelPreviewReady();
    const failedSurfaceId = surfaceIdRef.current;
    if (failedSurfaceId) onPreviewFailedRef.current?.(failedSurfaceId);
    if (finalReadyRef.current) markPreviewReady();
    else if (finalFailedRef.current && failedSurfaceId) {
      onMediaUnavailableRef.current?.(failedSurfaceId);
    }
  }, [cancelPreviewReady, clearPreviewFallback, markPreviewReady]);

  const markFinalFailed = useCallback(() => {
    finalFailedRef.current = true;
    cancelFinalReady();
    setFailedSrc(sourceRef.current.propFinalSrc);
    const failedSurfaceId = surfaceIdRef.current;
    if (!failedSurfaceId || previewReadyRef.current) return;
    onMediaUnavailableRef.current?.(failedSurfaceId);
  }, [cancelFinalReady]);

  const handleFinalError = useCallback(
    (event?: SyntheticEvent<HTMLVideoElement>) => {
      const code = event?.currentTarget?.error?.code;
      if ((code === 3 || code === 4) && fallbackSrc && fallbackSrc !== finalSrc && fallbackForFinal !== finalSrc) {
        cancelFinalReady();
        finalReadyRef.current = false;
        publishedFinalSurfaceRef.current = null;
        targetRef.current?.removeAttribute('data-image-detail-final-ready');
        setFallbackForFinal(finalSrc);
        return;
      }
      markFinalFailed();
    },
    [cancelFinalReady, fallbackForFinal, fallbackSrc, finalSrc, markFinalFailed],
  );

  const handlePreviewVideoError = useCallback(
    (event?: SyntheticEvent<HTMLVideoElement>) => {
      const code = event?.currentTarget?.error?.code;
      if (
        (code === 3 || code === 4) &&
        previewFallbackSrc &&
        previewFallbackSrc !== previewSrc &&
        fallbackForPreview !== previewSrc
      ) {
        cancelPreviewReady();
        setFallbackForPreview(previewSrc ?? null);
        return;
      }
      markPreviewFailed();
    },
    [cancelPreviewReady, fallbackForPreview, markPreviewFailed, previewFallbackSrc, previewSrc],
  );

  const retryFinal = useCallback(() => {
    finalFailedRef.current = false;
    setFailedSrc(null);
    setReload((value) => value + 1);
  }, []);

  const markFinalPaintable = useCallback(() => {
    const target = targetRef.current;
    if (!target) return;
    finalReadyRef.current = true;
    target.setAttribute('data-image-detail-final-ready', 'true');
    publishFinalReady();
    setPaintedSrc(sourceRef.current.propFinalSrc);
    if (!sourceRef.current.previewSrc || previewFailedRef.current) {
      markPreviewReady();
      return;
    }
    if (previewReadyRef.current || previewFallbackRef.current !== null) return;
    previewFallbackRef.current = window.setTimeout(markPreviewFailed, HERO_PREVIEW_FALLBACK_MS);
  }, [markPreviewFailed, markPreviewReady, publishFinalReady]);

  useEffect(() => clearPreviewFallback, [clearPreviewFallback]);

  useLayoutEffect(() => {
    const target = targetRef.current;
    const previous = sourceRef.current;
    if (!target) return;

    if (previous.previewSrc !== activePreviewSrc) {
      cancelPreviewReady();
      previewReadyRef.current = false;
      previewFailedRef.current = false;
      clearPreviewFallback();
      publishedPreviewSurfaceRef.current = null;
    }
    if (previous.finalSrc !== activeFinalSrc) {
      cancelFinalReady();
      finalReadyRef.current = false;
      finalFailedRef.current = false;
      publishedFinalSurfaceRef.current = null;
      target.removeAttribute('data-image-detail-final-ready');
      if (!activePreviewSrc) {
        previewReadyRef.current = false;
        publishedPreviewSurfaceRef.current = null;
      }
    }
    sourceRef.current = { previewSrc: activePreviewSrc, finalSrc: activeFinalSrc, propFinalSrc: finalSrc };
    if (!activePreviewSrc && finalReadyRef.current) previewReadyRef.current = true;
  }, [activeFinalSrc, activePreviewSrc, cancelFinalReady, cancelPreviewReady, clearPreviewFallback, finalSrc]);

  useLayoutEffect(() => {
    if (mountFinal) return;
    finalReadyRef.current = false;
    publishedFinalSurfaceRef.current = null;
    targetRef.current?.removeAttribute('data-image-detail-final-ready');
  }, [mountFinal]);

  useLayoutEffect(() => {
    onPreviewReadyRef.current = onPreviewReady;
    onFinalReadyRef.current = onFinalReady;
    onPreviewFailedRef.current = onPreviewFailed;
    onMediaUnavailableRef.current = onMediaUnavailable;
    surfaceIdRef.current = surfaceId;
    if (!surfaceId) {
      publishedPreviewSurfaceRef.current = null;
      publishedFinalSurfaceRef.current = null;
      return;
    }
    if (previewReadyRef.current) publishPreviewReady();
    if (finalReadyRef.current) publishFinalReady();
  }, [
    activeFinalSrc,
    activePreviewSrc,
    onFinalReady,
    onMediaUnavailable,
    onPreviewFailed,
    onPreviewReady,
    publishFinalReady,
    publishPreviewReady,
    surfaceId,
  ]);

  useLayoutEffect(() => {
    if (!surfaceId || !onTargetChange) return;
    onTargetChange(surfaceId, targetRef.current);
    return () => onTargetChange(surfaceId, null);
  }, [onTargetChange, surfaceId]);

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
    [activeFinalSrc, cancelFinalReady, markFinalPaintable, publishFinalReady],
  );

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !mountFinal) return;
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
  }, [activeFinalSrc, cancelFinalReady, heroActive, markFinalPaintable, markFinalReady, mountFinal, reload]);

  useEffect(() => {
    const previewVideo = previewVideoRef.current;
    if (!previewVideo) return;
    if (!heroActive) previewVideo.pause();
    return () => {
      cancelPreviewReady(previewVideo);
      previewVideo.pause();
    };
  }, [activePreviewSrc, cancelPreviewReady, heroActive, previewKind]);

  const handleFinalLoaded = useCallback(
    (event: SyntheticEvent<HTMLVideoElement>) => {
      markFinalReady(event.currentTarget);
    },
    [markFinalReady],
  );

  const handlePreviewVideoLoaded = useCallback(
    (event: SyntheticEvent<HTMLVideoElement>) => {
      const video = event.currentTarget;
      if (sourceRef.current.previewSrc !== activePreviewSrc || previewVideoRef.current !== video) return;
      const loadedSrc = video.currentSrc;
      cancelPreviewReady();
      let cancel = () => {};
      cancel = afterVideoFrame(video, () => {
        if (previewFrameLeaseRef.current?.cancel === cancel) previewFrameLeaseRef.current = null;
        if (
          sourceRef.current.previewSrc !== activePreviewSrc ||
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
    [activePreviewSrc, cancelPreviewReady, markPreviewReady],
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
              sourceRef.current.previewSrc === activePreviewSrc &&
              image.isConnected &&
              image.currentSrc === loadedSrc &&
              image.naturalWidth > 0
            ) {
              markPreviewReady();
            }
          });
        });
    },
    [activePreviewSrc, markPreviewReady],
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
      {activeFinalSrc && mountFinal && !finalFailed && (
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
          preload={heroActive && hasPreview && !preloadFinal ? 'metadata' : 'auto'}
          onLoadedData={handleFinalLoaded}
          onError={handleFinalError}
          data-image-detail-layer="final"
          className={cn(
            'image-detail-final absolute inset-0 z-0 block h-full w-full object-contain',
            !activePreviewSrc && 'transition-opacity spring-default-effects',
          )}
        />
      )}
      {showFailure && (
        <div className="absolute inset-0 z-20 flex items-center justify-center overflow-auto bg-surface-container-low p-2">
          <ErrorRetry size="inline" title="视频加载失败" onRetry={retryFinal} />
        </div>
      )}
      {activePreviewSrc &&
        (previewKind === 'video' ? (
          <video
            key={activePreviewSrc}
            ref={setPreviewVideoRef}
            src={activePreviewSrc}
            poster={posterSrc || undefined}
            aria-hidden="true"
            muted
            playsInline
            preload="auto"
            onLoadedData={handlePreviewVideoLoaded}
            onError={handlePreviewVideoError}
            data-image-detail-layer="preview"
            className="image-detail-preview-native pointer-events-none absolute inset-0 z-10 block h-full w-full object-contain transition-opacity spring-fast-effects"
          />
        ) : (
          <Image
            ref={previewImgRef}
            src={activePreviewSrc}
            alt=""
            aria-hidden="true"
            fill
            sizes={HERO_MEDIA_PREVIEW_SIZES}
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

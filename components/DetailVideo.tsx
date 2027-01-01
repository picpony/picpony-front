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
import type { FrameAsset, FrameLease } from '@/lib/hero/frameCache';
import { directMediaUrl } from '@/lib/mediaRoute';
import { isVideoCodecError } from '@/lib/videoFormat';
import { cn } from '@/lib/utils';

// Without a poster, some native controls paint an opaque backdrop over the frozen preview.
const TRANSPARENT_POSTER = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>';

type DetailVideoProps = {
  imageId: number;
  previewSrc?: string;
  previewKind?: 'image' | 'video';
  previewFrame?: FrameAsset | null;
  /** Derpicdn `.gif` poster. It may be animated. */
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

function drawPreview(canvas: HTMLCanvasElement, source: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement) {
  const [width, height] =
    source instanceof HTMLVideoElement
      ? [source.videoWidth, source.videoHeight]
      : source instanceof HTMLImageElement
        ? [source.naturalWidth, source.naturalHeight]
        : [source.width, source.height];
  const context = canvas.getContext('2d');
  if (!context || !width || !height) return false;
  canvas.width = width;
  canvas.height = height;
  try {
    // drawImage uses a GIF's first frame even when the gallery is already animating the same URL.
    context.drawImage(source, 0, 0);
    return true;
  } catch {
    // A discarded media frame must not block the final player or the Hero handoff.
    return false;
  }
}

export default function DetailVideo({
  imageId,
  previewSrc: preview,
  previewKind = 'image',
  previewFrame,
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
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  // Reuse the card poster instead of downloading a hover video again for the handoff.
  // A posterless banner may carry a time fragment; a paused preview must start at zero.
  const videoPreview = previewKind === 'video' && !poster;
  const previewSrc =
    videoPreview && preview ? directMediaUrl(preview).split('#', 1)[0] : (poster && directMediaUrl(poster)) || preview;
  const [fallback, setFallback] = useState<{ source: string; url: string } | null>(null);
  const activeFinalSrc = fallback?.source === finalSrc ? fallback.url : finalSrc;
  const finalFrameLeaseRef = useRef<VideoFrameLease | null>(null);
  const hasPreview = Boolean(previewSrc);
  /* A retry is a fresh element: a `<video>` that errored keeps its error state. */
  const [reload, setReload] = useState(0);
  const videoKey = `${reload}:${activeFinalSrc}`;
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const finalFailed = failedSrc === finalSrc;
  // A preview can release the Hero flight, but only the current player can dismiss the indicator.
  const [paintedKey, setPaintedKey] = useState<string | null>(null);
  const isPainted = paintedKey === videoKey;
  const [blockedKey, setBlockedKey] = useState<string | null>(null);
  const showManualControls = !heroActive && !isPainted && blockedKey === videoKey;
  const [placeholderGone, setPlaceholderGone] = useState<string | null>(null);
  useLayoutEffect(() => {
    // Switching back to a previously played rendition still creates a new media element.
    const finalEl = videoRef.current;
    const readyKey =
      finalEl && finalEl.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && !finalEl.error ? videoKey : null;
    setPaintedKey(readyKey);
    setPlaceholderGone(readyKey);
    setBlockedKey(null);
  }, [videoKey]);
  useEffect(() => {
    if (!isPainted) return;
    const timer = window.setTimeout(
      () => startTransition(() => setPlaceholderGone(videoKey)),
      SPRING_MS.defaultEffects * MOTION_SPEED_SCALE.slow,
    );
    return () => window.clearTimeout(timer);
  }, [videoKey, isPainted]);
  const showPlaceholder = placeholderGone !== videoKey && !finalFailed && !(heroActive && hasPreview);

  const cancelFinalReady = useCallback((owner?: HTMLVideoElement) => {
    const lease = finalFrameLeaseRef.current;
    if (!lease || (owner && lease.video !== owner)) return;
    finalFrameLeaseRef.current = null;
    lease.cancel();
  }, []);

  const handleFinalMarkedReady = useCallback(() => {
    setPaintedKey(videoKey);
  }, [videoKey]);

  const handleFinalMarkedFailed = useCallback(() => {
    cancelFinalReady();
    setFailedSrc(finalSrc);
  }, [cancelFinalReady, finalSrc]);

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
    onFinalMarkedReady: handleFinalMarkedReady,
    onFinalMarkedFailed: handleFinalMarkedFailed,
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
        // Autoplay refusal needs a tappable player, not a false first-frame signal.
        if (error instanceof DOMException && error.name === 'AbortError') return;
        if (videoRef.current === video && video.isConnected && !video.error) {
          if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) markFinalReady(video);
          else setBlockedKey(videoKey);
        }
      });
    }
    return () => {
      cancelFinalReady(video);
      video.pause();
    };
  }, [cancelFinalReady, heroActive, markFinalReady, videoKey]);

  const handleFinalLoaded = useCallback(
    (event: SyntheticEvent<HTMLVideoElement>) => {
      markFinalReady(event.currentTarget);
    },
    [markFinalReady],
  );

  // Do not hold the opening flight behind a second network read. Keep its still until
  // the poster or the first frame of a posterless preview is decoded.
  useLayoutEffect(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas || !previewFrame?.alive()) return;
    let lease: FrameLease;
    try {
      lease = previewFrame.acquire();
    } catch {
      // A concurrently leased frame may be unavailable. The preview can still decode.
      return;
    }
    try {
      if (drawPreview(canvas, lease.canvas)) markPreviewReady();
    } finally {
      lease.release();
    }
  }, [markPreviewReady, previewFrame, previewSrc]);

  const handlePreviewLoaded = useCallback(
    (event: SyntheticEvent<HTMLImageElement | HTMLVideoElement>) => {
      const media = event.currentTarget;
      const canvas = previewCanvasRef.current;
      if (!canvas || !media.isConnected || sourceRef.current.previewSrc !== previewSrc) return;
      if (!drawPreview(canvas, media)) {
        markPreviewFailed();
        return;
      }
      requestAnimationFrame(() => {
        if (previewCanvasRef.current === canvas && canvas.isConnected) markPreviewReady();
      });
    },
    [previewSrc, markPreviewReady, markPreviewFailed, sourceRef],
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
            'pointer-events-none z-20 rounded-lg bg-transparent transition-opacity spring-default-effects',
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
          key={videoKey}
          ref={setFinalVideoRef}
          src={activeFinalSrc}
          poster={showManualControls ? TRANSPARENT_POSTER : undefined}
          aria-label={heroActive ? undefined : alt}
          aria-hidden={heroActive ? 'true' : undefined}
          controls={!heroActive}
          autoPlay={!heroActive}
          loop
          muted
          playsInline
          preload="auto"
          onLoadedData={handleFinalLoaded}
          onCanPlay={handleFinalLoaded}
          onError={handleFinalError}
          data-image-detail-layer="final"
          className={cn(
            'absolute inset-0 block h-full w-full object-contain',
            showManualControls ? 'z-15' : 'image-detail-final z-0',
            !previewSrc && 'transition-opacity spring-default-effects',
          )}
        />
      )}
      {finalFailed && (
        <div className="absolute inset-0 z-20 scrollbar-hide flex flex-col overflow-auto [&>*]:my-auto [&>*]:shrink-0 bg-surface-container-low p-2">
          <ErrorRetry size="inline" title="视频加载失败" onRetry={retryFinal} />
        </div>
      )}
      {previewSrc &&
        (videoPreview ? (
          <video
            key={previewSrc}
            src={previewSrc}
            aria-hidden="true"
            muted
            playsInline
            preload="auto"
            onLoadedData={handlePreviewLoaded}
            onError={markPreviewFailed}
            data-image-detail-layer="preview"
            className="image-detail-preview-native absolute size-0 transition-opacity spring-fast-effects"
          />
        ) : (
          // Keep the source available to Hero for return capture; only its canvas paints.
          <Image
            key={previewSrc}
            src={previewSrc}
            alt=""
            aria-hidden="true"
            width={0}
            height={0}
            loading="eager"
            fetchPriority={heroActive ? 'low' : 'high'}
            unoptimized
            onLoad={handlePreviewLoaded}
            onError={markPreviewFailed}
            data-image-detail-layer="preview"
            className="image-detail-preview-native absolute size-0 transition-opacity spring-fast-effects"
          />
        ))}
      {previewSrc && (
        <canvas
          key={`frame:${previewSrc}`}
          ref={previewCanvasRef}
          aria-hidden="true"
          className="image-detail-preview-native pointer-events-none absolute inset-0 z-10 block h-full w-full object-contain transition-opacity spring-fast-effects"
        />
      )}
    </div>
  );
}

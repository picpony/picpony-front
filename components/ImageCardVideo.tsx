'use client';

import {
  startTransition,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type SyntheticEvent,
} from 'react';
import { MdPlayArrow } from '@/components/icons/common';
import { MediaLoadingPlaceholder } from '@/components/LoadingIndicator';
import { ICON } from '@/lib/icons';
import { useSsrImageLine } from '@/components/ImageLineProvider';
import { MOTION_SPEED_SCALE } from '@/lib/appearance';
import { SPRING_MS } from '@/lib/spring';
import {
  createInitialAttempt,
  getRawImageUrl,
  isResilientImageUrl,
  LOAD_TIMEOUT_MS,
  resolveNextAttempt,
  toCurrentImageLine,
  type LoadAttempt,
} from '@/lib/imageLoader';
import { derpiMp4Url, supportsWebmVideo } from '@/lib/videoFormat';
import { startCardVideoPreview } from '@/lib/cardVideoPreview';

type ImageCardVideoProps = {
  src: string;
  /** Optional Derpicdn `.gif` poster thumbnail (raw or line-wrapped) shown while the frame decodes or under Low Power Mode. */
  poster?: string;
  /** Every attempt failed: the card draws its failure plate. */
  onGiveUp: () => void;
};

interface VideoLoadState {
  rawUrl: string;
  mp4FallbackTried: boolean;
  /** Single-shot codec fallback: if it fails, give up immediately without running a second ladder. */
  singleShot: boolean;
  attempt: LoadAttempt;
  shown: LoadAttempt;
  generation: number;
}

/**
 * A video card's still frame, and its preview.
 *
 * **The still costs a still.** The frame is the video's own, at `#t=0.1`, loaded with
 * `preload="metadata"` — the header and the first frame, not the file. It used to switch to
 * `preload="auto"` whenever the card came near the viewport, so every WEBM card in view buffered
 * its whole video while staying paused (R4-030). The source itself is attached only near the
 * viewport, since `metadata` is still a request per card.
 *
 * **The preview is a hover.** Under a fine pointer, at the standard motion tier and without Data
 * Saver, resting on the card plays the video muted from the start and leaving stops it back on
 * the still. A touch screen has no hover, and 减弱 / 关闭 drop decorative motion by definition.
 *
 * Loading and recovery follow docs/scrolling.md#video-cards. Only an exhausted retry ladder
 * reports failure to the card; a transient media error keeps the shimmer while recovering.
 */
export default function ImageCardVideo(props: ImageCardVideoProps) {
  return <ImageCardVideoInner key={props.src} {...props} />;
}

function ImageCardVideoInner({ src, poster, onGiveUp }: ImageCardVideoProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [near, setNear] = useState(false);
  const [frameReady, setFrameReady] = useState(false);
  const [posterSettled, setPosterSettled] = useState(false);
  const [loadedPoster, setLoadedPoster] = useState<string | null>(null);
  const [placeholderGone, setPlaceholderGone] = useState(false);
  const [hoverPlaying, setHoverPlaying] = useState(false);
  const preview = useRef<(() => void) | null>(null);
  const ssrLine = useSsrImageLine();
  const rawWebmUrl = getRawImageUrl(src).split('#')[0];
  const rawMp4Url = derpiMp4Url(rawWebmUrl, { raw: true });
  const resilient = isResilientImageUrl(src);
  const [load, setLoad] = useState<VideoLoadState>(() => {
    const attempt: LoadAttempt = resilient
      ? createInitialAttempt(rawWebmUrl, { line: ssrLine, optimize: false })
      : { url: src, optimized: false, tier: 2, retries: 0, giveUp: false, delayMs: 0 };
    return {
      rawUrl: rawWebmUrl,
      mp4FallbackTried: !rawMp4Url,
      singleShot: false,
      attempt,
      shown: attempt,
      generation: 0,
    };
  });
  const { attempt, shown, generation } = load;
  const displayKey = `${generation}:${shown.tier}:${shown.retries}:${shown.url}`;
  const [heldOffline, setHeldOffline] = useState(false);
  const timerRef = useRef(0);
  const reportedRef = useRef(false);
  const resolvedPosterUrl = near && poster ? toCurrentImageLine(poster) : undefined;
  const posterLoaded = Boolean(resolvedPosterUrl && loadedPoster === resolvedPosterUrl);
  const visualReady = !heldOffline && (frameReady || posterLoaded || posterSettled);

  const fail = (errorCode?: number) => {
    if (attempt !== shown || attempt.giveUp || heldOffline) return;
    window.clearTimeout(timerRef.current);
    setFrameReady(false);
    setPosterSettled(false);
    setPlaceholderGone(false);
    setHoverPlaying(false);
    if (navigator.onLine === false) {
      setHeldOffline(true);
      return;
    }
    setLoad((state) => {
      if (state.shown !== shown || state.attempt !== state.shown || state.attempt.giveUp) return state;
      if (state.singleShot) {
        const exhausted: LoadAttempt = { ...state.attempt, giveUp: true };
        return { ...state, attempt: exhausted, shown: exhausted };
      }
      /* Runtime codec failure on `.webm`:
         - `MEDIA_ERR_DECODE` (3): bytes arrived and failed to decode — switch to `.mp4` immediately.
         - `MEDIA_ERR_SRC_NOT_SUPPORTED` (4): HTTP 503 also surfaces as code 4 in Chromium, so let
           the retry/line ladder run first and try `.mp4` once right before giving up. */
      if (errorCode === 3 && !state.mp4FallbackTried && rawMp4Url && state.rawUrl !== rawMp4Url) {
        const mp4Attempt: LoadAttempt = resilient
          ? createInitialAttempt(rawMp4Url, { optimize: false })
          : { url: rawMp4Url, optimized: false, tier: 2, retries: 0, giveUp: false, delayMs: 0 };
        return {
          rawUrl: rawMp4Url,
          mp4FallbackTried: true,
          singleShot: false,
          attempt: mp4Attempt,
          shown: mp4Attempt,
          generation: state.generation + 1,
        };
      }
      const next = resilient ? resolveNextAttempt(state.rawUrl, state.attempt) : { ...state.attempt, giveUp: true };
      if (next.giveUp && errorCode === 4 && !state.mp4FallbackTried && rawMp4Url && state.rawUrl !== rawMp4Url) {
        const mp4Attempt: LoadAttempt = resilient
          ? createInitialAttempt(rawMp4Url, { optimize: false })
          : { url: rawMp4Url, optimized: false, tier: 2, retries: 0, giveUp: false, delayMs: 0 };
        return {
          rawUrl: rawMp4Url,
          mp4FallbackTried: true,
          singleShot: true,
          attempt: mp4Attempt,
          shown: mp4Attempt,
          generation: state.generation + 1,
        };
      }
      return {
        ...state,
        attempt: next,
        shown: next.delayMs > 0 && !next.giveUp ? state.shown : next,
      };
    });
  };

  const markFrameReady = (event: SyntheticEvent<HTMLVideoElement>) => {
    const video = event.currentTarget;
    if (video !== videoRef.current || attempt !== shown || attempt.giveUp || heldOffline) return;
    if (video.readyState < 2 || video.error) return;
    window.clearTimeout(timerRef.current);
    startTransition(() => setFrameReady(true));
  };

  /* A changed source or an unmounted card ends both playing and still-pending previews. */
  useEffect(
    () => () => {
      preview.current?.();
      preview.current = null;
      setHoverPlaying(false);
    },
    [displayKey, near],
  );

  /* Probe poster decode once near the viewport so we know when the browser actually painted it
     (used to avoid timing out into an error plate under macOS Low Power Mode). */
  useEffect(() => {
    if (!resolvedPosterUrl) return;
    let active = true;
    const img = new Image();
    img.onload = () => {
      if (active && img.naturalWidth > 0) startTransition(() => setLoadedPoster(resolvedPosterUrl));
    };
    img.src = resolvedPosterUrl;
    return () => {
      active = false;
      img.onload = null;
    };
  }, [resolvedPosterUrl]);

  /* Attach the source once the card is within a screen of the viewport — the app scroller,
     or the overlay's own scroller when the grid sits behind an open picture. Resolve `.webm` →
     `.mp4` here (post-mount) so SSR and hydrating markup never mismatch. */
  useEffect(() => {
    const video = videoRef.current;
    if (!video || near) return;
    const activate = () => {
      startTransition(() => {
        if (rawMp4Url && !supportsWebmVideo()) {
          setLoad((state) => {
            if (state.rawUrl === rawMp4Url) return state;
            const mp4Attempt: LoadAttempt = resilient
              ? createInitialAttempt(rawMp4Url, { line: ssrLine, optimize: false })
              : { url: rawMp4Url, optimized: false, tier: 2, retries: 0, giveUp: false, delayMs: 0 };
            return {
              rawUrl: rawMp4Url,
              mp4FallbackTried: true,
              singleShot: false,
              attempt: mp4Attempt,
              shown: mp4Attempt,
              generation: state.generation + 1,
            };
          });
        }
        setNear(true);
      });
    };
    if (typeof IntersectionObserver === 'undefined') {
      queueMicrotask(activate);
      return;
    }
    const root = video.closest<HTMLElement>('[data-image-detail-background]');
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        activate();
        observer.disconnect();
      },
      { root, rootMargin: '500px' },
    );
    observer.observe(video);
    return () => observer.disconnect();
  }, [near, rawMp4Url, resilient, ssrLine]);

  useLayoutEffect(() => {
    /* Cached frames may precede the listener; a new attempt must clear the old frame's latch. */
    const video = videoRef.current;
    const ready = Boolean(near && video && video.readyState >= 2 && !video.error);
    setFrameReady(ready);
    setPosterSettled(false);
    setPlaceholderGone(ready);
  }, [near, displayKey]);

  const onLoadTimeout = useEffectEvent(() => {
    /* `loadeddata` can be missed or suppressed. A decoded frame is success either way. */
    const video = videoRef.current;
    if (video && video.readyState >= 2 && !video.error) {
      startTransition(() => setFrameReady(true));
    } else if (posterLoaded && video && !video.error && video.networkState !== HTMLMediaElement.NETWORK_LOADING) {
      /* Low Power Mode / restricted preload: the browser stopped loading without error while the
         poster image is already painted — settle on the poster instead of failing the card. */
      startTransition(() => setPosterSettled(true));
    } else {
      fail();
    }
  });
  useEffect(() => {
    if (!near || frameReady || posterSettled || attempt !== shown || attempt.giveUp || heldOffline) return;
    timerRef.current = window.setTimeout(() => onLoadTimeout(), LOAD_TIMEOUT_MS);
    return () => window.clearTimeout(timerRef.current);
  }, [near, frameReady, posterSettled, attempt, shown, generation, heldOffline]);

  useEffect(() => {
    if (attempt === shown || attempt.giveUp) return;
    const timer = window.setTimeout(() => {
      setLoad((state) => (state.attempt === attempt ? { ...state, shown: attempt } : state));
    }, attempt.delayMs);
    return () => window.clearTimeout(timer);
  }, [attempt, shown]);

  useEffect(() => {
    if (!heldOffline) return;
    let waiting = true;
    const onOnline = () => {
      if (!waiting || navigator.onLine === false) return;
      waiting = false;
      setHeldOffline(false);
      setLoad((state) => ({ ...state, generation: state.generation + 1 }));
    };
    window.addEventListener('online', onOnline);
    /* The network may have recovered between the error and this effect installing its listener. */
    if (navigator.onLine !== false) queueMicrotask(onOnline);
    return () => {
      waiting = false;
      window.removeEventListener('online', onOnline);
    };
  }, [heldOffline]);

  useEffect(() => {
    if (!attempt.giveUp || reportedRef.current) return;
    reportedRef.current = true;
    onGiveUp();
  }, [attempt.giveUp, onGiveUp]);

  useEffect(() => {
    if (!visualReady) return;
    /* The wall-clock rule: the slow tier's scale, so the placeholder outlives its own fade. */
    const timer = window.setTimeout(
      () => startTransition(() => setPlaceholderGone(true)),
      SPRING_MS.defaultEffects * MOTION_SPEED_SCALE.slow,
    );
    return () => window.clearTimeout(timer);
  }, [visualReady]);

  const startPreview = (event: React.PointerEvent<HTMLVideoElement>) => {
    if (event.pointerType === 'touch') return;
    const video = videoRef.current;
    if (!video || !near || (!frameReady && !posterSettled)) return;
    preview.current?.();
    preview.current = startCardVideoPreview(video);
  };

  const stopPreview = () => {
    preview.current?.();
    preview.current = null;
    setHoverPlaying(false);
  };

  return (
    <>
      {!placeholderGone && !attempt.giveUp && (
        /* Quiet surface well with a centred M3E loading indicator while the still frame
           decodes; cross-fades with the video frame so arriving tiles are never blank. */
        <MediaLoadingPlaceholder
          paused={visualReady || heldOffline}
          settled={visualReady}
          instantHide
          quiet={heldOffline}
          className={`transition-opacity spring-default-effects ${visualReady ? 'opacity-0' : 'opacity-100'}`}
        />
      )}
      <video
        /* A fresh element clears the browser's sticky media error, including an offline retry. */
        key={displayKey}
        ref={videoRef}
        src={near ? `${shown.url.split('#')[0]}#t=0.1` : undefined}
        poster={resolvedPosterUrl}
        preload={near ? 'metadata' : 'none'}
        muted
        playsInline
        disablePictureInPicture
        aria-hidden="true"
        tabIndex={-1}
        /* A transition, like `FadeInImage`'s load: cosmetic, and it must not interrupt a page
           still mounting its cards. */
        onLoadedData={markFrameReady}
        onCanPlay={markFrameReady}
        onSeeked={markFrameReady}
        onPlay={() => setHoverPlaying(true)}
        onPause={() => setHoverPlaying(false)}
        onEnded={() => setHoverPlaying(false)}
        onError={(event) => {
          if (event.currentTarget === videoRef.current) fail(event.currentTarget.error?.code);
        }}
        onPointerEnter={startPreview}
        onPointerLeave={stopPreview}
        className={`absolute left-0 top-0 h-full w-full object-cover transition-opacity spring-default-effects ${
          visualReady ? 'opacity-100' : 'opacity-0'
        }`}
      />
      {/* Clear video indicator on touch/rest so WEBM/MP4 tiles never read as an inert dark frame. */}
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute inset-0 flex [container-type:size] items-center justify-center transition-opacity spring-fast-effects ${
          visualReady && !hoverPlaying ? 'opacity-100' : 'opacity-0'
        }`}
      >
        <span className="card-video-play flex size-10 items-center justify-center rounded-full bg-media-plate text-on-media">
          <MdPlayArrow size={ICON.standard} />
        </span>
      </span>
    </>
  );
}

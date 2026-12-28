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
import { MdFullscreen, MdRefresh } from 'react-icons/md';
import IconButton from './IconButton';
import { MediaLoadingPlaceholder } from './LoadingIndicator';
import ErrorRetry from './ErrorRetry';
import {
  useDetailMediaHeroBridge,
  type DetailMediaReadyCallback,
  type DetailMediaTargetCallback,
} from './detail/useDetailMediaHeroBridge';
import { createInitialAttempt, resolveNextAttempt, type LoadAttempt } from '@/lib/imageLoader';
import { SPRING_MS } from '@/lib/spring';
import { MOTION_SPEED_SCALE } from '@/lib/appearance';
import { warmImageHeroFrame } from '@/lib/hero';
import { cn } from '@/lib/utils';

type DetailImageProps = {
  imageId: number;
  previewSrc?: string;
  finalSrc: string;
  alt: string;
  width: number;
  height: number;
  style: CSSProperties;
  /** Keep the card bitmap authoritative while the opening transition owns the surface. */
  heroActive: boolean;
  surfaceId?: string;
  onTargetChange?: DetailMediaTargetCallback;
  onPreviewReady?: DetailMediaReadyCallback;
  onFinalReady?: DetailMediaReadyCallback;
  /** The preview will never paint. Lets the route drop `heroActive` and show the final. */
  onPreviewFailed?: (surfaceId: string) => void;
  /** Neither layer will ever paint. The terminal answer the handoff waits for. */
  onMediaUnavailable?: (surfaceId: string) => void;
  onOpen: () => void;
  /**
   * The picture's translation (the one-click image translation), laid over the original while
   * `showTranslation` holds. It cross-fades in once decoded, and while it is shown it is the
   * layer the hero flies home, since it is what the reader is looking at.
   */
  translationSrc?: string | null;
  showTranslation?: boolean;
  /** The translated picture could not be shown. */
  onTranslationError?: () => void;
};

interface FinalLadder {
  src: string;
  attempt: LoadAttempt;
  /** The attempt on screen — behind `attempt` only while a backoff runs. */
  shown: LoadAttempt;
  /** Bumped to re-issue the shown attempt (a retry, the network coming back). */
  generation: number;
}

/** An unoptimized final can switch once from the Worker to the same file on the CDN. */
function freshLadder(src: string, generation = 0): FinalLadder {
  const attempt = createInitialAttempt(src, { optimize: false });
  return { src, attempt, shown: attempt, generation };
}

/** Decoded and on screen: `complete` alone is also true for an image that failed. */
function decodedIn(element: HTMLImageElement) {
  return element.complete && element.naturalWidth > 0;
}

export default function DetailImage({
  imageId,
  previewSrc,
  finalSrc,
  alt,
  width,
  height,
  style,
  heroActive,
  surfaceId,
  onTargetChange,
  onPreviewReady,
  onFinalReady,
  onPreviewFailed,
  onMediaUnavailable,
  onOpen,
  translationSrc = null,
  showTranslation = false,
  onTranslationError,
}: DetailImageProps) {
  const finalImgRef = useRef<HTMLImageElement>(null);
  const previewImgRef = useRef<HTMLImageElement>(null);
  const hasPreview = Boolean(previewSrc);
  const {
    targetRef,
    sourceRef,
    finalReadyRef,
    markPreviewReady,
    markPreviewFailed,
    markFinalReady,
    markFinalFailed,
    resetFinalFailed,
  } = useDetailMediaHeroBridge({
    previewSrc,
    finalSrc,
    surfaceId,
    onTargetChange,
    onPreviewReady,
    onFinalReady,
    onPreviewFailed,
    onMediaUnavailable,
  });

  /* The final layer's ladder, reset when the picture changes (during render, so a new picture
     never paints a frame with the previous one's attempt). */
  const [ladder, setLadder] = useState<FinalLadder>(() => freshLadder(finalSrc));
  const current = ladder.src === finalSrc ? ladder : freshLadder(finalSrc);
  if (ladder.src !== finalSrc) setLadder(current);
  const finalGivenUp = current.attempt.giveUp;
  /* A failure while the device is offline says nothing about the picture: the attempt is held
     and re-issued when the connection returns, instead of walking the ladder into the plate.
     Keyed on `finalSrc` so stepping or a fresh URL never inherits a stale offline hold. */
  const [heldOfflineSrc, setHeldOfflineSrc] = useState<string | null>(null);
  const heldOffline = heldOfflineSrc === finalSrc;

  /* Whether anything is on screen yet — the placeholder holds until then, and leaves one
     fade later (the wall-clock rule: a timer bounding a motion takes the slowest speed). */
  const [painted, setPainted] = useState<{ src: string; at: 'preview' | 'final' } | null>(null);
  const [finalReadyFor, setFinalReadyFor] = useState<string | null>(null);
  const isPainted = painted?.src === finalSrc;
  const finalReady = finalReadyFor === finalSrc;
  const [placeholderGone, setPlaceholderGone] = useState<string | null>(null);
  useLayoutEffect(() => {
    /* Synchronously suppress the loading placeholder before first paint when either layer is
       already decoded in browser cache (Hero handoff, revisit, or cached step). Hero readiness
       callbacks still wait for `decode()` + `rAF` in `markPreviewDecoded`/`markFinalDecoded`. */
    const finalEl = finalImgRef.current;
    const previewEl = previewImgRef.current;
    if (finalEl && decodedIn(finalEl)) {
      setPainted({ src: finalSrc, at: 'final' });
      setPlaceholderGone(finalSrc);
    } else if (previewEl && decodedIn(previewEl)) {
      setPainted((state) => (state?.src === finalSrc ? state : { src: finalSrc, at: 'preview' }));
      setPlaceholderGone(finalSrc);
    }
  }, [finalSrc, previewSrc, current.generation, current.shown.url]);
  useEffect(() => {
    if (!isPainted) return;
    const timer = window.setTimeout(
      () => startTransition(() => setPlaceholderGone(finalSrc)),
      SPRING_MS.defaultEffects * MOTION_SPEED_SCALE.slow,
    );
    return () => window.clearTimeout(timer);
  }, [finalSrc, isPainted]);
  /* While a Hero flight carries the card's preview (`heroActive && hasPreview`), the flyer and
     cached preview own the pixels — never paint a contained disc behind a transparent vector. */
  const showPlaceholder = placeholderGone !== finalSrc && !finalGivenUp && !(heroActive && hasPreview);

  /* The translation layer: decoded before it is shown, so the swap is a fade, not a load. */
  const [translationDecoded, setTranslationDecoded] = useState<string | null>(null);
  const translationVisible = Boolean(translationSrc && showTranslation && translationDecoded === translationSrc);
  /* The original stands down once the translation has faded in over it — not before, or the fade
     would dip to the empty box, and not never, or a translation with transparent parts would show
     the original through them. Going back, it is there at once, under the fade out. The timer
     bounds the fade at the slowest speed (the wall-clock rule). */
  const [coveredBy, setCoveredBy] = useState<string | null>(null);
  // Switching back retains the decoded translation URL. Its next fade must start over
  // the original too, even when reopening the very same translation.
  if (!translationVisible && coveredBy !== null) setCoveredBy(null);
  useEffect(() => {
    if (!translationVisible || !translationSrc || coveredBy === translationSrc) return;
    const timer = window.setTimeout(
      () => setCoveredBy(translationSrc),
      SPRING_MS.defaultEffects * MOTION_SPEED_SCALE.slow,
    );
    return () => window.clearTimeout(timer);
  }, [coveredBy, translationSrc, translationVisible]);
  const originalCovered = translationVisible && coveredBy === translationSrc;

  /* The preview layer needs no resolution ladder of its own. It paints the bitmap
     the gallery card already decoded — instant, and soft, because that bitmap was
     picked for a small slot — or, on a direct load, the record's thumbnail, and the
     final layer arrives as the CDN's own file in one hop. */

  useEffect(() => {
    if (heroActive || (!finalReady && !finalReadyRef.current)) return;
    // Capture a static final frame away from the close intent. GIF/APNG media
    // is intentionally ignored by the warmer and is captured live on return.
    /* From an idle callback, not this passive effect: the warmer's first act is to pick the
       presented layer, which reads computed style, and this effect runs in the commit that
       makes the routed copy the detail — a forced style flush there was ~55ms at 4× CPU
       (traced), between the landing and the user's next touch. The capture is for a close
       that cannot start sooner than a frame or two from now anyway. */
    const target = targetRef.current;
    let cancelWarm: (() => void) | null = null;
    const run = () => {
      idle = null;
      cancelWarm = warmImageHeroFrame(target);
    };
    let idle: number | null =
      typeof requestIdleCallback === 'function'
        ? requestIdleCallback(run, { timeout: 500 })
        : window.setTimeout(run, 120);
    return () => {
      if (idle !== null) {
        if (typeof cancelIdleCallback === 'function') cancelIdleCallback(idle);
        else window.clearTimeout(idle);
      }
      cancelWarm?.();
    };
  }, [finalReady, finalReadyRef, finalSrc, heroActive, targetRef]);

  /* The backoff: the next attempt goes on screen once its wait has passed. */
  useEffect(() => {
    const { attempt, shown } = current;
    if (attempt === shown || attempt.giveUp) return;
    const timer = window.setTimeout(() => {
      setLadder((state) =>
        state.src === finalSrc && state.attempt === attempt ? { ...state, shown: attempt } : state,
      );
    }, attempt.delayMs);
    return () => window.clearTimeout(timer);
  }, [current, finalSrc]);

  /* Every rung spent: the flight (if any) hears it once, and the box shows why. */
  useEffect(() => {
    if (finalGivenUp) markFinalFailed();
  }, [finalGivenUp, markFinalFailed]);

  /* Offline: re-issue the held attempt, or start over after a give-up, when the network is back. */
  useEffect(() => {
    if (!heldOffline && !finalGivenUp) return;
    const onOnline = () => {
      setHeldOfflineSrc(null);
      resetFinalFailed();
      setLadder((state) =>
        state.attempt.giveUp
          ? freshLadder(state.src, state.generation + 1)
          : { ...state, generation: state.generation + 1 },
      );
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [finalGivenUp, heldOffline, resetFinalFailed]);

  const shown = current.shown;
  const handleFinalError = useCallback(() => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setHeldOfflineSrc(finalSrc);
      return;
    }
    setLadder((state) => {
      if (state.src !== finalSrc || state.shown !== shown || state.attempt !== shown || shown.giveUp) return state;
      const next = resolveNextAttempt(state.src, state.attempt);
      return {
        ...state,
        attempt: next,
        shown: next.delayMs > 0 && !next.giveUp ? state.shown : next,
      };
    });
  }, [finalSrc, shown]);

  // Next reassigns src when given onError. Inspect missed SSR errors without repeating the request.
  useLayoutEffect(() => {
    const img = finalImgRef.current;
    if (img?.complete && !img.naturalWidth) handleFinalError();
  }, [handleFinalError, current.generation]);

  const retryFinal = useCallback(() => {
    resetFinalFailed();
    setLadder((state) => freshLadder(state.src, state.generation + 1));
  }, [resetFinalFailed]);

  const markFinalDecoded = useCallback(
    (event: SyntheticEvent<HTMLImageElement>) => {
      const element = event.currentTarget;
      const loadedSrc = element.currentSrc;
      void (async () => {
        try {
          await element.decode();
        } catch {
          if (!decodedIn(element)) return;
        }
        requestAnimationFrame(() => {
          if (sourceRef.current.finalSrc !== finalSrc || !element.isConnected || element.currentSrc !== loadedSrc)
            return;
          markFinalReady();
          setFinalReadyFor(finalSrc);
          setPainted({ src: finalSrc, at: 'final' });
        });
      })();
    },
    [finalSrc, markFinalReady, sourceRef],
  );

  const markPreviewDecoded = useCallback(
    (event: SyntheticEvent<HTMLImageElement>) => {
      if (!previewSrc) return;
      const element = event.currentTarget;
      const loadedSrc = element.currentSrc;
      void (async () => {
        try {
          await element.decode();
        } catch {
          if (!decodedIn(element)) return;
        }
        requestAnimationFrame(() => {
          if (sourceRef.current.previewSrc !== previewSrc || !element.isConnected || element.currentSrc !== loadedSrc)
            return;
          markPreviewReady();
          setPainted((state) => (state?.src === finalSrc ? state : { src: finalSrc, at: 'preview' }));
        });
      })();
    },
    [finalSrc, markPreviewReady, previewSrc, sourceRef],
  );

  const markTranslationDecoded = useCallback(
    (event: SyntheticEvent<HTMLImageElement>) => {
      const element = event.currentTarget;
      const loadedSrc = translationSrc;
      void element
        .decode()
        .catch(() => undefined)
        .then(() => {
          if (!loadedSrc || !element.isConnected || !decodedIn(element)) return;
          setTranslationDecoded(loadedSrc);
        });
    },
    [translationSrc],
  );

  const failedWithNothing = finalGivenUp && !isPainted;

  return (
    <div
      ref={targetRef}
      data-image-hero-role="detail"
      data-image-hero-id={imageId}
      data-image-detail-hero-active={heroActive ? 'true' : 'false'}
      className={cn(
        'group relative flex-none overflow-hidden rounded-lg bg-surface-container-low',
        failedWithNothing ? 'cursor-default' : 'cursor-zoom-in',
      )}
      style={style}
      onClick={failedWithNothing ? undefined : onOpen}
    >
      {showPlaceholder && (
        /* Contained M3E loading indicator in the detail media well while the picture decodes. */
        <MediaLoadingPlaceholder
          variant="contained"
          size="md"
          paused={isPainted || heldOffline}
          settled={isPainted}
          instantHide={hasPreview}
          quiet={heldOffline}
          className={cn(
            'rounded-lg bg-surface-container-low transition-opacity spring-default-effects',
            isPainted ? 'opacity-0' : 'opacity-100',
          )}
        />
      )}
      {finalSrc && !finalGivenUp && (
        <Image
          ref={finalImgRef}
          key={`${current.generation}:${shown.url}`}
          src={shown.url}
          alt={alt}
          width={Math.max(1, width)}
          height={Math.max(1, height)}
          loading="eager"
          // A confirmed detail route owns the final image request even while
          // its preview is still the visual authority. Deferring this behind
          // input activity made a held touch/wheel appear to stop loading.
          fetchPriority="high"
          unoptimized
          onLoad={markFinalDecoded}
          onErrorCapture={handleFinalError}
          data-image-detail-layer={translationVisible ? 'original' : 'final'}
          style={originalCovered || heldOffline || current.attempt !== shown ? { opacity: 0 } : undefined}
          className="image-detail-final pointer-events-none absolute inset-0 z-10 block h-full w-full object-contain"
        />
      )}
      {previewSrc && (
        <Image
          ref={previewImgRef}
          src={previewSrc}
          alt=""
          aria-hidden="true"
          width={Math.max(1, width)}
          height={Math.max(1, height)}
          loading="eager"
          fetchPriority="high"
          unoptimized
          onLoad={markPreviewDecoded}
          onError={markPreviewFailed}
          data-image-detail-layer="preview"
          style={originalCovered ? { opacity: 0 } : undefined}
          // Undecoded parts of a still can retain the lower-resolution preview underneath.
          className="image-detail-preview-native pointer-events-none absolute inset-0 z-0 block h-full w-full object-contain"
        />
      )}
      {translationSrc && (
        /* After the preview in the tree, so at the same layer it paints above it. A plain image:
           the translation service's own host, delivered as it is — not a Derpibooru rendition,
           so there is nothing for the optimizer to do. */
        /* eslint-disable-next-line @next/next/no-img-element -- see above */
        <img
          src={translationSrc}
          alt={translationVisible ? `${alt}（译图）` : ''}
          aria-hidden={translationVisible ? undefined : true}
          decoding="async"
          onLoad={markTranslationDecoded}
          onError={onTranslationError}
          onTransitionEnd={(event) => {
            if (event.propertyName === 'opacity' && translationVisible) setCoveredBy(translationSrc);
          }}
          data-image-detail-layer={translationVisible ? 'final' : 'translation'}
          className="pointer-events-none absolute inset-0 z-10 block h-full w-full object-contain transition-opacity spring-default-effects"
          style={{ opacity: translationVisible ? 1 : 0 }}
        />
      )}
      {failedWithNothing && (
        <div className="absolute inset-0 z-20 scrollbar-hide flex flex-col overflow-auto [&>*]:my-auto [&>*]:shrink-0 p-2">
          <ErrorRetry size="inline" title="图片加载失败" onRetry={retryFinal} />
        </div>
      )}
      {/* Hover veil, and nothing else — `pointer-events-none` so it never eats
          the press the media box below it is listening for. */}
      {!failedWithNothing && <div className="media-hover-scrim pointer-events-none absolute inset-0 z-20" />}
      {!failedWithNothing && (
        <div className="pointer-events-none absolute inset-x-3 bottom-3 z-30 flex items-center justify-between gap-2">
          {finalGivenUp && isPainted ? (
            /* The full-size file failed after retries, but a softer version is on screen: say so,
               and offer it again, without taking the picture away. */
            <IconButton
              variant="media"
              icon={<MdRefresh />}
              aria-label="原图加载失败，重新加载"
              onClick={(event) => {
                event.stopPropagation();
                retryFinal();
              }}
              className="pointer-events-auto"
            />
          ) : (
            <span />
          )}
          {/* The zoom affordance is a real control on the media plate, in the corner
              rather than over the picture, present on compact and touch screens and
              hover-revealed on desktop — the same rule the gallery captions follow. The box click
              stays as a pointer convenience; this button is what makes the action
              reachable from a keyboard (and present on touch, where there is no
              hover). */}
          <IconButton
            variant="media"
            icon={<MdFullscreen />}
            aria-label="放大查看原图"
            /* Stops the press reaching the media box's own handler underneath, which
               would open the lightbox a second time in the same tick. */
            onClick={(e) => {
              e.stopPropagation();
              onOpen();
            }}
            /* Hidden for the length of a hero flight — see the rule in globals.css. On touch
               this control stays visible, and `HeroStage`'s
               landing target renders no children at all, so on a phone the handoff frame was
               conjuring a 40dp button into the picture's corner out of nothing. */
            data-image-detail-zoom
            className="hover-reveal pointer-events-auto cursor-zoom-in"
          />
        </div>
      )}
    </div>
  );
}

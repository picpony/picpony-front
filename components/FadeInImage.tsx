'use client';

import Image, { type ImageProps } from 'next/image';
import { startTransition, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { MdBrokenImage } from '@/components/icons/shell';
import {
  createInitialAttempt,
  isResilientImageUrl,
  LOAD_TIMEOUT_MS,
  OPTIMIZER_ACTIVE,
  resolveNextAttempt,
  type LoadAttempt,
} from '@/lib/imageLoader';
import { forgetLoadedImageSrc, getLoadedImageSrc, loadedImageKey, rememberLoadedImageSrc } from '@/lib/loadedImages';
import { IMAGE_QUALITY } from '@/lib/mediaSize';
import { useMediaUrl } from '@/lib/mediaSizeContext';
import {
  MediaLoadingPlaceholder,
  type LoadingIndicatorSize,
  type LoadingIndicatorVariant,
} from '@/components/LoadingIndicator';
import { SPRING_MS } from '@/lib/spring';
import { MOTION_SPEED_SCALE } from '@/lib/appearance';
import { useMounted } from '@/lib/overlay';
import { ICON } from '@/lib/icons';
import { cn } from '@/lib/utils';

/**
 * One observer per scroll root for "this picture is within reach of the viewport", shared by
 * every picture under it: a gallery page is fifty pictures, and fifty observers of one target
 * each cost the browser an intersection pass apiece on every frame the page moves (R12-010).
 * A picture is watched until it first comes near, then forgotten.
 */
type NearWatcher = { observer: IntersectionObserver; waiting: Map<Element, () => void> };
const nearWatchers = new Map<Element | null, NearWatcher>();
const galleryWatchers = new Map<Element | null, NearWatcher>();

function whenNear(target: Element, root: Element | null, lookAhead: boolean, onNear: () => void): () => void {
  const watchers = lookAhead ? galleryWatchers : nearWatchers;
  let watcher = watchers.get(root);
  if (!watcher) {
    const waiting = new Map<Element, () => void>();
    const ahead = lookAhead ? root?.clientHeight || window.innerHeight : 600;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const callback = waiting.get(entry.target);
          waiting.delete(entry.target);
          observer.unobserve(entry.target);
          callback?.();
        }
      },
      { root, rootMargin: `600px 0px ${ahead}px 0px` },
    );
    watcher = { observer, waiting };
    watchers.set(root, watcher);
  }
  const current = watcher;
  current.waiting.set(target, onNear);
  current.observer.observe(target);
  return () => {
    if (current.waiting.delete(target)) current.observer.unobserve(target);
    if (current.waiting.size === 0 && watchers.get(root) === current) {
      current.observer.disconnect();
      watchers.delete(root);
    }
  };
}

interface FadeInImageProps extends ImageProps {
  eager?: boolean;
  /** Start gallery previews within one scroller height below the visible area. */
  lookAhead?: boolean;
  /** A missing optional video poster should never start an image retry ladder. */
  singleAttempt?: boolean;
  /**
   * Draw the loading placeholder underneath while the image decodes. On by default; turn it
   * off where the parent already paints something meaningful behind the image
   * (an avatar ring, a cropper stage, or an opaque spoiler cover).
   *
   * Not named `placeholder` — `next/image` owns that prop name for its own
   * blur/empty modes, and shadowing it makes the interface unassignable.
   */
  shimmer?: boolean;
  /** Only for large surfaces. Thumbnail slots sometimes alias full files. */
  accelerate?: boolean;
  /** Override the inner M3E indicator style (e.g. `contained` on focal banners). */
  placeholderVariant?: LoadingIndicatorVariant;
  /** Override the inner M3E indicator size (omit for 2D `@container` responsive sizing). */
  placeholderSize?: LoadingIndicatorSize;
  /**
   * Called once when every attempt has failed. When given, the caller draws the failure plate
   * itself (a gallery card puts a 重试 control beside its link, which a plate inside the link
   * could not hold) and this renders only the quiet surface under it.
   */
  onGiveUp?: () => void;
}

/**
 * The one image reveal.
 *
 * The shimmer continues *under* the real card until its own image is ready, so the
 * placeholder never stops mid-sentence. The `complete` check runs in
 * `useLayoutEffect` (before paint), so a cached image is simply there instead of
 * fading in over a frame it already had. The fade is the utility standard, 200ms.
 *
 * The card-level entrance cascade animates the tile, not the picture — the two
 * fading independently would multiply their opacities.
 *
 * **Every image has a way to fail.** A Derpibooru picture walks the ladder in
 * `lib/imageLoader.ts`; any other URL gets the optimizer and then one browser-direct try of the
 * same URL (so an optimizer outage cannot blank avatars and covers either). Each retry waits its
 * backoff, a failure while the device is offline waits for the connection instead of spending
 * the ladder, and when it is spent the plate says 图片加载失败 in the app's own vocabulary —
 * never the alt text, which for a Derpibooru row was the upload's file name. A given-up image
 * tries again from the top when the device comes back online.
 *
 * The outer component keys the inner on the source and delivery flag (`unoptimized`),
 * so a new picture or delivery mode starts a fresh ladder and cache lookup.
 */
export default function FadeInImage({ accelerate = false, ...props }: FadeInImageProps) {
  const src = typeof props.src === 'string' ? props.src : '';
  const useLayers = isResilientImageUrl(src);
  const unoptimized = props.unoptimized || (useLayers && /\.gif(?:[?#]|$)/i.test(src));
  const mediaUrl = useMediaUrl();
  // Preview slots may reference full files. Only an explicitly large surface opts in.
  const directSrc = accelerate && unoptimized ? mediaUrl(src) : src;
  return (
    <FadeInImageInner
      key={`${directSrc || 'static'}:${unoptimized ? 'd' : 'o'}`}
      useLayers={useLayers}
      directSrc={directSrc}
      {...props}
      unoptimized={unoptimized}
    />
  );
}

/** What is on screen right now, and what the ladder has decided to try next. */
interface LoadState {
  attempt: LoadAttempt;
  /** The attempt the `<img>` is showing — behind `attempt` only while a backoff runs. */
  shown: LoadAttempt;
  /** Bumped to re-issue the shown attempt (coming back online), which remounts the `<img>`. */
  generation: number;
}

function initialState(src: string, optimize: boolean): LoadState {
  const attempt = createInitialAttempt(src, { optimize });
  return { attempt, shown: attempt, generation: 0 };
}

function FadeInImageInner({
  className,
  onLoad,
  eager = false,
  lookAhead = false,
  singleAttempt = false,
  shimmer = true,
  placeholderVariant = 'default',
  placeholderSize,
  useLayers,
  directSrc,
  onGiveUp,
  unoptimized,
  quality = IMAGE_QUALITY,
  ...props
}: FadeInImageProps & { useLayers: boolean; directSrc: string }) {
  /* **A picture the server rendered is shown as it decodes, not after hydration.** The fade
     keys on `isLoaded`, which only JS can set, so every server-rendered `<img>` sat at zero
     opacity until the page had hydrated — seconds on a slow phone, with fifty blank cards
     under a first paint that was otherwise complete. Rendered during hydration (`useMounted`
     is false exactly then), the image is opaque from the start and simply paints over its
     shimmer; only an image mounted afterwards (a page turn, a navigation) fades in.
     Only for the source the server rendered, and never after an error: a failed or
     replaced attempt goes back to the ordinary fade, so a broken image is never shown. */
  const mounted = useMounted();
  const [serverFrame, setServerFrame] = useState(!mounted);
  const frameRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const src = typeof props.src === 'string' ? props.src : '';
  const isStatic = typeof props.src !== 'string';
  const cacheKey = isStatic
    ? ''
    : loadedImageKey(directSrc, !unoptimized, {
        quality,
        sizes: props.sizes,
        width: props.width,
      });
  /* Client-mounted instances of an image already decoded in this session render the exact
     `img.currentSrc` directly (`unoptimized`, no `srcset`), hitting the browser memory cache
     synchronously on Frame 1 while SSR/hydration keeps its exact server markup (`mounted`). */
  const [cachedSrc, setCachedSrc] = useState<string | undefined>(() =>
    mounted && cacheKey ? getLoadedImageSrc(cacheKey) : undefined,
  );
  // The optimizer only sees the canonical URL.
  const firstSrc = !unoptimized && OPTIMIZER_ACTIVE ? src : directSrc;
  const [load, setLoad] = useState<LoadState>(() => initialState(firstSrc, !unoptimized));
  const timerRef = useRef(0);
  const { attempt, shown, generation } = load;
  const displaySrc = isStatic ? props.src : (cachedSrc ?? shown.url);
  const displayUnoptimized = Boolean(unoptimized || cachedSrc || !shown.optimized);
  const sameAsInitial = Boolean(cachedSrc && cachedSrc === shown.url && (unoptimized || !shown.optimized));
  const displayKey =
    cachedSrc && !sameAsInitial ? `c:${cachedSrc}` : `${generation}:${shown.optimized ? 'o' : 'd'}:${shown.url}`;
  const [isLoaded, setIsLoaded] = useState(() => Boolean(eager || cachedSrc));
  /**
   * Whether the placeholder may leave the tree — one fade after `isLoaded`, not with it.
   *
   * `MOTION_SPEED_SCALE.slow` rather than the live speed, per the wall-clock rule: every CSS
   * duration stretches by up to 1.4, and a timer written against the unscaled figure fires
   * inside the motion it is meant to outlast. Holding an already-invisible node 40% longer
   * costs nothing; releasing it early is the blank frame this exists to remove.
   */
  const [placeholderGone, setPlaceholderGone] = useState(() => Boolean(eager || cachedSrc));
  const [serverKey] = useState(displayKey);
  const [heldOffline, setHeldOffline] = useState(false);
  const isFirstAttempt = displayKey === serverKey && attempt === shown && !heldOffline;
  const paintAsServed = serverFrame && displayKey === serverKey;
  /* An eager initial attempt (LCP banner, seeded folder cover) paints as it decodes rather than
     starting transparent, dropping back to opacity-0 if the attempt fails. */
  const paintImmediate = eager && isFirstAttempt;
  const givenUp = attempt.giveUp;

  /** Decide the next attempt after the shown one failed. */
  const advance = () => {
    setServerFrame(false);
    setLoad((state) => {
      if (state.shown !== shown || state.attempt !== shown || state.attempt.giveUp) return state;
      const next: LoadAttempt =
        isStatic || singleAttempt
          ? { ...state.attempt, giveUp: true }
          : useLayers
            ? resolveNextAttempt(directSrc, state.attempt)
            : state.attempt.optimized
              ? { ...state.attempt, optimized: false }
              : { ...state.attempt, giveUp: true };
      return {
        ...state,
        attempt: next,
        shown: next.delayMs > 0 && !next.giveUp ? state.shown : next,
      };
    });
  };

  /* A failure while the device is offline says nothing about the image: hold the attempt and
     re-issue it when the connection returns, instead of walking the ladder into the plate. */
  const fail = () => {
    window.clearTimeout(timerRef.current);
    if (cacheKey) forgetLoadedImageSrc(cacheKey);
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setCachedSrc(undefined);
      setServerFrame(false);
      setIsLoaded(false);
      setPlaceholderGone(false);
      setHeldOffline(true);
      return;
    }
    if (cachedSrc) {
      setCachedSrc(undefined);
      // A cached optimizer candidate already spent the one optimizer attempt.
      if (sameAsInitial || (shown.optimized && new URL(cachedSrc, window.location.origin).pathname === '/_next/image'))
        advance();
      return;
    }
    advance();
  };

  // Native lazy loading may fetch several screens ahead. Observe the fixed-size frame instead,
  // preserving the first images already included in the server HTML.
  const [armed, setArmed] = useState(() => Boolean(eager || cachedSrc || props.loading === 'eager'));
  const showImage = !lookAhead || armed || serverFrame;
  useEffect(() => {
    if (armed || givenUp) return;
    const frame = frameRef.current;
    if (!frame || typeof IntersectionObserver === 'undefined') {
      queueMicrotask(() => setArmed(true));
      return;
    }
    const root =
      frame.closest<HTMLElement>('[data-app-scroll-container]') ??
      document.querySelector<HTMLElement>('[data-image-hero-gallery-scroll]');
    return whenNear(frame, root?.contains(frame) ? root : null, lookAhead, () => startTransition(() => setArmed(true)));
  }, [armed, givenUp, displayKey, lookAhead]);

  // 单次加载超时保护：超时未 onload 视同失败，走降级链
  /* What the timeout does when it fires is an effect event: reading the element and walking the
     ladder are not reasons to restart the timer. (It was a suppressed dependency warning, and the
     React Compiler skips any component that carries one — this one rendered unmemoised for every
     picture in the app, R12-010.) */
  const onLoadTimeout = useEffectEvent(() => {
    /* The element, not a flag: a cached picture can fire its load before this effect runs. */
    const img = imgRef.current;
    if (!(img?.complete && img.naturalWidth > 0)) fail();
  });
  useEffect(() => {
    if (isStatic || givenUp || attempt !== shown || heldOffline || !armed) return;
    timerRef.current = window.setTimeout(() => onLoadTimeout(), LOAD_TIMEOUT_MS);
    return () => window.clearTimeout(timerRef.current);
  }, [attempt, shown, generation, cachedSrc, givenUp, heldOffline, isStatic, armed]);

  /* The backoff: the next attempt is shown once its wait has passed. */
  useEffect(() => {
    if (attempt === shown || attempt.giveUp) return;
    const timer = window.setTimeout(() => {
      setLoad((state) => (state.attempt === attempt ? { ...state, shown: attempt } : state));
    }, attempt.delayMs);
    return () => window.clearTimeout(timer);
  }, [attempt, shown]);

  /* Offline: re-issue the held attempt, or start over after a give-up, when the network returns. */
  useEffect(() => {
    if (!heldOffline && !givenUp) return;
    const onOnline = () => {
      setHeldOffline(false);
      setLoad((state) =>
        state.attempt.giveUp
          ? {
              ...initialState(firstSrc, !unoptimized),
              generation: state.generation + 1,
            }
          : { ...state, generation: state.generation + 1 },
      );
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [heldOffline, givenUp, firstSrc, unoptimized]);

  const reportedRef = useRef(false);
  useEffect(() => {
    if (!givenUp) {
      reportedRef.current = false;
      return;
    }
    if (reportedRef.current) return;
    reportedRef.current = true;
    onGiveUp?.();
  }, [givenUp, onGiveUp]);

  useEffect(() => {
    if (!isLoaded) return;
    const timer = window.setTimeout(
      () => startTransition(() => setPlaceholderGone(true)),
      /* DefaultEffects, the clock the image's `spring-default-effects` fade runs on. */
      SPRING_MS.defaultEffects * MOTION_SPEED_SCALE.slow,
    );
    return () => window.clearTimeout(timer);
  }, [isLoaded]);

  useLayoutEffect(() => {
    /* Synchronous, before paint, so a decoded image never shows a transparent frame.

       **`complete` alone is not "loaded"** — it is also true for an image that has
       *failed*, which removed the shimmer and left a blank, opaque card.
       `naturalWidth > 0` distinguishes a decoded image from a dead one.

       **And it must reset.** The shown attempt changes every time the ladder steps
       down, and this only ever set `true` — so a card that had loaded anything never
       shimmered again. Assigning the predicate rather than only raising it is the
       whole fix; a cached `currentSrc` (`cachedSrc`) renders directly without `srcset`
       so remounted grids and folder cards stay opaque with no loading indicator flash. */
    const img = imgRef.current;
    const complete = Boolean(img?.complete && img.naturalWidth > 0);
    if (complete && img && cacheKey) {
      rememberLoadedImageSrc(cacheKey, img.currentSrc || img.src, img.naturalWidth, img.naturalHeight);
    }
    const loaded = complete || Boolean(cachedSrc);
    setIsLoaded(loaded);
    /* Mirror `loaded` directly: a cached picture skips mounting the placeholder altogether
       instead of holding a hidden one for a full fade, while a new attempt restores it. */
    setPlaceholderGone(loaded);
  }, [displayKey, cacheKey, cachedSrc, showImage]);

  /* **The cosmetic updates are transitions** — a picture's fade starting, its placeholder leaving,
     its timeout arming. They arrive from outside any user event (a `load`, a timer, an observer),
     which React renders at a priority that interrupts background work — and fifty pictures
     arriving under a page that is still mounting its next chunk of cards restarted that work
     until its lane expired and it finished synchronously: one 1.3s task at 4× CPU. As
     transitions they batch with the page instead of interrupting it; the fade starts a frame
     or two later, which nobody can see. */
  const handleLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    window.clearTimeout(timerRef.current);
    const img = e.currentTarget;
    if (cacheKey && img.naturalWidth > 0 && img.naturalHeight > 0) {
      rememberLoadedImageSrc(cacheKey, img.currentSrc || img.src, img.naturalWidth, img.naturalHeight);
    }
    startTransition(() => setIsLoaded(true));
    onLoad?.(e);
  };

  if (givenUp) {
    /* The caller draws its own plate over this quiet surface. */
    if (onGiveUp) return <div aria-hidden="true" className="h-full w-full bg-surface-container-high" />;
    return <FailurePlate label={props.alt} fill={Boolean(props.fill)} />;
  }

  return (
    <div
      ref={frameRef}
      className="relative flex h-full w-full items-center justify-center overflow-hidden contain-paint"
    >
      {shimmer && !placeholderGone && (
        /* Quiet surface well with a centred M3E morphing indicator instead of a scanning
           shimmer beam. Kept as `img`'s immediate `aria-hidden="true"` sibling so route
           snapshots (`lib/pageSnapshot.ts`) hide it immediately on decoded clones.

           It **cross-fades with the image rather than unmounting on `isLoaded`** — unmounting
           it in the same commit that flips the image to full opacity left the fade starting
           from 0 with nothing behind it, so the first frames of an arriving image were blank. */
        <MediaLoadingPlaceholder
          variant={placeholderVariant}
          size={placeholderSize}
          paused={isLoaded || heldOffline}
          settled={isLoaded}
          instantHide={paintAsServed || paintImmediate}
          quiet={heldOffline}
          className={`transition-opacity spring-default-effects ${isLoaded ? 'opacity-0' : 'opacity-100'}`}
        />
      )}
      {showImage && (
        <Image
          {...props}
          quality={quality}
          key={displayKey}
          src={displaySrc}
          unoptimized={displayUnoptimized}
          alt={props.alt || ''}
          ref={imgRef}
          className={`${className || ''} ${isLoaded || paintAsServed || paintImmediate ? 'opacity-100' : 'opacity-0'} relative${cachedSrc ? '' : ' transition-opacity spring-default-effects'}`}
          onLoad={handleLoad}
          onError={singleAttempt ? undefined : fail}
          onErrorCapture={singleAttempt ? fail : undefined}
          loading={props.loading ?? (eager || cachedSrc || (lookAhead && armed) ? 'eager' : 'lazy')}
          decoding={props.decoding ?? (cachedSrc ? 'sync' : 'async')}
        />
      )}
    </div>
  );
}

/**
 * The give-up plate, in the enclosure's own size: nothing at an avatar's 32–40px (the avatar's
 * own glyph underneath is the better fallback), the broken-image glyph from 48px, and the
 * sentence once there is room for it. Sized by container query because the same component
 * serves a 32px avatar and a 1280px banner.
 */
function FailurePlate({ label, fill }: { label?: string; fill: boolean }) {
  return (
    <div
      role="img"
      aria-label={label ? `${label}（图片加载失败）` : '图片加载失败'}
      /* The container is transparent; the plate inside it only exists from 48px, so an avatar
         keeps showing its own glyph rather than a grey disc. */
      className={cn('@container relative h-full w-full overflow-hidden', fill && 'absolute inset-0')}
    >
      <div
        aria-hidden="true"
        className="absolute inset-0 hidden flex-col items-center justify-center gap-2 bg-surface-container-high px-2 text-center text-on-surface-variant @min-[3rem]:flex"
      >
        <MdBrokenImage size={ICON.standard} className="@min-[10rem]:size-9" />
        <span className="hidden text-label-m @min-[7.5rem]:block">图片加载失败</span>
      </div>
    </div>
  );
}

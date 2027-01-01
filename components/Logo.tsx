'use client';

import { useCallback, useEffect, useId, useRef, type CSSProperties } from 'react';
import { cn } from '@/lib/utils';
import { motionScale, motionTier, useMotionScale, useMotionTier } from '@/lib/appearance';
import { loadLottiePlayer } from '@/lib/lottieAssets';

interface LogoProps {
  className?: string;
  /**
   * Draws a uniform white line around the animated mark, one step thinner at 1080p and below.
   *
   * For the brand bar only: the colour wordmark's own hues sit close to the pink
   * fill and the letterforms lose their edges without it. Elsewhere the mark
   * already contrasts with its surface and the outline only thickens the strokes.
   * The line is white whatever the scheme — it is an edge, not ink (the /about plate
   * draws its own in the glass, in globals.css).
   *
   * An SVG filter rather than drop-shadows: each shadow in a chain falls on the output
   * of the last, so four of them end as an eight-pointed star, and a blur instead reads
   * as a glow and thickens the strokes. The filter merges copies of the mark taken
   * around a circle, each from the mark itself, so the colour mark keeps exactly the
   * weight of the base underneath.
   */
  keyline?: boolean;
  /** `false` for a mark nobody points at on purpose — the footer's and the splash's. */
  interactive?: boolean;
  /**
   * The splash's mark (`SplashScreen`), under either 入场动画 mode that plays: write the boot cut on
   * now and keep it. While false the mark is the ground the trace is drawn onto.
   */
  intro?: boolean;
  /**
   * Fires once `intro` has finished drawing (`true`), or when it has been given up on (`false`):
   * too late in the load to read as an arrival, a chunk that failed, a tier that plays no
   * Lottie. The splash leaves off this rather than off a clock of its own.
   */
  onIntroSettled?: (played: boolean) => void;
}

type TraceKind = 'hover' | 'intro';

type TraceAnimation = {
  goToAndPlay: (f: number, isFrame: boolean) => void;
  setSpeed: (s: number) => void;
  addEventListener: (event: 'complete', handler: () => void) => void;
  destroy: () => void;
};

/** Resolved once and shared: the player is 60KB and each artwork is 27KB. */
const dataPromises: Partial<Record<TraceKind, Promise<unknown>>> = {};

/**
 * Two cuts of the same drawing.
 *
 * `hover` is the pointer-triggered signature. `intro` is the boot cut: the same artwork with
 * the colour layer held back until the outline has drawn itself, so it reads as the mark
 * being written rather than filled in.
 */
function loadTrace(kind: TraceKind) {
  dataPromises[kind] ??= (
    kind === 'intro'
      ? import('@/lib/lottie/logoNonParallel.json').then((m) => m.default)
      : import('@/lib/lottie/logoTrace.json').then((m) => m.default)
  ).catch((error) => {
    delete dataPromises[kind];
    throw error;
  });
  return Promise.all([loadLottiePlayer(), dataPromises[kind]!] as const);
}

/**
 * The boot cut plays at 1.65x: 140 frames at 60fps is 2.33s, and the first thing anyone sees
 * is not the place to spend it. At this speed the signature lands in 1.41s.
 */
const INTRO_SPEED = 1.65;
/** The boot cut's length at the default speed. */
export const INTRO_DURATION_MS = Math.round((140 / 60 / INTRO_SPEED) * 1000);
/**
 * How late after the document's first byte the boot signature may still begin. It is an arrival,
 * and an arrival that starts several seconds into a visit — a slow phone, a slow chunk — is a
 * splash holding a page that has been there all along; past this it is simply not played.
 */
export const INTRO_LATEST_START_MS = 2500;

/**
 * Milliseconds since this document's first byte — the clock `INTRO_LATEST_START_MS` runs on, as
 * the splash's stylesheet deadline does (it counts from the splash's own parse, a moment later).
 * Counted from navigation start, a slow first byte — a route compiling on the dev server, a slow
 * network — spent the deadline before the splash was on screen, and it was dismissed unplayed.
 */
export function sinceFirstByte(): number {
  const entry = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  return performance.now() - (entry?.responseStart || 0);
}

/**
 * Fetch the player and the boot cut ahead of the mark that plays them — called by `SplashScreen`
 * only once takeover confirms the splash will render the Lottie trace. Chunks only; the player is
 * built by the mark.
 */
export function warmIntro() {
  void loadTrace('intro').catch(() => {});
}

/** The circle's radius in CSS px at each density: `.logo-keyline-smooth` in globals.css picks
 * between the three filters they build. */
type KeylineRadii = Record<'1x' | '2x' | '3x', number>;

/** The app bar defaults to three device pixels. The thin keyline uses the next smaller radius. */
const KEYLINE_RADII: KeylineRadii = { '1x': 3, '2x': 1.5, '3x': 1 };

/** The /about plate's: three CSS px at every density, so the three filters are one shape. That mark
 * is 256px over a whole card of texture, where a hairline vanishes — the halo has to clear a
 * glyph's stroke (3px sits above one character cell's stroke at the smallest label size). */
export const PLATE_KEYLINE_RADII: KeylineRadii = { '1x': 3, '2x': 3, '3x': 3 };

/** Unit offsets around a circle. Twenty-four copies leave a 24-gon whose corners sit 2% of the
 * radius inside the circle — a hundredth of a pixel — so the line reads as round. */
const KEYLINE_RING = Array.from({ length: 24 }, (_, i) => {
  const angle = (Math.PI * 2 * i) / 24;
  return [Number(Math.cos(angle).toFixed(4)), Number(Math.sin(angle).toFixed(4))];
});

/** The three filters' `url()`s, as the properties `.logo-keyline-smooth` reads. They go on the
 * filtered element itself — a property only inherits *down*, so on the `<svg>` beside it the
 * mark's content saw none of them and fell back to no filter at all. */
export function logoKeylineStyle(id: string): CSSProperties {
  return {
    '--logo-filter-1x': `url(#${id}-1x)`,
    '--logo-filter-2x': `url(#${id}-2x)`,
    '--logo-filter-3x': `url(#${id}-3x)`,
  } as CSSProperties;
}

/**
 * The wordmark's keyline, as filters: at each density's radius, the mark grown by that circle
 * and the growth painted in `ink`, with the mark back on top. Every copy reads `SourceGraphic`;
 * chained on one another each would also copy the copy before it, and the sums of neighbouring
 * offsets reach far past the radius.
 *
 * The app bar uses white; the /about plate uses `PLATE_KEYLINE_RADII` in the glass's body.
 *
 * The `<svg>` is zero-sized and positioned, not `display: none` — a filter defined in a hidden
 * element is not found. It is rendered once per keyline, so its id comes from `useId` and is
 * shared with the filtered element's style.
 */
export function LogoKeyline({
  id,
  radii = KEYLINE_RADII,
  ink = 'var(--md-sys-color-logo-keyline)',
}: {
  id: string;
  radii?: KeylineRadii;
  /** A CSS colour, a token or a property — never `currentColor`: a filter primitive takes its
   * colour where it is defined, not where the filter is applied. */
  ink?: string;
}) {
  return (
    <svg aria-hidden="true" width="0" height="0" className="absolute">
      {(Object.keys(radii) as (keyof KeylineRadii)[]).map((density) => {
        const radius = radii[density];
        return (
          /* The box grows by the radius on each side: the default region clips a 3px line on
             a mark only 35px tall. */
          <filter
            key={density}
            id={`${id}-${density}`}
            x="-10%"
            y="-20%"
            width="120%"
            height="140%"
            colorInterpolationFilters="sRGB"
          >
            {KEYLINE_RING.map(([dx, dy], i) => (
              <feOffset key={i} in="SourceGraphic" dx={dx * radius} dy={dy * radius} result={`copy-${i}`} />
            ))}
            {/* The copies unioned, then cut out of an `ink` flood: the grown mark's silhouette. */}
            <feMerge result="grown">
              {KEYLINE_RING.map((_, i) => (
                <feMergeNode key={i} in={`copy-${i}`} />
              ))}
            </feMerge>
            <feFlood style={{ floodColor: ink }} result="ink" />
            <feComposite in="ink" in2="grown" operator="in" result="line" />
            {/* The mark back on top, its own weight unchanged. */}
            <feMerge>
              <feMergeNode in="line" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        );
      })}
    </svg>
  );
}

/**
 * The wordmark.
 *
 * Two layers, and the split is the whole design: a masked base that takes its colour from
 * whatever text role it is sitting in (see `.logo-mask` in globals.css), and a colour mark on
 * top that draws itself on when you point at it. The base never leaves, so there is no frame
 * in which the logo is missing and no fade gap on the way out.
 *
 * The trace is a Lottie: six layers with nine trim paths, 140 frames at 60fps, exactly the
 * file the mark was drawn in. The interactive mark requests the player and `logoTrace.json`
 * on first hover, touch or focus, never on idle.
 *
 * The boot cut writes the mark on once per cold load, and only on the splash's mark (`intro`).
 *
 * Below the standard tier nothing is loaded at all and the base simply stays: a colour
 * reveal is decorative where the mark is legible without it, which is exactly what the
 * reduced tier's rule drops (decorative loops, Lottie playback).
 */
export default function Logo({
  className = 'w-32 h-auto',
  keyline = false,
  interactive = true,
  intro = false,
  onIntroSettled,
}: LogoProps) {
  const rootRef = useRef<HTMLSpanElement>(null);
  const hostRef = useRef<HTMLSpanElement>(null);
  const animationRef = useRef<{ kind: TraceKind; animation: TraceAnimation } | null>(null);
  const wantedRef = useRef(false);
  const generationRef = useRef(0);
  const tier = useMotionTier(intro ? 'entrance' : 'ambient');
  const speed = useMotionScale(intro ? 'entrance' : 'ambient');
  const traced = interactive || intro;
  const keylineId = `logo-keyline-${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  /* In a ref so the splash's write-on does not restart when its parent re-renders with a new
     closure — that would replay the cut from frame 0. */
  const settledRef = useRef(onIntroSettled);
  useEffect(() => {
    settledRef.current = onIntroSettled;
  }, [onIntroSettled]);

  const destroy = useCallback(() => {
    animationRef.current?.animation.destroy();
    animationRef.current = null;
  }, []);

  /** The player for `kind`, created on demand; null when the tier or the node says no. */
  const ensure = useCallback(
    async (kind: TraceKind) => {
      if (motionTier(kind === 'intro' ? 'entrance' : 'ambient') !== 'standard' || !hostRef.current) return null;
      if (animationRef.current?.kind === kind) return animationRef.current.animation;
      const generation = generationRef.current;
      const [player, data] = await loadTrace(kind);
      const host = hostRef.current;
      // A second request may have resolved first, or the node may have gone.
      if (
        !host ||
        generation !== generationRef.current ||
        motionTier(kind === 'intro' ? 'entrance' : 'ambient') !== 'standard'
      )
        return null;
      if (animationRef.current?.kind === kind) return animationRef.current.animation;
      destroy();
      const animation = player.default.loadAnimation({
        container: host,
        renderer: 'svg',
        loop: false,
        autoplay: false,
        animationData: data as object,
      }) as unknown as TraceAnimation;
      animation.setSpeed((kind === 'intro' ? INTRO_SPEED : 1) / motionScale(kind === 'intro' ? 'entrance' : 'ambient'));
      animationRef.current = { kind, animation };
      return animation;
    },
    [destroy],
  );

  /* Whatever cut is loaded goes with a tier change or unmount; the generation also
     invalidates an import that resolves afterwards. */
  useEffect(() => {
    const root = rootRef.current;
    const host = hostRef.current;
    const generation = generationRef.current;
    return () => {
      generationRef.current = generation + 1;
      wantedRef.current = false;
      destroy();
      host?.removeAttribute('data-shown');
      root?.removeAttribute('data-settled');
    };
  }, [destroy, tier, traced]);

  useEffect(() => {
    const loaded = animationRef.current;
    if (loaded && motionTier(loaded.kind === 'intro' ? 'entrance' : 'ambient') === 'standard') {
      loaded.animation.setSpeed(
        (loaded.kind === 'intro' ? INTRO_SPEED : 1) / motionScale(loaded.kind === 'intro' ? 'entrance' : 'ambient'),
      );
    }
  }, [speed, tier]);

  /* The boot signature, the splash's: it starts at once, and the finished mark stays — the splash
     leaves over it (阻塞), or leaves over it mid-stroke once the page has loaded (不阻塞). A cut that
     cannot start while the load still reads as an arrival is given up on, and the splash leaves
     without it rather than holding a page that is already there. It reports once, either way; a
     cleanup is not an answer (development's double invoke runs this twice, and only the second
     run is the mark's). */
  useEffect(() => {
    if (!intro) return;
    let answered = false;
    const answer = (played: boolean) => {
      if (answered) return;
      answered = true;
      settledRef.current?.(played);
    };
    const remaining = INTRO_LATEST_START_MS - sinceFirstByte();
    if (motionTier('entrance') !== 'standard' || remaining <= 0) {
      answer(false);
      return;
    }
    const late = window.setTimeout(() => answer(false), remaining);
    void ensure('intro')
      .then((animation) => {
        window.clearTimeout(late);
        if (answered) return;
        if (!animation) return answer(false);
        hostRef.current?.setAttribute('data-shown', '');
        /* The base steps aside once the mark is written (`.logo-intro` in globals.css says why),
         and the splash leaves on the same signal — the player's own completion, not a second
         copy of the duration, which a chunk arriving late would run ahead of. */
        animation.addEventListener('complete', () => {
          rootRef.current?.setAttribute('data-settled', '');
          answer(true);
        });
        animation.goToAndPlay(0, true);
      })
      .catch(() => {
        window.clearTimeout(late);
        answer(false);
      });
    return () => {
      answered = true;
      window.clearTimeout(late);
    };
  }, [ensure, intro]);

  const onEnter = useCallback(() => {
    /* Standard only. The trace needs a ~40KB Brotli player and 27KB artwork with six layers of
       trim paths rasterised per frame. */
    if (!interactive || motionTier('ambient') !== 'standard') return;
    if (keyline) {
      // Check the current display on entry, not the window size: a small window can still be on a 4K screen.
      const shortEdge = Math.min(window.screen.width, window.screen.height);
      hostRef.current?.toggleAttribute('data-thin-keyline', Math.round(shortEdge * window.devicePixelRatio) <= 1080);
    }
    wantedRef.current = true;
    const loaded = animationRef.current;
    if (loaded?.kind === 'hover') {
      hostRef.current?.setAttribute('data-shown', '');
      loaded.animation.goToAndPlay(0, true);
      return;
    }
    void ensure('hover')
      .then((animation) => {
        // The pointer may have left while the chunk was in flight.
        if (
          animation &&
          animationRef.current?.animation === animation &&
          wantedRef.current &&
          motionTier('ambient') === 'standard'
        ) {
          hostRef.current?.setAttribute('data-shown', '');
          animation.goToAndPlay(0, true);
        }
      })
      .catch(() => {
        hostRef.current?.removeAttribute('data-shown');
      });
  }, [ensure, interactive, keyline]);

  const onLeave = useCallback(() => {
    wantedRef.current = false;
    hostRef.current?.removeAttribute('data-shown');
  }, []);

  /* The wordmark itself is a non-focusable `<span>` nested inside a `<Link>` (or button) whose
     hit box can extend past the artwork (for example a 48 dp touch target in the app bar). Bind
     hover, touch and focus on that interactive host so the clickable area and animation
     trigger area are identical, falling back to the wordmark root when rendered standalone. */
  useEffect(() => {
    if (!interactive) return;
    const root = rootRef.current;
    if (!root) return;
    const target = root.closest<HTMLElement>('a,button,[tabindex]') ?? root;
    const onFocus = () => {
      // A tap can focus the link after pointer entry. Do not restart the same trace.
      if (!wantedRef.current) onEnter();
    };
    // Touch leaves on finger lift, but a swipe elsewhere need not blur the link. Keep the
    // trace through lift and dismiss it on the next outside touch, even before a scroll starts.
    const onPointerLeave = (event: PointerEvent) => {
      if (event.pointerType !== 'touch') onLeave();
    };
    const onTouchOutside = (event: PointerEvent) => {
      if (wantedRef.current && event.pointerType === 'touch' && !event.composedPath().includes(target)) onLeave();
    };
    target.addEventListener('pointerenter', onEnter);
    target.addEventListener('pointerleave', onPointerLeave);
    target.addEventListener('pointercancel', onLeave);
    target.addEventListener('focus', onFocus);
    target.addEventListener('blur', onLeave);
    document.addEventListener('pointerdown', onTouchOutside, { capture: true, passive: true });
    return () => {
      target.removeEventListener('pointerenter', onEnter);
      target.removeEventListener('pointerleave', onPointerLeave);
      target.removeEventListener('pointercancel', onLeave);
      target.removeEventListener('focus', onFocus);
      target.removeEventListener('blur', onLeave);
      document.removeEventListener('pointerdown', onTouchOutside, true);
    };
  }, [interactive, onEnter, onLeave]);

  return (
    <span ref={rootRef} className={cn('relative inline-block', intro && 'logo-intro')}>
      <span role="img" aria-label="PicPony" className={cn('logo-mask', className)} />
      {traced && (
        <span
          ref={hostRef}
          aria-hidden="true"
          className={cn('logo-trace', keyline && 'logo-keyline-smooth')}
          style={keyline ? logoKeylineStyle(keylineId) : undefined}
        />
      )}
      {traced && keyline && <LogoKeyline id={keylineId} />}
    </span>
  );
}

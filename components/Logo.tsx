'use client';

import { useCallback, useEffect, useId, useRef, type CSSProperties } from 'react';
import type { AnimationItem } from 'lottie-web';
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
  /** Set to false for static fallbacks outside an interactive host. */
  interactive?: boolean;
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
 * Below the standard tier nothing is loaded at all and the base simply stays: a colour
 * reveal is decorative where the mark is legible without it, which is exactly what the
 * reduced tier's rule drops (decorative loops, Lottie playback).
 */
export default function Logo({ className = 'w-32 h-auto', keyline = false, interactive = true }: LogoProps) {
  const rootRef = useRef<HTMLSpanElement>(null);
  const hostRef = useRef<HTMLSpanElement>(null);
  const animationRef = useRef<AnimationItem | null>(null);
  const wantedRef = useRef(false);
  const generationRef = useRef(0);
  const tier = useMotionTier('ambient');
  const speed = useMotionScale('ambient');
  const keylineId = `logo-keyline-${useId().replace(/[^a-zA-Z0-9]/g, '')}`;

  /* An import can outlive the host or resolve after a tier change. */
  useEffect(() => {
    const host = hostRef.current;
    const generation = generationRef.current;
    return () => {
      generationRef.current = generation + 1;
      wantedRef.current = false;
      animationRef.current?.destroy();
      animationRef.current = null;
      host?.removeAttribute('data-shown');
    };
  }, [tier, interactive]);

  useEffect(() => {
    if (tier === 'standard') animationRef.current?.setSpeed(1 / speed);
  }, [speed, tier]);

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
    const host = hostRef.current;
    if (!host) return;
    if (animationRef.current) {
      host.setAttribute('data-shown', '');
      animationRef.current.goToAndPlay(0, true);
      return;
    }
    const generation = generationRef.current;
    void Promise.all([loadLottiePlayer(), import('@/lib/lottie/logoTrace.json')])
      .then(([player, data]) => {
        if (
          generation !== generationRef.current ||
          !wantedRef.current ||
          animationRef.current ||
          motionTier('ambient') !== 'standard'
        )
          return;
        const animation = player.default.loadAnimation({
          container: host,
          renderer: 'svg',
          loop: false,
          autoplay: false,
          animationData: data.default,
        });
        animation.setSpeed(1 / motionScale('ambient'));
        animationRef.current = animation;
        host.setAttribute('data-shown', '');
        animation.goToAndPlay(0, true);
      })
      .catch(() => {
        if (generation === generationRef.current) host.removeAttribute('data-shown');
      });
  }, [interactive, keyline]);

  const onLeave = useCallback(() => {
    wantedRef.current = false;
    animationRef.current?.pause();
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
    <span ref={rootRef} className="relative inline-block">
      <span role="img" aria-label="PicPony" className={cn('logo-mask', className)} />
      {interactive && (
        <span
          ref={hostRef}
          aria-hidden="true"
          className={cn('logo-trace', keyline && 'logo-keyline-smooth')}
          style={keyline ? logoKeylineStyle(keylineId) : undefined}
        />
      )}
      {interactive && keyline && <LogoKeyline id={keylineId} />}
    </span>
  );
}

'use client';

import { useEffect, useLayoutEffect, useRef } from 'react';
import { motionTier, scaledMs, useMotionTier, type ColorScheme } from '@/lib/appearance';
import { SPRINGS, springDurationMs, springEase } from '@/lib/spring';
import { cn } from '@/lib/utils';
import { MdDarkMode, MdLightMode } from '@/components/icons/shell';

/** Material's `light_mode` rays, kept whole: the relative `m` commands only hold in one path. */
const RAYS =
  'M2 13h2c.55 0 1-.45 1-1s-.45-1-1-1H2c-.55 0-1 .45-1 1s.45 1 1 1m18 0h2c.55 0 1-.45 1-1s-.45-1-1-1h-2c-.55 0-1 .45-1 1s.45 1 1 1M11 2v2c0 .55.45 1 1 1s1-.45 1-1V2c0-.55-.45-1-1-1s-1 .45-1 1m0 18v2c0 .55.45 1 1 1s1-.45 1-1v-2c0-.55-.45-1-1-1s-1 .45-1 1M5.99 4.58a.996.996 0 0 0-1.41 0 .996.996 0 0 0 0 1.41l1.06 1.06c.39.39 1.03.39 1.41 0s.39-1.03 0-1.41zm12.37 12.37a.996.996 0 0 0-1.41 0 .996.996 0 0 0 0 1.41l1.06 1.06c.39.39 1.03.39 1.41 0a.996.996 0 0 0 0-1.41zm1.06-10.96a.996.996 0 0 0 0-1.41.996.996 0 0 0-1.41 0l-1.06 1.06c-.39.39-.39 1.03 0 1.41s1.03.39 1.41 0zM7.05 18.36a.996.996 0 0 0 0-1.41.996.996 0 0 0-1.41 0l-1.06 1.06c-.39.39-.39 1.03 0 1.41s1.03.39 1.41 0z';

/** The dark glyph's four-point star, drawn around the origin so it can be placed and scaled. */
const STAR = 'M0 -3 L0.64 -0.64 L3 0 L0.64 0.64 L0 3 L-0.64 0.64 L-3 0 L-0.64 -0.64 Z';

const CENTRE = 12;
const SUN_RADIUS = 5;
const MOON_RADIUS = 9;
/** The moon's hollow as an offset from the body centre, and where the star sits inside it. */
const HOLLOW = { dx: 4.5, dy: -4.5, radius: 5.4 };
const STAR_AT = { dx: 5.3, dy: -5.7 };

interface Pose {
  bodyRadius: number;
  hollowX: number;
  hollowY: number;
  hollowRadius: number;
  rays: number;
  starX: number;
  starY: number;
  starScale: number;
  star: number;
}

/**
 * The glyph between its two states. `cut` is how far the hollow has been cut into the disc and
 * `grow` how far the body has enlarged: both are 0 for the sun and 1 for the moon. Everything in
 * between is a crescent that keeps its proportions — the hollow and the star scale with the body
 * about the body centre — so the notch that opens on the sun is the moon's hollow already.
 */
function pose(cut: number, grow: number): Pose {
  const bodyRadius = SUN_RADIUS + (MOON_RADIUS - SUN_RADIUS) * grow;
  const scale = bodyRadius / MOON_RADIUS;
  return {
    bodyRadius,
    hollowX: CENTRE + HOLLOW.dx * scale,
    hollowY: CENTRE + HOLLOW.dy * scale,
    hollowRadius: cut * HOLLOW.radius * scale,
    // Each part belongs to the step that makes room for it: the rays go as the body grows over
    // them, and the star arrives with the hollow it sits in.
    rays: 1 - grow,
    starX: CENTRE + STAR_AT.dx * scale,
    starY: CENTRE + STAR_AT.dy * scale,
    starScale: scale,
    star: cut,
  };
}

const settled = (scheme: ColorScheme) => (scheme === 'dark' ? pose(1, 1) : pose(0, 0));
const clamp01 = (value: number) => (value < 0 ? 0 : value > 1 ? 1 : value);

/** `--motion-base-sweep`, the clock every ambient loop in the app is a multiple of. */
const SWEEP_MS = 1600;
/** Under the pointer: one full turn of the rays, and one twinkle of the star. */
const TURN_MS = SWEEP_MS * 8;
const TWINKLE_MS = SWEEP_MS * 1.5;
/** How far the twinkle takes the star from its rest pose at the middle of a cycle. */
const STAR_DIM = 0.7;
const STAR_SHRINK = 0.3;
/** The rays are eight-fold, so every 45° is the upright pose; a return only ever goes that far. */
const RAY_STEP = 45;
/** The glyph's own pace. Every clock below — the morph's two steps, the return to rest, the turn
 *  and the twinkle — runs at this multiple of its spring or sweep time, so the whole glyph speeds
 *  up or slows down together without any one of them changing shape. */
const PACE = 0.8;

interface SchemeGlyphProps {
  scheme: ColorScheme;
  size: number;
  /** The scheme a press asked for. Only the reduced tier's glyph reads it. */
  swapTo: ColorScheme | null;
}

/**
 * The theme control's glyph. It morphs between the sun and the moon: the disc grows and then opens
 * a hollow to become the crescent, and the way back closes the hollow before the body shrinks.
 *
 * The two halves are two springs run one after the other — the second waits for the first to
 * settle — and the way back undoes them in the opposite order, so each direction reads as two
 * clear steps rather than one blended move. The rays fade as the body grows over them and the star
 * arrives with the hollow, so neither part is left stranded on a shape that has no room for it.
 *
 * The geometry is written as SVG attributes rather than CSS: the scheme change rides the theme
 * wipe's view transition, which freezes every CSS transition on the page (`html[data-theme-vt] *`)
 * for the length of the wipe, and a mask's contents have no CSS-animatable geometry in every
 * engine this app supports.
 *
 * Reduced motion and off do not get a quieter morph: they get the glyph this control had before it
 * learned to morph, since two stepped moves across the icon are exactly the travel those tiers
 * remove.
 */
export function SchemeGlyph({ scheme, size, swapTo }: SchemeGlyphProps) {
  const tier = useMotionTier('feedback');
  return tier === 'standard' ? (
    <SchemeMorph scheme={scheme} size={size} />
  ) : (
    <SchemeSwap scheme={scheme} size={size} swapTo={swapTo} />
  );
}

/** The glyph this control had before it learned to morph: Material's own sun and moon, turned in
 *  by `animate-icon-swap` — and only in answer to a press, never on a load or on a change made
 *  from /settings. */
function SchemeSwap({ scheme, size, swapTo }: SchemeGlyphProps) {
  return (
    <span key={scheme} className={cn('block', swapTo === scheme && 'animate-icon-swap')}>
      {scheme === 'dark' ? <MdDarkMode size={size} /> : <MdLightMode size={size} />}
    </span>
  );
}

function SchemeMorph({ scheme, size }: { scheme: ColorScheme; size: number }) {
  const root = useRef<SVGSVGElement>(null);
  const body = useRef<SVGCircleElement>(null);
  const hollow = useRef<SVGCircleElement>(null);
  const rays = useRef<SVGPathElement>(null);
  const star = useRef<SVGGElement>(null);
  const starPath = useRef<SVGPathElement>(null);
  const previous = useRef(scheme);

  // The settled pose is what the markup carries, so a first paint and a server render show the
  // scheme's own glyph. The morph below takes the geometry over from the layout effect — before
  // the browser paints — and writes the attributes itself; React leaves them alone while this
  // component's markup keeps the same values, which is what lets the morph finish.
  const drawn = settled(scheme);

  useLayoutEffect(() => {
    const from = previous.current;
    previous.current = scheme;
    if (from === scheme) return;
    // The body grows on the default spatial spring: `fastSpatial` reaches its target in under
    // 100 ms, which reads as the disc snapping to its new size rather than travelling there. The
    // hollow is a small move and keeps the fast one.
    const growEase = springEase(SPRINGS.defaultSpatial);
    const cutEase = springEase(SPRINGS.fastSpatial);
    const growMs = scaledMs(springDurationMs(SPRINGS.defaultSpatial), 'feedback') * PACE;
    const cutMs = scaledMs(springDurationMs(SPRINGS.fastSpatial), 'feedback') * PACE;
    const toMoon = scheme === 'dark';
    // Two steps, one after the other — the second waits for the first spring to settle — so the
    // morph reads as "grow, then open" rather than as one blended move. Back to the sun the same
    // two steps are undone in the opposite order.
    const leadEase = toMoon ? growEase : cutEase;
    const leadMs = toMoon ? growMs : cutMs;
    const followEase = toMoon ? cutEase : growEase;
    const followMs = toMoon ? cutMs : growMs;

    const apply = (cut: number, grow: number) => {
      const next = pose(cut, grow);
      body.current?.setAttribute('r', next.bodyRadius.toFixed(3));
      hollow.current?.setAttribute('cx', next.hollowX.toFixed(3));
      hollow.current?.setAttribute('cy', next.hollowY.toFixed(3));
      hollow.current?.setAttribute('r', next.hollowRadius.toFixed(3));
      rays.current?.setAttribute('opacity', next.rays.toFixed(3));
      star.current?.setAttribute('opacity', next.star.toFixed(3));
      star.current?.setAttribute(
        'transform',
        `translate(${next.starX.toFixed(3)} ${next.starY.toFixed(3)}) scale(${next.starScale.toFixed(3)})`,
      );
    };

    const start = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const elapsed = now - start;
      const lead = leadEase(clamp01(elapsed / leadMs));
      const follow = followEase(clamp01((elapsed - leadMs) / followMs));
      apply(toMoon ? follow : 1 - lead, toMoon ? lead : 1 - follow);
      if (elapsed < leadMs + followMs) {
        frame = requestAnimationFrame(tick);
        return;
      }
      apply(toMoon ? 1 : 0, toMoon ? 1 : 0);
    };

    apply(toMoon ? 0 : 1, toMoon ? 0 : 1);
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [scheme]);

  // The pointer's own loops, owned by the control the glyph sits in: the rays turn and the star
  // twinkles while it is hovered, and both travel home on a spring when the pointer leaves, rather
  // than dropping the animation and snapping back. They are decorative, so the ambient preference
  // decides whether they exist at all — reduced and off keep the glyph at rest under the pointer.
  useEffect(() => {
    const raysElement = rays.current;
    const starElement = starPath.current;
    const control = root.current?.closest('button');
    if (!raysElement || !starElement || !control) return;
    if (motionTier('ambient') !== 'standard') return;

    const ease = springEase(SPRINGS.fastSpatial);
    const returnMs = scaledMs(springDurationMs(SPRINGS.fastSpatial), 'feedback') * PACE;
    const turnMs = scaledMs(TURN_MS, 'ambient') * PACE;
    const twinkleMs = scaledMs(TWINKLE_MS, 'ambient') * PACE;

    let frame = 0;
    let last = 0;
    let angle = 0;
    let phase = 0;
    let twinkle = 0;
    let home: { angle: number; twinkle: number; target: number; start: number } | null = null;

    const write = () => {
      raysElement.setAttribute('transform', `rotate(${angle.toFixed(2)} ${CENTRE} ${CENTRE})`);
      starElement.setAttribute('opacity', (1 - STAR_DIM * twinkle).toFixed(3));
      starElement.setAttribute('transform', `scale(${(1 - STAR_SHRINK * twinkle).toFixed(3)})`);
    };

    const tick = (now: number) => {
      frame = 0;
      if (home) {
        const progress = ease(clamp01((now - home.start) / returnMs));
        angle = home.angle + (home.target - home.angle) * progress;
        twinkle = home.twinkle * (1 - progress);
        write();
        if (progress < 1) {
          frame = requestAnimationFrame(tick);
          return;
        }
        angle = home.target;
        twinkle = 0;
        home = null;
        write();
        return;
      }
      const elapsed = now - last;
      last = now;
      angle = (angle + (360 / turnMs) * elapsed) % 360;
      phase = (phase + elapsed) % twinkleMs;
      twinkle = (1 - Math.cos((2 * Math.PI * phase) / twinkleMs)) / 2;
      write();
      frame = requestAnimationFrame(tick);
    };

    const run = () => {
      if (frame) return;
      last = performance.now();
      frame = requestAnimationFrame(tick);
    };

    const onEnter = () => {
      // Re-entering mid-return keeps both values where they are: the rays carry on from their
      // angle, and the twinkle resumes at the phase that produces the brightness it has now.
      if (home) {
        phase = (Math.acos(1 - 2 * clamp01(twinkle)) / (2 * Math.PI)) * twinkleMs;
        home = null;
      } else {
        phase = 0;
        twinkle = 0;
      }
      run();
    };

    const onLeave = () => {
      // The nearest upright pose, kept unwrapped: 360° is the same picture as 0°, and wrapping the
      // target would send the rays the long way round.
      home = { angle, twinkle, target: Math.round(angle / RAY_STEP) * RAY_STEP, start: performance.now() };
      run();
    };

    control.addEventListener('pointerenter', onEnter);
    control.addEventListener('pointerleave', onLeave);
    return () => {
      control.removeEventListener('pointerenter', onEnter);
      control.removeEventListener('pointerleave', onLeave);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <svg ref={root} viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden focusable="false">
      <mask id="scheme-glyph-hollow" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
        <rect width="24" height="24" fill="#fff" />
        <circle ref={hollow} cx={drawn.hollowX} cy={drawn.hollowY} r={drawn.hollowRadius} fill="#000" />
      </mask>
      <circle ref={body} cx={CENTRE} cy={CENTRE} r={drawn.bodyRadius} mask="url(#scheme-glyph-hollow)" />
      <path ref={rays} d={RAYS} opacity={drawn.rays} />
      <g
        ref={star}
        transform={`translate(${drawn.starX} ${drawn.starY}) scale(${drawn.starScale})`}
        opacity={drawn.star}
      >
        <path ref={starPath} d={STAR} />
      </g>
    </svg>
  );
}

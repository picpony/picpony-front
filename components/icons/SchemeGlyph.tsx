'use client';

import { useId, useLayoutEffect, useRef } from 'react';
import { motionScale, useMotionTier, type ColorScheme } from '@/lib/appearance';
import { HANDOFF_MS } from '@/lib/motionTokens';
import { SPRING_MS, SPRINGS, springEase } from '@/lib/spring';
import { MdDarkMode, MdLightMode } from '@/components/icons/shell';
import { createGlyphClock } from './glyphClock';

/** Material's `light_mode` rays, kept whole: the relative `m` commands only hold in one path. */
const RAYS =
  'M2 13h2c.55 0 1-.45 1-1s-.45-1-1-1H2c-.55 0-1 .45-1 1s.45 1 1 1m18 0h2c.55 0 1-.45 1-1s-.45-1-1-1h-2c-.55 0-1 .45-1 1s.45 1 1 1M11 2v2c0 .55.45 1 1 1s1-.45 1-1V2c0-.55-.45-1-1-1s-1 .45-1 1m0 18v2c0 .55.45 1 1 1s1-.45 1-1v-2c0-.55-.45-1-1-1s-1 .45-1 1M5.99 4.58a.996.996 0 0 0-1.41 0 .996.996 0 0 0 0 1.41l1.06 1.06c.39.39 1.03.39 1.41 0s.39-1.03 0-1.41zm12.37 12.37a.996.996 0 0 0-1.41 0 .996.996 0 0 0 0 1.41l1.06 1.06c.39.39 1.03.39 1.41 0a.996.996 0 0 0 0-1.41zm1.06-10.96a.996.996 0 0 0 0-1.41.996.996 0 0 0-1.41 0l-1.06 1.06c-.39.39-.39 1.03 0 1.41s1.03.39 1.41 0zM7.05 18.36a.996.996 0 0 0 0-1.41.996.996 0 0 0-1.41 0l-1.06 1.06c-.39.39-.39 1.03 0 1.41s1.03.39 1.41 0z';

/** The dark glyph's four-point star, drawn around the origin so it can be placed and scaled. */
const STAR = 'M0 -3 L0.64 -0.64 L3 0 L0.64 0.64 L0 3 L-0.64 0.64 L-3 0 L-0.64 -0.64 Z';
/** Diagonal four-point cross-glint layered under `.christmas-only` to form an 8-pointed Bethlehem
 *  star inside the crescent moon while riding the existing hover twinkle loop. */
const STAR_GLINT = 'M1.55 -1.55 L0.42 0 L1.55 1.55 L0 0.42 L-1.55 1.55 L-0.42 0 L-1.55 -1.55 L0 -0.42 Z';

const CENTRE = 12;
const SUN_RADIUS = 5;
const MOON_RADIUS = 9;
/** The moon's hollow as an offset from the body centre, and where the star sits inside it. */
const HOLLOW = { dx: 4.5, dy: -4.5, radius: 5.4 };
const STAR_AT = { dx: 5.3, dy: -5.7 };
const clamp01 = (value: number) => (value < 0 ? 0 : value > 1 ? 1 : value);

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
 * The cut starts on the upper-right rim, never as a pinhole in the disc. Grow the hollow and
 * its star about that same point: even the tips of the Christmas glint stay inside the opening.
 */
function pose(cut: number, grow: number): Pose {
  const bodyRadius = SUN_RADIUS + (MOON_RADIUS - SUN_RADIUS) * grow;
  const rim = ((1 - cut) * bodyRadius) / Math.SQRT2;
  const aperture = (cut * bodyRadius) / MOON_RADIUS;
  return {
    bodyRadius,
    hollowX: CENTRE + rim + HOLLOW.dx * aperture,
    hollowY: CENTRE - rim + HOLLOW.dy * aperture,
    hollowRadius: HOLLOW.radius * aperture,
    // The last diagonal ray gives way to the star as the two moves overlap.
    rays: clamp01(1 - grow - cut),
    starX: CENTRE + rim + STAR_AT.dx * aperture,
    starY: CENTRE - rim + STAR_AT.dy * aperture,
    starScale: aperture || 1,
    star: cut,
  };
}

const morphEase = springEase(SPRINGS.defaultSpatial);
const returnEase = springEase(SPRINGS.fastSpatial);

/** `--motion-base-sweep`, the clock every ambient loop in the app is a multiple of. */
const SWEEP_MS = 1600;
/** Under the pointer: one full turn of the rays, and one twinkle of the star. */
const TURN_MS = SWEEP_MS * 8;
const TWINKLE_MS = SWEEP_MS * 1.5;
/** How far the twinkle takes the star from its rest pose at the middle of a cycle. */
const STAR_DIM = 0.7;
const STAR_SHRINK = 0.3;
/** The rays are eight-fold, so a turn of 45° is the same picture — but only the four quarter turns
 *  read as upright: a return goes to the nearest of those, never to a diagonal. */
const UPRIGHT_STEP = 90;

interface SchemeGlyphProps {
  scheme: ColorScheme;
  size: number;
}

/**
 * The theme control's glyph. It morphs between the sun and the moon: the disc grows and then opens
 * a hollow to become the crescent, and the way back closes the hollow before the body shrinks.
 *
 * The geometry is written as SVG attributes rather than CSS: the scheme change rides the theme
 * wipe's view transition, which freezes every CSS transition on the page (`html[data-theme-vt] *`)
 * for the length of the wipe, and a mask's contents have no CSS-animatable geometry in every
 * engine this app supports.
 *
 * 减弱 and 关闭 do not get a quieter morph: they get the glyph this control had before it learned
 * to morph, with no motion of its own — the state change is the whole of it.
 */
export function SchemeGlyph({ scheme, size }: SchemeGlyphProps) {
  const tier = useMotionTier('feedback');
  return tier === 'standard' ? <SchemeMorph scheme={scheme} size={size} /> : <SchemeSwap scheme={scheme} size={size} />;
}

/** The glyph this control had before it learned to morph: Material's own sun and moon, still. */
function SchemeSwap({ scheme, size }: { scheme: ColorScheme; size: number }) {
  return <span className="block">{scheme === 'dark' ? <MdDarkMode size={size} /> : <MdLightMode size={size} />}</span>;
}

function SchemeMorph({ scheme, size }: { scheme: ColorScheme; size: number }) {
  const root = useRef<SVGSVGElement>(null);
  const body = useRef<SVGCircleElement>(null);
  const hollow = useRef<SVGCircleElement>(null);
  const rays = useRef<SVGPathElement>(null);
  const star = useRef<SVGGElement>(null);
  const starPath = useRef<SVGGElement>(null);
  const mask = `scheme-glyph-hollow-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const ambient = useMotionTier('ambient') === 'standard';
  const hovering = useRef(false);
  const target = scheme === 'dark' ? 1 : 0;
  const painted = useRef({ cut: target, grow: target });
  const drawn = pose(target, target);

  useLayoutEffect(() => {
    const { cut: fromCut, grow: fromGrow } = painted.current;
    if (fromCut === target && fromGrow === target) return;

    // Grow before cutting; fill in before shrinking. On reversal a barely started (or idle)
    // lead has almost no work to undo, so its follower needn't wait a full hand-off.
    const toMoon = target === 1;
    const travel = toMoon ? 1 - fromGrow : fromCut;
    const followAt = HANDOFF_MS * travel;
    const clock = createGlyphClock();
    clock.start(travel < 1);

    const apply = (cut: number, grow: number) => {
      painted.current = { cut, grow };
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

    let frame = 0;
    const tick = (now: number) => {
      const elapsed = clock.read(now);
      // Clamp the spring, not the radius: the star and its hollow must share the same bounds.
      const lead = clamp01(morphEase(elapsed / SPRING_MS.defaultSpatial));
      const follow = clamp01(morphEase((elapsed - followAt) / SPRING_MS.defaultSpatial));
      const cut = fromCut + (target - fromCut) * (toMoon ? follow : lead);
      const grow = fromGrow + (target - fromGrow) * (toMoon ? lead : follow);
      if (cut !== painted.current.cut || grow !== painted.current.grow) apply(cut, grow);
      if (elapsed < followAt + SPRING_MS.defaultSpatial) frame = requestAnimationFrame(tick);
    };

    // SSR carries the settled glyph. A scheme commit writes that target into the DOM too;
    // restore the last painted pose before the browser can show it, even on rapid reversals.
    apply(fromCut, fromGrow);
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target]);

  // Keep pointer intent even with ambient motion off, so enabling it under a stationary mouse
  // needs neither a fresh pointerenter nor a :hover query (which can stick after a tap).
  useLayoutEffect(() => {
    const raysElement = rays.current;
    const starElement = starPath.current;
    const control = root.current?.closest('button');
    if (!raysElement || !starElement || !control) return;

    let frame = 0;
    let last = 0;
    let angle = 0;
    let phase = 0;
    let twinkle = 0;
    let home: { angle: number; twinkle: number; target: number; elapsed: number } | null = null;

    const rest = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      angle = phase = twinkle = 0;
      home = null;
      raysElement.removeAttribute('transform');
      starElement.removeAttribute('opacity');
      starElement.removeAttribute('transform');
    };

    const tick = (now: number) => {
      frame = 0;
      const scale = motionScale('ambient');
      if (!scale || control.disabled) return rest();
      const elapsed = Math.max(0, now - last) / scale;
      last = now;
      if (home) {
        home.elapsed += elapsed;
        if (home.elapsed >= SPRING_MS.fastSpatial) return rest();
        const progress = returnEase(home.elapsed / SPRING_MS.fastSpatial);
        angle = home.angle + (home.target - home.angle) * progress;
        twinkle = home.twinkle * (1 - clamp01(progress));
      } else {
        angle = (angle + (360 / TURN_MS) * elapsed) % 360;
        phase = (phase + elapsed) % TWINKLE_MS;
        twinkle = (1 - Math.cos((2 * Math.PI * phase) / TWINKLE_MS)) / 2;
      }
      raysElement.setAttribute('transform', `rotate(${angle.toFixed(2)} ${CENTRE} ${CENTRE})`);
      starElement.setAttribute('opacity', (1 - STAR_DIM * twinkle).toFixed(3));
      starElement.setAttribute('transform', `scale(${(1 - STAR_SHRINK * twinkle).toFixed(3)})`);
      frame = requestAnimationFrame(tick);
    };

    const run = () => {
      if (!ambient) return;
      last = performance.now();
      if (!frame) frame = requestAnimationFrame(tick);
    };

    const onEnter = (event: PointerEvent) => {
      if (event.pointerType === 'touch' || hovering.current || control.disabled) return;
      hovering.current = true;
      // Rejoin the twinkle at its painted brightness if the pointer caught the return spring.
      if (home) {
        phase = (Math.acos(1 - 2 * twinkle) / (2 * Math.PI)) * TWINKLE_MS;
        home = null;
      }
      run();
    };

    const onLeave = (event: PointerEvent) => {
      if (event.pointerType === 'touch' || !hovering.current) return;
      hovering.current = false;
      if (!frame) return;
      if (!angle && !twinkle) return rest();
      // Keep the nearest upright angle unwrapped so 359° returns to 360°, not to 0°.
      home = { angle, twinkle, target: Math.round(angle / UPRIGHT_STEP) * UPRIGHT_STEP, elapsed: 0 };
      run();
    };

    if (hovering.current) run();
    control.addEventListener('pointerenter', onEnter);
    control.addEventListener('pointerleave', onLeave);
    control.addEventListener('pointercancel', onLeave);
    return () => {
      control.removeEventListener('pointerenter', onEnter);
      control.removeEventListener('pointerleave', onLeave);
      control.removeEventListener('pointercancel', onLeave);
      rest();
    };
  }, [ambient]);

  return (
    <svg ref={root} viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden focusable="false">
      <mask id={mask} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
        <rect width="24" height="24" fill="#fff" />
        <circle ref={hollow} cx={drawn.hollowX} cy={drawn.hollowY} r={drawn.hollowRadius} fill="#000" />
      </mask>
      <circle ref={body} cx={CENTRE} cy={CENTRE} r={drawn.bodyRadius} mask={`url(#${mask})`} />
      <path ref={rays} d={RAYS} opacity={drawn.rays} />
      <g
        ref={star}
        transform={`translate(${drawn.starX} ${drawn.starY}) scale(${drawn.starScale})`}
        opacity={drawn.star}
      >
        <g ref={starPath}>
          <path d={STAR} />
          <path className="christmas-only" d={STAR_GLINT} />
        </g>
      </g>
    </svg>
  );
}

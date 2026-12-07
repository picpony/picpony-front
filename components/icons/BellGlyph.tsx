'use client';

import { useEffect, useId, useRef } from 'react';
import { glyphMotion, motionScale, scaledMs } from '@/lib/appearance';
import {
  BELL_SPRING,
  COMPONENT_SPRING_MS,
  PROGRESS_SPRING,
  springDuration,
  springEase,
  type SpringSpec,
} from '@/lib/spring';
import { clamp01, cn } from '@/lib/utils';
import { SvgIcon, type IconProps } from './SvgIcon';
import { useGlyphTrigger } from './rowGlyph';
import { useSolidStyle } from './useSolidStyle';

/**
 * Material's `notifications`, split into the two parts a bell rings with: the clapper under the
 * lip and the bell above it. One path cannot swing them differently, so the glyph ships as two —
 * the geometry is the original's, its `m6-6` from the clapper's end point made absolute.
 */
const BELL =
  'M18 16v-5c0-3.07-1.64-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68C7.63 5.36 6 7.92 6 11v5l-2 2v1h16v-1z';
const CLAPPER = 'M12 22c1.1 0 2-.9 2-2h-4a2 2 0 0 0 2 2';
/** The same silhouette with the hollow the outlined glyph leaves in it — what a fill grows into.
 *  The hollow keeps the original's winding, so it stays a hole under the nonzero rule. */
const OUTLINE_BELL = `${BELL}M16 17H8v-6c0-2.48 1.51-4.5 4-4.5s4 2.02 4 4.5z`;
/** Twin scalloped holly leaves flanking the bell's crown knob under the Christmas seasonal theme;
 *  hidden on every other theme via `.christmas-only` and swung together with `<g ref={bell}>`. */
const HOLLY_CROWN =
  'M10.3 3.8Q9.5 2.1 8.1 1.7 7.2 2.4 5.5 2.5 6.5 3.6 6.8 4.9 8.4 4.4 10.3 3.8ZM13.7 3.8Q14.5 2.1 15.9 1.7 16.8 2.4 18.5 2.5 17.5 3.6 17.2 4.9 15.6 4.4 13.7 3.8Z';

/** Where both parts hang from: the top of the glyph's box, directly above the bell. */
const PIVOT = { x: 12, y: 0 };

/** The first swing of each part, in degrees: the clapper travels twice as far as the bell. */
const SWING = { bell: 12, clapper: 24 };

/** Where the fill starts — the upper inside of the bell — and how far it has to reach to take in
 *  the whole silhouette from there. */
const FILL = { x: 12, y: 9, radius: 15 };

/** The launch speed a strike from rest needs for its first swing to reach `degrees`. */
function strikeSpeed(spec: SpringSpec, degrees: number) {
  const omega = Math.sqrt(spec.stiffness);
  // Critically damped: v·t·e^(−ωt) crests at t = 1/ω, one e-th of the way up.
  if (spec.damping >= 1) return degrees * omega * Math.E;
  const decay = spec.damping * omega;
  const damped = omega * Math.sqrt(1 - spec.damping * spec.damping);
  const crest = Math.atan(damped / decay) / damped;
  return (degrees * damped) / (Math.exp(-decay * crest) * Math.sin(damped * crest));
}

/** The oscillator `seconds` after a strike that left it at `from` degrees moving at `launch`. */
function swingAt(spec: SpringSpec, from: number, launch: number, seconds: number) {
  const omega = Math.sqrt(spec.stiffness);
  if (spec.damping >= 1) return Math.exp(-omega * seconds) * (from + (launch + omega * from) * seconds);
  const decay = spec.damping * omega;
  const damped = omega * Math.sqrt(1 - spec.damping * spec.damping);
  return (
    Math.exp(-decay * seconds) *
    (from * Math.cos(damped * seconds) + ((launch + decay * from) / damped) * Math.sin(damped * seconds))
  );
}

/**
 * The message bell, in the app bar and in the drawer's 消息 row. A click strikes it: the bell and
 * its clapper swing from the pivot above the glyph and ring down on `BELL_SPRING`, the clapper
 * twice as far as the bell, so the two parts never move as one shape. In the drawer's row the
 * strike belongs to the row's arrival instead of to the press (`useGlyphTrigger`).
 *
 * `filled` is the style the row asks for — the app bar's bell is always solid, the drawer's is
 * outlined until its row is the page on screen. An outlined bell fills as it rings: a circle
 * spreads from the upper inside on `PROGRESS_SPRING` until the whole silhouette is solid, and it
 * fades back to the outline when the row is left, once the ring has died down.
 *
 * A strike is an impulse, so a second one mid-ring replaces the velocity and leaves the angle
 * where it is — the bell carries on from its current pose instead of snapping back to rest. The
 * pose is written as SVG attributes on a frame clock, because a spring's ring-down has no
 * two-keyframe form to hand a CSS transition.
 *
 * 减弱 and 关闭 play nothing — `glyphMotion()` is checked at the strike and at the arrival alike —
 * so the bell is drawn in the style its row asks for, and an outline becomes solid as a commit
 * rather than as a spread.
 */
export function BellGlyph({ filled = true, className, ...props }: IconProps & { filled?: boolean }) {
  const bell = useRef<SVGGElement>(null);
  const clapper = useRef<SVGGElement>(null);
  const outlined = useRef<SVGGElement>(null);
  const solidLayer = useRef<SVGGElement>(null);
  const fill = useRef<SVGCircleElement>(null);
  /* Two of these can be on the page at once — the app bar's and the drawer's — so the clip takes
     an id of its own. */
  const clip = `bell-glyph-fill-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const filling = useRef(false);
  const strikeRef = useRef<() => void>(() => {});
  const { solid, begin, markSolid, settle } = useSolidStyle(filled, outlined, solidLayer);
  useGlyphTrigger(strikeRef, bell);

  useEffect(() => {
    const bellNode = bell.current;
    const clapperNode = clapper.current;
    const fillNode = fill.current;
    if (!bellNode || !clapperNode || !fillNode) return;

    /* One clock and one spring for both parts: they are struck together and differ only in how
       far they travel. */
    let spec: SpringSpec = BELL_SPRING;
    let ring = 0;
    let scale = 1;
    let struckAt = 0;
    let frame = 0;
    const from = { bell: 0, clapper: 0 };
    const launch = { bell: 0, clapper: 0 };
    /* The last pose written, so a strike landing mid-ring starts from it. */
    const pose = { bell: 0, clapper: 0 };
    /* The fill has a move of its own: it starts with the strike and is over long before the
       ring-down is. */
    let fillAt = 0;
    let fillMs = 0;
    let fillFrom = 0;
    let fillEase: (progress: number) => number = (progress) => progress;

    const write = (seconds: number) => {
      pose.bell = swingAt(spec, from.bell, launch.bell, seconds);
      pose.clapper = swingAt(spec, from.clapper, launch.clapper, seconds);
      bellNode.setAttribute('transform', `rotate(${pose.bell.toFixed(3)} ${PIVOT.x} ${PIVOT.y})`);
      clapperNode.setAttribute('transform', `rotate(${pose.clapper.toFixed(3)} ${PIVOT.x} ${PIVOT.y})`);
    };

    const tick = (now: number) => {
      frame = 0;
      let running = false;
      const seconds = (now - struckAt) / (1000 * scale);
      if (seconds < ring) {
        write(seconds);
        running = true;
      } else {
        /* The ring is over: hand the glyph back exactly as the markup draws it. */
        bellNode.removeAttribute('transform');
        clapperNode.removeAttribute('transform');
        pose.bell = 0;
        pose.clapper = 0;
      }
      if (filling.current) {
        const progress = clamp01((now - fillAt) / fillMs);
        fillNode.setAttribute('r', (fillFrom + (FILL.radius - fillFrom) * fillEase(progress)).toFixed(3));
        if (progress < 1) {
          running = true;
        } else {
          filling.current = false;
          markSolid();
        }
      }
      if (running) {
        frame = requestAnimationFrame(tick);
        return;
      }
      /* The ring has died down and the fill has arrived: the row's state decides the style, and a
         solid the row has left fades out rather than cutting. */
      settle();
    };

    const strike = () => {
      // Tier and speed are read here, at the moment the motion starts, not when the glyph mounts.
      if (!glyphMotion()) return;
      begin();
      spec = BELL_SPRING;
      ring = springDuration(spec);
      scale = motionScale('feedback');
      from.bell = pose.bell;
      from.clapper = pose.clapper;
      launch.bell = strikeSpeed(spec, SWING.bell);
      launch.clapper = strikeSpeed(spec, SWING.clapper);
      struckAt = performance.now();
      /* An outlined bell fills as it rings; a solid one has nothing left to fill. The radius is a
         determinate value, and the spatial roles cross the silhouette in under 200ms — too fast to
         read as a spread — so the fill takes the spring that moves a meter. */
      const radius = Number(fillNode.getAttribute('r')) || 0;
      if (radius < FILL.radius) {
        fillFrom = radius;
        fillEase = springEase(PROGRESS_SPRING);
        fillMs = scaledMs(COMPONENT_SPRING_MS.progress, 'feedback');
        fillAt = struckAt;
        filling.current = true;
      }
      if (!frame) frame = requestAnimationFrame(tick);
    };

    strikeRef.current = strike;
    return () => {
      if (frame) cancelAnimationFrame(frame);
    };
  }, [begin, markSolid, settle]);

  return (
    /* `overflow-visible`: a strike landing on a swing already in flight carries the bell past its
       own box, and the glyph's viewport would otherwise clip the lip it is swinging out. */
    <SvgIcon {...props} className={cn('overflow-visible', className)}>
      <defs>
        <clipPath id={clip}>
          <circle ref={fill} cx={FILL.x} cy={FILL.y} r={solid ? FILL.radius : 0} />
        </clipPath>
      </defs>
      <g ref={bell}>
        <g ref={outlined}>
          <path d={OUTLINE_BELL} />
        </g>
        <g ref={solidLayer}>
          <path d={BELL} clipPath={`url(#${clip})`} />
        </g>
        <g className="christmas-only">
          <path d={HOLLY_CROWN} />
        </g>
      </g>
      <g ref={clapper}>
        <path d={CLAPPER} />
      </g>
    </SvgIcon>
  );
}

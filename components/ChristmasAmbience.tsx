'use client';

import { useSyncExternalStore, type CSSProperties } from 'react';
import { usePathname } from 'next/navigation';
import { getImageHeroRuntime, subscribeImageHeroRuntime } from '@/lib/hero/runtime';
import { useCompanionPresence } from '@/lib/mascot/visibility';

type ParticleKind = 'crystal' | 'star' | 'diamond';
type ParticleTone = 'frost' | 'pine' | 'gold' | 'berry';

interface FallingParticle {
  id: number;
  x: string;
  size: number;
  kind: ParticleKind;
  tone: ParticleTone;
  opacity: number;
  fallSec: number;
  delaySec: number;
  swayPx: number;
  swaySec: number;
  spinDeg: number;
  /** Shown only on tablet/desktop (`>= 48rem`) so narrow mobile viewports keep airy spacing. */
  wideOnly?: boolean;
}

interface StaticFleck {
  id: number;
  x: string;
  y: string;
  size: number;
  kind: ParticleKind;
  tone: ParticleTone;
  opacity: number;
  wideOnly?: boolean;
}

/**
 * Twenty geometric winter particles distributed naturally across the full content canvas across
 * three depth planes (4 near, 9 mid, 7 far). Eight `wideOnly` entries drop out below `48rem` so
 * mobile keeps 12 airy particles. Because the layer mounts beneath `<ScrollArea>`, particles drift
 * across open canvas margins and gaps while passing cleanly behind cards, artwork and prose.
 */
const PARTICLES: readonly FallingParticle[] = [
  /* Near plane — crisp foreground 6-fold snow crystals & 8-point winter star */
  {
    id: 1,
    x: '4.0%',
    size: 17,
    kind: 'crystal',
    tone: 'pine',
    opacity: 0.36,
    fallSec: 13.8,
    delaySec: -2.6,
    swayPx: 14,
    swaySec: 5.8,
    spinDeg: 22,
  },
  {
    id: 2,
    x: '26.5%',
    size: 15,
    kind: 'star',
    tone: 'gold',
    opacity: 0.34,
    fallSec: 15.0,
    delaySec: -10.2,
    swayPx: -13,
    swaySec: 5.4,
    spinDeg: 12,
    wideOnly: true,
  },
  {
    id: 3,
    x: '58.5%',
    size: 16,
    kind: 'crystal',
    tone: 'frost',
    opacity: 0.28,
    fallSec: 14.4,
    delaySec: -10.8,
    swayPx: 13,
    swaySec: 6.1,
    spinDeg: -20,
  },
  {
    id: 4,
    x: '96.2%',
    size: 17,
    kind: 'crystal',
    tone: 'pine',
    opacity: 0.38,
    fallSec: 13.4,
    delaySec: -8.7,
    swayPx: -15,
    swaySec: 5.6,
    spinDeg: 20,
  },

  /* Mid plane — unhurried snow crystals, 8-point Bethlehem stars & 4-point starlight diamonds */
  {
    id: 5,
    x: '12.5%',
    size: 13,
    kind: 'star',
    tone: 'gold',
    opacity: 0.34,
    fallSec: 17.6,
    delaySec: -11.8,
    swayPx: 12,
    swaySec: 5.5,
    spinDeg: 10,
  },
  {
    id: 6,
    x: '17.0%',
    size: 12,
    kind: 'crystal',
    tone: 'frost',
    opacity: 0.26,
    fallSec: 19.2,
    delaySec: -4.4,
    swayPx: -11,
    swaySec: 6.4,
    spinDeg: -16,
    wideOnly: true,
  },
  {
    id: 7,
    x: '30.5%',
    size: 10,
    kind: 'diamond',
    tone: 'berry',
    opacity: 0.26,
    fallSec: 20.0,
    delaySec: -15.1,
    swayPx: 11,
    swaySec: 5.9,
    spinDeg: 8,
  },
  {
    id: 8,
    x: '44.5%',
    size: 13,
    kind: 'crystal',
    tone: 'pine',
    opacity: 0.28,
    fallSec: 18.2,
    delaySec: -2.1,
    swayPx: -12,
    swaySec: 6.6,
    spinDeg: 18,
    wideOnly: true,
  },
  {
    id: 9,
    x: '49.0%',
    size: 12,
    kind: 'star',
    tone: 'gold',
    opacity: 0.3,
    fallSec: 18.8,
    delaySec: -6.2,
    swayPx: 10,
    swaySec: 5.3,
    spinDeg: 10,
  },
  {
    id: 10,
    x: '63.5%',
    size: 11,
    kind: 'diamond',
    tone: 'berry',
    opacity: 0.25,
    fallSec: 19.6,
    delaySec: -7.9,
    swayPx: 11,
    swaySec: 5.8,
    spinDeg: -8,
    wideOnly: true,
  },
  {
    id: 11,
    x: '77.0%',
    size: 13,
    kind: 'crystal',
    tone: 'pine',
    opacity: 0.28,
    fallSec: 17.8,
    delaySec: -13.6,
    swayPx: -12,
    swaySec: 6.2,
    spinDeg: 16,
  },
  {
    id: 12,
    x: '82.0%',
    size: 12,
    kind: 'star',
    tone: 'gold',
    opacity: 0.32,
    fallSec: 17.2,
    delaySec: -14.8,
    swayPx: 12,
    swaySec: 5.2,
    spinDeg: 12,
    wideOnly: true,
  },
  {
    id: 13,
    x: '91.5%',
    size: 14,
    kind: 'crystal',
    tone: 'frost',
    opacity: 0.28,
    fallSec: 18.6,
    delaySec: -3.1,
    swayPx: -11,
    swaySec: 6.3,
    spinDeg: 20,
  },

  /* Far plane — delicate distant winter starlight & fine snow crystals for atmospheric depth */
  {
    id: 14,
    x: '1.8%',
    size: 8,
    kind: 'diamond',
    tone: 'gold',
    opacity: 0.26,
    fallSec: 25.0,
    delaySec: -7.4,
    swayPx: 8,
    swaySec: 7.2,
    spinDeg: 6,
    wideOnly: true,
  },
  {
    id: 15,
    x: '21.5%',
    size: 9,
    kind: 'star',
    tone: 'pine',
    opacity: 0.25,
    fallSec: 26.4,
    delaySec: -19.4,
    swayPx: -9,
    swaySec: 6.9,
    spinDeg: -8,
  },
  {
    id: 16,
    x: '39.5%',
    size: 9,
    kind: 'crystal',
    tone: 'frost',
    opacity: 0.21,
    fallSec: 27.8,
    delaySec: -21.2,
    swayPx: -8,
    swaySec: 7.8,
    spinDeg: 14,
  },
  {
    id: 17,
    x: '54.0%',
    size: 7,
    kind: 'diamond',
    tone: 'gold',
    opacity: 0.21,
    fallSec: 28.6,
    delaySec: -17.5,
    swayPx: 8,
    swaySec: 7.5,
    spinDeg: -6,
    wideOnly: true,
  },
  {
    id: 18,
    x: '68.0%',
    size: 8,
    kind: 'diamond',
    tone: 'gold',
    opacity: 0.24,
    fallSec: 24.6,
    delaySec: -2.4,
    swayPx: -8,
    swaySec: 7.1,
    spinDeg: 6,
  },
  {
    id: 19,
    x: '72.5%',
    size: 8,
    kind: 'crystal',
    tone: 'frost',
    opacity: 0.21,
    fallSec: 27.0,
    delaySec: -13.1,
    swayPx: 8,
    swaySec: 7.6,
    spinDeg: -14,
    wideOnly: true,
  },
  {
    id: 20,
    x: '85.5%',
    size: 9,
    kind: 'star',
    tone: 'frost',
    opacity: 0.24,
    fallSec: 25.4,
    delaySec: -16.8,
    swayPx: -7,
    swaySec: 7.4,
    spinDeg: -8,
  },
];

/**
 * Six serene stationary starlight flecks rendered under the `reduced` ambient tier, scattered
 * gently across the content backdrop beneath page content (two `wideOnly` flecks hide on mobile).
 */
const REDUCED_FLECKS: readonly StaticFleck[] = [
  { id: 1, x: '5.0%', y: '7%', size: 13, kind: 'star', tone: 'gold', opacity: 0.38 },
  { id: 2, x: '13.0%', y: '28%', size: 11, kind: 'crystal', tone: 'pine', opacity: 0.3, wideOnly: true },
  { id: 3, x: '7.5%', y: '60%', size: 9, kind: 'diamond', tone: 'gold', opacity: 0.28 },
  { id: 4, x: '94.0%', y: '8%', size: 13, kind: 'star', tone: 'gold', opacity: 0.4 },
  { id: 5, x: '87.0%', y: '34%', size: 11, kind: 'crystal', tone: 'pine', opacity: 0.3, wideOnly: true },
  { id: 6, x: '92.5%', y: '64%', size: 9, kind: 'diamond', tone: 'berry', opacity: 0.28 },
];

const readHeroBusy = () => getImageHeroRuntime().phase !== 'gallery-idle';

function ParticleGlyph({ kind }: { kind: ParticleKind }) {
  if (kind === 'diamond') {
    /* Crisp four-point starlight diamond glint: reads sharp in both Light and Dark schemes. */
    return (
      <svg viewBox="0 0 16 16" fill="currentColor" className="block h-full w-full">
        <path d="M8 1 9.45 6.55 15 8 9.45 9.45 8 15 6.55 9.45 1 8 6.55 6.55Z" />
      </svg>
    );
  }
  if (kind === 'star') {
    return (
      <svg viewBox="0 0 16 16" fill="currentColor" className="block h-full w-full">
        <path d="M8 0.6 8.59 6.57 11.11 4.89 9.43 7.41 15.4 8 9.43 8.59 11.11 11.11 8.59 9.43 8 15.4 7.41 9.43 4.89 11.11 6.57 8.59 0.6 8 6.57 7.41 4.89 4.89 7.41 6.57Z" />
      </svg>
    );
  }
  /* Six-fold Nordic geometric snow crystal with fine chevron tips. */
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.35}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="block h-full w-full"
    >
      <path d="M12 2.2v19.6M3.51 7.1l16.98 9.8M20.49 7.1 3.51 16.9" />
      <path d="M9.6 4.7 12 6.8l2.4-2.1M9.6 19.3 12 17.2l2.4 2.1" />
      <path d="M4.5 10.6 7.5 9.4 6.9 6.3M19.5 13.4l-3 1.2.6 3.1" />
      <path d="M17.1 6.3 16.5 9.4l3 1.2M6.9 17.7l.6-3.1-3-1.2" />
    </svg>
  );
}

/**
 * Pure CSS/SVG GPU-composited winter snowfall & starlight backdrop for the `christmas` palette.
 * Mounted as the first child of the content host (`absolute inset-0 z-christmas-ambience`) so it
 * sits directly above `<section>`'s `bg-surface` and strictly beneath `<ScrollArea>` and all page
 * content, spanning the full content canvas clear of the docked sidebar and app bar while avoiding
 * `<canvas>` completely so it never collides with `/about`'s shader canvas or consumes main-thread
 * rAF frames during Hero flights.
 */
export default function ChristmasAmbience({ reduced = false }: { reduced?: boolean }) {
  const pathname = usePathname();
  const { present, away } = useCompanionPresence();
  const heroBusy = useSyncExternalStore(subscribeImageHeroRuntime, readHeroBusy, () => false);

  const paused = !present || away || heroBusy;
  const suppressed = pathname.startsWith('/admin') || pathname.startsWith('/messages');

  return (
    <div
      aria-hidden="true"
      data-christmas-ambience={reduced ? 'reduced' : 'standard'}
      data-paused={paused ? '' : undefined}
      data-suppressed={suppressed ? '' : undefined}
      className="christmas-ambience pointer-events-none absolute inset-0 z-christmas-ambience overflow-hidden"
    >
      {reduced
        ? REDUCED_FLECKS.map((fleck) => (
            <span
              key={fleck.id}
              data-tone={fleck.tone}
              data-wide={fleck.wideOnly ? '' : undefined}
              className="christmas-fleck"
              style={
                {
                  left: fleck.x,
                  top: fleck.y,
                  width: `${fleck.size}px`,
                  height: `${fleck.size}px`,
                  '--fleck-o': fleck.opacity,
                } as CSSProperties
              }
            >
              <ParticleGlyph kind={fleck.kind} />
            </span>
          ))
        : PARTICLES.map((particle) => (
            <span
              key={particle.id}
              data-tone={particle.tone}
              data-kind={particle.kind}
              data-wide={particle.wideOnly ? '' : undefined}
              className="christmas-flake"
              style={
                {
                  left: particle.x,
                  width: `${particle.size}px`,
                  height: `${particle.size}px`,
                  '--flake-o': particle.opacity,
                  '--fall-dur': `${particle.fallSec}s`,
                  '--fall-delay': `${particle.delaySec}s`,
                  '--sway-x': `${particle.swayPx}px`,
                  '--sway-dur': `${particle.swaySec}s`,
                  '--spin': `${particle.spinDeg}deg`,
                } as CSSProperties
              }
            >
              <span className="christmas-flake-sway">
                <ParticleGlyph kind={particle.kind} />
              </span>
            </span>
          ))}
    </div>
  );
}

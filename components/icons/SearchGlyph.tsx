'use client';

import { useEffect, useId, useRef } from 'react';
import { glyphMotion, scaledMs } from '@/lib/appearance';
import { SHAPE_SPEC, SPRING_MS, springEase } from '@/lib/spring';
import { shapeFor } from '@/lib/springTiming';
import { useGlyphTrigger } from './rowGlyph';
import { SvgIcon, type IconProps } from './SvgIcon';
import { SEARCH_PATH } from './shell';

/** The lens centre, and the glass inside its rim — the only part a glint may cross. */
const LENS = { x: 9.5, y: 9.5, radius: 4.5 };

/** The end of the handle: where a hand holds the magnifier, and what the lift turns about. */
const GRIP = { x: 19.75, y: 19.75 };

/** How far the lens lifts, in degrees — a positive turn about the grip raises it. */
const LIFT = 14;

/** How far into the first leg the second one begins, as a fraction of that leg's duration. */
const FOLLOW_OVERLAP = 0.85;

/** The glint's bar, drawn upright and turned about the lens so it crosses on the handle's own
 *  diagonal. Its travel lives in `app/globals.css`, where the pass is animated. */
const SHEEN = { width: 5, length: 22, angle: 35 };

/** Light, not ink: the bar's own white in both schemes, the same one the wordmark's keyline takes
 *  on the brand bar. It is a flat bar — a hard edge on both sides, no gradient softening it — so the
 *  pass reads as a crisp glint and not as a blur. */
const GLINT = 'var(--md-sys-color-logo-keyline)';

const clamp01 = (value: number) => (value < 0 ? 0 : value > 1 ? 1 : value);

/**
 * The search glyph, in the app bar, in the drawer's 搜索 row and on /search's submit button. A click lifts the magnifier: it
 * turns about the end of its handle, so the lens rises as if a hand raised it to look, and then
 * settles back — two moves on `fastSpatial`, the second starting just before the first has settled
 * so the gesture reads as one. A glint crosses the lens while it is up. In the drawer's row the
 * lift belongs to the row's arrival instead of to the press (`useGlyphTrigger`).
 *
 * A strike landing mid-gesture continues from the angle the glyph is at, so a second one never
 * snaps it back to rest. 减弱 and 关闭 play nothing: the glyph takes its row's style as it is.
 */
export function SearchGlyph(props: IconProps) {
  const glyph = useRef<SVGGElement>(null);
  const sheen = useRef<SVGRectElement>(null);
  /* Two of these can be on the page at once — the app bar's and the drawer's — so the clip takes
     an id of its own. */
  const clip = `search-glyph-lens-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const strikeRef = useRef<() => void>(() => {});
  useGlyphTrigger(strikeRef, glyph);

  useEffect(() => {
    const node = glyph.current;
    const sheenNode = sheen.current;
    if (!node || !sheenNode) return;

    let frame = 0;
    let struckAt = 0;
    let stepMs = 0;
    let ease: (progress: number) => number = (progress) => progress;
    /* The angle the gesture started from, and the last one written. */
    let from = 0;
    let angle = 0;

    const write = (next: number) => {
      angle = next;
      node.setAttribute('transform', `rotate(${next.toFixed(3)} ${GRIP.x} ${GRIP.y})`);
    };

    const tick = (now: number) => {
      frame = 0;
      const elapsed = now - struckAt;
      const followAt = stepMs * FOLLOW_OVERLAP;
      if (elapsed < followAt + stepMs) {
        const lead = ease(clamp01(elapsed / stepMs));
        const follow = ease(clamp01((elapsed - followAt) / stepMs));
        write(from + (LIFT - from) * lead - LIFT * follow);
        frame = requestAnimationFrame(tick);
        return;
      }
      /* Both legs are over: hand the glyph back exactly as the markup draws it. */
      node.removeAttribute('transform');
      angle = 0;
    };

    const strike = () => {
      // Tier and speed are read here, at the moment the motion starts, not when the glyph mounts.
      if (!glyphMotion()) return;
      ease = springEase(SHAPE_SPEC[shapeFor('fastSpatial', 'feedback')]);
      stepMs = scaledMs(SPRING_MS.fastSpatial, 'feedback');
      from = angle;
      struckAt = performance.now();
      if (!frame) frame = requestAnimationFrame(tick);
      /* The glint is a sweep, not a spring, so CSS owns it (`--ease-sweep`, on the lift's own
         clock). A pass can only be replayed by dropping the attribute, letting the style settle
         and putting it back. */
      sheenNode.removeAttribute('data-sweep');
      void sheenNode.getBoundingClientRect();
      sheenNode.setAttribute('data-sweep', '');
    };

    strikeRef.current = strike;
    return () => {
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <SvgIcon {...props}>
      <defs>
        <clipPath id={clip}>
          <circle cx={LENS.x} cy={LENS.y} r={LENS.radius} />
        </clipPath>
      </defs>
      <g ref={glyph}>
        <path d={SEARCH_PATH} />
        {/* The clip sits on a group of its own so the window stays on the lens while the bar
            travels through it. */}
        <g clipPath={`url(#${clip})`}>
          <g transform={`rotate(${SHEEN.angle} ${LENS.x} ${LENS.y})`}>
            <rect
              ref={sheen}
              className="search-glyph-sheen"
              x={LENS.x - SHEEN.width / 2}
              y={LENS.y - SHEEN.length / 2}
              width={SHEEN.width}
              height={SHEEN.length}
              style={{ fill: GLINT }}
            />
          </g>
        </g>
      </g>
    </SvgIcon>
  );
}

'use client';

import { useEffect, useId, useRef } from 'react';
import { HANDOFF_MS } from '@/lib/motionTokens';
import { SPRING_MS, SPRINGS, springEase } from '@/lib/spring';
import { createGlyphClock } from './glyphClock';
import { useGlyphTrigger } from './rowGlyph';
import { SvgIcon, type IconProps } from './SvgIcon';
import { SEARCH_PATH } from './shell';

// Both magnifiers lift about the handle tip. The photograph stays put behind the smaller one.
const SEARCH = { x: 9.5, y: 9.5, radius: 4.5, gripX: 19.75, gripY: 19.75, lift: 11, path: SEARCH_PATH };
const IMAGE_SEARCH = {
  x: 15.5,
  y: 6.5,
  radius: 2.5,
  gripX: 21.71,
  gripY: 12.71,
  lift: 9,
  path: 'M19.3 8.89c.44-.7.7-1.51.7-2.39C20 4.01 17.99 2 15.5 2S11 4.01 11 6.5s2.01 4.5 4.49 4.5c.88 0 1.7-.26 2.39-.7L21 13.42 22.42 12zM15.5 9a2.5 2.5 0 0 1 0-5 2.5 2.5 0 0 1 0 5',
};
const PHOTO =
  'M18 13v7H4V6h5.02c.05-.71.22-1.38.48-2H4c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2v-5zm-1.5 5h-11l2.75-3.53 1.96 2.36 2.75-3.54z';

// Let go at the crest, as the glint crosses the glass, rather than holding the lens
// still for the spring’s entire settling tail. Both rims keep a unit of headroom.
const RELEASE_AT = 2 * HANDOFF_MS;
const lift = springEase(SPRINGS.fastSpatial);

/** The glint's bar, drawn upright and turned about the lens so it crosses on the handle's own
 *  diagonal. Its travel lives in `app/globals.css`, where the pass is animated. */
const SHEEN = { width: 5, length: 22, angle: 35 };

/** Light, not ink: the bar's own white in both schemes, the same one the wordmark's keyline takes
 *  on the brand bar. It is a flat bar — a hard edge on both sides, no gradient softening it — so the
 *  pass reads as a crisp glint and not as a blur. */
const GLINT = 'var(--md-sys-color-logo-keyline)';

/** The same lift on app-bar and search-page clicks, or on arrival in the drawer. */
export function SearchGlyph({ image = false, ...props }: IconProps & { image?: boolean }) {
  const lens = image ? IMAGE_SEARCH : SEARCH;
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

    const clock = createGlyphClock();
    let frame = 0;
    /* The angle the gesture started from, and the last one written. */
    let from = 0;
    let angle = 0;

    const clearSweep = () => sheenNode.removeAttribute('data-sweep');
    const tick = (now: number) => {
      frame = 0;
      const elapsed = clock.read(now);
      if (elapsed >= RELEASE_AT + SPRING_MS.fastSpatial) {
        node.removeAttribute('transform');
        clearSweep();
        angle = 0;
        return;
      }
      const lead = lift(elapsed / SPRING_MS.fastSpatial);
      const release = lift((elapsed - RELEASE_AT) / SPRING_MS.fastSpatial);
      angle = from + (lens.lift - from) * lead - lens.lift * release;
      node.setAttribute('transform', `rotate(${angle.toFixed(3)} ${lens.gripX} ${lens.gripY})`);
      frame = requestAnimationFrame(tick);
    };

    const strike = () => {
      from = angle;
      clock.start(frame !== 0);
      if (!frame) frame = requestAnimationFrame(tick);
      // A second click can lift again without cutting a glint in half or forcing layout.
      sheenNode.setAttribute('data-sweep', '');
    };

    sheenNode.addEventListener('animationend', clearSweep);
    sheenNode.addEventListener('animationcancel', clearSweep);
    strikeRef.current = strike;
    return () => {
      if (frame) cancelAnimationFrame(frame);
      sheenNode.removeEventListener('animationend', clearSweep);
      sheenNode.removeEventListener('animationcancel', clearSweep);
      clearSweep();
      node.removeAttribute('transform');
    };
  }, [lens]);

  return (
    <SvgIcon {...props}>
      <defs>
        <clipPath id={clip}>
          <circle cx={lens.x} cy={lens.y} r={lens.radius} />
        </clipPath>
      </defs>
      {image && <path d={PHOTO} />}
      <g ref={glyph}>
        <path d={lens.path} />
        {/* The clip sits on a group of its own so the window stays on the lens while the bar
            travels through it. */}
        <g clipPath={`url(#${clip})`}>
          <g transform={`translate(${lens.x} ${lens.y}) rotate(${SHEEN.angle}) scale(${lens.radius / SEARCH.radius})`}>
            <rect
              ref={sheen}
              className="search-glyph-sheen"
              x={-SHEEN.width / 2}
              y={-SHEEN.length / 2}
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

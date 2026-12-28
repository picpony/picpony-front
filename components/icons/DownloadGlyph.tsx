'use client';

import { forwardRef, useEffect, useId, useImperativeHandle, useRef } from 'react';
import { glyphMotion } from '@/lib/appearance';
import { SPRING_MS, SPRINGS, springEase } from '@/lib/spring';
import { createGlyphClock } from './glyphClock';
import { SvgIcon, type IconProps } from './SvgIcon';

/** Material's `download`, as the arrow that sinks and the line it sinks past. */
const ARROW = 'M19 9h-4V3H9v6H5l7 7z';
const LINE = 'M5 20h14v-2H5z';

// The tip rests at y=16. As it meets the line at y=18, the next tip enters at y=2.
// One pitch of the reel therefore replaces the arrow without ever losing both.
const LINE_TOP = 18;
const PITCH = 16;
const fall = springEase(SPRINGS.fastSpatial);

/** What the button that owns the glyph asks of it. */
export interface DownloadGlyphHandle {
  /** Play the gesture now. The glyph does not watch the press itself: the button's own state
   *  decides when the download is over, and the glyph is only on screen once it is. */
  strike: () => void;
}

/** The spinner hands the button back on completion. Only that handoff starts the reel. */
export const DownloadGlyph = forwardRef<DownloadGlyphHandle, IconProps>(function DownloadGlyph(props, ref) {
  const reel = useRef<SVGGElement>(null);
  const clip = `download-line-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const strikeRef = useRef<(() => void) | null>(null);
  // Keep a pre-mount strike pending until its first paint, including StrictMode's effect replay.
  const wanted = useRef(false);

  useImperativeHandle(
    ref,
    () => ({
      strike: () => {
        wanted.current = true;
        strikeRef.current?.();
      },
    }),
    [],
  );

  useEffect(() => {
    const node = reel.current;
    if (!node) return;

    const clock = createGlyphClock();
    let frame = 0;
    let offset = 0;
    let from = 0;
    let to = PITCH;

    const reset = () => {
      offset = 0;
      node.removeAttribute('transform');
    };

    const tick = (now: number) => {
      frame = 0;
      wanted.current = false;
      const elapsed = clock.read(now);
      if (elapsed >= SPRING_MS.fastSpatial) {
        reset();
        return;
      }
      // The two paths line up exactly one pitch apart. Wrap only inside the fixed clip.
      offset = (from + (to - from) * fall(elapsed / SPRING_MS.fastSpatial)) % PITCH;
      node.setAttribute('transform', `translate(0 ${offset.toFixed(3)})`);
      frame = requestAnimationFrame(tick);
    };

    const start = () => {
      if (!glyphMotion()) {
        wanted.current = false;
        return;
      }
      from = offset;
      // If the new tip is already past the centre, carry it through the next slot.
      // At most 20 units of travel keeps the rebound inside the two-unit tip clearance.
      to = from >= 12 ? 2 * PITCH : PITCH;
      clock.start(frame !== 0);
      if (!frame) frame = requestAnimationFrame(tick);
    };

    strikeRef.current = start;
    if (wanted.current) start();
    return () => {
      strikeRef.current = null;
      if (frame) cancelAnimationFrame(frame);
      reset();
    };
  }, []);

  return (
    <SvgIcon {...props}>
      <defs>
        <clipPath id={clip}>
          <rect y={LINE_TOP - PITCH} width={24} height={PITCH} />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clip})`}>
        <g ref={reel}>
          <path d={ARROW} />
          <path d={ARROW} transform={`translate(0 ${-PITCH})`} />
        </g>
      </g>
      <path d={LINE} />
    </SvgIcon>
  );
});

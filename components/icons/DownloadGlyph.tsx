'use client';

import { forwardRef, useEffect, useId, useImperativeHandle, useRef } from 'react';
import { glyphMotion, scaledMs } from '@/lib/appearance';
import { SHAPE_SPEC, SPRING_MS, springEase } from '@/lib/spring';
import { shapeFor } from '@/lib/springTiming';
import { SvgIcon, type IconProps } from './SvgIcon';

/** Material's `download`, as the arrow that sinks and the line it sinks past. */
const ARROW = 'M19 9h-4V3H9v6H5l7 7z';
const LINE = 'M5 20h14v-2H5z';

/** Where the line's top edge sits: an arrow below it is gone. */
const LINE_TOP = 18;

/** How far the arrow travels, in units of the 24 box: far enough that the whole arrow is under the
 *  line when the first leg ends, and wholly above the box when the second one begins. */
const DROP = 16;

/** How far into the first leg the second one begins, as a fraction of that leg's duration. */
const FOLLOW_OVERLAP = 0.7;

const clamp01 = (value: number) => (value < 0 ? 0 : value > 1 ? 1 : value);

/** What the button that owns the glyph asks of it. */
export interface DownloadGlyphHandle {
  /** Play the gesture now. The glyph does not watch the press itself: the button's own state
   *  decides when the download is over, and the glyph is only on screen once it is. */
  strike: () => void;
}

/**
 * The 下载原图 button's arrow. While the download is running the button wears its spinner and this
 * glyph is not on screen, so the gesture belongs to the end of that wait: the arrow sinks, and the
 * part of it that passes the line beneath disappears into it; then the arrow comes in from above
 * and flies down into place. Two moves on `fastSpatial`, the second starting 70% of the way
 * through the first, so the two read as one relay rather than two separate gestures.
 *
 * Both arrows are clipped at the line, so a spring's overshoot never shows beneath it, and the
 * arriving arrow starts above the box, where the box's own edge hides it until it comes down. A
 * strike landing mid-gesture continues from where each arrow is. 减弱 and 关闭 play nothing.
 */
export const DownloadGlyph = forwardRef<DownloadGlyphHandle, IconProps>(function DownloadGlyph(props, ref) {
  const sinking = useRef<SVGPathElement>(null);
  const arriving = useRef<SVGPathElement>(null);
  const clip = `download-line-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const strikeRef = useRef<() => void>(() => {});
  /* A strike asked for while this glyph's effects were still being mounted. React's dev
     double-invoke of a fresh mount cancels the frame such a strike scheduled, so the mount that
     follows it starts the gesture instead. */
  const wanted = useRef(false);

  useImperativeHandle(ref, () => ({ strike: () => strikeRef.current() }), []);

  useEffect(() => {
    const out = sinking.current;
    const into = arriving.current;
    if (!out || !into) return;

    let frame = 0;
    let struckAt = 0;
    let stepMs = 0;
    let ease: (progress: number) => number = (progress) => progress;
    /* How far each arrow has travelled, 0..1, and where this gesture picked them up. */
    let sunk = 0;
    let arrived = 0;
    let sunkFrom = 0;
    let arrivedFrom = 0;

    const write = () => {
      out.setAttribute('transform', `translate(0 ${(DROP * sunk).toFixed(3)})`);
      into.setAttribute('transform', `translate(0 ${(-DROP * (1 - arrived)).toFixed(3)})`);
    };

    const tick = (now: number) => {
      frame = 0;
      const elapsed = now - struckAt;
      const followAt = stepMs * FOLLOW_OVERLAP;
      let running = false;
      if (elapsed < stepMs) {
        sunk = sunkFrom + (1 - sunkFrom) * ease(clamp01(elapsed / stepMs));
        running = true;
      } else {
        sunk = 1;
      }
      if (elapsed >= followAt) {
        if (elapsed < followAt + stepMs) {
          arrived = arrivedFrom + (1 - arrivedFrom) * ease(clamp01((elapsed - followAt) / stepMs));
          running = true;
        } else {
          arrived = 1;
        }
      }
      if (running) {
        write();
        frame = requestAnimationFrame(tick);
        return;
      }
      /* Both legs are over: the arrow that arrived stands exactly where the sunk one rests, so
         handing the glyph back to the markup is not visible. */
      sunk = 0;
      arrived = 0;
      write();
    };

    const start = () => {
      // Tier and speed are read here, at the moment the motion starts, not when the glyph mounts.
      if (!glyphMotion()) return;
      ease = springEase(SHAPE_SPEC[shapeFor('fastSpatial', 'feedback')]);
      stepMs = scaledMs(SPRING_MS.fastSpatial, 'feedback');
      if (!frame) {
        sunk = 0;
        arrived = 0;
      }
      sunkFrom = sunk;
      arrivedFrom = arrived;
      struckAt = performance.now();
      if (!frame) frame = requestAnimationFrame(tick);
    };

    const strike = () => {
      wanted.current = true;
      start();
    };

    strikeRef.current = strike;
    if (wanted.current) {
      wanted.current = false;
      start();
    }
    return () => {
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
    };
  }, []);

  return (
    <SvgIcon {...props}>
      <defs>
        <clipPath id={clip}>
          <rect x={0} y={0} width={24} height={LINE_TOP} />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clip})`}>
        <path ref={sinking} d={ARROW} />
        <path ref={arriving} d={ARROW} transform={`translate(0 ${-DROP})`} />
      </g>
      <path d={LINE} />
    </SvgIcon>
  );
});

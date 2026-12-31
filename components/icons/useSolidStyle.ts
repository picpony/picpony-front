'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { glyphMotion } from '@/lib/appearance';
import { SPRINGS, SPRING_MS, springEase } from '@/lib/spring';
import { createGlyphClock } from './glyphClock';

const fadeEase = springEase(SPRINGS.defaultEffects);

/** A row owns the resting style. Let its arrival finish before fading back to the outline.
 * Re-entering during a fade reverses the two layers from their actual mix, not from a fully
 * opaque solid or from the beginning of a new radial fill. See docs/motion.md#controls-and-feedback.
 * `holdOutline` keeps the outline fully opaque and fades only the solid layer, so a button that
 * plays the fill as feedback never dims as a whole while it returns to its resting style. */
export function useSolidStyle(
  filled: boolean,
  resetFill: () => void,
  setRest?: (open: boolean) => void,
  onFade?: (amount: number) => void,
  holdOutline = false,
) {
  const outlined = useRef<SVGGElement>(null);
  const solidLayer = useRef<SVGGElement>(null);
  const [solid, setSolid] = useState(filled);
  const solidNow = useRef(filled);
  const wanted = useRef(filled);
  const busy = useRef(false);
  const frame = useRef(0);
  const amount = useRef(filled ? 1 : 0);
  const reset = useRef(resetFill);
  const rest = useRef(setRest);
  const pose = useRef(onFade);
  useLayoutEffect(() => {
    reset.current = resetFill;
    rest.current = setRest;
    pose.current = onFade;
    // A completed arrival can commit its solid clip after the departure has already
    // started. Keep the fading outline exposed across that React commit.
    if (frame.current) {
      setRest?.(true);
      onFade?.(amount.current);
    }
  });

  const show = useCallback((next: boolean) => {
    solidNow.current = next;
    amount.current = next ? 1 : 0;
    setSolid(next);
  }, []);

  const clear = useCallback(() => {
    outlined.current?.removeAttribute('opacity');
    solidLayer.current?.removeAttribute('opacity');
  }, []);

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const fadeTo = useCallback(
    (next: boolean) => {
      const from = amount.current;
      const to = next ? 1 : 0;
      if (frame.current) cancelAnimationFrame(frame.current);
      const finish = () => {
        frame.current = 0;
        // Turning motion off can complete the reveal and leave the row in the same frame.
        // React batches true → false into no change; close the imperative clip ourselves.
        if (!next) reset.current();
        rest.current?.(!next);
        pose.current?.(to);
        show(next);
        clear();
      };
      if (!glyphMotion() || outlined.current?.closest('[inert]') || from === to) {
        finish();
        return;
      }
      // The moving fill has finished; unclip the outline beneath it for the crossfade.
      rest.current?.(true);
      const clock = createGlyphClock();
      clock.start(true);
      const paint = (mix: number) => {
        amount.current = mix;
        if (!holdOutline) outlined.current?.setAttribute('opacity', (1 - mix).toFixed(3));
        solidLayer.current?.setAttribute('opacity', mix.toFixed(3));
        pose.current?.(mix);
      };
      paint(from);
      const step = (now: number) => {
        const progress = clock.read(now) / SPRING_MS.defaultEffects;
        if (progress >= 1) {
          finish();
          return;
        }
        paint(from + (to - from) * fadeEase(progress));
        frame.current = requestAnimationFrame(step);
      };
      frame.current = requestAnimationFrame(step);
    },
    [clear, holdOutline, show],
  );

  useEffect(() => {
    wanted.current = filled;
    if (busy.current) return;
    if (frame.current || (!filled && solidNow.current)) fadeTo(filled);
    else if (filled !== solidNow.current) show(filled);
  }, [filled, fadeTo, show]);

  const begin = useCallback(() => {
    // The prop effect above will turn a fading glyph back towards the requested style.
    if (frame.current) return false;
    busy.current = true;
    return true;
  }, []);

  const markSolid = useCallback(() => show(true), [show]);
  const settle = useCallback(() => {
    busy.current = false;
    if (wanted.current) show(true);
    else if (solidNow.current) fadeTo(false);
  }, [fadeTo, show]);

  return { outlined, solidLayer, solid, solidNow, begin, markSolid, settle };
}

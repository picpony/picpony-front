'use client';

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { glyphMotion, scaledMs } from '@/lib/appearance';
import { SHAPE_SPEC, SPRING_MS, springEase } from '@/lib/spring';
import { shapeFor } from '@/lib/springTiming';
import { clamp01 } from '@/lib/utils';

/**
 * The solid ↔ outlined style the drawer's glyphs share.
 *
 * The row asks for one through `filled`, and a click fills the glyph in — the caller's own gesture.
 * The row leaving takes the solid back out by fading it: the solid layer's opacity goes to nothing
 * while the outlined layer's comes up underneath it, so a glyph never cuts from one style to the
 * other.
 *
 * A gesture owns the style while it runs — `begin` marks one, `settle` ends it and hands the style
 * back to the row — which is what lets a fill finish before the solid fades out. `setRest` opens
 * the window the outlined layer is drawn through, for the glyphs whose outline is hidden wherever
 * the fill has reached; it is called with `true` when a fade begins and `false` when one is cut
 * short. `onFade` is handed the solid amount on every frame of a fade, for the glyphs whose two
 * styles differ in more than the fill — so nothing snaps when the fade hands the markup back.
 *
 * At 减弱 and 关闭 there is no fade either (`glyphMotion`): the solid is dropped in one commit and
 * the markup's own style is the row's, as it would be on first paint.
 */
export function useSolidStyle(
  filled: boolean,
  outlined: RefObject<SVGGElement | null>,
  solidLayer: RefObject<SVGGElement | null>,
  setRest?: (open: boolean) => void,
  onFade?: (amount: number) => void,
) {
  const [solid, setSolid] = useState(filled);
  /** The style the markup is rendering, which the row's own state may be ahead of. */
  const solidNow = useRef(filled);
  const wanted = useRef(filled);
  const busy = useRef(false);
  const fading = useRef(false);
  const frame = useRef(0);
  const fadeAt = useRef(0);
  const fadeMs = useRef(0);
  const fadeEase = useRef<(progress: number) => number>((progress) => progress);
  const rest = useRef(setRest);
  rest.current = setRest;
  const pose = useRef(onFade);
  pose.current = onFade;

  const show = useCallback((next: boolean) => {
    solidNow.current = next;
    setSolid(next);
  }, []);

  /** Both layers at the opacity the markup draws them at. */
  const clear = useCallback(() => {
    outlined.current?.removeAttribute('opacity');
    solidLayer.current?.removeAttribute('opacity');
  }, [outlined, solidLayer]);

  /** `amount` of the solid layer, and what is left of it for the outlined one under it. */
  const cross = useCallback(
    (amount: number) => {
      outlined.current?.setAttribute('opacity', (1 - amount).toFixed(3));
      solidLayer.current?.setAttribute('opacity', amount.toFixed(3));
    },
    [outlined, solidLayer],
  );

  const stop = useCallback(() => {
    if (frame.current) cancelAnimationFrame(frame.current);
    frame.current = 0;
    fading.current = false;
  }, []);

  const fadeOut = useCallback(() => {
    if (fading.current || !solidNow.current) return;
    if (!glyphMotion()) {
      /* 减弱 and 关闭 carry no gesture and no fade, so the style is the row's at once. */
      show(false);
      return;
    }
    fading.current = true;
    fadeAt.current = performance.now();
    fadeMs.current = scaledMs(SPRING_MS.defaultEffects, 'feedback');
    fadeEase.current = springEase(SHAPE_SPEC[shapeFor('defaultEffects', 'feedback')]);
    /* The outlined layer is hidden wherever the fill has reached, so its window is opened
       everywhere before it comes up — and it starts at nothing, so nothing pops. */
    rest.current?.(true);
    cross(1);
    pose.current?.(1);
    frame.current = requestAnimationFrame(function step(now: number) {
      const progress = clamp01((now - fadeAt.current) / fadeMs.current);
      const amount = 1 - fadeEase.current(progress);
      cross(amount);
      pose.current?.(amount);
      if (progress < 1) {
        frame.current = requestAnimationFrame(step);
        return;
      }
      frame.current = 0;
      fading.current = false;
      show(false);
    });
  }, [cross, show]);

  /* A style change puts the geometry back in React's hands, and the layers go back to the opacity
     the markup draws them at — which is only safe once the solid layer's clip has closed. */
  useEffect(() => {
    clear();
  }, [solid, clear]);

  useEffect(() => {
    wanted.current = filled;
    if (busy.current) return;
    if (filled) {
      if (fading.current) {
        stop();
        rest.current?.(false);
        pose.current?.(1);
      }
      clear();
      show(true);
      return;
    }
    fadeOut();
  }, [filled, clear, fadeOut, show, stop]);

  /** A gesture starts: it owns the style until it settles, and a fade still running stops at once. */
  const begin = useCallback(() => {
    busy.current = true;
    if (fading.current) {
      stop();
      rest.current?.(false);
      pose.current?.(1);
    }
    clear();
  }, [clear, stop]);

  /** The caller's fill has reached the whole glyph: the markup is the solid one from here, whatever
   *  the row goes on to ask for. */
  const markSolid = useCallback(() => show(true), [show]);

  /** The gesture is over: the row's own state decides the style. */
  const settle = useCallback(() => {
    busy.current = false;
    if (wanted.current) {
      show(true);
      return;
    }
    fadeOut();
  }, [fadeOut, show]);

  return { solid, solidNow, wanted, begin, markSolid, settle };
}

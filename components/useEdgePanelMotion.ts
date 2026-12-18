'use client';
'use no memo';

import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { motionTier } from '@/lib/appearance';
import { gsap, spring } from '@/lib/motion';
import { useExitAnimation, useMounted } from '@/lib/overlay';
import { SPRING_MS } from '@/lib/spring';

/** Sheet and SidePanel share one transform owner, including a sheet's drag release. */
export function useEdgePanelMotion(axis: 'x' | 'y', isOpen: boolean, onExited?: () => void) {
  const mounted = useMounted();
  // The scrim's DefaultEffects fade outlasts the panel's FastEffects exit.
  const rendering = useExitAnimation(isOpen, SPRING_MS.defaultEffects) && mounted;
  const wasRendering = useRef(rendering);
  useEffect(() => {
    if (wasRendering.current && !rendering) onExited?.();
    wasRendering.current = rendering;
  }, [rendering, onExited]);

  const panelRef = useRef<HTMLDivElement>(null);
  const scrimRef = useRef<HTMLDivElement>(null);
  const swipedClosed = useRef(false);
  const stop = useRef<(() => void) | null>(null);

  const cancel = useCallback(() => {
    stop.current?.();
    stop.current = null;
  }, []);

  const settle = useCallback(
    (open: boolean, onSwipeDismiss?: () => void) => {
      cancel();
      const panel = panelRef.current;
      const scrim = scrimRef.current;
      if (!panel || !scrim) return;
      swipedClosed.current = false;
      const onComplete =
        onSwipeDismiss &&
        (() => {
          swipedClosed.current = true;
          onSwipeDismiss();
        });
      const position = { [axis]: open ? 0 : '100%' };
      const opacity = open ? 1 : 0;
      if (motionTier('overlay') === 'off') {
        gsap.set(panel, position);
        gsap.set(scrim, { opacity });
        onComplete?.();
        return;
      }
      const timing = spring(open ? 'defaultSpatial' : 'fastEffects', 'overlay');
      const slide = gsap.to(panel, { ...position, ...timing, onComplete });
      const fade = gsap.to(scrim, { opacity, ...spring('defaultEffects', 'overlay') });
      stop.current = () => {
        slide.kill();
        fade.kill();
      };
    },
    [axis, cancel],
  );

  // Seed only a fresh portal. Kill, never revert: a reversal starts at the painted pose.
  useLayoutEffect(() => {
    if (!rendering || !panelRef.current || !scrimRef.current) return;
    if (motionTier('overlay') !== 'off') {
      gsap.set(panelRef.current, { [axis]: '100%' });
      gsap.set(scrimRef.current, { opacity: 0 });
    }
    return cancel;
  }, [axis, cancel, rendering]);

  useLayoutEffect(() => {
    if (!rendering) return;
    if (isOpen) swipedClosed.current = false;
    // A completed swipe already moved the panel. Let its longer scrim fade finish.
    if (swipedClosed.current) return;
    if (isOpen && motionTier('overlay') !== 'off') {
      // Start the clock on the first drawable frame, after the opening commit.
      cancel();
      const frame = requestAnimationFrame(() => {
        stop.current = null;
        settle(true);
      });
      stop.current = () => cancelAnimationFrame(frame);
    } else {
      settle(isOpen);
    }
  }, [cancel, isOpen, rendering, settle]);

  return { rendering, panelRef, scrimRef, cancel, settle };
}

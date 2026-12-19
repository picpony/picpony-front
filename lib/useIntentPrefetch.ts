'use client';

import { useCallback, useEffect, useRef } from 'react';
import { isScrollLikelyActive } from '@/lib/hero/input';

// Reserve speculative reads for a deliberate pause on navigation and paging controls.
const HOVER_MS = 200;
const FOCUS_MS = 250;
// A touch may become a pan; pointercancel drops the scheduled read.
const TOUCH_INTENT_DELAY_MS = 100;

export interface IntentPrefetchHandlers {
  onPointerEnter: () => void;
  onPointerLeave: () => void;
  onFocus: () => void;
  onBlur: () => void;
  onPointerDown: (event?: { pointerType?: string }) => void;
  onPointerCancel: () => void;
}

/**
 * `warm` is called at most once per intent and may run again after a cancel; it is *not* called
 * on unmount cleanup — a link scrolling out of a list is not a decision to fetch. Cancel-on-leave
 * belongs in `onCancel`.
 */
export function useIntentPrefetch(
  warm: (() => void) | null | undefined,
  onCancel?: () => void,
): IntentPrefetchHandlers {
  const timer = useRef(0);
  /* Held in a ref and written from an effect: call sites pass inline arrows, so keying the
     handlers on `warm` would rebuild them every render, and `react-hooks/refs` rejects a
     render-phase write (a render React discards would still have mutated it). */
  const latest = useRef({ warm, onCancel });
  useEffect(() => {
    latest.current = { warm, onCancel };
  }, [warm, onCancel]);

  const cancel = useCallback(() => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = 0;
    latest.current.onCancel?.();
  }, []);

  const schedule = useCallback((delay: number) => {
    if (timer.current || !latest.current.warm || isScrollLikelyActive()) return;
    timer.current = window.setTimeout(() => {
      timer.current = 0;
      /* Re-checked on fire, not only on schedule: a scroll that starts inside the delay is
         exactly the case the gate is for. */
      if (!isScrollLikelyActive()) latest.current.warm?.();
    }, delay);
  }, []);

  const now = useCallback(() => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = 0;
    latest.current.warm?.();
  }, []);

  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    [],
  );

  return {
    onPointerEnter: () => schedule(HOVER_MS),
    onPointerLeave: cancel,
    onFocus: () => schedule(FOCUS_MS),
    onBlur: cancel,
    onPointerDown: (event) => {
      if (event?.pointerType === 'touch') {
        // Touch may dispatch pointerenter before pointerdown. Replace its hover timer.
        window.clearTimeout(timer.current);
        timer.current = 0;
        schedule(TOUCH_INTENT_DELAY_MS);
      } else now();
    },
    onPointerCancel: cancel,
  };
}

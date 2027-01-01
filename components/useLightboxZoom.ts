'use client';

import { useRef, type HTMLAttributes } from 'react';
import type { ZoomRef } from 'yet-another-react-lightbox';
import { TOUCH_SLOP_PX } from '@/lib/ripple';

const ZOOM_STEP = 1.5;
const MAX_TAP_MS = 300;
const TOUCH = { slop: TOUCH_SLOP_PX, interval: 300 };
const MOUSE = { slop: 4, interval: 500 };

function distance(a: PointerEvent, b: PointerEvent) {
  return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
}

function stillTapping(start: PointerEvent, event: PointerEvent) {
  const { slop } = start.pointerType === 'touch' ? TOUCH : MOUSE;
  return (
    start.pointerId === event.pointerId &&
    start.target === event.target &&
    event.timeStamp - start.timeStamp <= MAX_TAP_MS &&
    distance(start, event) <= slop
  );
}

function isDoubleTap(first: PointerEvent, second: PointerEvent) {
  const { slop, interval } = first.pointerType === 'touch' ? TOUCH : MOUSE;
  return (
    first.pointerType === second.pointerType &&
    first.target === second.target &&
    second.timeStamp - first.timeStamp <= interval &&
    distance(first, second) <= 2 * slop
  );
}

// YARL pairs pointerdowns, before either a second drag or a pinch can be ruled out.
// Observe complete taps in capture without taking pan, swipe or pinch away from Zoom.
export function useLightboxZoom() {
  const ref = useRef<ZoomRef>(null);
  const press = useRef<PointerEvent | null>(null);
  const lastTap = useRef<PointerEvent | null>(null);

  function reset() {
    press.current = null;
    lastTap.current = null;
  }

  const gestures: HTMLAttributes<HTMLDivElement> = {
    onPointerDownCapture({ nativeEvent: event }) {
      if (press.current || !event.isPrimary || event.button !== 0 || !(event.target instanceof HTMLImageElement)) {
        reset();
        return;
      }
      press.current = event;
    },
    onPointerMoveCapture({ nativeEvent: event }) {
      // Extra mouse buttons produce pointermove, not another pointerdown.
      if (press.current && (event.buttons !== 1 || !stillTapping(press.current, event))) reset();
    },
    onPointerUpCapture({ nativeEvent: event, currentTarget }) {
      const start = press.current;
      const previous = lastTap.current;
      reset();
      if (!start || event.button !== 0 || !stillTapping(start, event)) return;
      if (!previous || !isDoubleTap(previous, event)) {
        lastTap.current = event;
        return;
      }

      const zoom = ref.current;
      if (!zoom || zoom.disabled || zoom.maxZoom <= 1) return;
      const target = zoom.zoom >= zoom.maxZoom ? zoom.minZoom : zoom.zoom * ZOOM_STEP;
      const { left, top, width, height } = currentTarget.getBoundingClientRect();
      zoom.changeZoom(target, false, event.clientX - left - width / 2, event.clientY - top - height / 2);
    },
    onPointerCancelCapture: reset,
    onPointerLeave() {
      // Touch also leaves after a successful pointerup.
      if (press.current) reset();
    },
    onWheelCapture: reset,
    onKeyDownCapture: reset,
  };

  return {
    zoom: {
      ref,
      maxZoomPixelRatio: 3,
      zoomInMultiplier: ZOOM_STEP,
      scrollToZoom: true,
      doubleClickDelay: 0,
      doubleTapDelay: 0,
    },
    gestures,
    reset,
  };
}

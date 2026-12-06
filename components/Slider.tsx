'use client';

import { useEffect, useId, useRef, type InputHTMLAttributes, type PointerEvent } from 'react';
import { cn, clamp01 } from '@/lib/utils';
import {
  SLIDER_INPUT,
  SLIDER_INPUT_COMPACT,
  SliderHandle,
  SliderPaint,
  SliderRail,
  SliderTrack,
  type SliderSize,
} from '@/components/slider/paint';
import { DISCRETE_STEP_FRACTION } from '@/components/slider/spring';
import { useSliderPaint } from '@/components/slider/useSliderPaint';

interface SliderProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'onChange' | 'size'> {
  value: number;
  onValueChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  /** Render M3 Expressive 4dp stop indicators for discrete stepped sliders. */
  ticks?: boolean;
  /** Compact dense-chrome geometry (12dp track, 28dp handle) for narrow rails like the sidebar. */
  size?: SliderSize;
  /** Required — a bare track has nothing to name it. */
  'aria-label': string;
  /** The meaning of the current value, instead of a bare number. */
  valueText?: (value: number) => string;
  className?: string;
}

const MAX_DISCRETE_TICKS = 12;
const DRAG_SLOP_PX = 2;

function discreteTicks(min: number, max: number, step: number): { active: number[]; inactive: number[] } | null {
  if (!(step > 0 && max > min)) return null;
  const intervals = Math.round((max - min) / step);
  if (intervals < 1 || intervals > MAX_DISCRETE_TICKS) return null;
  if (Math.abs(min + intervals * step - max) > step * 1e-6) return null;
  const active: number[] = [];
  const inactive: number[] = [];
  for (let i = 0; i <= intervals; i += 1) {
    const position = i / intervals;
    if (i < intervals) active.push(position);
    if (i > 0) inactive.push(position);
  }
  return { active, inactive };
}

/**
 * Native range semantics with M3 Expressive paint. Press/focus changes only the
 * handle's ink; its layout and the native grab target stay fixed. Track clicks
 * spring on `fastSpatial`, drags glide without bounce (1-frame rAF on continuous
 * rails, critically damped `defaultEffects` across discrete stops), and
 * keyboard/external updates stay immediate.
 * Geometry, source references and motion: docs/design/layout.md#slider.
 */
export default function Slider({
  value,
  onValueChange,
  min = 0,
  max = 100,
  step = 1,
  disabled = false,
  ticks = false,
  size = 'default',
  valueText,
  className = '',
  id,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onLostPointerCapture,
  onKeyDown,
  onBlur,
  'aria-label': ariaLabel,
  ...rest
}: SliderProps) {
  const generatedId = useId();
  const pointer = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
  const recentRelease = useRef(false);
  const releaseTimer = useRef<number | null>(null);
  const fraction = max > min ? clamp01((value - min) / (max - min)) : 0;
  const stopTicks = ticks ? discreteTicks(min, max, step) : null;
  const isDiscrete = Boolean(stopTicks) || (max > min && step > 0 && step / (max - min) >= DISCRETE_STEP_FRACTION);
  const { railRef, positionRef, activeRef, inactiveRef, armMotion, disarmMotion, cancelMotion, pose } = useSliderPaint(
    fraction,
    disabled,
    undefined,
    size,
  );

  function clearRecentRelease() {
    recentRelease.current = false;
    if (releaseTimer.current !== null) {
      window.clearTimeout(releaseTimer.current);
      releaseTimer.current = null;
    }
  }

  useEffect(() => clearRecentRelease, []);

  function endPointer(event: PointerEvent<HTMLInputElement>, cancel: boolean) {
    if (pointer.current?.id !== event.pointerId) return;
    pointer.current = null;
    if (cancel) {
      clearRecentRelease();
      cancelMotion();
      return;
    }
    // Keep pointer attribution across a same-turn post-pointerup `input` dispatch (touch tap in WebKit),
    // then clear any unconsumed arm if the parent declined the update.
    clearRecentRelease();
    recentRelease.current = true;
    releaseTimer.current = window.setTimeout(() => {
      recentRelease.current = false;
      releaseTimer.current = null;
      disarmMotion();
    }, 0);
  }

  return (
    <div
      data-slider=""
      className={cn(
        'relative flex w-full min-w-0 select-none items-center',
        size === 'compact' ? 'h-9 pointer-coarse:h-12' : 'h-12',
        disabled && 'disabled-content',
        className,
      )}
    >
      <input
        {...rest}
        id={id ?? generatedId}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-valuetext={valueText?.(value)}
        onChange={(event) => {
          const next = Number(event.target.value);
          if (!disabled && next !== value && (pointer.current !== null || recentRelease.current)) {
            const dragging = Boolean(pointer.current?.moved);
            armMotion(dragging ? (isDiscrete ? 'drag-snap' : 'drag') : 'jump');
          }
          onValueChange(next);
        }}
        onPointerDown={(event) => {
          onPointerDown?.(event);
          if (event.defaultPrevented || disabled || !event.isPrimary || event.button !== 0) return;
          clearRecentRelease();
          pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const held = pointer.current;
          if (
            held &&
            held.id === event.pointerId &&
            !held.moved &&
            (Math.abs(event.clientX - held.x) >= DRAG_SLOP_PX || Math.abs(event.clientY - held.y) >= DRAG_SLOP_PX)
          ) {
            held.moved = true;
          }
          onPointerMove?.(event);
        }}
        onPointerUp={(event) => {
          endPointer(event, false);
          onPointerUp?.(event);
        }}
        onPointerCancel={(event) => {
          endPointer(event, true);
          onPointerCancel?.(event);
        }}
        onLostPointerCapture={(event) => {
          endPointer(event, true);
          onLostPointerCapture?.(event);
        }}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          if (!event.defaultPrevented && /^(Arrow(Left|Right|Up|Down)|Home|End|PageUp|PageDown)$/.test(event.key)) {
            clearRecentRelease();
            cancelMotion();
          }
        }}
        onBlur={(event) => {
          pointer.current = null;
          clearRecentRelease();
          cancelMotion();
          onBlur?.(event);
        }}
        className={cn(
          size === 'compact' ? SLIDER_INPUT_COMPACT : SLIDER_INPUT,
          disabled ? 'cursor-not-allowed' : 'cursor-pointer',
        )}
      />
      <SliderPaint nativeFeedback disabled={disabled}>
        {/* Keep the translated paint clipped without clipping the native input's hit region. */}
        <SliderRail ref={railRef} size={size}>
          <SliderTrack ref={activeRef} part="active" clip={pose.active} ticks={stopTicks?.active} size={size} />
          <SliderTrack
            ref={inactiveRef}
            part="inactive"
            clip={pose.inactive}
            stopIndicator={!stopTicks}
            ticks={stopTicks?.inactive}
            size={size}
          />
          <SliderHandle ref={positionRef} transform={pose.transform} size={size} />
        </SliderRail>
      </SliderPaint>
    </div>
  );
}

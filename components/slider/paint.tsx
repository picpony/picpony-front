import type { ComponentProps, Ref } from 'react';
import { cn } from '@/lib/utils';

export type SliderSize = 'default' | 'compact';

// Shared native hit geometry and M3 paint: docs/design/layout.md#slider.
export const SLIDER_INPUT =
  'peer absolute inset-0 z-10 h-full w-full appearance-none rounded-full bg-transparent focus-visible:outline-hidden ' +
  '[touch-action:pan-y_pinch-zoom] ' +
  '[&::-webkit-slider-thumb]:size-11 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:opacity-0 ' +
  '[&::-moz-range-thumb]:size-11 [&::-moz-range-thumb]:appearance-none [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:opacity-0';

export const SLIDER_INPUT_COMPACT =
  'peer absolute inset-0 z-10 h-full w-full appearance-none rounded-full bg-transparent focus-visible:outline-hidden ' +
  '[touch-action:pan-y_pinch-zoom] ' +
  '[&::-webkit-slider-thumb]:h-9 [&::-webkit-slider-thumb]:w-9 pointer-coarse:[&::-webkit-slider-thumb]:h-12 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:opacity-0 ' +
  '[&::-moz-range-thumb]:h-9 [&::-moz-range-thumb]:w-9 pointer-coarse:[&::-moz-range-thumb]:h-12 [&::-moz-range-thumb]:appearance-none [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:opacity-0';

function trackMetrics(size: SliderSize) {
  return size === 'compact'
    ? { gap: '0.375rem', outerRadius: '0.375rem' }
    : { gap: '0.5rem', outerRadius: 'var(--radius-sm)' };
}

function beforeHandle(fraction: number, size: SliderSize) {
  const { gap, outerRadius } = trackMetrics(size);
  return `inset(0 calc(${(1 - fraction) * 100}% + ${gap}) 0 0 round ${outerRadius} 0.125rem 0.125rem ${outerRadius})`;
}

function afterHandle(fraction: number, size: SliderSize) {
  const { gap, outerRadius } = trackMetrics(size);
  return `inset(0 0 0 calc(${fraction * 100}% + ${gap}) round 0.125rem ${outerRadius} ${outerRadius} 0.125rem)`;
}

/** The fixed handle box keeps its gap even while the ink narrows or a spring overshoots. */
export function sliderPose(fraction: number, endFraction?: number, size: SliderSize = 'default') {
  const { gap } = trackMetrics(size);
  return {
    transform: `translateX(${fraction * 100}%)`,
    endTransform: `translateX(${(endFraction ?? fraction) * 100}%)`,
    inactiveStart: beforeHandle(fraction, size),
    active:
      endFraction === undefined
        ? beforeHandle(fraction, size)
        : `inset(0 calc(${(1 - endFraction) * 100}% + ${gap}) 0 calc(${fraction * 100}% + ${gap}) round 0.125rem)`,
    inactive: afterHandle(endFraction ?? fraction, size),
  };
}

export function SliderPaint({
  children,
  nativeFeedback = false,
  disabled = false,
}: {
  children: ComponentProps<'div'>['children'];
  nativeFeedback?: boolean;
  disabled?: boolean;
}) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        'pointer-events-none absolute inset-0 flex items-center overflow-x-clip',
        nativeFeedback &&
          'peer-focus-visible:[&_[data-slider-thumb]]:ring-2 peer-focus-visible:[&_[data-slider-thumb]]:focus-ring peer-focus-visible:[&_[data-slider-thumb]]:forced-colors:outline-solid peer-focus-visible:[&_[data-slider-thumb]]:forced-colors:outline-2 peer-focus-visible:[&_[data-slider-thumb]]:forced-colors:outline-offset-2 peer-focus-visible:[&_[data-slider-thumb]]:forced-colors:outline-[color:Highlight]',
        nativeFeedback &&
          !disabled &&
          'peer-active:[&_[data-slider-ink]]:scale-x-50 peer-focus-visible:[&_[data-slider-ink]]:scale-x-50',
      )}
    >
      {children}
    </div>
  );
}

export function SliderRail({
  children,
  ref,
  size = 'default',
}: {
  children: ComponentProps<'div'>['children'];
  ref: Ref<HTMLDivElement>;
  size?: SliderSize;
}) {
  return (
    <div
      ref={ref}
      data-slider-rail=""
      className={cn(
        'absolute flex items-center',
        size === 'compact' ? 'inset-x-4.5 h-9 pointer-coarse:h-12' : 'inset-x-5.5 h-11',
      )}
    >
      {children}
    </div>
  );
}

export function SliderTrack({
  ref,
  clip,
  part,
  stopIndicator = false,
  ticks,
  size = 'default',
}: {
  ref: Ref<HTMLSpanElement>;
  clip: string;
  part: 'active' | 'inactive' | 'inactive-start';
  stopIndicator?: boolean | 'start' | 'end';
  /** Normalized stop positions in `[0, 1]` for discrete M3 Expressive sliders. */
  ticks?: readonly number[];
  size?: SliderSize;
}) {
  const compact = size === 'compact';
  const stopEdge = stopIndicator === true ? 'end' : stopIndicator || null;
  const active = part === 'active';
  const tickClass = active
    ? 'bg-on-primary-ink forced-color-adjust-none forced-colors:bg-[color:HighlightText]'
    : 'bg-primary-ink forced-mark';
  const startInset = compact ? 'left-1' : 'left-1.5';
  const endInset = compact ? 'right-1' : 'right-1.5';
  return (
    <span
      ref={ref}
      data-slider-track={part}
      className={cn(
        active ? 'bg-primary-ink forced-mark' : 'bg-secondary-container forced-boundary',
        'absolute w-full',
        compact ? 'h-3 rounded-full' : 'h-4 rounded-sm',
      )}
      style={{ clipPath: clip }}
    >
      {ticks
        ? ticks.map((position) => (
            <span
              key={position}
              data-slider-tick=""
              className={cn(
                tickClass,
                'absolute top-1/2 size-1 -translate-y-1/2 rounded-full',
                position <= 0 ? startInset : position >= 1 ? endInset : '-translate-x-1/2',
              )}
              style={position > 0 && position < 1 ? { left: `${position * 100}%` } : undefined}
            />
          ))
        : stopEdge && (
            <span
              data-slider-stop=""
              className={cn(
                'bg-primary-ink forced-mark absolute top-1/2 size-1 -translate-y-1/2 rounded-full',
                stopEdge === 'start' ? startInset : endInset,
              )}
            />
          )}
    </span>
  );
}

export function SliderHandle({
  ref,
  transform,
  handle,
  focused = false,
  pressed = false,
  size = 'default',
}: {
  ref: Ref<HTMLSpanElement>;
  transform: string;
  handle?: 'start' | 'end';
  focused?: boolean;
  pressed?: boolean;
  size?: SliderSize;
}) {
  return (
    <span
      ref={ref}
      data-slider-position=""
      data-slider-handle={handle}
      className="absolute inset-0"
      style={{ transform }}
    >
      <span
        data-slider-thumb=""
        className={cn(
          'absolute left-0 w-1 -translate-x-1/2 rounded-full',
          size === 'compact' ? 'top-1/2 h-7 -translate-y-1/2' : 'h-11',
          focused &&
            'ring-2 focus-ring forced-colors:outline-solid forced-colors:outline-2 forced-colors:outline-offset-2 forced-colors:outline-[color:Highlight]',
        )}
      >
        <span
          data-slider-ink=""
          className={cn(
            'bg-primary-ink transition-transform spring-fast-spatial block size-full rounded-full forced-color-adjust-none forced-colors:bg-[color:CanvasText]',
            (focused || pressed) && 'scale-x-50',
          )}
        />
      </span>
    </span>
  );
}

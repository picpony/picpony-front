'use client';

import {
  forwardRef,
  useRef,
  type ButtonHTMLAttributes,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { MdArrowBack } from '@/components/icons/common';
import IconButton, { iconButtonClasses } from './IconButton';

type DetailBackProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  passive?: boolean;
};

/**
 * Clean touch tap tolerance matching `lib/useHero.ts`, strictly under `Tooltip`'s 500ms long-press
 * threshold so a long press on touch still shows the tooltip instead of navigating back.
 */
const TAP_SLOP_PX = 15;
const TAP_MAX_HOLD_MS = 450;
const TOUCH_CLICK_SWALLOW_MS = 400;

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function eventTimestamp(event: Pick<ReactPointerEvent<HTMLButtonElement>, 'timeStamp'>): number {
  return typeof event.timeStamp === 'number' && event.timeStamp > 0 ? event.timeStamp : nowMs();
}

let cancelPendingClickSwallow: (() => void) | null = null;

/**
 * Consume the trailing synthetic compatibility `click` after a clean touch `pointerup` already
 * triggered Back (~12ms faster on mobile WebView). Capturing on `window` prevents the delayed
 * compatibility click from ghost-clicking content underneath if Back immediately seals or
 * unmounts the overlay; cleared on the first matching click, any fresh `pointerdown`, or 400ms.
 */
function swallowTrailingTouchClick(x: number, y: number) {
  cancelPendingClickSwallow?.();
  cancelPendingClickSwallow = null;
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;

  let active = true;
  let timer: number | null = null;

  const stop = () => {
    if (!active) return;
    active = false;
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
    window.removeEventListener('click', onClick, true);
    window.removeEventListener('pointerdown', onNextPointerDown, true);
    if (cancelPendingClickSwallow === stop) cancelPendingClickSwallow = null;
  };

  const onClick = (event: MouseEvent) => {
    if (!active) return;
    // Preserve keyboard Enter/Space and programmatic `.click()` (`detail === 0`).
    if (event.detail === 0) return;
    if (Math.hypot(event.clientX - x, event.clientY - y) > TAP_SLOP_PX) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    stop();
  };

  const onNextPointerDown = () => {
    stop();
  };

  timer = window.setTimeout(stop, TOUCH_CLICK_SWALLOW_MS);
  window.addEventListener('click', onClick, { capture: true });
  window.addEventListener('pointerdown', onNextPointerDown, { capture: true, passive: true });
  cancelPendingClickSwallow = stop;
}

/**
 * Back affordance for the image detail view, and the app's one pinned back control.
 *
 * **It keeps its distance until it is reached for**: the `quiet` variant (`IconButton`) holds a
 * neutral disc at rest — the page's own material, which reads as part of the page rather than as
 * a control sitting on top of the picture — and only under the pointer does it become what the
 * spec has for a leading navigation action over content: a Material 3 **filled tonal icon
 * button**. It takes the *square* shape there deliberately, because the button is pinned just
 * inside the content section's 12dp corner, where a pill reads as something stuck on top of the
 * frame. This is not a concentric pair (at a 16px inset the arithmetic gives 0, and the gap is
 * too large for the corners to read as one curve inside another) — they are neighbours, and 12dp
 * is the shape table's step for a square icon button.
 *
 * Touch keeps the quiet material and uses the shared icon-button pressed corner. A held press
 * owns that corner for mouse input too, including while the pointer leaves and re-enters.
 *
 * Icon-only is the M3 back affordance; the label survives as the accessible name
 * and the tooltip. The container, state layer and elevation step come from
 * `IconButton`; what is left here is the glyph, the wording and `passive`.
 * Motion is the state layer, the container's own transition and the shared
 * ripple; no bespoke transform.
 *
 * `passive` is the copy that rides along on a hero flight: still clickable, so a
 * tap during the flight still turns it around, but out of the tab order, out of
 * the accessibility tree and without a ripple of its own, because the real one
 * is mounted at the same time. Without this, two focusable 返回图片列表 buttons
 * sit in the tab order for the length of every flight.
 *
 * **It never takes focus either, not even from a press.** A mouse press focused
 * it — a node inside an `aria-hidden` subtree — and when the copy unmounted at
 * the handoff, focus fell to `<body>` (R10-016). The press's default is what
 * moves focus, so the copy cancels it and keeps the click.
 */
const DetailBackLive = forwardRef<HTMLButtonElement, Omit<DetailBackProps, 'passive'>>(function DetailBackLive(
  {
    type = 'button',
    className = '',
    title = '返回图片列表（Esc）',
    tabIndex,
    disabled,
    onClick,
    onMouseDown,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    'aria-label': ariaLabel = '返回图片列表',
    'aria-hidden': ariaHidden,
    ...props
  },
  ref,
) {
  const tapRef = useRef<{ pointerId: number; x: number; y: number; at: number } | null>(null);
  const touchActivatedAtRef = useRef(-Infinity);
  const isDisabled = Boolean(disabled) || props['aria-disabled'] === true || props['aria-disabled'] === 'true';

  const handlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    onPointerDown?.(event);
    if (
      !event.defaultPrevented &&
      !isDisabled &&
      typeof onClick === 'function' &&
      event.pointerType === 'touch' &&
      event.isPrimary &&
      event.button === 0 &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      !event.altKey
    ) {
      tapRef.current = {
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        at: eventTimestamp(event),
      };
    } else {
      tapRef.current = null;
    }
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    onPointerMove?.(event);
    const tap = tapRef.current;
    if (
      tap &&
      tap.pointerId === event.pointerId &&
      Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > TAP_SLOP_PX
    ) {
      tapRef.current = null;
    }
  };

  const handlePointerCancel = (event: ReactPointerEvent<HTMLButtonElement>) => {
    onPointerCancel?.(event);
    if (tapRef.current?.pointerId === event.pointerId) {
      tapRef.current = null;
    }
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    onPointerUp?.(event);
    const tap = tapRef.current;
    tapRef.current = null;
    if (
      tap &&
      tap.pointerId === event.pointerId &&
      event.pointerType === 'touch' &&
      event.isPrimary &&
      event.button === 0 &&
      !event.defaultPrevented &&
      !isDisabled &&
      typeof onClick === 'function' &&
      eventTimestamp(event) - tap.at <= TAP_MAX_HOLD_MS &&
      Math.hypot(event.clientX - tap.x, event.clientY - tap.y) <= TAP_SLOP_PX
    ) {
      touchActivatedAtRef.current = nowMs();
      swallowTrailingTouchClick(event.clientX, event.clientY);
      onClick(event);
    }
  };

  const handleClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (event.detail !== 0 && nowMs() - touchActivatedAtRef.current < TOUCH_CLICK_SWALLOW_MS) {
      touchActivatedAtRef.current = -Infinity;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    onClick?.(event);
  };

  return (
    <IconButton
      ref={ref}
      type={type}
      disabled={disabled}
      {...props}
      onClick={handleClick}
      onMouseDown={onMouseDown}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      /* Deliberately no `shape`: the 12dp corner is a *state* here and the `quiet` variant owns
         it. Naming one at this call site would also suppress the resting disc — the call site's
         corner outranks the shape axis (`HAS_RADIUS`), which is not what a morph wants. */
      variant="quiet"
      size="md"
      icon={<MdArrowBack aria-hidden="true" />}
      title={title}
      tabIndex={tabIndex}
      aria-label={ariaLabel}
      aria-hidden={ariaHidden}
      // Live keeps `inner` so `IconButton`'s 48px `touch-target` pseudo-element is never clipped.
      data-ripple="inner"
      className={className}
    />
  );
});

const DetailBack = forwardRef<HTMLButtonElement, DetailBackProps>(function DetailBack(
  {
    passive = false,
    type = 'button',
    className = '',
    title = '返回图片列表（Esc）',
    tabIndex,
    onMouseDown,
    'aria-label': ariaLabel = '返回图片列表',
    'aria-hidden': ariaHidden,
    ...props
  },
  ref,
) {
  /* Dedicated zero-hook path for the Hero Stage copy: avoids mounting `IconButton` + `useTooltip`
     during synchronous `pointerdown` arming while matching its DOM box and classes identically. */
  if (passive) {
    return (
      <button
        ref={ref}
        type={type}
        tabIndex={-1}
        aria-label={ariaLabel}
        aria-hidden="true"
        className={iconButtonClasses({ variant: 'quiet', size: 'md', className })}
        {...props}
        onMouseDown={(event) => {
          event.preventDefault();
          onMouseDown?.(event);
        }}
      >
        <span data-ripple-host="" aria-hidden="true" />
        <MdArrowBack aria-hidden="true" />
      </button>
    );
  }

  return (
    <DetailBackLive
      ref={ref}
      type={type}
      className={className}
      title={title}
      tabIndex={tabIndex}
      onMouseDown={onMouseDown}
      aria-label={ariaLabel}
      aria-hidden={ariaHidden}
      {...props}
    />
  );
});

DetailBack.displayName = 'DetailBack';

export default DetailBack;

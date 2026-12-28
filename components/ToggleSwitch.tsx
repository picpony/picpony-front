'use client';

import { type ReactNode, useId, useRef, useState } from 'react';
import { startCenteredRipple } from '@/lib/ripple';
import { cn } from '@/lib/utils';

import CheckGlyph from './CheckGlyph';

interface ToggleSwitchProps {
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  label?: string | ReactNode;
  description?: string;
  /**
   * `inline` — switch first, then its label, sized to its content. Right inside
   * a form, where the control is read left to right like a checkbox.
   *
   * `row` — label column first, switch trailing at the far edge, full width.
   * This is the M3 list convention and what a settings row is: label at the left,
   * control at the right, one reading order down the card.
   */
  layout?: 'inline' | 'row';
  /** Needed when `label` is omitted — the wrapping label is then empty. */
  'aria-label'?: string;
}

/* Scale only the disc, never its grid or check. The press fills the track’s
   inner diameter without overshooting it. Travel retains FastSpatial. */
const HANDLE_TRANSITION =
  '[transition:scale_var(--duration-spring-default-effects)_var(--ease-spring-effects),background-color_var(--duration-spring-fast-effects)_var(--ease-spring-effects)]';
/** The check crosses while the handle is still travelling, so it takes the fastest
 *  *effects* spring (ζ1 k3800) rather than a hand-counted 33ms. */
const ICON_TRANSITION = '[transition:opacity_var(--duration-spring-fast-effects)_var(--ease-spring-effects)]';
/** Track and outline recolour together with the handle, on the same short step. */
const TRACK_TRANSITION =
  '[transition:background-color_var(--duration-spring-fast-effects)_var(--ease-spring-effects),border-color_var(--duration-spring-fast-effects)_var(--ease-spring-effects),box-shadow_var(--duration-spring-fast-effects)_var(--ease-spring-effects)]';

/**
 * Material 3 switch, at the spec's own numbers (material-web `md-switch`,
 * token set v0.192):
 *
 * | | |
 * |---|---|
 * | track | 52 × 32, `corner-full`, 2dp `outline` border while unselected |
 * | handle | **16dp** unselected, **24dp** selected, 28dp while pressed |
 * | state layer | 40dp circle centred on the handle |
 * | travel | 20dp, i.e. `track-width − track-height` |
 *
 * The spec's `selected-icon` variant: a check on the selected state, nothing on
 * the unselected one (M3 gives the plain switch an empty handle and lets position
 * and colour say it).
 *
 * The 40dp state layer is wider and taller than the track and is meant to bleed
 * past it — that overhang is what the press reads as. Nothing in the chain may
 * clip it.
 *
 * The fixed 28dp shell docks against the actual inside edge of the border.
 * At fractional zoom the border snaps to whole device pixels; translating
 * from the centre by 10dp can leave a one-pixel gap. The check stays 16dp.
 *
 * The selected check uses `primary` over `on-primary`. A primary-ink outline on the
 * selected track separates even a very pale fill from the row.
 */
export default function ToggleSwitch({
  checked,
  onChange,
  disabled,
  label,
  description,
  layout = 'inline',
  'aria-label': ariaLabel,
}: ToggleSwitchProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const stateLayerRef = useRef<HTMLSpanElement>(null);
  const isRow = layout === 'row';
  const labelId = useId();
  const descriptionId = useId();
  /**
   * The press state, driven by pointer events rather than by CSS `:active` —
   * deliberately, do not simplify. On a touch screen the browser owns `:active`:
   * Chrome delays applying it (so a scroll does not flash every control it passes)
   * and holds it for a minimum period after release. The visible result on a tap
   * was the handle still at its 28dp pressed width *after* it had finished
   * travelling — the grip cue outliving the grip. Off a real `pointerup` the shrink
   * and the travel start in the same frame. `startCenteredRipple` tracks
   * `pointerup`, `pointercancel`, `blur` and touch scroll slop on `window`,
   * matching `Checkbox` and `Radio` across the whole label.
   */
  const [pressed, setPressed] = useState(false);
  const isPressed = pressed && !disabled;

  return (
    <label
      data-ripple-own=""
      onPointerDown={(event) => {
        if (disabled) return;
        startCenteredRipple(
          event.nativeEvent,
          stateLayerRef.current,
          () => Boolean(inputRef.current?.matches(':disabled')),
          setPressed,
        );
      }}
      /* Reversed flex order, not reordered DOM: the switch stays the first
         focusable node in the label so a click on the text still lands on the
         input it labels, while the eye reads label-then-control like every
         other row in the list. */
      className={cn(
        'group/switch flex select-none touch-manipulation',
        isRow ? 'w-full flex-row-reverse items-center justify-between gap-4' : 'items-center gap-3',
        disabled ? 'cursor-not-allowed disabled-content' : 'cursor-pointer',
      )}
    >
      <span className="relative inline-flex shrink-0 items-center">
        {/* The hit target, per the spec: the input itself, stretched over the
            whole control at the 48dp touch size and made transparent.
            Absolutely positioned, so it buys the target without adding row
            height. It must also be the top-most node, which is why the ripple
            is spawned by hand here instead of by `<RippleLayer />`: with the
            input over everything, no press ever lands inside the circle that
            owns the wave. */}
        <input
          ref={inputRef}
          type="checkbox"
          /* `role="switch"`, which a bare checkbox lacks: a screen reader announces
             "on / off" rather than "checked / not checked" — and the difference is
             real, since a switch takes effect the moment it moves. A valid role on
             a checkbox input, so space-bar behaviour and `checked` come free. */
          role="switch"
          className="peer selection-peer absolute top-1/2 left-1/2 z-10 h-12 w-13 -translate-x-1/2 -translate-y-1/2 cursor-[inherit] appearance-none rounded-full focus-visible:outline-hidden"
          checked={checked}
          disabled={disabled}
          /* Only when the caller gives one. An `aria-label` *overrides* the
             accessible name the wrapping `<label>` already provides — so a
             fallback here would rename labelled switches to a generic word. */
          aria-label={ariaLabel}
          /* The name is the label text alone; the supporting line is a description.
             Both sat inside the wrapping `<label>`, so the whole sentence under the
             title was read as the switch's name. The wrapping label still makes the
             whole row the click target. */
          aria-labelledby={!ariaLabel && label ? labelId : undefined}
          aria-describedby={description ? descriptionId : undefined}
          onChange={(e) => onChange(e.target.checked)}
        />
        {/* Track */}
        {/* Under forced colors the track, handle and check are all painted marks the
            mode would flatten; the selected track takes the system highlight and the
            parts on it the highlight's own ink. Focus draws around the visible 32×52 track. */}
        <span
          aria-hidden="true"
          data-switch-track={checked ? 'checked' : 'unchecked'}
          data-selection-host=""
          className={`relative block h-8 w-13 rounded-full border-2 peer-focus-visible:ring-2 peer-focus-visible:focus-ring forced-colors:peer-focus-visible:outline-solid forced-colors:peer-focus-visible:outline-2 forced-colors:peer-focus-visible:outline-offset-2 forced-colors:peer-focus-visible:outline-[color:Highlight] ${TRACK_TRANSITION} ${
            checked
              ? 'border-primary-ink bg-primary forced-mark forced-colors:border-[color:Highlight]'
              : 'border-outline bg-surface-container-highest'
          }`}
        >
          {/* The shell moves the centred ripple, disc and check together. */}
          <span
            className={`absolute inset-y-0 flex w-7 items-center justify-center spring-fast-spatial transition-[left] ${
              checked ? 'left-[calc(100%_-_--spacing(7))]' : 'left-0'
            }`}
          >
            {/* State layer: the 40dp circle that clips the centred wave (matching `Checkbox` and
                `Radio`, pointer-events-none so the 4px overhang never fires a delegated ripple). */}
            <span
              ref={stateLayerRef}
              data-switch-state={checked ? 'checked' : 'unchecked'}
              className={`ripple-primary pointer-events-none relative isolate grid size-10 shrink-0 place-items-center overflow-hidden rounded-full ${
                checked ? 'text-primary-ink' : 'text-on-surface'
              }`}
            >
              {/* The tint is its own node rather than the `state-layer` utility:
                  that utility keys on the element's own `:hover`, but a switch
                  lights up from a hover anywhere on the control while the layer
                  itself only covers the part around the handle. */}
              {/* `group-*` rather than plain states, and gated on `disabled`:
                  this hand-rolled twin of the `state-layer` utility has to gate
                  itself on `:disabled` by hand, or a disabled switch keeps
                  lighting its hover layer. */}
              <span
                data-selection-tint=""
                className={`absolute inset-0 rounded-full bg-current opacity-[var(--selection-focus-opacity,0)] transition-opacity spring-fast-effects ${
                  disabled
                    ? ''
                    : 'group-hover/switch:opacity-[var(--selection-focus-opacity,var(--md-sys-state-hover-opacity))] no-motion:group-active/switch:opacity-[var(--md-sys-state-pressed-opacity)]'
                }`}
              />

              <span
                data-switch-handle={checked ? 'checked' : 'unchecked'}
                className={cn(
                  'absolute inset-0 z-10 m-auto size-7 rounded-full forced-color-adjust-none',
                  HANDLE_TRANSITION,
                  isPressed ? '[scale:1]' : checked ? '[scale:calc(6/7)]' : '[scale:calc(4/7)]',
                  checked ? 'bg-on-primary' : 'bg-outline',
                  !checked && !disabled && 'group-hover/switch:bg-on-surface-variant',
                  checked ? 'forced-colors:bg-[color:HighlightText]' : 'forced-colors:bg-[color:CanvasText]',
                )}
              />
              <CheckGlyph
                className={`switch-check absolute inset-0 z-10 m-auto size-4 text-primary forced-color-adjust-none forced-colors:text-[color:Highlight] ${ICON_TRANSITION} ${
                  checked ? 'opacity-100' : 'opacity-0'
                }`}
              />
            </span>
          </span>
        </span>
      </span>
      {label && (
        <div className={cn('min-w-0', isRow && 'flex-1')}>
          {/* No ink prop: if a label ever needs a semantic it takes a `tone`
              union like `Radio` does, not an arbitrary string. A block, so the line box
              is the label role's own: inline, it sat in the div's inherited body line,
              and a switch row came out 73px beside every other 72px two-line row. */}
          <span id={labelId} className="block text-label-l text-on-surface">
            {label}
          </span>
          {/* `on-surface-variant`, the supporting-text ink role — not `outline`,
              which is a *boundary* role for rules and field borders. */}
          {description && (
            <p id={descriptionId} className="text-body-s text-on-surface-variant mt-0.5">
              {description}
            </p>
          )}
        </div>
      )}
    </label>
  );
}

'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { MdExpandMore } from '@/components/icons/common';
import CheckGlyph from './CheckGlyph';
import { Field, FieldShell, useFieldControl, type FieldProps } from './Field';
import Popover, { estimateMenuHeight, type PopoverHandle } from './Popover';
import { ICON } from '@/lib/icons';
import { revealRow } from '@/lib/overlay';
import { cn } from '@/lib/utils';

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  /** Optional explanation on the second menu line, never in the closed button. */
  supporting?: string;
  /** Concise name for a form trigger or narrow filter row. Accessible names stay complete. */
  shortLabel?: string;
  disabled?: boolean;
}

interface SelectProps<T extends string = string> extends Pick<
  FieldProps,
  'helper' | 'error' | 'required' | 'fieldWidth'
> {
  id?: string;
  'aria-describedby'?: string;
  value: T;
  options: SelectOption<T>[];
  onChange: (value: T) => void;
  placeholder?: string;
  disabled?: boolean;
  /**
   * Extra classes for the control's outer box: the trigger button, or — with a
   * `label` — the field around it.
   */
  className?: string;
  /** 40dp in toolbars; with a caption use a compact two-line filter. */
  size?: 'sm' | 'md';
  /** Toolbar choices share the pill silhouette of their neighbouring actions. Ignored with a `label`. */
  shape?: 'field' | 'pill';
  /** Use the same floating caption and value line as a filled form input. */
  label?: string;
  'aria-label'?: string;
}

/* The menu's height estimate comes from `estimateMenuHeight` in `Popover`, which
   owns the placement decision and therefore owns the arithmetic. */

/**
 * Listbox with an animated popover, replacing the unstylable native <select>.
 *
 * The surface, its placement and its entrance now come from
 * `Popover`; what is left here is what makes this a *listbox* rather than a
 * menu — a current value, `aria-selected` rows, a trailing check, and a
 * keyboard contract that commits a value instead of running a command.
 *
 * Both variants are filled. The pill shape is reserved for unlabelled triggers.
 *
 * One presentation on every width: it opens in place, under (or over) its own
 * trigger. A phone-width bottom sheet was tried and removed — the list is short
 * and already anchored to the control you just pressed, so relocating it to the
 * bottom of the screen moved your eye away from the thing you were setting.
 * `Popover` clamps it into the viewport, which is what the sheet was really
 * there to guarantee, and closes it once its trigger scrolls away.
 */
export default function Select<T extends string = string>({
  value,
  options,
  onChange,
  placeholder = '请选择',
  disabled,
  className = '',
  size = 'md',
  shape = 'field',
  label,
  id,
  helper,
  error,
  required,
  fieldWidth,
  'aria-describedby': describedBy,
  'aria-label': ariaLabel,
}: SelectProps<T>) {
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState({ index: -1, keyboard: false });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<PopoverHandle>(null);
  const listboxId = useId();
  const fieldRef = useRef<HTMLDivElement>(null);
  const field = useFieldControl({
    id,
    label,
    helper,
    error,
    required,
    fieldWidth,
    fieldClassName: className,
    describedBy,
  });
  const { labelled } = field;

  const selectedIndex = options.findIndex((o) => o.value === value);
  const selected = options[selectedIndex];
  const shortName = labelled && selected?.shortLabel;
  // Do not collapse two suppliers or configurations into indistinguishable choices.
  const displayValue =
    shortName && !options.some((o) => o !== selected && (o.shortLabel ?? o.label) === shortName)
      ? shortName
      : (selected?.label ?? placeholder);
  const firstEnabled = options.findIndex((option) => !option.disabled);
  const cursorIndex = options[cursor.index] && !options[cursor.index].disabled ? cursor.index : firstEnabled;

  // A route-policy update can disable a setting while its menu is open. Close
  // declaratively after commit; commit() also checks disabled for the tiny gap.
  useEffect(() => {
    if (disabled && open) queueMicrotask(() => setOpen(false));
  }, [disabled, open]);

  const openMenu = (keyboard: boolean) => {
    if (disabled) return;
    const index = selectedIndex >= 0 && !options[selectedIndex].disabled ? selectedIndex : firstEnabled;
    setCursor({ index, keyboard });
    setOpen(true);
  };

  /* `Popover` owns the exit animation and defers its own unmount until it has
     played, so closing is just a state flip here. */
  const close = useCallback((refocus = true) => {
    if (refocus) triggerRef.current?.focus();
    setOpen(false);
  }, []);

  const commit = (option: SelectOption<T>) => {
    if (disabled || option.disabled) return;
    if (option.value !== value) onChange(option.value);
    close();
  };

  /* The portal mounts after `open` commits. Wait for its row, then keep the cursor inside
     the list's own scroller (the panel is the frame around it) — the same arithmetic the
     combobox's cursor uses, so the two lists reveal a row the same way. */
  useEffect(() => {
    if (!open || cursorIndex < 0) return;
    const frame = requestAnimationFrame(() => {
      const scroller = popoverRef.current?.scroller;
      const option = scroller?.querySelectorAll<HTMLElement>('[data-option]')[cursorIndex];
      if (!scroller || !option) return;
      // The frame already provides the inset. Keep whole rows at both ends.
      revealRow(scroller, option, 0);
    });
    return () => cancelAnimationFrame(frame);
  }, [open, cursorIndex]);

  const handleKeyDown = (event: React.KeyboardEvent) => {
    const step = (delta: number) => {
      event.preventDefault();
      if (!open) {
        openMenu(true);
        return;
      }
      const total = options.length;
      let next = cursorIndex;
      for (let i = 0; i < total; i++) {
        next = (next + delta + total) % total;
        if (!options[next].disabled) {
          setCursor({ index: next, keyboard: true });
          return;
        }
      }
    };

    switch (event.key) {
      case 'ArrowDown':
        step(1);
        break;
      case 'ArrowUp':
        step(-1);
        break;
      case 'Home':
      case 'End':
        event.preventDefault();
        if (open) {
          const index = event.key === 'Home' ? firstEnabled : options.findLastIndex((option) => !option.disabled);
          setCursor({ index, keyboard: true });
        }
        break;
      case 'Enter':
      case ' ':
        event.preventDefault();
        if (open && options[cursorIndex]) commit(options[cursorIndex]);
        else openMenu(true);
        break;
      case 'Escape':
        if (open) {
          event.preventDefault();
          close();
        }
        break;
      case 'Tab':
        if (open) close(false);
        break;
    }
  };

  /* The two-line field height belongs to its caption, not to each option.
     Popover refines the row estimate after long labels wrap at their final width. */
  const pad = size === 'sm' ? 'h-10 px-4 text-label-l' : 'h-field px-4 text-body-l';
  const compactMenu = !labelled && size === 'sm';
  const compactField = labelled && size === 'sm';
  const optionHeight = size === 'sm' ? 40 : 44;
  const detailRows = options.filter((option) => option.supporting).length;

  /* A form option may need more than one line to distinguish similar model names. */
  const optionRows = () =>
    options.map((option, index) => {
      const isSelected = option.value === value;
      const isCursor = index === cursorIndex;
      return (
        <div
          key={option.value}
          id={`${listboxId}-${index}`}
          data-option
          data-ripple=""
          role="option"
          aria-label={compactField ? [option.label, option.supporting].filter(Boolean).join(' ') : undefined}
          aria-selected={isSelected}
          aria-disabled={option.disabled}
          /* Hover is CSS-only. A pointer commits on click, never by moving the keyboard target. */
          onClick={() => commit(option)}
          /* Align option text with its field. Selection and the active cursor
             are independent: the cursor can leave the checked row. */
          className={cn(
            'flex select-none touch-manipulation items-center gap-1 rounded-xs px-2 py-1 spring-fast-effects transition-[color,background-color,opacity]',
            size === 'sm' && !option.supporting ? 'min-h-10' : 'min-h-11',
            size === 'sm' ? 'text-label-l' : 'text-body-m',
            option.disabled
              ? 'cursor-not-allowed text-on-surface disabled-content'
              : cn(
                  'cursor-pointer ripple-secondary',
                  isSelected ? 'bg-secondary-container text-on-secondary-container forced-selected' : 'text-on-surface',
                  /* A selection is not a hover or a keyboard focus. Opening by tap must
                     not darken the checked row with a permanent second layer. */
                  isCursor && cursor.keyboard ? 'state-layer-active' : 'state-layer',
                ),
          )}
        >
          <span className="min-w-0 flex-1 wrap-anywhere">
            {compactField && option.shortLabel ? (
              <>
                <span data-option-short="">{option.shortLabel}</span>
                <span data-option-full="">{option.label}</span>
              </>
            ) : (
              option.label
            )}
            {option.supporting && (
              <span
                data-option-detail=""
                className={cn('block text-label-m', !isSelected && 'text-on-surface-variant')}
              >
                {option.supporting}
              </span>
            )}
          </span>
          {/* Same 20dp trailing slot as the trigger's arrow, so equal-width
              fields and lists leave the same amount of room for their labels. */}
          <span data-option-check="" className="grid size-5 shrink-0 place-items-center" aria-hidden="true">
            <CheckGlyph
              weight="light"
              className={`size-4 spring-fast-effects transition-opacity ${isSelected ? 'opacity-100' : 'opacity-0'}`}
            />
          </span>
        </div>
      );
    });

  /* Intrinsic-width toolbar buttons reserve the widest option. A form field
     already fills its column, so only its actual value belongs in the button. */
  const valueCell = (
    <span data-field-value="" className="grid min-w-0 flex-1 text-left">
      {!labelled &&
        options.map((o) => (
          <span key={o.value} aria-hidden="true" className="col-start-1 row-start-1 invisible truncate">
            {o.label}
          </span>
        ))}
      {!labelled && placeholder && (
        <span aria-hidden="true" className="col-start-1 row-start-1 invisible truncate">
          {placeholder}
        </span>
      )}
      {/* `on-surface-variant`, not `outline`. A placeholder is text, and
          `outline` is a boundary role specified to the 3:1 a *non-text*
          element needs — under the 4.5:1 AA bar for body text on this app's
          light surface. */}
      <span
        data-field-placeholder={selected ? undefined : ''}
        title={labelled ? selected?.label : undefined}
        className={cn('col-start-1 row-start-1 truncate', !selected && 'text-on-surface-variant')}
      >
        {displayValue}
      </span>
    </span>
  );

  // CSS supplies the resting pose. The attached list drives the turn from its own reveal.
  const arrow = (
    <MdExpandMore
      data-motion-spring="overlay"
      data-list-chevron=""
      size={labelled && !compactField ? ICON.standard : ICON.control}
      aria-hidden="true"
      className={`shrink-0 text-on-surface-variant transition-colors spring-fast-effects ${open ? 'rotate-180' : 'rotate-0'}`}
    />
  );

  const comboboxProps = {
    ref: triggerRef,
    type: 'button' as const,
    role: 'combobox',
    ...field.control,
    'aria-required': required || undefined,
    'aria-expanded': open,
    'aria-controls': open ? listboxId : undefined,
    'aria-haspopup': 'listbox' as const,
    disabled,
    /* On the **trigger**, not on the listbox. `aria-activedescendant` names
       the current item to whichever element holds DOM focus, and focus never
       leaves this button — the listbox is a portalled panel that is never
       focused. Declared over there, it named a row to an element no screen
       reader was listening to, so arrowing through the list moved the scroll,
       painted the cursor and announced nothing. */
    'aria-activedescendant': open && cursorIndex >= 0 ? `${listboxId}-${cursorIndex}` : undefined,
    // The ripple follows the press. Let the browser cancel a drag or scroll
    // before toggling the list, and keep click-only activation available.
    onClick: (event: React.MouseEvent<HTMLButtonElement>) => (open ? close() : openMenu(event.detail === 0)),
    onKeyDown: handleKeyDown,
  };

  const compact = (
    <button
      {...comboboxProps}
      data-size={size}
      data-shape={shape}
      aria-label={ariaLabel}
      /* The inner host clips the ripple, not the extended touch target. */
      data-ripple="inner"
      className={cn(
        'group inline-flex min-w-0 max-w-full cursor-pointer items-center justify-between gap-2',
        shape === 'pill' ? 'shrink-0' : 'rounded-sm',
        'text-on-surface',
        'focus-visible:outline-hidden focus-visible:ring-2 focus-ring',
        'disabled:disabled-content disabled:cursor-not-allowed',
        /* The system edge replaces tonal separation under forced colours. */
        'touch-target select-none touch-manipulation forced-boundary',
        'bg-surface-container-highest state-layer',
        pad,
        !field.support.supportId && className,
      )}
    >
      <span data-ripple-host="" aria-hidden="true" />
      {valueCell}
      {arrow}
    </button>
  );

  return (
    <>
      {labelled ? (
        <FieldShell field={field} disabled={disabled} shellRef={fieldRef} size={size} choice filled={!!selected}>
          <button
            {...comboboxProps}
            aria-labelledby={`${field.control.id}-label`}
            data-filter-empty={compactField && selected?.value === '' ? '' : undefined}
            data-ripple=""
            className={cn(
              'state-layer flex cursor-pointer items-center rounded-sm text-left select-none touch-manipulation focus-visible:outline-hidden disabled:cursor-not-allowed',
              compactField ? 'h-12 gap-0.5 text-label-l' : 'h-field gap-2 text-body-l',
            )}
          >
            {valueCell}
            {arrow}
          </button>
        </FieldShell>
      ) : field.support.supportId ? (
        <Field {...field.support}>{compact}</Field>
      ) : (
        compact
      )}

      <Popover
        open={open}
        onClose={close}
        /* A helper or error stays in the flow without changing the menu origin. */
        anchorRef={labelled ? fieldRef : triggerRef}
        variant="field"
        className={cn('m3-select-options', size === 'sm' && 'm3-compact-options')}
        handleRef={popoverRef}
        id={listboxId}
        role="listbox"
        aria-label={labelled ? label : ariaLabel}
        /* Match the 6dp frame on all four sides of a Select list. */
        maxHeight={compactMenu ? estimateMenuHeight(6, optionHeight, 6) : undefined}
        estimatedHeight={estimateMenuHeight(options.length, optionHeight, 6) + detailRows * (44 - optionHeight)}
      >
        {optionRows()}
      </Popover>
    </>
  );
}

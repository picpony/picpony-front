'use client';

import { forwardRef, useRef, type InputHTMLAttributes, type ReactNode, type Ref } from 'react';
import { MdClose, MdSearch } from '@/components/icons/shell';
import IconButton from '@/components/IconButton';
import { Input } from '@/components/Input';
import { ICON } from '@/lib/icons';
import { isImeEvent } from '@/lib/ime';

interface SearchInputProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'value' | 'onChange' | 'size' | 'type' | 'className'
> {
  value: string;
  onChange: (value: string) => void;
  /** Override onChange('') when clearing has its own effect, e.g. reopening recent searches. */
  onClear?: (source: 'button' | 'escape') => void;
  placeholder?: string;
  className?: string;
  shellRef?: Ref<HTMLDivElement>;
  error?: ReactNode;
  /** Actions following the clear control in a standalone search bar. */
  trailing?: ReactNode;
  /** A compact toolbar filter, or a standalone search bar. */
  variant?: 'filter' | 'search';
  /** Accessible name. Defaults to the placeholder — not a real label, but the
   *  text the sighted user sees is a better fallback than a generic one. */
  'aria-label'?: string;
}

/**
 * A toolbar's `filter` is the 40dp dense field. Standalone search uses the
 * standard field height, a pill and body-l text. The compact
 * message rail keeps `filter`, matching its adjacent 40dp collapse control.
 * Neither uses a form field's floating label.
 *
 * **`shape="pill"` is baked in**, because this is /search's bar: the same corner,
 * the same magnifier, the same clear control. Keyed on the shape rather than the size.
 * The clear button needs no corner of its own: it is round, and a centred circle in a
 * pill is concentric at any radius.
 *
 * **It clears itself.** A 32/40dp clear control sits in the matching trailing slot
 * while there is text — the system's own, in place of the engine's cross (hidden in
 * globals.css: an off-token blue glyph with no hit area). Clearing keeps the caret in
 * the field, whether it was pressed or reached by Tab (it is gone once the field is
 * empty, so focus must not go with it). Escape clears only after a combobox or
 * IME has had the chance to consume it.
 *
 * Any other input attribute passes through to the field, and the ref reaches the input — so
 * a combobox (`useCombobox`'s `inputProps`, a keyboard handler) can be this field too.
 */
const SearchInput = forwardRef<HTMLInputElement, SearchInputProps>(function SearchInput(
  {
    value,
    onChange,
    onClear,
    onKeyDown,
    placeholder = '搜索…',
    className = '',
    variant = 'filter',
    trailing,
    'aria-label': ariaLabel,
    ...rest
  },
  ref,
) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const search = variant === 'search';
  const canClear = Boolean(value) && !rest.readOnly;
  const clear = (source: 'button' | 'escape') => {
    if (onClear) onClear(source);
    else onChange('');
    inputRef.current?.focus();
  };

  return (
    <Input
      {...rest}
      ref={(node) => {
        inputRef.current = node;
        if (typeof ref === 'function') ref(node);
        else if (ref) ref.current = node;
      }}
      /* A combobox owns Escape and IME cancellation; don't let native search reset it too. */
      type={rest.role === 'combobox' ? 'text' : 'search'}
      size={search ? 'lg' : 'sm'}
      shape="pill"
      icon={<MdSearch size={search ? ICON.standard : ICON.control} />}
      aria-label={ariaLabel ?? placeholder}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (event.key !== 'Escape' || event.defaultPrevented || !canClear || isImeEvent(event)) return;
        event.preventDefault();
        clear('escape');
      }}
      placeholder={placeholder}
      fieldClassName={className}
      trailing={
        (canClear || trailing) && (
          <>
            {canClear && (
              <IconButton
                size={search ? 'md' : 'sm'}
                dismiss
                disabled={rest.disabled}
                aria-label="清除"
                icon={<MdClose />}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => clear('button')}
              />
            )}
            {trailing}
          </>
        )
      }
    />
  );
});

export default SearchInput;

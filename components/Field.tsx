'use client';

import { createContext, useContext, useId, type AriaAttributes, type ReactNode, type Ref } from 'react';
import { cn } from '@/lib/utils';

/** Width is a property of the value, never of the currently selected option. */
const FIELD_WIDTH = { full: '', short: 'max-w-60', medium: 'max-w-xs' } as const;

export interface FieldProps {
  label?: ReactNode;
  required?: boolean;
  helper?: ReactNode;
  error?: ReactNode;
  count?: { value: number; max: number };
  fieldWidth?: keyof typeof FIELD_WIDTH;
  fieldClassName?: string;
}

const HAS_WIDTH = /(?:^|\s)w-\S+/;
export const FieldSupportContext = createContext<{ id?: string; invalid?: boolean }>({});

/** Composable for groups (such as a one-time code). All form controls use the
 * same message row; only the description changes on validation. */
export function Field({
  helper,
  error,
  count,
  className = '',
  fieldWidth = 'full',
  children,
  supportId,
}: Pick<FieldProps, 'helper' | 'error' | 'count' | 'fieldWidth'> & {
  className?: string;
  children: ReactNode;
  supportId?: string;
}) {
  const generatedId = useId();
  const descriptionId = error || helper || count ? (supportId ?? generatedId) : undefined;
  const overLimit = Boolean(count && count.value > count.max);
  return (
    <div
      className={cn(
        'flex min-w-0 flex-col gap-1',
        !HAS_WIDTH.test(className) && 'w-full',
        FIELD_WIDTH[fieldWidth],
        className,
      )}
    >
      <FieldSupportContext.Provider value={{ id: descriptionId, invalid: Boolean(error) || overLimit }}>
        {children}
      </FieldSupportContext.Provider>
      {descriptionId && (
        <div
          id={descriptionId}
          data-field-support=""
          className="flex min-w-0 items-start gap-3 px-4 text-body-s text-on-surface-variant"
        >
          {(error || helper) && (
            <p role={error ? 'alert' : undefined} className={cn('min-w-0 wrap-anywhere', error && 'text-error')}>
              {error || helper}
            </p>
          )}
          {count && (
            <span className={cn('ms-auto shrink-0 tabular-nums', overLimit && 'text-error')}>
              {count.value} / {count.max}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

/** Generate the accessible name, validation state and description once, for
 * both the native control and the surface that reports its state. */
export function useFieldControl({
  id,
  label,
  required,
  helper,
  error,
  count,
  fieldWidth,
  fieldClassName,
  describedBy,
  ariaInvalid,
}: FieldProps & {
  id?: string;
  describedBy?: string;
  ariaInvalid?: AriaAttributes['aria-invalid'];
}) {
  const autoId = useId();
  const outer = useContext(FieldSupportContext);
  const supportId = error || helper || count ? `${autoId}-support` : undefined;
  const labelled = label != null && label !== '' && label !== false;
  const invalid = Boolean(error || outer.invalid || (count && count.value > count.max));
  const control = {
    id: id ?? autoId,
    'aria-invalid': invalid || ariaInvalid || undefined,
    'aria-describedby': [describedBy, outer.id, supportId].filter(Boolean).join(' ') || undefined,
  };
  return {
    control,
    label,
    labelled,
    required,
    invalid: invalid || (!!ariaInvalid && ariaInvalid !== 'false'),
    support: { helper, error, count, supportId, fieldWidth, className: fieldClassName },
  };
}

/** Input, textarea and select share one hierarchy. The native label sits outside
 * the button; the control, trailing actions and floating label are siblings. */
export function FieldShell({
  field,
  children,
  icon,
  trailing,
  disabled,
  size,
  pill,
  choice,
  filled,
  multiline,
  resizable,
  emptyDate,
  shellRef,
}: {
  field: ReturnType<typeof useFieldControl>;
  children: ReactNode;
  icon?: ReactNode;
  trailing?: ReactNode;
  disabled?: boolean;
  size?: 'sm' | 'md' | 'lg';
  pill?: boolean;
  choice?: boolean;
  filled?: boolean;
  multiline?: boolean;
  resizable?: boolean;
  emptyDate?: boolean;
  /** The painted control, excluding supporting text and validation rows. */
  shellRef?: Ref<HTMLDivElement>;
}) {
  const { control, label, labelled, invalid, required, support } = field;
  return (
    <Field {...support}>
      <div
        ref={shellRef}
        className="m3-field"
        data-labelled={labelled ? '' : undefined}
        data-invalid={invalid ? '' : undefined}
        data-disabled={disabled ? '' : undefined}
        data-lead={icon ? '' : undefined}
        data-trail={choice ? 'icon' : trailing ? '' : undefined}
        data-choice={choice ? '' : undefined}
        data-filled={filled ? '' : undefined}
        data-date-empty={emptyDate ? '' : undefined}
        data-multiline={multiline ? '' : undefined}
        data-resizable={resizable ? '' : undefined}
        data-size={(!labelled || choice) && size && size !== 'md' ? size : undefined}
        data-shape={!labelled && (pill || size === 'lg') ? 'pill' : undefined}
      >
        {icon && (
          <span aria-hidden="true" className="m3-field-lead">
            {icon}
          </span>
        )}
        {children}
        {labelled && (
          <label htmlFor={control.id} id={`${control.id}-label`} className="text-label-m">
            <span className="flex w-fit min-w-0 items-baseline gap-1">
              <span className="truncate">{label}</span>
              {required && (
                <span aria-hidden="true" className="text-error">
                  *
                </span>
              )}
            </span>
          </label>
        )}
        <fieldset aria-hidden="true" />
        {trailing && <span className="m3-field-trail">{trailing}</span>}
      </div>
    </Field>
  );
}

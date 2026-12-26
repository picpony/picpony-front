'use client';

import type { FormEvent, ReactNode } from 'react';
import { MdInfoOutline, MdWarning } from 'react-icons/md';
import { ICON } from '@/lib/icons';
import { cn } from '@/lib/utils';

/**
 * The console's form: a real `<form>`, so Enter in any field submits it (the submit `Button` takes
 * `type="submit"`; every other button in it takes `type="button"`). A column of labelled filled
 * fields — one field family (R9-039) — capped at the form column's `2xl`, because a 900px field is
 * harder to fill in than a 560px one (docs/design/layout.md#columns-and-spacing).
 *
 * `panel` distinguishes a standalone form from the records that follow. Dialogs, inline editors
 * and forms inside another surface inherit that surface and keep the same field rhythm.
 *
 * A busy submit is `Button loading`: it keeps focus and blocks activation, and implicit submission
 * from a field goes through the same blocked click, so a second Enter cannot send twice.
 */
const HAS_MAX_WIDTH = /(?:^|\s)max-w-\S+/;

export function AdminForm({
  id,
  onSubmit,
  children,
  panel = false,
  className = '',
  'aria-label': ariaLabel,
  'aria-labelledby': labelledBy,
}: {
  /** For a submit button outside the form — a dialog footer's — which names it with `form={id}`. */
  id?: string;
  onSubmit: () => void;
  children: ReactNode;
  panel?: boolean;
  className?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
}) {
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onSubmit();
  };
  /* The column cap stands down when the call site names its own (a dialog's form takes the
     dialog's width): `cn` is a plain join, so emitting both would leave the winner to the
     stylesheet's order. */
  const capped = !HAS_MAX_WIDTH.test(className);
  return (
    <form
      id={id}
      noValidate
      onSubmit={submit}
      aria-label={ariaLabel}
      aria-labelledby={labelledBy}
      className={cn(
        '@container/form min-w-0 w-full space-y-3 sm:space-y-4',
        capped && 'max-w-2xl',
        panel && 'rounded-md bg-surface-container-low p-4 @xl/pane:p-5 forced-boundary',
        className,
      )}
    >
      {children}
    </form>
  );
}

/** Switch to two fields when labels fit; reserve `xs` for a pair of short numeric fields. */
export function FormGrid({
  children,
  from = 'lg',
  className = '',
}: {
  children: ReactNode;
  from?: 'xs' | 'sm' | 'lg';
  className?: string;
}) {
  return (
    <div
      className={cn(
        'grid min-w-0 grid-cols-1 items-start gap-3 sm:gap-4 [&>*]:min-w-0',
        from === 'xs' ? '@xs/form:grid-cols-2' : from === 'sm' ? '@sm/form:grid-cols-2' : '@lg/form:grid-cols-2',
        className,
      )}
    >
      {children}
    </div>
  );
}

/** The form's action row, at its trailing edge — where a dialog's actions sit. */
export function FormActions({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={cn('flex flex-wrap items-center justify-end gap-3', className)}>{children}</div>;
}

/** Keep ordinary guidance close to its fields; reserve a coloured surface for actual cautions. */
export function AdminNote({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'warning' }) {
  const warning = tone === 'warning';
  const Mark = warning ? MdWarning : MdInfoOutline;
  return (
    <div
      className={cn(
        'flex min-w-0 items-start gap-2 text-body-m',
        warning
          ? 'rounded-md bg-warning-container p-3 text-on-warning-container forced-boundary'
          : 'text-on-surface-variant',
      )}
    >
      <Mark size={ICON.control} aria-hidden="true" className="shrink-0" />
      <p className="min-w-0 wrap-anywhere">{children}</p>
    </div>
  );
}

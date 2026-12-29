'use client';

import { useId, useState, type ReactNode } from 'react';
import Collapse from '@/components/Collapse';
import { MdExpandMore } from '@/components/icons/common';
import { ICON } from '@/lib/icons';
import { cn } from '@/lib/utils';

/** A transparent slot in the grouped list. The two rows own the fill and the shared seam. */
export function SettingsPair({ children }: { children: [ReactNode, ReactNode] }) {
  return <div className="m3-row settings-pair grid min-w-0 grid-cols-1">{children}</div>;
}

/** One optional group, not a second navigation level. Keep the live value outside the inert panel. */
export function SettingsDetails({
  label,
  summary,
  children,
}: {
  label: string;
  summary: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="m3-row settings-details bg-surface-container">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-summary`}
        onClick={() => setOpen((value) => !value)}
        data-ripple
        className="state-layer focus-ring flex min-h-18 w-full cursor-pointer touch-manipulation items-center gap-4 rounded-[inherit] bg-surface-container-low p-4 text-left text-on-surface select-none aria-expanded:rounded-b-none focus-visible:ring-2 focus-visible:outline-hidden"
      >
        <span className="min-w-0 flex-1 wrap-anywhere">
          <span id={`${id}-label`} className="block text-label-l">
            {label}
          </span>
          <span id={`${id}-summary`} className="mt-0.5 block text-body-s text-balance text-on-surface-variant">
            {summary}
          </span>
        </span>
        <MdExpandMore
          aria-hidden="true"
          size={ICON.standard}
          data-motion-spring="list"
          className={cn(
            'shrink-0 text-on-surface-variant transition-[rotate] spring-fast-spatial',
            open && 'rotate-180',
          )}
        />
      </button>
      <Collapse id={id} open={open} role="group" aria-labelledby={`${id}-label`}>
        {children}
      </Collapse>
    </div>
  );
}

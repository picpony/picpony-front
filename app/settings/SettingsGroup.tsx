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

/** Follow the panel’s list preference even when the trigger is a feedback-timed button. */
export function SettingsChevron({ open, size, className }: { open: boolean; size?: number; className?: string }) {
  return (
    <MdExpandMore
      size={size}
      data-motion-spring="list"
      className={cn('shrink-0 transition-[rotate] spring-fast-spatial', open && 'rotate-180', className)}
    />
  );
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
        <SettingsChevron open={open} size={ICON.standard} className="text-on-surface-variant" />
      </button>
      {/* Keep the rows at their natural height. In Blink and WebKit a stretched grid item applies
          the fractional track twice, so its clip would lag behind the moving surface edge. */}
      <Collapse id={id} open={open} role="group" aria-labelledby={`${id}-label`} className="items-start overflow-clip">
        {children}
      </Collapse>
    </div>
  );
}

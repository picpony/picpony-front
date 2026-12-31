'use client';

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTooltip } from './Tooltip';
import { cn } from '@/lib/utils';

export interface ButtonContentProps {
  icon?: ReactNode;
  trailingIcon?: ReactNode;
  responsiveLabel?: boolean;
  collapsedHint?: string;
  loading?: boolean;
  busyIcon?: ReactNode;
  children?: ReactNode;
}

/** Bind the hint to the control only when CSS has hidden its label. Observe
 * the label itself: its display can change inside a fixed-width action. */
function ResponsiveLabel({ children, hint }: { children: ReactNode; hint?: string }) {
  const label = useRef<HTMLSpanElement>(null);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const node = label.current;
    const control = node?.parentElement;
    if (!node || !control) return;
    const observer = new ResizeObserver(() => {
      setAnchor(node.getClientRects().length ? null : control);
    });
    // A label already display:none on mount has no initial ResizeObserver entry.
    observer.observe(control);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const { tooltip } = useTooltip(anchor ? hint : undefined, anchor);
  return (
    <>
      <span ref={label} className="min-w-0 truncate compact:hidden">
        {children}
      </span>
      {tooltip}
    </>
  );
}

/** Shared slots and inner ripple clipping for commands and navigation actions. */
export default function ButtonContent({
  icon,
  trailingIcon,
  responsiveLabel = false,
  collapsedHint,
  loading = false,
  busyIcon,
  children,
}: ButtonContentProps) {
  const hasIcon = Boolean(icon || trailingIcon);
  const replaceLabel = loading && !hasIcon && Boolean(children);
  return (
    <>
      <span data-ripple-host="" aria-hidden="true" />
      {icon && (
        <span aria-hidden="true" className="inline-flex shrink-0 items-center justify-center [&>svg]:block">
          {loading ? busyIcon : icon}
        </span>
      )}
      {loading && !hasIcon && (
        <span
          aria-hidden="true"
          className={replaceLabel ? 'pointer-events-none absolute inset-0 grid place-items-center' : 'shrink-0'}
        >
          {busyIcon}
        </span>
      )}
      {children &&
        (responsiveLabel ? (
          <ResponsiveLabel hint={collapsedHint}>{children}</ResponsiveLabel>
        ) : (
          <span className={cn('min-w-0 truncate', replaceLabel && 'opacity-0')}>{children}</span>
        ))}
      {trailingIcon && (
        <span
          aria-hidden="true"
          className={cn(
            'inline-flex shrink-0 items-center justify-center [&>svg]:block',
            responsiveLabel && icon && 'compact:hidden',
          )}
        >
          {loading && !icon ? busyIcon : trailingIcon}
        </span>
      )}
    </>
  );
}

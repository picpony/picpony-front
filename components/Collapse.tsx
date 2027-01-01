'use client';

import type { HTMLAttributes, ReactNode } from 'react';
import { trackCollapse } from '@/lib/heightMotion';
import { cn } from '@/lib/utils';

interface CollapseProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  open: boolean;
  children: ReactNode;
}

/**
 * A block that opens and closes by its own height on the layout spring, so what follows it glides
 * instead of jumping — the offline banner's arrangement (M1-026: the upload screen's progress row
 * pushed the submit button 68px in a frame). One implementation, because the /search filter form
 * and /upload's two status rows had already copied it.
 *
 * **The mechanism is `grid-template-rows`, not an animated height.** The inner track carries the
 * whole subtree with its overflow clipped, so the content is clipped rather than left behind by a
 * resizing box, and `0fr` measures nothing. The contents fade in on DefaultEffects and out on
 * FastEffects on top of the layout clock (docs/motion.md#surfaces-and-layout).
 *
 * **`grid-cols-1` is `minmax(0, 1fr)`, not `auto`**: without it the track takes the min-content
 * width of what it holds, so a wide child (a table with a minimum width) widened the panel past its
 * row instead of scrolling inside it.
 *
 * Closed, it is inert: out of the tab order and out of the accessibility tree together, rather
 * than focusable inside `aria-hidden`. When open, `.m3-collapse` preserves 4px of clip clearance
 * for edge focus rings (native clip margin where supported, padding paired with a negative margin
 * fallback on Safari 16.4–18.x) while keeping closed panels strictly zero-height with no overflow;
 * the caller holds the content while it closes.
 *
 * `data-collapse-enter` makes a panel that mounts already open arrive from the closed pose
 * (`@starting-style`, `app/globals.css`). Leave it off a panel the server renders open.
 */
export default function Collapse({
  open,
  children,
  className = '',
  inert = false,
  onTransitionRun,
  'aria-hidden': ariaHidden,
  ...rest
}: CollapseProps) {
  return (
    <div
      {...rest}
      inert={!open || inert}
      aria-hidden={open ? ariaHidden : true}
      data-open={open}
      className={cn('m3-collapse grid grid-cols-1', className)}
      onTransitionRun={(event) => {
        // React only copies propertyName onto the synthetic transitionend event.
        trackCollapse(event.currentTarget, event.nativeEvent);
        onTransitionRun?.(event);
      }}
    >
      <div className="min-h-0 min-w-0 overflow-clip">{children}</div>
    </div>
  );
}

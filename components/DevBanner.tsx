'use client';

import { MdConstruction } from '@/components/icons/shell';
import { ICON } from '@/lib/icons';

/**
 * The "site is in development" notice, part of the shell's top chrome.
 *
 * Not dismissible, like `MaintenanceNotice`: it describes the state of the site, not a tip a
 * visitor puts away. Red in every scheme and whatever custom palette, through the
 * scheme-independent severity fill (`error-fill` / `on-fill` — the pair `Toast`, `Badge` and the
 * danger buttons wear), rather than `error-container`, which is a tonal role the theme decides
 * and is a pale pink in the light scheme.
 *
 * `data-dev-banner` is what the chrome geometry keys on: the first-paint value of
 * `--app-chrome-bottom` counts this row, and the app bar below it stops paying the top
 * safe-area inset, which this row pays instead (`app/globals.css`).
 *
 * `role="note"`: a static notice, not a live update — a status role announced it on load.
 */
export default function DevBanner({
  inert,
}: {
  /** The phone's modal drawer covers the chrome; its scrim dims this row with the app bar. */
  inert?: boolean;
}) {
  return (
    <div
      data-dev-banner=""
      role="note"
      aria-label="开发提示"
      inert={inert || undefined}
      className="bg-error-fill text-on-fill flex shrink-0 select-none items-center justify-center gap-2 pb-1.5 pt-[max(0.375rem,env(safe-area-inset-top))] pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))]"
    >
      <MdConstruction size={ICON.dense} className="shrink-0" aria-hidden="true" />
      <p className="text-body-s-emphasized min-w-0 text-center">
        开发站，不代表最终品质，用户数据<span className="font-bold">不会保留</span>
      </p>
    </div>
  );
}

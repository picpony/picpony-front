'use client';

import Link from 'next/link';
import { MdNorthEast, PicPonyMark } from '@/components/icons/shell';
import { ICON } from '@/lib/icons';
import { holdFooterWhileLoading } from '@/lib/pageLoadingHold';
import { cn } from '@/lib/utils';

const FOOTER_LINKS = [
  { href: '/about', label: '关于本站' },
  { href: '/stats', label: '站点统计' },
  { href: '/policy', label: '声明与政策' },
] as const;

const FOOTER_LINK_BASE =
  'state-layer touch-target transition-ui relative inline-flex h-8 shrink-0 select-none items-center rounded-full px-2.5 touch-manipulation focus-visible:outline-hidden focus-visible:ring-2 focus-ring';

/**
 * Full-bleed M3 Expressive site footer rendered at the foot of `[data-page-content]`.
 *
 * Separates from the page surface purely through its unified neutral `surface-container` fill
 * (zero resting top stroke; forced colours receive a system boundary). Lives inside
 * `[data-page-content]` so route cross-fades carry it with the outgoing page, while `.site-footer`
 * cancels the page column's inline gutters to span `<section>` edge-to-edge and owns bottom
 * safe-area / floating home-bar clearance (`app/globals.css`). `page-chrome` and
 * `data-page-held` keep first-load placeholder and tab-switch holds working without a page-wide
 * `:has()` selector (`lib/pageLoadingHold.ts`), and `data-sidebar-clip` lets docked sidebar
 * resizing interpolate the block's width cleanly without scaling the brand seal or prose
 * (`docs/design/layout.md#navigation-geometry`).
 */
export default function SiteFooter({ pathname }: { pathname: string }) {
  return (
    <footer
      ref={holdFooterWhileLoading}
      data-page-held=""
      data-sidebar-clip=""
      className="site-footer page-chrome forced-boundary mt-auto shrink-0 bg-surface-container px-5 pt-7 text-on-surface sm:px-9 sm:pt-8"
    >
      <div className="mx-auto w-full max-w-7xl">
        {/* Hold a 32dp minimum row height and fixed 32dp desktop brand mark from 40rem up so docked
            sidebar resizing keeps zero vertical delta and interpolates cleanly via width clipping. */}
        <div className="flex flex-col gap-4 @[40rem]/page:min-h-8 @[40rem]/page:flex-row @[40rem]/page:items-center @[40rem]/page:justify-between @[40rem]/page:gap-6">
          <div className="flex shrink-0 items-center">
            <PicPonyMark role="img" aria-label="PicPony" className="h-7 w-auto @[40rem]/page:h-8" />
          </div>

          <div className="flex flex-col items-start gap-y-1 pointer-coarse:gap-y-2 @[40rem]/page:flex-row @[40rem]/page:items-center @[40rem]/page:gap-x-3">
            <nav
              aria-label="站内导航"
              className="-ml-2.5 flex flex-wrap items-center gap-x-1 gap-y-1 pointer-coarse:gap-y-2 @[40rem]/page:ml-0 @[40rem]/page:gap-x-2"
            >
              {FOOTER_LINKS.map(({ href, label }) => {
                const active = pathname === href;
                return (
                  <Link
                    key={href}
                    scroll={false}
                    href={href}
                    aria-current={active ? 'page' : undefined}
                    data-ripple="inner"
                    className={cn(
                      FOOTER_LINK_BASE,
                      active
                        ? 'text-label-l-emphasized text-on-surface'
                        : 'text-label-l text-on-surface-variant hover:text-on-surface',
                    )}
                  >
                    <span data-ripple-host="" aria-hidden="true" />
                    {/* Reserve emphasized width so switching routes never shifts sibling links. */}
                    <span className="grid">
                      <span aria-hidden="true" className="invisible col-start-1 row-start-1 text-label-l-emphasized">
                        {label}
                      </span>
                      <span className="col-start-1 row-start-1">{label}</span>
                    </span>
                  </Link>
                );
              })}
            </nav>

            <span aria-hidden="true" className="site-footer-divider-v hidden h-3.5 w-px shrink-0 @[40rem]/page:block" />

            <a
              href="https://github.com/picpony"
              target="_blank"
              rel="noopener noreferrer"
              data-ripple="inner"
              className={cn(
                FOOTER_LINK_BASE,
                '-ml-2.5 gap-1 whitespace-nowrap text-label-l text-on-surface-variant hover:text-on-surface @[40rem]/page:ml-0 @[40rem]/page:-mr-3',
              )}
            >
              <span data-ripple-host="" aria-hidden="true" />
              <span>GitHub 源代码</span>
              <MdNorthEast size={ICON.dense} aria-hidden="true" className="shrink-0" />
            </a>
          </div>
        </div>

        <div
          aria-hidden="true"
          className="site-footer-divider mt-5 mb-4 h-px w-full @[40rem]/page:mt-6 @[40rem]/page:mb-5"
        />

        <div className="flex flex-col gap-y-1 text-body-s text-on-surface-variant @[40rem]/page:flex-row @[40rem]/page:items-baseline @[40rem]/page:justify-between @[40rem]/page:gap-x-6">
          <p className="tabular-nums">
            © 2026 PicPony. All rights reserved. <span className="ms-1 inline-block whitespace-nowrap">@黄昏夜雨</span>
          </p>
          <p className="shrink-0">本站为 Derpibooru 第三方镜像站点</p>
        </div>
      </div>
    </footer>
  );
}

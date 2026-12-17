'use client';

import Link from 'next/link';
import { MdNorthEast, PicPonyMark } from '@/components/icons/shell';
import { ICON } from '@/lib/icons';
import { bindPageEnd } from '@/lib/pageLoadingHold';
import { cn } from '@/lib/utils';

const FOOTER_LINKS = [
  { href: '/about', label: '关于本站' },
  { href: '/stats', label: '站点统计' },
  { href: '/policy', label: '声明与政策' },
] as const;

const FOOTER_LINK_BASE =
  'state-layer touch-target transition-ui relative inline-flex h-8 shrink-0 select-none items-center rounded-full px-2.5 touch-manipulation focus-visible:outline-hidden focus-visible:ring-2 focus-ring';

/**
 * One footer per shell, in normal flow after the route plane. The body owns the gap; the
 * footer owns the safe area and floating home bar. See docs/transitions.md#height-and-footer.
 */
export default function SiteFooter({ pathname }: { pathname: string }) {
  return (
    <footer
      ref={bindPageEnd}
      data-footer-home={pathname === '/' ? '' : undefined}
      data-sidebar-clip=""
      className="site-footer forced-boundary bg-surface-container px-5 pt-7 text-on-surface sm:px-9 sm:pt-8"
    >
      <div className="mx-auto w-full max-w-7xl">
        {/* Align the mark with the first 32dp link row as soon as both fit. The source
            link joins that row only on wide columns. */}
        <div className="flex flex-col gap-4 @[20rem]/page:flex-row @[40rem]/page:items-center @[40rem]/page:justify-between @[40rem]/page:gap-6">
          <div className="flex shrink-0 items-center @[20rem]/page:h-8">
            <PicPonyMark role="img" aria-label="PicPony" className="h-7 w-auto @[40rem]/page:h-8" />
          </div>

          <div className="flex flex-col items-start gap-y-1 pointer-coarse:gap-y-2 @[40rem]/page:flex-row @[40rem]/page:items-center @[40rem]/page:gap-x-3">
            <nav
              aria-label="站内导航"
              className="-ml-2.5 flex flex-wrap items-center gap-x-1 gap-y-1 pointer-coarse:gap-y-2 @[20rem]/page:ml-0 @[40rem]/page:gap-x-2"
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
                '-ml-2.5 gap-1 whitespace-nowrap text-label-l text-on-surface-variant hover:text-on-surface @[20rem]/page:ml-0 @[40rem]/page:-mr-3',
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

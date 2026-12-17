'use client';

import { useCallback, useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useBackgroundSearchParams } from '@/components/BackgroundLocation';
import { pageParam } from '@/lib/favorites';
import { writePageUrl } from '@/lib/pageHistory';

interface PageNav {
  /** The page on screen. */
  page: number;
  /** The address's page as last seen. */
  seen: number;
  /** The page the address holds because this screen wrote it (or adopted it). */
  written: number;
}

/**
 * An explicit turn pushes the address. `setPage` is for corrections, selection and viewer
 * reveals: those sync in place once the folder owns the current entry again.
 *
 * - **An address the screen did not write is adopted** — Back or Forward onto the entry, a link —
 *   compared with the one last seen, so a page the screen turned in the background (a return
 *   flight turning the list to its card while the picture's address is current) is not undone.
 * - **What is on screen is written back** once the route's own entry is current, a task later,
 *   and not while `hold` is set: a selection mode owns a history entry above the route's, and a
 *   write under it would replace that entry rather than the route's.
 */
export function useAddressPage(route: string, hold: boolean) {
  const params = useBackgroundSearchParams();
  const pathname = usePathname();
  const urlPage = pageParam(params.get('page'));
  const [nav, setNav] = useState<PageNav>({ page: urlPage, seen: urlPage, written: urlPage });
  if (urlPage !== nav.seen) {
    setNav(urlPage === nav.written ? { ...nav, seen: urlPage } : { page: urlPage, seen: urlPage, written: urlPage });
  }

  const own = pathname === route;
  const { page, written } = nav;
  useEffect(() => {
    if (!own || hold || page === written) return;
    const timer = window.setTimeout(() => {
      if (window.location.pathname !== route) return;
      setNav((current) => ({ ...current, written: page }));
      writePageUrl(route, page, 'replace');
    }, 0);
    return () => window.clearTimeout(timer);
  }, [own, hold, page, written, route]);

  const setPage = useCallback((next: number) => setNav((current) => ({ ...current, page: Math.max(1, next) })), []);
  const turnPage = (next: number) => {
    if (hold) setPage(next);
    else if (next !== page) writePageUrl(route, next, 'push');
  };
  return { page, setPage, turnPage };
}

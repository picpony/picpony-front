'use client';

export type HomeTab = 'gallery' | 'forum';

export function homeTabOf(search: URLSearchParams | string): HomeTab {
  const params = typeof search === 'string' ? new URLSearchParams(search) : search;
  return params.get('tab') === 'forum' ? 'forum' : 'gallery';
}

// homeTabs is the sole writer. Reading the destination must not install history listeners
// in motion entry points that only need to finish a tab transition.
export const homeTabIntent = { wanted: null as HomeTab | null, traversing: false };

/** Event-time target, before the URL and React have necessarily caught up. Only
 * the return to the gallery uses traversal, and a newer request supersedes it. */
export function homeTabTarget(): HomeTab {
  const { wanted, traversing } = homeTabIntent;
  return wanted ?? (traversing ? 'gallery' : homeTabOf(window.location.search));
}

/** A rapid reversal may leave the URL unchanged, or pass through a gallery entry on Back. */
export function homeTabSettled(tab: HomeTab): boolean {
  const { wanted, traversing } = homeTabIntent;
  return !traversing && (!wanted || wanted === tab) && homeTabOf(window.location.search) === tab;
}

/** Only the home strip follows deferred history writes, never nested tab groups. */
export function isHomeTabWaypoint(active: string): boolean {
  return (active === 'gallery' || active === 'forum') && window.location.pathname === '/' && active !== homeTabTarget();
}

'use client';

import { trackPageEnd } from '@/lib/pageEndMotion';

export const PAGE_LOADING_ATTRIBUTES = [
  'data-page-loading',
  'data-route-fallback',
  'data-tab-pane-active',
  'data-tab-pane-entering',
  'data-tab-pane-done',
  'data-tab-primed',
  'data-tab-sizing',
];

/* A pressed tab is not selected yet. Conversely a switch can land before React has
 * committed its active flag. Check every enclosing pane without forcing layout in any. */
const CONCEALED =
  '[data-tab-pane-done], [data-tab-pane]:not([data-tab-pane-active], [data-tab-pane-entering]), [data-tab-primed] > [data-tab-pane-entering], [data-tab-sizing] > [data-tab-pane-leaving]';

// An optimistic switch can size to an unvisited pane before React mounts its
// loader. The pane is still inert, so it reserves space without starting the bar.
const PENDING =
  '[data-page-loading], [data-route-fallback], [data-tab-sizing] > [data-tab-pane-entering]:not([data-tab-pane-active]):empty';

/* A hidden route handoff can still reserve space, but only a foreground placeholder should
 * colour the bar. Inspect the live column, never announcements, media, or generic busy flags. */
function pendingContent(page: Element) {
  let deferred = false;
  for (const node of page.querySelectorAll(PENDING)) {
    if (node.closest(CONCEALED)) continue;
    // Until release the primed strip still shows its active (leaving) pane.
    const hidden = node.closest(
      '[hidden], [inert], [aria-hidden="true"], :not([data-tab-primed]) > [data-tab-pane-leaving], [data-sidebar-banner]',
    );
    if (!page.contains(hidden)) return 'foreground';
    deferred = true;
  }
  return deferred ? 'reserved' : null;
}

export function hasPendingContent(page: Element): boolean {
  return pendingContent(page) !== null;
}

let loadingPage = false;
const listeners = new Set<() => void>();

export function isPageLoading() {
  return loadingPage;
}

export function subscribePageLoading(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function publishLoading(loading: boolean) {
  if (loadingPage === loading) return;
  loadingPage = loading;
  listeners.forEach((listener) => listener());
}

/** Reserve space in the page, never hide the footer. See docs/transitions.md#height-and-footer. */
export function bindPageEnd(footer: HTMLElement | null) {
  const end = footer?.parentElement;
  const scroller = end?.closest<HTMLElement>('main.app-scroller');
  const plane = scroller?.querySelector<HTMLElement>('[data-page-plane]');
  if (!end || !plane || !scroller) return;
  const edge = trackPageEnd(scroller, plane, end);

  let page: HTMLElement | null = null;
  let pending = false;
  let reserved: { node: HTMLElement; fill: boolean } | null = null;
  const release = () => {
    if (reserved) reserved.node.style.minHeight = '';
    reserved = null;
  };
  const resize = () => {
    // Only a viewport floor stays meaningful after reflow, not a measured list height.
    if (reserved?.fill) reserved.node.style.minHeight = `${scroller.clientHeight}px`;
    else release();
  };

  const update = (records: MutationRecord[] = []) => {
    const current = plane.firstElementChild as HTMLElement | null;
    const changed = current !== page;
    // Removing the sizing flag at strip settlement is not another switch.
    const switched = records.some(
      ({ attributeName, target }) =>
        attributeName === 'data-tab-pane-active' ||
        (attributeName === 'data-tab-sizing' && (target as Element).hasAttribute(attributeName)),
    );
    const content = current && pendingContent(current);
    publishLoading(content === 'foreground');
    const loading = content !== null;
    if (!changed && !switched && loading === pending) return;
    const cause = changed ? 'page' : switched ? 'tabs' : undefined;
    release();
    let tabEdge = 0;
    if (current && loading && edge.height > 0) {
      // Routes and tabs inherit only the visible edge, not the departing list’s
      // scroll range. Only a refresh of the same list can retain its full height.
      const floor = cause ? edge.visibleHeight : edge.height;
      // Only hold in paint when the reader can still scroll down to release it.
      // A tab under shared chrome may already be at the new list’s bottom.
      const offset = cause === 'tabs' ? scroller.scrollTop : 0;
      if (cause === 'tabs' && scroller.scrollHeight - scroller.clientHeight > offset + 1) tabEdge = floor;
      else if (floor > 0) {
        const height = floor + offset;
        reserved = { node: current, fill: !!cause && height === scroller.clientHeight };
        current.style.minHeight = `${height}px`;
      }
    }
    pending = loading;
    page = current;
    edge.commit(cause, tabEdge);
  };
  update();
  const observer = new MutationObserver(update);
  observer.observe(plane, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: [...PAGE_LOADING_ATTRIBUTES, 'hidden', 'inert', 'aria-hidden', 'data-tab-pane-leaving'],
  });
  window.addEventListener('resize', resize);
  return () => {
    window.removeEventListener('resize', resize);
    observer.disconnect();
    publishLoading(false);
    edge.disconnect();
    release();
  };
}

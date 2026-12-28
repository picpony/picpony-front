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

export function hasPendingContent(page: Element): boolean {
  for (const node of page.querySelectorAll('[data-page-loading], [data-route-fallback]')) {
    if (!node.closest(CONCEALED)) return true;
  }
  return false;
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
    const switched = records.some(
      (record) => record.attributeName === 'data-tab-pane-active' || record.attributeName === 'data-tab-sizing',
    );
    const loading = !!current && hasPendingContent(current);
    if (!changed && !switched && loading === pending) return;
    if (changed || switched || !loading) release();
    if (current && loading && edge.height > 0) {
      // A short fallback must not pull the footer up through the still-visible snapshot.
      // Carry only the painted part of the page across routes, never the old scroll range.
      // A refresh of the same list can keep its full height to preserve the reading position.
      const refresh = !changed && !pending && !switched && !plane.querySelector('[data-tab-pane-leaving]');
      const floor = changed ? edge.visibleHeight : refresh ? edge.height : 0;
      if (floor > 0) {
        reserved = { node: current, fill: changed && floor === scroller.clientHeight };
        current.style.minHeight = `${floor}px`;
      }
    }
    pending = loading;
    page = current;
    edge.commit(changed ? 'page' : switched ? 'tabs' : undefined);
  };
  update();
  const observer = new MutationObserver(update);
  observer.observe(plane, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: PAGE_LOADING_ATTRIBUTES,
  });
  window.addEventListener('resize', resize);
  return () => {
    window.removeEventListener('resize', resize);
    observer.disconnect();
    edge.disconnect();
    release();
  };
}

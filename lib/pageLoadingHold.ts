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

/** Loading markers preserve a same-list refresh, never the visibility of the footer. */
export function bindPageEnd(footer: HTMLElement | null) {
  const end = footer?.parentElement;
  const scroller = end?.closest<HTMLElement>('main.app-scroller');
  const plane = scroller?.querySelector<HTMLElement>('[data-page-plane]');
  if (!end || !plane || !scroller) return;
  const edge = trackPageEnd(scroller, plane, end);

  let page: HTMLElement | null = null;
  let pending = false;
  let reserved: HTMLElement | null = null;
  const release = () => {
    if (reserved) reserved.style.minHeight = '';
    reserved = null;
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
    // A refresh of the same list is the only case that can borrow its old height.
    // Pending markers never decide whether the footer is painted.
    if (
      current &&
      loading &&
      !pending &&
      !changed &&
      !switched &&
      edge.height > 0 &&
      !plane.querySelector('[data-tab-pane-leaving]')
    ) {
      current.style.minHeight = `${edge.height}px`;
      reserved = current;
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
  window.addEventListener('resize', release);
  return () => {
    window.removeEventListener('resize', release);
    observer.disconnect();
    edge.disconnect();
    release();
  };
}

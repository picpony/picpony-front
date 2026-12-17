'use client';

/**
 * The footer is held back while the page is still a placeholder — decided by script, one
 * attribute on the footer, rather than by a `:has()` rule in the stylesheet.
 *
 * The footer sits at the bottom of the page column (`mt-auto`), so under a placeholder shorter
 * than the window it was painted at the bottom of the screen and thrown off it when the content
 * landed — the most repeated layout shift in the app. A placeholder that stands in for a page's
 * first load carries `data-page-loading`; while one is in the page (and not inside a tab pane
 * that is not the one on screen), the footer carries `data-page-held` and globals.css keeps its
 * box but does not show it.
 *
 * **Why not the stylesheet.** It was `[data-page-content]:has([data-page-loading]…) .page-chrome`,
 * and Blink invalidates the whole page for that rule: every flip of a tab pane's active flag
 * restyled both panes' subtrees (2,092 elements, 50–90ms on a desktop, measured with the rule
 * alone stripped: 0.1ms), and every insertion or removal in the page — a grid chunk, a
 * placeholder leaving, an image remounting — was a full-page recalc (150–330ms on a throttled
 * phone). Check only loading markers once per mutation batch, without reading geometry.
 *
 * The server paints the footer held (the attribute is in the markup), so the first byte never
 * shows it under a placeholder; the ref below releases it as soon as the page is known to have
 * none, before the first client paint. Without script the stylesheet shows it (`scripting: none`).
 */

import { registerPageFooter } from '@/lib/pageTransit';

const HELD = 'data-page-held';

export const PAGE_LOADING_ATTRIBUTES = [
  'data-page-loading',
  'data-route-fallback',
  'data-tab-pane-active',
  'data-tab-pane-entering',
  'data-tab-pane-done',
  'data-tab-primed',
];

/* A pressed tab is not selected yet. Conversely a switch can land before React has
 * committed its active flag. Check every enclosing pane without forcing layout in any. */
const CONCEALED =
  '[data-tab-pane-done], [data-tab-pane]:not([data-tab-pane-active], [data-tab-pane-entering]), [data-tab-primed] > [data-tab-pane-entering]';

export function hasPendingContent(page: Element): boolean {
  for (const node of page.querySelectorAll('[data-page-loading], [data-route-fallback]')) {
    if (!node.closest(CONCEALED)) return true;
  }
  return false;
}

/**
 * A ref callback for the page footer: watches the page it sits in for as long as it is mounted,
 * and registers the footer for the tab switch's own hold (`beginPageTransit`). The page column
 * is keyed on the pathname, so each route gets its own watcher.
 */
export function holdFooterWhileLoading(footer: HTMLElement | null): (() => void) | undefined {
  if (!footer) return undefined;
  const unregister = registerPageFooter(footer);
  const page = footer.closest<HTMLElement>('[data-page-content]');
  if (!page) {
    footer.removeAttribute(HELD);
    return unregister;
  }

  /* On a same-page reload a short placeholder must not collapse the scroll range before
     the replacement arrives. Remember only this keyed page’s last laid-out size. A floor,
     not a height: longer results are never clipped. Input or a new viewport discards it. */
  let loading: boolean | undefined;
  let height = 0;
  let hold: AbortController | undefined;
  const release = () => {
    if (!hold) return;
    hold.abort();
    hold = undefined;
    page.style.minHeight = '';
  };
  const size = new ResizeObserver(([entry]) => {
    if (!hold) height = entry.borderBoxSize[0].blockSize;
  });
  size.observe(page, { box: 'border-box' });

  const update = () => {
    const pending = hasPendingContent(page);
    if (pending === loading) return;
    loading = pending;
    footer.toggleAttribute(HELD, pending);
    footer.inert = pending;
    if (!pending) return release();
    if (height <= 0) return;
    page.style.minHeight = `${height}px`;
    hold = new AbortController();
    for (const event of ['wheel', 'pointerdown', 'touchstart', 'keydown', 'resize']) {
      window.addEventListener(event, release, { passive: true, capture: true, signal: hold.signal });
    }
  };
  update();
  const observer = new MutationObserver(update);
  observer.observe(page, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: PAGE_LOADING_ATTRIBUTES,
  });
  return () => {
    observer.disconnect();
    size.disconnect();
    release();
    unregister();
  };
}

/** Mirror the pane flags in globals.css. A geometry read would force layout in a hidden pane. */
export function isConcealedPane(el: Element): boolean {
  if (!el.hasAttribute('data-tab-pane')) return false;
  if (el.hasAttribute('data-tab-pane-done')) return true;
  return (
    !el.hasAttribute('data-tab-pane-active') &&
    !el.hasAttribute('data-tab-pane-leaving') &&
    !el.hasAttribute('data-tab-pane-entering')
  );
}

/** Check retained ancestors, stopping before an already-visible container. */
export function insideConcealedPane(el: Element, boundary: Element | null = null): boolean {
  for (let node: Element | null = el; node && node !== boundary; node = node.parentElement) {
    if (isConcealedPane(node)) return true;
  }
  return false;
}

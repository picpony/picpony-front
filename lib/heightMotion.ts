const SCROLLER =
  '[data-os-axis], [data-overlayscrollbars-viewport], [data-app-scroll-container], .image-detail-overlay-scroll, .app-scroller';
const RUNNING = 'data-follow-height-running';
const COLLAPSE_TRACK = 'grid-template-rows';
const active = new WeakMap<HTMLElement, number>();

/** Let the footer follow normal flow and defer scrollbar measurement until the last height settles. */
export function claimHeightMotion(node: HTMLElement) {
  const scroller = node.closest?.<HTMLElement>(SCROLLER);
  if (!scroller) return;
  const count = active.get(scroller) ?? 0;
  active.set(scroller, count + 1);
  if (!count) scroller.setAttribute(RUNNING, 'true');

  return () => {
    const remaining = (active.get(scroller) ?? 1) - 1;
    if (remaining) active.set(scroller, remaining);
    else {
      active.delete(scroller);
      scroller.removeAttribute(RUNNING);
    }
  };
}

export function runningCollapse(node: HTMLElement) {
  return node
    .getAnimations?.()
    .find(
      (animation) =>
        animation.playState === 'running' && (animation as CSSTransition).transitionProperty === COLLAPSE_TRACK,
    );
}

/** Ignore nested transitions and the shorter opacity track. See docs/scrolling.md#scroll-containers. */
export function trackCollapse(node: HTMLElement, event: TransitionEvent) {
  if (event.target !== node || event.propertyName !== COLLAPSE_TRACK) return;
  const run = runningCollapse(node);
  if (!run) return;
  const release = claimHeightMotion(node);
  if (!release) return;

  // The final resize is delivered after animation promises and frame callbacks. Cover that paint,
  // but release a cancelled transition immediately, including on reversal or unmount.
  run.finished.then(() => requestAnimationFrame(() => requestAnimationFrame(release)), release);
}

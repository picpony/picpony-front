/**
 * Visible height (px) of the live site footer inside `#app-main`'s scrollport, clamped to
 * `[0, scrollerHeight]`, or `0` while off-screen or held behind a first-load placeholder.
 */
export function computeFooterOverlap(
  scrollerBottom: number,
  scrollerHeight: number,
  footerTop: number,
  held: boolean,
): number {
  if (
    held ||
    !Number.isFinite(scrollerBottom) ||
    !Number.isFinite(scrollerHeight) ||
    !Number.isFinite(footerTop) ||
    scrollerHeight <= 0
  ) {
    return 0;
  }
  const overlap = scrollerBottom - footerTop;
  if (overlap <= 0) return 0;
  return Math.min(Math.round(overlap), Math.round(scrollerHeight));
}

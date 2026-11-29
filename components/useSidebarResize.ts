'use client';

import { useLayoutEffect, useRef, type RefObject } from 'react';
import type { SidebarMode } from '@/lib/sidebarMode';

type Block = { element: HTMLElement; rect: DOMRect };
type Move = { animation?: Animation; restore: () => void };
const BLOCK_LIMIT = 32;

/** Read visible surfaces as units; never measure a concealed tab's subtree. */
function captureBlocks(root: HTMLElement, page: HTMLElement): Block[] {
  const view = page.getBoundingClientRect();
  const visible: Block[] = [];
  const nearby: Block[] = [];
  const visit = (element: HTMLElement, depth: number) => {
    if (visible.length >= BLOCK_LIMIT) return;
    if (
      element.hasAttribute('data-tab-pane') &&
      (element.hasAttribute('data-tab-pane-done') ||
        !element.matches('[data-tab-pane-active],[data-tab-pane-leaving],[data-tab-pane-entering]'))
    )
      return;
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    if (style.position === 'fixed' || style.position === 'sticky') return;
    if (
      style.display !== 'contents' &&
      (rect.width <= 0 ||
        rect.height <= 0 ||
        rect.bottom < view.top - view.height ||
        rect.top > view.bottom + view.height)
    )
      return;
    const bare =
      (style.backgroundColor === 'transparent' || style.backgroundColor === 'rgba(0, 0, 0, 0)') &&
      style.backgroundImage === 'none' &&
      style.boxShadow === 'none' &&
      ![style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth].some(
        (border) => parseFloat(border) > 0,
      ) &&
      style.overflowX === 'visible' &&
      style.overflowY === 'visible';
    const children = Array.from(element.children).filter((child): child is HTMLElement => child instanceof HTMLElement);
    if (
      depth < 12 &&
      children.length &&
      !element.hasAttribute('data-masonry-id') &&
      (style.display === 'contents' || element.hasAttribute('data-tab-pane') || (bare && rect.height > 64))
    ) {
      children.forEach((child) => visit(child, depth + 1));
    } else if (style.display !== 'inline' && style.display !== 'contents') {
      if (rect.bottom >= view.top && rect.top <= view.bottom) visible.push({ element, rect });
      else if (nearby.length < BLOCK_LIMIT) nearby.push({ element, rect });
    }
  };
  Array.from(root.children).forEach((child) => {
    if (child instanceof HTMLElement) visit(child, 0);
  });
  return visible.length >= BLOCK_LIMIT ? visible : [...visible, ...nearby].slice(0, BLOCK_LIMIT);
}

function cancelMoves(moves: Move[]) {
  moves.forEach(({ animation, restore }) => {
    animation?.cancel();
    restore();
  });
}

/** Reflow once, then move each visible surface from its painted bounds to its new bounds.
 * The wide scrolling window lets outgoing card positions remain visible during narrowing.
 * See docs/design/layout.md#navigation-geometry. */
export function useSidebarResize(
  sidebarRef: RefObject<HTMLElement | null>,
  pageRef: RefObject<HTMLElement | null>,
  mode: SidebarMode,
  overlay: boolean,
) {
  const previous = useRef(mode);
  const moves = useRef<Move[]>([]);
  const finish = useRef<() => void>(() => {});

  useLayoutEffect(() => {
    const changed = previous.current !== mode;
    previous.current = mode;
    const sidebar = sidebarRef.current;
    const page = pageRef.current;
    const slot = page?.parentElement;
    const content = page?.querySelector<HTMLElement>('[data-image-detail-background-visual]');
    if (!sidebar || !page || !slot || !content) return;
    if (overlay || !changed) {
      finish.current();
      return;
    }

    const transitions = () =>
      sidebar
        .getAnimations()
        .filter(
          (animation): animation is CSSTransition =>
            animation instanceof CSSTransition && animation.playState === 'running',
        );
    const running = transitions();
    if (!running.length) {
      finish.current();
      return;
    }

    // Read the CSS transition endpoints, including reversals, rather than duplicate
    // the drawer's breakpoint widths or assume a fixed root font size.
    const style = getComputedStyle(sidebar);
    const width = parseFloat(style.width);
    const margin = parseFloat(style.marginRight);
    const readTrack = (property: 'width' | 'margin-right') => {
      const track = running.find((item) => item.transitionProperty === property);
      if (!track) return null;
      const frames = (track.effect as KeyframeEffect | null)?.getKeyframes();
      const prop = property === 'margin-right' ? 'marginRight' : property;
      return {
        track,
        start: parseFloat(String(frames?.[0]?.[prop])),
        end: parseFloat(String(frames?.at(-1)?.[prop])),
      };
    };
    const widthTrack = readTrack('width');
    const marginTrack = readTrack('margin-right');
    const targetSpace =
      (widthTrack && Number.isFinite(widthTrack.end) ? widthTrack.end : width) +
      (marginTrack && Number.isFinite(marginTrack.end) ? marginTrack.end : margin);
    const slotWidth = slot.getBoundingClientRect().width;
    const targetWidth = slotWidth + width + margin - targetSpace;
    // Capture any interrupted transforms before cancelling them. All geometry reads
    // precede the width commit, and all destination reads precede animation writes.
    const before = captureBlocks(content, page);
    cancelMoves(moves.current);
    moves.current = [];
    const heldWidth = Math.max(page.getBoundingClientRect().width, targetWidth);
    page.style.minWidth = `${heldWidth}px`;
    content.style.width = `${targetWidth}px`;
    page.setAttribute('data-sidebar-resizing', '');

    const view = page.getBoundingClientRect();
    const after = before.map((block) => {
      const next = block.element.getBoundingClientRect();
      const computed = getComputedStyle(block.element);
      return {
        ...block,
        next,
        base: computed.transform === 'none' ? '' : computed.transform,
        position: computed.position,
        zIndex: computed.zIndex,
      };
    });
    // The drawer already owns the overlay layout spring, including shortened CSS
    // reversals and category speed. Prefer a newly started track (e.g. `margin-right` on a
    // mid-flight `expanded -> icons -> hidden` click while `width` is already partway through),
    // breaking ties by longest duration so freshly captured `before` bounds never jump forward.
    const elapsedOf = (animation: CSSTransition) =>
      animation.startTime === null || typeof animation.currentTime !== 'number'
        ? 0
        : Math.max(0, animation.currentTime);
    const durationOf = (animation: CSSTransition) => {
      const raw = animation.effect?.getTiming().duration;
      return typeof raw === 'number' && Number.isFinite(raw) ? raw : 0;
    };
    const leader = running.reduce((best, item) => {
      const bestElapsed = elapsedOf(best);
      const itemElapsed = elapsedOf(item);
      const bestFresh = bestElapsed < 1;
      const itemFresh = itemElapsed < 1;
      if (itemFresh !== bestFresh) return itemFresh ? item : best;
      if (itemFresh) return durationOf(item) > durationOf(best) ? item : best;
      return itemElapsed < bestElapsed ? item : best;
    }, running[0]);
    const leaderElapsed = elapsedOf(leader);
    const timing = leader.effect!.getTiming();
    const blockDuration =
      leaderElapsed >= 1 && typeof timing.duration === 'number'
        ? Math.max(0, timing.duration - leaderElapsed)
        : timing.duration;
    for (const { element, rect, next, base, position: computedPosition, zIndex: computedZIndex } of after) {
      if (
        next.width <= 0 ||
        next.height <= 0 ||
        Math.max(rect.bottom, next.bottom) < view.top ||
        Math.min(rect.top, next.top) > view.bottom
      )
        continue;
      const x = rect.left - next.left;
      const y = rect.top - next.top;
      const sx = rect.width / next.width;
      const sy = rect.height / next.height;
      if (
        Math.abs(x) < 0.5 &&
        Math.abs(y) < 0.5 &&
        Math.abs(rect.width - next.width) < 0.5 &&
        Math.abs(rect.height - next.height) < 0.5
      )
        continue;
      const position = element.style.position;
      const zIndex = element.style.zIndex;
      const transformOrigin = element.style.transformOrigin;
      if (computedZIndex === 'auto') {
        if (computedPosition === 'static') element.style.position = 'relative';
        element.style.zIndex = '1';
      }
      element.style.transformOrigin = '0 0';
      // `#app-sidebar` animates layout (`width` / `margin-right`) on the main thread. Using
      // `composite: 'add'` when there is no base transform keeps the block FLIP locked to the
      // same main-thread commit as the drawer, preventing a 1-frame compositor lead (~5% kick
      // in the wrong direction on the opening frame of every expand/collapse).
      const additive = !base;
      const animation = element.animate(
        additive
          ? [{ transform: `translate(${x}px, ${y}px) scale(${sx}, ${sy})` }, { transform: 'none' }]
          : [{ transform: `translate(${x}px, ${y}px) scale(${sx}, ${sy}) ${base}` }, { transform: base }],
        { duration: blockDuration, easing: timing.easing, fill: 'both', composite: additive ? 'add' : 'replace' },
      );
      if (leader.startTime !== null && leaderElapsed < 1) animation.startTime = leader.startTime;
      moves.current.push({
        animation,
        restore: () => {
          element.style.position = position;
          element.style.zIndex = zIndex;
          element.style.transformOrigin = transformOrigin;
        },
      });
    }

    // The mascot dock (`margin-left: auto` inside `page`) sits at `page`'s right edge, which
    // overflows the visible `slot` by `heldWidth - slotWidth(t)` while `minWidth` is held.
    // Because `slotWidth(t) = C - width(t) - marginRight(t)` and mid-flight clicks can leave
    // `width` and `margin-right` running on distinct CSSTransition clocks, mirror each active
    // layout track additively on top of the endpoint offset `targetWidth - heldWidth`.
    const mascotDock = page.querySelector<HTMLElement>('[data-mascot-dock]');
    if (mascotDock) {
      const toX = targetWidth - heldWidth;
      const tracks = [widthTrack, marginTrack].filter(
        (entry): entry is NonNullable<typeof entry> =>
          entry !== null &&
          Number.isFinite(entry.start) &&
          Number.isFinite(entry.end) &&
          Math.abs(entry.end - entry.start) >= 0.5,
      );
      if (Math.abs(toX) >= 0.5 || tracks.length) {
        const previousTransform = mascotDock.style.transform;
        mascotDock.style.transform = Math.abs(toX) >= 0.5 ? `translateX(${toX}px)` : '';
        moves.current.push({
          restore: () => {
            mascotDock.style.transform = previousTransform;
          },
        });
        for (const { track, start, end } of tracks) {
          const trackTiming = track.effect!.getTiming();
          const animation = mascotDock.animate(
            [{ transform: `translateX(${end - start}px)` }, { transform: 'translateX(0px)' }],
            {
              duration: trackTiming.duration,
              delay: trackTiming.delay,
              easing: trackTiming.easing,
              fill: 'both',
              composite: 'add',
            },
          );
          animation.playbackRate = track.playbackRate;
          if (track.startTime !== null) animation.startTime = track.startTime;
          moves.current.push({ animation, restore: () => {} });
        }
      }
    }

    let active = true;
    const release = () => {
      active = false;
      cancelMoves(moves.current);
      moves.current = [];
      content.style.removeProperty('width');
      page.style.removeProperty('min-width');
      page.removeAttribute('data-sidebar-resizing');
    };
    finish.current = release;
    const settle = () => {
      if (!active) return;
      const pending = transitions();
      if (!pending.length) {
        release();
        return;
      }
      // Cancellation and a speed/tier change both settle the old promises. Recheck
      // for replacement tracks before releasing the page's width.
      void Promise.allSettled(pending.map((animation) => animation.finished)).then(settle);
    };
    settle();
    // A new mode captures the current transforms and retains the scrolling window.
    return () => {
      active = false;
    };
  }, [sidebarRef, pageRef, mode, overlay]);

  useLayoutEffect(() => {
    const page = pageRef.current;
    const release = () => finish.current();
    window.addEventListener('resize', release);
    page?.addEventListener('pointerdown', release, true);
    page?.addEventListener('wheel', release, { passive: true });
    return () => {
      window.removeEventListener('resize', release);
      page?.removeEventListener('pointerdown', release, true);
      page?.removeEventListener('wheel', release);
      release();
    };
  }, [pageRef]);
}

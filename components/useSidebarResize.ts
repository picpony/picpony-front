'use client';

import { useLayoutEffect, useRef, type RefObject } from 'react';
import type { SidebarMode } from '@/lib/sidebarMode';

type Align = 'left' | 'center' | 'right';
type BlockKind = 'banner' | 'clip' | 'masonry' | 'bare' | 'surface';
type BadgeAnchor = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'center';
type Block = { element: HTMLElement; rect: DOMRect; kind: BlockKind; align: Align };
type Move = { animation?: Animation; restore: () => void };

const BLOCK_LIMIT = 32;
const COUNTER_STOPS = [0, 0.25, 0.5, 0.75, 1] as const;

const BADGE_ORIGIN: Record<BadgeAnchor, string> = {
  'top-left': '0% 0%',
  'top-right': '100% 0%',
  'bottom-left': '0% 100%',
  'bottom-right': '100% 100%',
  center: '50% 50%',
};

function isBadgeAnchor(value: string | undefined): value is BadgeAnchor {
  return (
    value === 'top-left' ||
    value === 'top-right' ||
    value === 'bottom-left' ||
    value === 'bottom-right' ||
    value === 'center'
  );
}

function bareAlign(style: CSSStyleDeclaration): Align {
  const jc = style.justifyContent;
  if (jc === 'center' || jc === 'safe center' || jc === 'unsafe center') return 'center';
  if (jc === 'flex-end' || jc === 'end' || jc === 'right') return 'right';
  const ta = style.textAlign;
  if (ta === 'center' || ta === '-webkit-center') return 'center';
  if (ta === 'right' || ta === 'end') return 'right';
  return 'left';
}

function readDecodedMediaAspect(mediaHost: HTMLElement | null): { w: number; h: number } | null {
  if (!mediaHost) return null;
  const video = mediaHost.querySelector<HTMLVideoElement>('video');
  if (video && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
    return { w: video.videoWidth, h: video.videoHeight };
  }
  const img = mediaHost.querySelector<HTMLImageElement>('img');
  if (img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
    return { w: img.naturalWidth, h: img.naturalHeight };
  }
  return null;
}

/** 5-stop reciprocal keyframes keep corner badges at native size and exact corner inset under parent scale. */
function counterScaleKeyframes(sx: number, sy: number, anchor: BadgeAnchor, inset: number): Keyframe[] {
  const signX = anchor.endsWith('left') ? 1 : anchor.endsWith('right') ? -1 : 0;
  const signY = anchor.startsWith('top') ? 1 : anchor.startsWith('bottom') ? -1 : 0;
  return COUNTER_STOPS.map((offset) => {
    if (offset === 1) return { offset, transform: 'none' };
    const curX = sx + (1 - sx) * offset;
    const curY = sy + (1 - sy) * offset;
    const ix = 1 / curX;
    const iy = 1 / curY;
    if (signX === 0 && signY === 0) return { offset, transform: `scale(${ix}, ${iy})` };
    const tx = signX * inset * (ix - 1);
    const ty = signY * inset * (iy - 1);
    return { offset, transform: `translate(${tx}px, ${ty}px) scale(${ix}, ${iy})` };
  });
}

/** Read visible surfaces as units; never measure a concealed tab's subtree. */
function captureBlocks(root: HTMLElement, page: HTMLElement): Block[] {
  const view = page.getBoundingClientRect();
  const visible: Block[] = [];
  const nearby: Array<{ block: Block; distance: number }> = [];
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
        // Skip visually hidden sr-only headings so they never consume the block budget.
        (rect.width <= 1 && rect.height <= 1 && style.overflowX === 'hidden' && style.overflowY === 'hidden') ||
        rect.bottom < view.top - view.height ||
        rect.top > view.bottom + view.height)
    )
      return;
    const isBanner = element.hasAttribute('data-sidebar-banner');
    const isClip = element.hasAttribute('data-sidebar-clip');
    const isMasonry = element.hasAttribute('data-masonry-id');
    const isFolder = element.hasAttribute('data-folder-card');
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
    const atomic = isBanner || isClip || isMasonry || isFolder;
    const spaceBetweenRow =
      bare && style.justifyContent === 'space-between' && children.length >= 2 && children.length <= 4;
    if (
      depth < 12 &&
      children.length &&
      !atomic &&
      (style.display === 'contents' ||
        element.hasAttribute('data-tab-pane') ||
        spaceBetweenRow ||
        (bare && rect.height > 64))
    ) {
      children.forEach((child) => visit(child, depth + 1));
    } else if (style.display !== 'inline' && style.display !== 'contents') {
      const kind: BlockKind = isBanner ? 'banner' : isClip ? 'clip' : isMasonry ? 'masonry' : bare ? 'bare' : 'surface';
      const block: Block = { element, rect, kind, align: kind === 'bare' ? bareAlign(style) : 'left' };
      if (rect.bottom >= view.top && rect.top <= view.bottom) {
        visible.push(block);
      } else {
        const distance = rect.bottom < view.top ? view.top - rect.bottom : rect.top - view.bottom;
        nearby.push({ block, distance });
      }
    }
  };
  Array.from(root.children).forEach((child) => {
    if (!(child instanceof HTMLElement)) return;
    // The persistent route and footer wrappers are not surfaces. Start the depth budget
    // at their contents so nested masonry items still get their own transform.
    if (child.hasAttribute('data-page-plane') || child.classList.contains('page-end')) {
      for (const block of child.children) if (block instanceof HTMLElement) visit(block, 0);
    } else visit(child, 0);
  });
  if (visible.length >= BLOCK_LIMIT) return visible;
  nearby.sort((a, b) => a.distance - b.distance);
  return [...visible, ...nearby.slice(0, BLOCK_LIMIT - visible.length).map((entry) => entry.block)];
}

function cancelMoves(moves: Move[]) {
  moves.forEach(({ animation, restore }) => {
    animation?.cancel();
    restore();
  });
}

/** Reflow once, then move each visible surface from its painted bounds to its new bounds.
 * The wide scrolling window lets outgoing card positions remain visible during narrowing.
 * Fixed-height banners and underline tab bars animate isolated `width` on the main thread
 * (locked frame-for-frame to `#app-sidebar` with zero compositor lead) paired with uniform
 * `object-cover` media scaling; bare rows translate by alignment without scaling; masonry
 * thumbnail badges counter-scale to stay at native size.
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
    const rootFontPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const badgeInset = rootFontPx * 0.5;
    // Capture any interrupted transforms and widths before cancelling them. All geometry reads
    // precede the width commit, and all destination reads precede animation writes.
    const before = captureBlocks(content, page);
    // Sticky chrome stays outside the list budget, even in a long grid. Capture both
    // slots in case the destination column switches between docked and floating.
    const sticky = Array.from(content.querySelectorAll<HTMLElement>('[data-sidebar-sticky]'), (element) => ({
      element,
      rect: element.getBoundingClientRect(),
    }));
    cancelMoves(moves.current);
    moves.current = [];
    const heldWidth = Math.max(page.getBoundingClientRect().width, targetWidth);
    page.style.minWidth = `${heldWidth}px`;
    content.style.width = `${targetWidth}px`;
    page.setAttribute('data-sidebar-resizing', '');

    const view = page.getBoundingClientRect();
    const anchors = sticky.map((anchor) => ({ ...anchor, next: anchor.element.getBoundingClientRect() }));
    const after = before.map((block) => {
      const next = block.element.getBoundingClientRect();
      const computed = getComputedStyle(block.element);
      let mediaHost: HTMLElement | null = null;
      let mediaAspect: { w: number; h: number } | null = null;
      let bannerContent: HTMLElement | null = null;
      if (block.kind === 'banner') {
        mediaHost = block.element.querySelector<HTMLElement>('[data-sidebar-banner-media]');
        mediaAspect = readDecodedMediaAspect(mediaHost);
        bannerContent = block.element.querySelector<HTMLElement>('[data-sidebar-banner-content]');
      }
      return {
        ...block,
        next,
        base: computed.transform === 'none' ? '' : computed.transform,
        position: computed.position,
        zIndex: computed.zIndex,
        mediaHost,
        mediaAspect,
        bannerContent,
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
    const syncStart = (animation: Animation) => {
      if (leader.startTime !== null && leaderElapsed < 1) animation.startTime = leader.startTime;
    };

    for (const entry of after) {
      const {
        element,
        rect,
        next,
        kind,
        align,
        base,
        position: computedPosition,
        zIndex: computedZIndex,
        mediaHost,
        mediaAspect,
        bannerContent,
      } = entry;
      if (
        next.width <= 0 ||
        next.height <= 0 ||
        Math.max(rect.bottom, next.bottom) < view.top ||
        Math.min(rect.top, next.top) > view.bottom
      )
        continue;

      const leftDx = rect.left - next.left;
      const y = rect.top - next.top;
      const dw = Math.abs(rect.width - next.width);
      const dh = Math.abs(rect.height - next.height);
      const x =
        kind === 'bare'
          ? align === 'center'
            ? rect.left + rect.width / 2 - (next.left + next.width / 2)
            : align === 'right'
              ? rect.right - next.right
              : leftDx
          : leftDx;
      if (Math.abs(x) < 0.5 && Math.abs(y) < 0.5 && (kind === 'bare' || (dw < 0.5 && dh < 0.5))) continue;

      const position = element.style.position;
      const zIndex = element.style.zIndex;
      const transformOrigin = element.style.transformOrigin;
      const elevate = () => {
        if (computedZIndex === 'auto') {
          if (computedPosition === 'static') element.style.position = 'relative';
          element.style.zIndex = '1';
        }
      };
      // `#app-sidebar` animates layout (`width` / `margin-right`) on the main thread. Using
      // `composite: 'add'` when there is no base transform keeps the block FLIP locked to the
      // same main-thread commit as the drawer, preventing a 1-frame compositor lead (~5% kick
      // in the wrong direction on the opening frame of every expand/collapse).
      const additive = !base;

      // Fixed-height banners and underline tab bars animate isolated `width` (`contain: layout style`)
      // on the main thread rather than `clip-path` (which Blink composites 1 frame ahead of `#app-sidebar`,
      // flashing the right edge by dozens of pixels on narrowing). Native overflow clipping and corner
      // radii keep circular corners and centered overlays intact, decoded banner media zooms uniformly
      // from its exact pre-resize `object-cover` box, and natural DOM paint order (`zIndex` untouched)
      // keeps overlapping siblings like a profile avatar above the banner.
      if ((kind === 'banner' || kind === 'clip') && dw >= 0.5 && dh < 0.5) {
        const prevContain = element.style.contain;
        element.style.contain = 'layout style';
        const widthAnim = element.animate([{ width: `${rect.width}px` }, { width: `${next.width}px` }], {
          duration: blockDuration,
          easing: timing.easing,
          fill: 'both',
        });
        syncStart(widthAnim);

        let moveAnim: Animation | undefined;
        if (Math.abs(x) >= 0.5 || Math.abs(y) >= 0.5) {
          moveAnim = element.animate(
            additive
              ? [{ transform: `translate(${x}px, ${y}px)` }, { transform: 'none' }]
              : [{ transform: `translate(${x}px, ${y}px) ${base}` }, { transform: base }],
            { duration: blockDuration, easing: timing.easing, fill: 'both', composite: additive ? 'add' : 'replace' },
          );
          syncStart(moveAnim);
        }
        moves.current.push({
          animation: widthAnim,
          restore: () => {
            moveAnim?.cancel();
            element.style.contain = prevContain;
          },
        });

        if (kind === 'banner') {
          if (bannerContent) {
            const prevContentWidth = bannerContent.style.width;
            bannerContent.style.width = `${next.width}px`;
            moves.current.push({
              restore: () => {
                bannerContent.style.width = prevContentWidth;
              },
            });
          }

          if (mediaHost && mediaAspect) {
            const k0 = Math.max(rect.width / mediaAspect.w, rect.height / mediaAspect.h);
            const k1 = Math.max(next.width / mediaAspect.w, next.height / mediaAspect.h);
            const imgW = k1 * mediaAspect.w;
            const imgH = k1 * mediaAspect.h;
            const sigma0 = k0 / k1;
            const mediaDx = (rect.width - next.width) / 2;
            const prev = {
              left: mediaHost.style.left,
              top: mediaHost.style.top,
              right: mediaHost.style.right,
              bottom: mediaHost.style.bottom,
              width: mediaHost.style.width,
              height: mediaHost.style.height,
              transformOrigin: mediaHost.style.transformOrigin,
            };
            mediaHost.style.left = `${(next.width - imgW) / 2}px`;
            mediaHost.style.top = `${(next.height - imgH) / 2}px`;
            mediaHost.style.right = 'auto';
            mediaHost.style.bottom = 'auto';
            mediaHost.style.width = `${imgW}px`;
            mediaHost.style.height = `${imgH}px`;
            mediaHost.style.transformOrigin = '50% 50%';
            const mediaAnim = mediaHost.animate(
              [{ transform: `translateX(${mediaDx}px) scale(${sigma0})` }, { transform: 'none' }],
              { duration: blockDuration, easing: timing.easing, fill: 'both', composite: 'add' },
            );
            syncStart(mediaAnim);
            moves.current.push({
              animation: mediaAnim,
              restore: () => {
                mediaHost.style.left = prev.left;
                mediaHost.style.top = prev.top;
                mediaHost.style.right = prev.right;
                mediaHost.style.bottom = prev.bottom;
                mediaHost.style.width = prev.width;
                mediaHost.style.height = prev.height;
                mediaHost.style.transformOrigin = prev.transformOrigin;
              },
            });
          }
        }
        continue;
      }

      // Bare non-surface containers (Pagination, Footer rows, headings) translate cleanly
      // by their alignment anchor without scaling text or controls.
      const scale = kind !== 'bare' && (dw >= 0.5 || dh >= 0.5);
      const sx = scale ? rect.width / next.width : 1;
      const sy = scale ? rect.height / next.height : 1;
      if (kind !== 'banner' && kind !== 'clip') elevate();
      element.style.transformOrigin = '0 0';
      const fromTransform = scale ? `translate(${x}px, ${y}px) scale(${sx}, ${sy})` : `translate(${x}px, ${y}px)`;
      const animation = element.animate(
        additive
          ? [{ transform: fromTransform }, { transform: 'none' }]
          : [{ transform: `${fromTransform} ${base}` }, { transform: base }],
        { duration: blockDuration, easing: timing.easing, fill: 'both', composite: additive ? 'add' : 'replace' },
      );
      syncStart(animation);
      moves.current.push({
        animation,
        restore: () => {
          element.style.position = position;
          element.style.zIndex = zIndex;
          element.style.transformOrigin = transformOrigin;
        },
      });

      // Keep fixed-size thumbnail chrome (score/comment/format badges, video play button,
      // selection disc, spoiler/failure labels) at native size and corner inset while a
      // masonry card scales uniformly between column widths.
      if (kind === 'masonry' && scale && (Math.abs(sx - 1) >= 0.005 || Math.abs(sy - 1) >= 0.005)) {
        const badges = element.querySelectorAll<HTMLElement>('[data-card-badge]');
        for (const badge of badges) {
          const anchor = badge.dataset.cardBadge;
          if (!isBadgeAnchor(anchor) || badge.closest('[inert]')) continue;
          const prevOrigin = badge.style.transformOrigin;
          badge.style.transformOrigin = BADGE_ORIGIN[anchor];
          const badgeAnim = badge.animate(counterScaleKeyframes(sx, sy, anchor, badgeInset), {
            duration: blockDuration,
            easing: timing.easing,
            fill: 'both',
            composite: 'add',
          });
          syncStart(badgeAnim);
          moves.current.push({
            animation: badgeAnim,
            restore: () => {
              badge.style.transformOrigin = prevOrigin;
            },
          });
        }
      }
    }

    // Interruptions can leave width and margin-right on different clocks. Mirror each track
    // so fixed-size anchors follow the visible slot, not the pre-sized content underneath.
    const tracks = [widthTrack, marginTrack].filter(
      (entry): entry is NonNullable<typeof entry> =>
        entry !== null &&
        Number.isFinite(entry.start) &&
        Number.isFinite(entry.end) &&
        Math.abs(entry.end - entry.start) >= 0.5,
    );
    const followSlot = (element: HTMLElement, fraction: number) => {
      for (const { track, start, end } of tracks) {
        const trackTiming = track.effect!.getTiming();
        const animation = element.animate(
          [{ transform: `translateX(${(end - start) * fraction}px)` }, { transform: 'translateX(0px)' }],
          {
            duration: trackTiming.duration,
            delay: trackTiming.delay,
            easing: trackTiming.easing,
            fill: 'both',
            composite: 'add',
          },
        );
        animation.playbackRate = track.playbackRate;
        // A second click can precede the first frame of an existing track. Its start
        // time is still pending, but the replacement follower may start a frame later.
        const sync = () => {
          if (track.startTime !== null && animation.playState !== 'idle') animation.startTime = track.startTime;
        };
        if (track.startTime !== null) sync();
        else void track.ready.then(sync, () => {});
        moves.current.push({ animation, restore: () => {} });
      }
    };

    // The mascot sits on the held window rather than the destination-width content.
    const mascotDock = page.querySelector<HTMLElement>('[data-mascot-dock]');
    if (mascotDock) {
      const toX = targetWidth - heldWidth;
      if (Math.abs(toX) >= 0.5 || tracks.length) {
        const previousTransform = mascotDock.style.transform;
        mascotDock.style.transform = Math.abs(toX) >= 0.5 ? `translateX(${toX}px)` : '';
        moves.current.push({
          restore: () => {
            mascotDock.style.transform = previousTransform;
          },
        });
        followSlot(mascotDock, 1);
      }
    }

    for (const { element, rect, next } of anchors) {
      if (!next.width) continue;
      if (element.dataset.sidebarSticky === 'center') {
        followSlot(element, 0.5);
        continue;
      }
      followSlot(element, 1);
      // The shop column is centered at its max width. Only the change in the right
      // gutter travels independently of the slot; a newly docked cart has no prior inset.
      const insetX = rect.right - next.right - (slotWidth - targetWidth);
      if (!rect.width || Math.abs(insetX) < 0.5) continue;
      const animation = element.animate([{ transform: `translateX(${insetX}px)` }, { transform: 'none' }], {
        duration: blockDuration,
        easing: timing.easing,
        fill: 'both',
        composite: 'add',
      });
      syncStart(animation);
      moves.current.push({ animation, restore: () => {} });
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

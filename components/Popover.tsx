'use client';

import {
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { cn, clamp } from '@/lib/utils';
import { motionTier, scaledMs } from '@/lib/appearance';
import { HANDOFF_MS } from '@/lib/motionTokens';
import { SPRING_MS } from '@/lib/spring';
import { LIST_SPRING, listReveal, listTracks } from '@/lib/optionListMotion';
import { springTiming } from '@/lib/springTiming';
import { observeAnchorReflow } from '@/lib/anchorReflow';
import { readKeyboardViewport, subscribeKeyboardViewport } from '@/lib/keyboardInset';
import { OverlayLayerContext, revealRow, useOverlayLayer, useExitAnimation, useMounted } from '@/lib/overlay';
import ScrollArea from './ScrollArea';

const MENU_MARGIN = 8;
const VIEWPORT_PADDING = 12;
/** 18rem — past this the panel scrolls no matter how much room it has. */
export const POPOVER_MAX_HEIGHT = 288;
/**
 * Below this share of its trigger still on screen, a panel has lost the thing it hangs
 * off and closes. Half, not "any": a trigger half under the app bar is still the control
 * you pressed; a sliver is not, and an upward panel above it would be over the bar.
 */
const DETACH_BELOW = 0.5;

/**
 * Every ancestor that clips the anchor — the region it has to stay visible in. The
 * app scroller is one (it starts below the app bar, so "scrolled under the bar" is
 * "clipped"), and so is a dialog's scrolling body. A fixed ancestor pins everything
 * below it to the viewport, so the walk stops there.
 */
function clippingAncestors(element: HTMLElement): HTMLElement[] {
  const found: HTMLElement[] = [];
  for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.overflowX !== 'visible' || style.overflowY !== 'visible') found.push(node);
    if (style.position === 'fixed') break;
  }
  return found;
}

/** Keep the opening position on a complete row when the available area
 * would otherwise cut straight through a label. The user can still scroll
 * freely; use the actual row bounds rather than a nominal line height. */
function fitOptions(content: HTMLElement, frame: number, available: number) {
  const limit = available - frame;
  let last = 0;
  for (const child of content.children) {
    if (!(child instanceof HTMLElement)) continue;
    const bottom = child.offsetTop - content.offsetTop + child.offsetHeight;
    if (bottom > limit) break;
    if (child.getAttribute('role') === 'option') last = bottom;
  }
  // Fall back to the full available space if no complete option fits.
  return last ? last + frame : available;
}

function viewportBounds(anchor?: HTMLElement | null) {
  const { inset, offsetTop } = readKeyboardViewport();
  const page = anchor?.closest('.app-scroller')?.getBoundingClientRect();
  return {
    inPage: !!page,
    top: Math.max(offsetTop, page?.top ?? 0),
    bottom: Math.min(window.innerHeight - inset, page?.bottom ?? window.innerHeight),
  };
}

/** How much of the anchor is inside the viewport and every one of `clippers`. */
function visibleFraction(rect: DOMRect, clippers: HTMLElement[], bounds: ReturnType<typeof viewportBounds>): number {
  const area = rect.width * rect.height;
  if (area <= 0) return 0;
  let left = Math.max(rect.left, 0);
  let top = Math.max(rect.top, bounds.top);
  let right = Math.min(rect.right, window.innerWidth);
  let bottom = Math.min(rect.bottom, bounds.bottom);
  for (const clipper of clippers) {
    const box = clipper.getBoundingClientRect();
    left = Math.max(left, box.left);
    top = Math.max(top, box.top);
    right = Math.min(right, box.right);
    bottom = Math.min(bottom, box.bottom);
  }
  return (Math.max(0, right - left) * Math.max(0, bottom - top)) / area;
}

/**
 * The height a list of `rows` menu rows will come out at, for `estimatedHeight`.
 *
 * Commands default to 40dp rows. Field options and two-line suggestions
 * pass their own height. Include 2dp row gaps and the caller’s frame inset.
 *
 * Pass `suggestionRow`'s `height` rather than a literal, so the number the row lays
 * out at and the number the side is chosen against cannot be two different numbers.
 */
export function estimateMenuHeight(rows: number, rowHeight = 40, inset = 8): number {
  return rows * rowHeight + Math.max(0, rows - 1) * 2 + inset * 2;
}

/**
 * `py-1` at every size, because the min-height is what decides each of these rows: the
 * tallest content any of them holds is a `body-l` line over a `body-s` one (28 + 18 = 46px)
 * and that still clears 56 with 8px of padding, so the padding only governs a line that
 * *wraps* — the people search's failure sentence, the one row here that can.
 */
const ROW_BASE = 'flex w-full items-center gap-3 py-1 text-left select-none touch-manipulation';

export interface SuggestionRow {
  /** Spread with `useCombobox`'s `optionClassName(index)`, which adds the row's state. */
  className: string;
  /** For `estimateMenuHeight`; absent where the row takes the ordinary menu height. */
  height: number | undefined;
}

/**
 * Search suggestions align to the standalone bar: 8dp panel inset, 12dp row
 * inset, 24dp glyph, 12dp gap. Other rows use the field text inset.
 * The estimate is refined after wrapping at the actual menu width.
 */
export function suggestionRow({
  variant = 'menu',
  lines = 1,
}: { variant?: 'menu' | 'search'; lines?: 1 | 2 } = {}): SuggestionRow {
  if (variant === 'search') return { className: `${ROW_BASE} min-h-14 rounded-xs px-3`, height: 56 };
  if (lines === 2) return { className: `${ROW_BASE} min-h-14 rounded-xs px-1 sm:px-2`, height: 56 };
  return { className: `${ROW_BASE} min-h-10 rounded-xs px-1 sm:px-2`, height: undefined };
}

export interface PopoverHandle {
  /** The panel element, for a caller that needs its box or its subtree. */
  readonly element: HTMLDivElement | null;
  /** The box the rows scroll in — not the panel, which is the frame around it. */
  readonly scroller: HTMLDivElement | null;
}

interface PopoverProps {
  open: boolean;
  /** Called on Escape, on an outside press, or on a scroll that dismisses. */
  onClose: (refocus: boolean) => void;
  /** The control the panel hangs off. Its rect decides side, width and origin. */
  anchorRef: RefObject<HTMLElement | null>;
  children: ReactNode;
  /**
   * Height guess used to pick a side *before* the panel has been laid out.
   * Must track the real geometry: when it undershoots, the panel is judged to
   * fit below when it does not, and a scrollbar appears in a panel that had
   * room to open upwards instead.
   */
  estimatedHeight?: number;
  /** Cap on the panel's height. */
  maxHeight?: number;
  /** Match the anchor exactly. Intrinsically sized panels are centred on it. */
  matchAnchorWidth?: boolean;
  /** Extra classes on the panel, for its width. The 8dp inset is the panel's own. */
  className?: string;
  /** The frame owns the 8dp inset. Opt out for custom layouts like the emoji picker. */
  inset?: boolean;
  /** Field and search lists start at the painted edge. Commands keep a gap. */
  variant?: 'menu' | 'field' | 'search';
  handleRef?: RefObject<PopoverHandle | null>;
  id?: string;
  role?: string;
  'aria-label'?: string;
}

/** A pick can clear the query and close the list in the same commit. Keep the
 * actual rows (and their layout) inside the inert portal until it unmounts.
 * Reopening replaces them immediately, even halfway through an exit. */
function ListRows({ open, children }: { open: boolean; children: ReactNode }) {
  const [shown, setShown] = useState(children);
  if (open && !Object.is(shown, children)) setShown(children);
  return open ? children : shown;
}

/**
 * A floating panel anchored to a control.
 *
 * Match a choice list to the field. A clamped or detached menu floats
 * independently. Flip toward the larger region when the list will not fit.
 *
 * **What this owns**: the surface, where it goes, how it arrives and leaves, and how
 * it is dismissed. **What it does not own**: the content, or any roving focus inside
 * it — see `Menu` for that.
 */
export default function Popover({
  open,
  onClose,
  anchorRef,
  children,
  estimatedHeight,
  maxHeight = POPOVER_MAX_HEIGHT,
  matchAnchorWidth = true,
  className = '',
  inset = true,
  variant = 'menu',
  handleRef,
  id,
  role,
  'aria-label': ariaLabel,
}: PopoverProps) {
  const mounted = useMounted();
  const anchorName = `--list-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const nativeAnchor = useRef(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const windowRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  /* Kept in the tree past `open` so the exit has something to play on. The
     shared hook rather than a hand-rolled flag; `Modal` and `Sheet` hold
     themselves open the same way. */
  const rendering = useExitAnimation(open, variant === 'menu' ? SPRING_MS.fastEffects : SPRING_MS[LIST_SPRING[0]]);
  const placedPanel = useRef<HTMLDivElement | null>(null);
  const revealPose = useRef<{ progress: number; velocity: number } | null>(null);
  /* Only replacement search results resize the content; the initial reveal
     and dismissal use the same anchored spring as the other lists. */
  const heightSeen = useRef<number | null>(null);
  const heightRun = useRef<Animation | null>(null);
  const measured = useRef<{ rect: DOMRect; up: boolean; left: number; available: number } | null>(null);
  const [placement, setPlacement] = useState({
    inPage: false,
    attached: false,
    width: 0,
    up: false,
    available: maxHeight,
  });

  /* A live getter rather than a snapshot, so a caller reading `.element` always
     sees the current node without this having to re-run on every mount. */
  useImperativeHandle(
    handleRef,
    () => ({
      get element() {
        return panelRef.current;
      },
      get scroller() {
        return scrollRef.current;
      },
    }),
    [],
  );

  // The browser can apply the scroll offset directly on the compositor.
  // Keep the anchor live through the exit, even when the list is inert.
  useLayoutEffect(() => {
    const anchor = anchorRef.current,
      panel = panelRef.current;
    if (
      !rendering ||
      !mounted ||
      variant === 'menu' ||
      !anchor ||
      !panel ||
      !CSS.supports('position-anchor', anchorName) ||
      !CSS.supports('top', 'anchor(bottom)')
    )
      return;
    const previous = anchor.style.getPropertyValue('anchor-name');
    anchor.style.setProperty('anchor-name', anchorName);
    panel.style.setProperty('position-anchor', anchorName);
    nativeAnchor.current = true;
    return () => {
      nativeAnchor.current = false;
      anchor.style.setProperty('anchor-name', previous);
      panel.style.removeProperty('position-anchor');
    };
  }, [anchorRef, anchorName, mounted, rendering, variant]);

  const measure = useCallback(
    (rect: DOMRect, bounds = viewportBounds(variant === 'menu' ? null : anchorRef.current)) => {
      // Until the width commits, use the row estimate. Afterwards account for
      // wrapping, supporting lines and touch-sized command rows. Never
      // measure the animated height of a changing search suggestion list.
      const panel = panelRef.current;
      const content = contentRef.current;
      const scroll = scrollRef.current;
      const measuredHeight =
        panel &&
        content &&
        scroll &&
        (variant === 'menu' || (variant === 'field' && Math.abs(panel.offsetWidth - rect.width) < 1))
          ? content.offsetHeight + panel.offsetHeight - scroll.offsetHeight
          : undefined;
      const estimate = Math.min(measuredHeight ?? estimatedHeight ?? maxHeight, maxHeight);
      // Intrinsic menus already exist in the opening commit. For a matched panel the DOM
      // still has the previous width (or just its padding), so clamp against the new one.
      const panelWidth = matchAnchorWidth
        ? Math.min(rect.width, window.innerWidth - VIEWPORT_PADDING * 2)
        : (panelRef.current?.offsetWidth ?? 0);
      const aligned = matchAnchorWidth ? rect.left : rect.left + (rect.width - panelWidth) / 2;
      const left = clamp(aligned, VIEWPORT_PADDING, window.innerWidth - VIEWPORT_PADDING - panelWidth);
      const attached =
        variant !== 'menu' && matchAnchorWidth && Math.abs(left - rect.left) < 0.5 && panelWidth === rect.width;
      const gap = attached ? 0 : MENU_MARGIN;
      const spaceBelow = bounds.bottom - rect.bottom - gap - VIEWPORT_PADDING;
      const spaceAbove = rect.top - bounds.top - gap - VIEWPORT_PADDING;
      // A list that already fits above the field should not jump through it
      // as soon as scrolling frees the same amount of room below.
      const previous = measured.current;
      const keepAbove = attached && previous?.up && placedPanel.current === panel && spaceAbove >= estimate;
      const up = keepAbove || (estimate > spaceBelow && spaceAbove > spaceBelow);
      const available = clamp(up ? spaceAbove : spaceBelow, 0, maxHeight);
      const fitted =
        variant === 'field' && content && measuredHeight
          ? measuredHeight > available
            ? fitOptions(content, measuredHeight - content.offsetHeight, available)
            : maxHeight
          : available;
      const next = { inPage: bounds.inPage, attached, width: rect.width, up, available: fitted };
      measured.current = { rect, up, left, available: fitted };
      // Own coordinates outside React. A scroll need not wait for another
      // render, and a pending render cannot overwrite a newer position.
      if (panel) {
        // Native anchors resolve after animation callbacks, before paint. A
        // rect read in the scroll event would still see the previous snapshot.
        const pinned = attached && nativeAnchor.current;
        if (attached) panel.style.setProperty('--list-trigger-height', `${rect.height}px`);
        panel.style.left = pinned ? 'anchor(left)' : `${left}px`;
        panel.style.top = up ? 'auto' : pinned ? 'anchor(bottom)' : `${rect.bottom + gap}px`;
        panel.style.bottom = !up ? 'auto' : pinned ? 'anchor(top)' : `${window.innerHeight - rect.top + gap}px`;
      }
      setPlacement((prev) =>
        prev.inPage === next.inPage &&
        prev.attached === attached &&
        prev.width === rect.width &&
        prev.up === up &&
        prev.available === fitted
          ? prev
          : next,
      );
    },
    [estimatedHeight, maxHeight, matchAnchorWidth, variant, anchorRef],
  );

  /* Measure before the first paint of an opening panel, never after. Writing
     layout back as state from a layout effect is the documented React pattern
     for measure-then-position; after paint would show the panel at 0,0 for a
     frame. */
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    if (mounted && open && anchor) measure(anchor.getBoundingClientRect());
  }, [mounted, open, measure, anchorRef]);

  /* Refine the first estimate at the committed list width without re-reading
     the anchor or restarting a command menu’s entrance. */
  useLayoutEffect(() => {
    const geometry = measured.current;
    if (open && variant === 'field' && geometry && geometry.rect.width === placement.width) {
      measure(geometry.rect);
    }
  }, [open, variant, measure, placement.width]);

  const listSide = placement.attached ? (placement.up ? 'above' : 'below') : undefined;
  // A keyboard resize can change a list from one row to six without flipping it.
  // Rebase the percentage tracks on the new height so the crest stays within 8dp.
  const listLimit = listSide ? placement.available : undefined;
  /* Carry the trigger shape into the portal through the exit. */
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const panel = panelRef.current;
    if (!rendering || !listSide || !anchor || !panel) return;
    if (anchor.dataset.shape === 'pill') {
      panel.setAttribute('data-list-cap', anchor.dataset.size === 'sm' ? 'compact' : 'regular');
    }
    panel.toggleAttribute('data-list-paired', !!anchor.closest('.m3-field-pair'));
    return () => {
      panel.removeAttribute('data-list-cap');
      panel.removeAttribute('data-list-paired');
    };
  }, [anchorRef, listSide, rendering]);

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    if (!open || !listSide || !anchor) return;
    anchor.setAttribute('data-list-side', listSide);
    return () => anchor.removeAttribute('data-list-side');
  }, [anchorRef, listSide, open]);

  /* Keep the command morph separate from list expansion. A fixed hit box
     contains a springy backing and a reveal of unscaled rows. Capture
     the interrupted pose before reversing the tracks. */
  useLayoutEffect(() => {
    if (!mounted || !rendering) {
      placedPanel.current = null;
      revealPose.current = null;
      heightRun.current?.cancel();
      heightRun.current = null;
      heightSeen.current = null;
      return;
    }
    const panel = panelRef.current;
    const content = contentRef.current;
    const anchor = anchorRef.current;
    const geometry = measured.current;
    if (!panel || !content || !anchor || !geometry) return;
    // Wait for the measured width and side to commit before seeding either kind of
    // menu. Starting with a previous placement would immediately restart the entrance.
    if (placement.width !== geometry.rect.width || placement.up !== geometry.up) return;
    if (listLimit !== undefined && listLimit !== geometry.available) return;
    if (matchAnchorWidth && placement.width <= 0) return;

    const tier = motionTier('overlay');
    const morph = variant === 'menu' && tier === 'standard';
    const surface = surfaceRef.current;
    const mask = windowRef.current;
    const slot = mask?.querySelector<HTMLDivElement>(':scope > .os-slot-popover');
    const reveal = surface && mask && slot && listSide && tier === 'standard';
    // Read the resting corner before animating only the edge facing the list.
    const controls = anchor.matches('button')
      ? [anchor]
      : Array.from(anchor.querySelectorAll<HTMLElement>(':scope > fieldset, :scope > button'));
    const radius = anchor.dataset.shape === 'pill' ? geometry.rect.height / 2 : 8;
    const panelHeight = reveal ? panel.offsetHeight : 0;
    const rowInset = reveal ? Math.max(0, (panelHeight - slot.clientHeight) / 2) : 0;
    let collapsed = 'none';
    if (morph) {
      const width = panel.offsetWidth;
      const height = panel.offsetHeight;
      if (width === 0 || height === 0) return;
      const target = open ? geometry.rect : anchor.getBoundingClientRect();
      const rawX = target.width / width;
      const rawY = target.height / height;
      const normalization = Math.max(1, rawX, rawY);
      const sx = rawX / normalization;
      const sy = rawY / normalization;
      const x = target.left + target.width / 2 - geometry.left - (width * sx) / 2;
      const y = placement.up ? height + MENU_MARGIN - height * sy : -MENU_MARGIN;
      collapsed = `translate(${x}px, ${y}px) scale(${sx}, ${sy})`;
    }
    const firstPlacement = placedPanel.current !== panel;
    placedPanel.current = panel;
    const panelStyle = getComputedStyle(panel);
    const fromTransform = firstPlacement && open ? collapsed : panelStyle.transform;
    const pose = revealPose.current;
    const fromScale = firstPlacement && open ? 0 : (pose?.progress ?? 1);
    const toScale = open || !reveal ? 1 : 0;
    const fromOpacity = firstPlacement && open ? '0' : panelStyle.opacity;
    const fromContentOpacity = firstPlacement && open && morph ? '0' : getComputedStyle(content).opacity;
    const transform = open ? 'none' : collapsed;
    const opacity = open ? '1' : '0';
    panel.style.transform = transform;
    panel.style.opacity = opacity;
    if (surface) surface.style.transform = 'none';
    if (mask && slot) mask.style.transform = slot.style.transform = 'none';
    content.style.opacity = morph && !open ? '0' : '1';

    if (tier === 'off') return;

    if (
      fromOpacity === opacity &&
      fromTransform === transform &&
      fromContentOpacity === content.style.opacity &&
      (!reveal || fromScale === toScale)
    )
      return;
    const running: Animation[] = [];
    let readPose: (() => { progress: number; velocity: number }) | undefined;
    if (reveal && fromScale !== toScale) {
      const duration = scaledMs(SPRING_MS[LIST_SPRING[toScale]], 'overlay');
      const motion = listReveal(fromScale, toScale, pose?.velocity ?? 0, panelHeight, duration);
      const tracks = listTracks(motion, placement.up, rowInset);
      const play = (node: Element, track: typeof tracks.surface) => {
        const animation = node.animate(track.keyframes, { duration, easing: track.easing, fill: 'both' });
        running.push(animation);
        return animation;
      };
      const backing = play(surface, tracks.surface);
      play(mask, tracks.mask);
      play(slot, tracks.rows);
      play(slot, tracks.follow);
      play(slot, tracks.ink);
      play(panel, tracks.visibility);
      const arrow = anchor.querySelector<SVGElement>('[data-list-chevron]');
      if (arrow) play(arrow, tracks.arrow);
      const joint = tracks.joint(radius, panel.hasAttribute('data-list-paired'));
      for (const control of controls) play(control, joint);
      // A choice waits for a confirmed click. Show the first moving sample on
      // its first paint instead of spending a frame fully hidden. A reversal
      // must start at the live pose; editable suggestions already follow input.
      if (firstPlacement && open && controls.some((control) => control.matches('button[role=combobox]'))) {
        const leadMs = Math.min(1000 / 60, duration * 0.05);
        for (const animation of running) animation.currentTime = leadMs;
      }
      readPose = () => {
        if (backing.currentTime == null) return { progress: toScale, velocity: 0 };
        const ms = clamp(Number(backing.currentTime), 0, duration);
        return { progress: motion.at(ms / duration), velocity: motion.velocity(ms) };
      };
    } else if (!reveal) {
      running.push(
        panel.animate([{ opacity: fromOpacity }, { opacity }], {
          ...springTiming('fastEffects', 'overlay'),
          fill: 'both',
        }),
      );
    }
    if (fromTransform !== transform) {
      running.push(
        panel.animate([{ transform: fromTransform }, { transform }], {
          ...springTiming('fastSpatial', 'overlay'),
          fill: 'both',
        }),
      );
    }
    if (morph) {
      // Only hidden content waits for the surface to expand — the hand-off, by which the
      // unfolding spring is most of the way there. A reversal with visible text picks up its
      // opacity immediately from the current frame.
      const delay = open && Number(fromContentOpacity) < 0.05 ? scaledMs(HANDOFF_MS, 'overlay') : 0;
      running.push(
        content.animate([{ opacity: fromContentOpacity }, { opacity: content.style.opacity }], {
          ...springTiming('fastEffects', 'overlay'),
          delay,
          fill: 'both',
        }),
      );
    }

    let active = true;
    Promise.all(running.map((animation) => animation.finished)).then(
      () => {
        if (!active) return;
        running.forEach((animation) => animation.cancel());
      },
      () => {},
    );

    return () => {
      revealPose.current = readPose?.() ?? { progress: toScale, velocity: 0 };
      active = false;
      for (const animation of running) {
        // List transforms and corners are rebuilt from one live spring pose.
        // Never commit their transient values to the trigger or a new list.
        if (animation.playState !== 'idle' && !reveal) {
          try {
            animation.commitStyles();
          } catch {
            // A detached panel has no pose to preserve.
          }
        }
        animation.cancel();
      }
    };
  }, [
    open,
    mounted,
    rendering,
    placement.up,
    placement.width,
    listSide,
    listLimit,
    anchorRef,
    variant,
    matchAnchorWidth,
  ]);

  /* Search results can change while open. Let replacement rows follow their
     content height on the layout spring; never double-animate the entrance. */
  useLayoutEffect(() => {
    const panel = panelRef.current;
    const box = contentRef.current;
    const scroller = scrollRef.current;
    if (!open) {
      // Freeze the visible height for the fold. A reversal can resize from
      // here; the portal teardown above clears both the run and the height.
      heightRun.current?.pause();
      return;
    }
    if (!mounted || variant !== 'search' || !panel || !box || !scroller) return;
    const geometry = measured.current;
    if (!geometry || placement.width !== geometry.rect.width || placement.available !== geometry.available) return;
    /* The height on screen. A run in flight *is* that height, and reading it before the run
       is let go is what makes an interruption continuous. With nothing running, the commit has
       already replaced the layout, so the only honest source is the height remembered from the
       last pass — this is the one thing a layout effect cannot read, and the reason
       `FollowHeight` reaches for `getSnapshotBeforeUpdate` instead. */
    const live = heightRun.current ? box.getBoundingClientRect().height : heightSeen.current;
    heightRun.current?.cancel();
    heightRun.current = null;
    box.style.height = '';
    box.style.clipPath = '';

    const natural = box.getBoundingClientRect().height;
    heightSeen.current = natural;
    if (live == null || motionTier('overlay') === 'off') return;
    /* Both ends are clamped to what the panel can actually show, because height above that
       belongs to the scroller: a shrink from eight rows to two would otherwise spend its
       first 58% invisible and then fall off a cliff. The frame is the panel's own padding,
       measured rather than assumed, since a caller may set its own. */
    const cap = Math.max(0, placement.available - (panel.offsetHeight - scroller.offsetHeight));
    const from = Math.min(live, cap);
    const to = Math.min(natural, cap);
    if (Math.abs(to - from) < 0.5) return;

    // Only the bottom edge, so a row's ring or its wave stays whole on the other three.
    box.style.clipPath = 'inset(-100vmax -100vmax 0 -100vmax)';
    const timing = springTiming('layout', 'overlay');
    const animation = box.animate([{ height: `${from}px` }, { height: `${to}px` }], {
      ...timing,
      fill: 'both',
    });
    heightRun.current = animation;
    const release = () => {
      if (heightRun.current !== animation) return;
      heightRun.current = null;
      animation.cancel();
      box.style.clipPath = '';
    };
    animation.finished.then(release, release);
  }, [open, mounted, rendering, variant, children, placement.width, placement.available]);

  /* The latest close handler, for listeners that must not re-subscribe on every
     render of a caller passing an inline function. */
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  /* Reposition against scroll and resize rather than trapping the page: a
     popover is not modal, the page behind it stays live — until the trigger it
     hangs off scrolls out from under it. Then it closes, as a native menu does:
     it used to keep repositioning against a trigger that had gone under the app
     bar, a panel painted over the chrome and attached to nothing. Closing moves
     focus that was inside the panel back to the trigger *without scrolling to it*,
     so the page stays where the user put it and the keyboard is not dropped.

     Track only the anchor’s scroll ancestors, never the list’s own viewport. */
  useEffect(() => {
    if (!open) return;
    const anchor = anchorRef.current;
    if (!anchor) return;
    const clippers = clippingAncestors(anchor);
    const follow = () => {
      const rect = anchor.getBoundingClientRect();
      const bounds = viewportBounds(variant === 'menu' ? null : anchor);
      if (visibleFraction(rect, clippers, bounds) < DETACH_BELOW) {
        const panel = panelRef.current;
        if (panel && panel.contains(document.activeElement)) anchor.focus({ preventScroll: true });
        onCloseRef.current(false);
        return;
      }
      measure(rect, bounds);
    };
    const stop = observeAnchorReflow(anchor, follow, variant === 'menu' ? 'frame' : 'immediate');
    if (variant === 'menu') return stop;
    const keyboard = subscribeKeyboardViewport(follow);
    const observer = new ResizeObserver(follow);
    observer.observe(anchor);
    // A sibling can move the field without resizing it. Pixel-positioned lists in particular
    // cannot rely on the browser to follow an animated change in a compound field.
    const layout = anchor.closest('[data-list-layout]');
    if (layout) observer.observe(layout);
    if (variant === 'field' && contentRef.current) observer.observe(contentRef.current);
    return () => {
      stop();
      keyboard();
      observer.disconnect();
    };
  }, [open, measure, anchorRef, variant]);

  /* Changing the available space can hide an unchanged active option.
     Observe the viewport, not scroll events: manual scrolling must win. */
  useEffect(() => {
    const list = scrollRef.current;
    const anchor = anchorRef.current;
    if (!open || variant === 'menu' || !anchor || !list) return;
    const observer = new ResizeObserver(() => {
      const owner = anchor.matches('[role=combobox]') ? anchor : anchor.querySelector('[role=combobox]');
      const id = owner?.getAttribute('aria-activedescendant');
      const active = id ? document.getElementById(id) : null;
      if (active && list.contains(active) && list.clientHeight > 0) {
        revealRow(list, active, active.hasAttribute('data-option') ? 0 : undefined);
      }
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, [open, variant, anchorRef]);

  useEffect(() => {
    if (!open) return;
    let outsideTouch: number | undefined;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target) || anchorRef.current?.contains(target)) return;
      // The browser cancels a touch pointer when scrolling takes over. Wait
      // for a completed tap before dismissing a list; do not block the pan.
      if (variant !== 'menu' && event.pointerType === 'touch') {
        outsideTouch = event.pointerId;
        return;
      }
      onCloseRef.current(false);
    };
    const finishTouch = (event: PointerEvent) => {
      if (event.pointerId !== outsideTouch) return;
      outsideTouch = undefined;
      if (event.type === 'pointerup') onCloseRef.current(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('pointerup', finishTouch, true);
    document.addEventListener('pointercancel', finishTouch, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('pointerup', finishTouch, true);
      document.removeEventListener('pointercancel', finishTouch, true);
    };
  }, [open, anchorRef, variant]);

  const closeAndRefocus = useCallback(() => onClose(true), [onClose]);
  const layer = useOverlayLayer(open && mounted && rendering, panelRef, {
    onClose: closeAndRefocus,
    modal: false,
  });

  if (!mounted || !rendering) return null;

  return createPortal(
    <OverlayLayerContext.Provider value={layer}>
      <div
        ref={panelRef}
        id={id}
        role={role}
        data-list-position={listSide}
        /* Padding and section headers should not steal the caret or commit a row. */
        onMouseDown={variant === 'menu' ? undefined : (event) => event.preventDefault()}
        aria-label={ariaLabel}
        /* `inert` while leaving, not `pointer-events: none`. The panel is held in
         * the tree for the exit, and for those milliseconds it was still a focusable
         * subtree in the accessibility tree — a Tab after commit could land inside a
         * menu that was visibly going away. `pointer-events` only stops the pointer;
         * `inert` (React 19) takes a subtree out of the tab order and the
         * accessibility tree together. Declarative rather than set in the exit
         * effect, so re-opening inside the exit window cannot leave a live panel
         * inert. */
        inert={!open}
        style={{
          zIndex: layer.depth ? `calc(var(--z-popover) + ${layer.depth})` : undefined,
          position: 'fixed',
          // The command morph computes its translation from the panel’s top left.
          transformOrigin: variant === 'menu' ? '0 0' : undefined,
          width: matchAnchorWidth ? placement.width : undefined,
          /* A panel wider than the screen has to shrink, not merely be pushed
           inward — the clamp above can only move it. */
          maxWidth: `calc(100vw - ${VIEWPORT_PADDING * 2}px)`,
          maxHeight: `${placement.available}px`,
        }}
        className={cn(
          'text-on-surface flex flex-col',
          // A page list can still be following a fling during its inert exit.
          // It must pass behind chrome, unlike a list owned by a dialog.
          placement.inPage && !layer.depth ? 'z-page-list' : 'z-popover',
          inset && 'p-2',
          variant === 'menu'
            ? 'overflow-clip rounded-lg bg-surface-container shadow-e2 forced-boundary'
            : 'm3-option-list rounded-md',
          className,
        )}
      >
        {variant !== 'menu' && (
          <div data-list-paint="" aria-hidden="true" className="pointer-events-none absolute -z-10">
            <div ref={surfaceRef} data-list-surface="" className="absolute forced-boundary" />
          </div>
        )}
        {/* The outer clip holds the seam still; only the inner window follows the free edge. */}
        <div data-list-frame="" className={variant === 'menu' ? 'contents' : 'flex min-h-0 flex-col'}>
          <div
            ref={windowRef}
            data-list-window=""
            className={variant === 'menu' ? 'contents' : 'flex min-h-0 flex-col'}
          >
            {/* `popover-scrollbar` with `ScrollArea` floats over content with zero gutter,
          keeping short menus flush to the right edge and avoiding width shifts on growth.

          `overflow-y: auto` unconditionally, never a conditional hidden — the
          condition it replaced used an *estimated* content height, so a panel a few
          pixels past the estimate was judged to fit and clipped its last row. `auto`
          already means "a scrollbar only when one is needed". `overflow-x: hidden`
          beside it, spelled out: left `visible` it would compute to `auto` and make
          the box a horizontal scroller too, and `clip` is *used* as hidden next to a
          scrolling axis anyway (measured), so hidden is what applies either way.

          The viewport clips at the same corners as the options. Keeping the
          viewport relative makes it the offset parent, so `revealRow` can
          place the cursor from layout offsets rather than from a transformed rect. */}
            <ScrollArea
              axis="y"
              autoHide={variant === 'menu' ? 'auto' : 'never'}
              className={cn(
                'os-slot-popover flex min-h-0 flex-col',
                inset && (variant === 'menu' ? 'rounded-sm' : 'rounded-xs'),
              )}
              slotProps={{ 'data-os-inset': inset ? variant : undefined }}
              viewportRef={scrollRef}
              viewportProps={{ 'data-popover-scroller': '' }}
              viewportClassName={cn(
                'popover-scrollbar relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-y-contain',
                inset && (variant === 'menu' ? 'rounded-sm' : 'rounded-xs'),
              )}
            >
              <div ref={contentRef} role="presentation" className={inset ? 'flex flex-col gap-0.5' : undefined}>
                {variant === 'menu' ? children : <ListRows open={open}>{children}</ListRows>}
              </div>
            </ScrollArea>
          </div>
        </div>
      </div>
    </OverlayLayerContext.Provider>,
    document.body,
  );
}

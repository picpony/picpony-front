'use client';

import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from 'react';
import { getAppScroller } from '@/lib/appScroller';
import { MOTION_SPEED_SCALE } from '@/lib/appearance';
import { useHistoryLayer, type HistoryLayer } from '@/lib/historyLayers';
import { focusLanding, focusPageLanding } from '@/lib/focusLanding';
import { getImageHeroRuntime, subscribeImageHeroRuntime } from '@/lib/hero/runtime';
import { isImeEvent } from '@/lib/ime';

/* ---------------------------------------------------------------------------
 * Overlay behaviour — focus trap, scroll lock, exit hold, Esc — lives here, once,
 * composed by every surface that covers the page; never re-implement it at a call
 * site. Layout, shape and motion deliberately stay out.
 * ------------------------------------------------------------------------ */

/** True only after hydration, for portals that must not render on the server. */
export function useMounted(): boolean {
  return useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
}

/**
 * Keeps a surface in the tree for `durationMs` after `isOpen` goes false, so its
 * exit animation has something to play on; false until the first open, so a closed
 * overlay costs nothing on first paint.
 *
 * The hold is `durationMs * MOTION_SPEED_SCALE.slow` — the maximum tier, not the live
 * speed. A wall-clock timer that bounds an animation must take the maximum (the slow
 * tier): one written against the unscaled figure fires inside the motion it was meant
 * to outlast.
 */
export function useExitAnimation(isOpen: boolean, durationMs: number): boolean {
  const [rendering, setRendering] = useState(isOpen);
  const everOpened = useRef(isOpen);
  // Add one frame of slack so a slow-speed WAAPI exit started on rAF never clips before its final frame.
  const hold = Math.round(durationMs * MOTION_SPEED_SCALE.slow) + 24;

  useEffect(() => {
    if (isOpen) {
      everOpened.current = true;
      queueMicrotask(() => setRendering(true));
    } else if (everOpened.current) {
      const timer = setTimeout(() => setRendering(false), hold);
      return () => clearTimeout(timer);
    }
  }, [isOpen, hold]);

  return rendering;
}

/**
 * Scroll lock, refcounted — closing an inner overlay must not unlock the page while an
 * outer one is still up.
 *
 * Locks the app scroller, not the body: the shell hides the body and scrolls a main element
 * inside it, and that element reserves a stable gutter, so hiding it does not reflow the
 * content underneath. And a fixed "the app scroller" answer is wrong whenever the overlay
 * was opened inside something that scrolls independently, so the element that actually
 * scrolls under the trigger is found by walking up from the still-focused trigger.
 */
let scrollLocks = 0;
let lockedEl: HTMLElement | null = null;

function findScroller(from: Element | null): HTMLElement {
  for (let el = from; el instanceof HTMLElement; el = el.parentElement) {
    const overflowY = getComputedStyle(el).overflowY;
    if ((overflowY === 'auto' || overflowY === 'scroll') && el.scrollHeight > el.clientHeight) {
      return el;
    }
  }
  return getAppScroller() ?? document.body;
}

export function useScrollLock(isOpen: boolean): void {
  useEffect(() => {
    if (!isOpen) return;
    // The still-focused trigger tells us which scroller the user was actually looking at.
    const from = document.activeElement;
    if (scrollLocks === 0) {
      lockedEl = findScroller(from);
      lockedEl.style.overflow = 'hidden';
    }
    scrollLocks += 1;
    return () => {
      scrollLocks = Math.max(0, scrollLocks - 1);
      if (scrollLocks === 0 && lockedEl) {
        lockedEl.style.overflow = '';
        lockedEl = null;
      }
    };
  }, [isOpen]);
}

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex], [contenteditable]:not([contenteditable="false"])';

type ElementRef = RefObject<HTMLElement | null>;

interface OverlayOptions {
  onClose: () => void;
  /** A disabled Escape still belongs to this layer; it must not dismiss its parent. */
  closeOnEscape?: boolean;
  /** Menus own Escape but leave roving focus and Tab to their control. */
  modal?: boolean;
  /**
   * False for a modal surface that covers the page but not the app: focus still enters it on
   * open and returns on close, but Tab may leave it and nothing pulls focus back. The image
   * detail over a list is the one — the covered list is skipped by `skipCoveredTabStops`,
   * while the app bar and drawer stay live beside it, as they are on the detail's own page.
   */
  containFocus?: boolean;
  /** Portalled siblings that belong to the same surface, e.g. the detail back button. */
  additionalRefs?: readonly ElementRef[];
  /** A route overlay can outlive the element that originally opened it. */
  returnFocus?: () => HTMLElement | null;
  /**
   * Back closes this layer as well: it holds a same-URL history entry while open (see
   * `lib/historyLayers.ts`). `Modal` and `Sheet` turn it on; Back then obeys the same
   * `closeOnEscape` rule as Esc. Off for the image-detail overlay, whose entries are the
   * hero ladder's.
   */
  history?: boolean;
}

interface OverlayLayer {
  panelRef: ElementRef;
  options: RefObject<OverlayOptions>;
  parent: OverlayLayer | null;
  depth: number;
  /** This layer's history entry, when it has one — for ordering layers opened together. */
  history: RefObject<HistoryLayer | null>;
}

/** React ancestry survives portals. Effect order does not: when two nested
 *  dialogs open together, the child's effect runs before its parent's. */
export const OverlayLayerContext = createContext<OverlayLayer | null>(null);

// One listener and one ordered stack. Callback updates never re-order layers.
const layers: OverlayLayer[] = [];

function descendsFrom(layer: OverlayLayer, ancestor: OverlayLayer): boolean {
  for (let parent = layer.parent; parent; parent = parent.parent) {
    if (parent === ancestor) return true;
  }
  return false;
}

function rootsOf(layer: OverlayLayer): HTMLElement[] {
  return [layer.panelRef, ...(layer.options.current.additionalRefs ?? [])]
    .map((ref) => ref.current)
    .filter((el): el is HTMLElement => Boolean(el?.isConnected));
}

function available(el: HTMLElement): boolean {
  return (
    el.isConnected !== false &&
    !el.closest('[inert], [hidden], [aria-hidden="true"]') &&
    el.getClientRects().length > 0 &&
    getComputedStyle(el).visibility !== 'hidden'
  );
}

function activeLayers(): OverlayLayer[] {
  // A third-party lightbox marks the underlying tree inert while it owns focus.
  // Such a layer must not intercept its keys or pull focus out of the viewer.
  return layers.filter((layer) => rootsOf(layer).some(available));
}

/** The modal surface in charge of focus, and whether it holds focus inside itself. */
function focusScope(): { layer: OverlayLayer; roots: HTMLElement[]; contained: boolean } | null {
  const active = activeLayers();
  const index = active.findLastIndex((layer) => layer.options.current.modal !== false);
  if (index < 0) return null;
  const layer = active[index];
  return {
    layer,
    roots: active.slice(index).flatMap(rootsOf),
    contained: layer.options.current.containFocus !== false,
  };
}

/** The scope Tab cycles inside and focus is held in; null where focus may leave. */
function containingScope() {
  const scope = focusScope();
  return scope?.contained ? scope : null;
}

function focusPanel(layer: OverlayLayer, panelVerified = false): void {
  const panel = layer.panelRef.current;
  if (!panel || (!panelVerified && !available(panel))) return;
  const autoFocus = panel.querySelector<HTMLElement>('[data-autofocus]');
  (autoFocus && available(autoFocus) ? autoFocus : panel).focus({ preventScroll: true });
}

function focusableItems(roots: HTMLElement[]): HTMLElement[] {
  return Array.from(
    new Set(
      roots.flatMap((root) => [
        ...(root.matches(FOCUSABLE) ? [root] : []),
        ...root.querySelectorAll<HTMLElement>(FOCUSABLE),
      ]),
    ),
  ).filter((el) => {
    if (el.matches(':disabled') || !available(el)) return false;
    // Native editing hosts are tabbable without a tabindex attribute (their
    // DOM tabIndex property is nevertheless -1). Explicit -1 still opts out.
    return (
      el.tabIndex >= 0 || (!el.hasAttribute('tabindex') && el.isContentEditable && !el.parentElement?.isContentEditable)
    );
  });
}

/**
 * The box a popover's rows scroll in, from any element inside the panel — `Popover` marks
 * it, because the panel itself is the frame around it.
 */
export function popoverScrollerOf(within: HTMLElement): HTMLElement {
  return within.querySelector<HTMLElement>(':scope [data-popover-scroller]') ?? within;
}

/**
 * Keep the row a list's cursor is on visible **inside that list**, never by scrolling the
 * page — `scrollIntoView` walks every ancestor, and on a popover that means the page behind
 * it moves. Both lists with a cursor need it (`useCombobox`'s `aria-activedescendant` row and
 * `Select`'s), which is why the arithmetic is here rather than twice.
 *
 * **Layout offsets, never rects.** A menu's panel carries a scale transform through its whole
 * entrance and the search view's box carries a height animation; `getBoundingClientRect`
 * reports both and `offsetTop` reports neither. Measured against the scaled box, `Select`
 * revealed the chosen row of twenty 448px short of it. `Popover` makes the scroller the rows'
 * offset parent; the subtraction is the fallback for a caller whose rows share an outer one.
 *
 * The 8dp margin is the row gap's own step, and it leaves a sliver of the next row showing at
 * each end — what tells the reader the list continues past the cursor.
 */
export function revealRow(scroller: HTMLElement, row: HTMLElement, inset = 8): void {
  const top = row.offsetParent === scroller ? row.offsetTop : row.offsetTop - scroller.offsetTop;
  const bottom = top + row.offsetHeight;
  if (top < scroller.scrollTop + inset) scroller.scrollTop = top - inset;
  else if (bottom > scroller.scrollTop + scroller.clientHeight - inset) {
    scroller.scrollTop = bottom - scroller.clientHeight + inset;
  }
}

/** A portalled menu is last in document order. Tab leaves it relative to its
 *  trigger, not relative to that portal's DOM position. */
export function moveFocusFrom(anchor: HTMLElement | null, backwards: boolean, exclude?: HTMLElement | null): void {
  if (!anchor) return;
  const scope = containingScope();
  const items = focusableItems(scope?.roots ?? [document.body]).filter((el) => !exclude?.contains(el));
  const index = items.indexOf(anchor);
  if (index < 0 || !items.length) return;
  const next = (index + (backwards ? -1 : 1) + items.length) % items.length;
  items[next].focus({ preventScroll: true });
}

/**
 * Skip a covered page before Tab's default action can focus (and scroll) it. The detail and
 * app chrome keep their document order; all other Tab moves, including leaving the document,
 * remain native. Reuse the overlay's availability checks so hidden and disabled copies are
 * never chosen. No layout is read inside the covered subtree.
 */
export function skipCoveredTabStops(event: KeyboardEvent, covered: HTMLElement): void {
  if (
    event.key !== 'Tab' ||
    event.defaultPrevented ||
    isImeEvent(event) ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    covered.getAttribute('aria-hidden') !== 'true'
  )
    return;
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || covered.contains(active)) return;
  const direction = event.shiftKey ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING;
  if (!(active.compareDocumentPosition(covered) & direction)) return;
  const candidates = focusableItems([document.body]).filter(
    (element) => active.compareDocumentPosition(element) & direction,
  );
  const target = event.shiftKey ? candidates.at(-1) : candidates[0];
  if (!target || !(covered.compareDocumentPosition(target) & direction)) return;
  event.preventDefault();
  target.focus({ preventScroll: true });
}

function onOverlayKeyDown(event: KeyboardEvent): void {
  if (event.defaultPrevented || isImeEvent(event)) return;
  if (event.key === 'Escape') {
    const top = activeLayers().at(-1);
    if (!top) return;
    event.preventDefault();
    event.stopPropagation();
    if (top.options.current.closeOnEscape !== false) top.options.current.onClose();
    return;
  }
  if (event.key !== 'Tab') return;
  const scope = containingScope();
  if (!scope) return;
  const items = focusableItems(scope.roots);
  const index = items.indexOf(document.activeElement as HTMLElement);
  // The initial focus is normally the panel (tabIndex=-1). Both Tab directions
  // must enter the cycle from there; Shift+Tab must never escape to the page.
  if (
    items.length === 0 ||
    index < 0 ||
    (!event.shiftKey && index === items.length - 1) ||
    (event.shiftKey && index === 0)
  ) {
    event.preventDefault();
    const target = event.shiftKey ? items.at(-1) : items[0];
    if (target) target.focus({ preventScroll: true });
    else focusPanel(scope.layer);
  }
}

function onOverlayFocus(event: FocusEvent): void {
  const scope = containingScope();
  if (!scope || scope.roots.some((root) => root.contains(event.target as Node))) return;
  focusPanel(scope.layer);
}

/* ---------------------------------------------------------------------------
 * The page under a modal layer.
 *
 * `aria-modal` alone is a request that some screen readers ignore (iOS VoiceOver
 * historically among them), so while a modal surface portalled *outside* the shell is up,
 * the shell's root (`[data-app-root]`) is made `inert` — out of the tab order and the
 * accessibility tree together. Portals (dialogs, sheets, menus, tooltips, toasts) mount on
 * `<body>`, outside that root, so none of them is caught by it. A modal layer *inside* the
 * root (the phone drawer, the image-detail overlay) does not trigger it, or it would make
 * itself inert. Only an `inert` this module set is ever removed.
 * ------------------------------------------------------------------------ */

let inertRoot: HTMLElement | null = null;
const modalListeners = new Set<() => void>();

function isModal(layer: OverlayLayer) {
  return layer.options.current.modal !== false;
}

function syncBackground() {
  const root = document.querySelector<HTMLElement>('[data-app-root]');
  const covered =
    Boolean(root) &&
    layers.some((layer) => {
      const panel = layer.panelRef.current;
      return isModal(layer) && Boolean(panel?.isConnected) && !root!.contains(panel);
    });
  if (inertRoot && (inertRoot !== root || !covered)) {
    inertRoot.inert = false;
    inertRoot = null;
  }
  if (covered && root && !inertRoot && !root.inert) {
    root.inert = true;
    inertRoot = root;
  }
  modalListeners.forEach((listener) => listener());
}

/** Whether a modal surface (dialog, sheet, modal drawer, the image detail) is up. */
export function hasModalLayer(): boolean {
  return layers.some(isModal);
}

/** Subscribe to `hasModalLayer` alone (a `useSyncExternalStore` source). */
export function subscribeModalLayers(listener: () => void): () => void {
  modalListeners.add(listener);
  return () => {
    modalListeners.delete(listener);
  };
}

/**
 * Nothing is asking for the user's attention: no modal layer, no hero flight, no route
 * transition. The app's own interruptions (the announcement) wait for this rather than
 * stacking a second modal task on top of the one the user is in.
 */
export function isScreenQuiet(): boolean {
  if (typeof document === 'undefined') return false;
  if (hasModalLayer()) return false;
  const root = document.documentElement;
  if (root.dataset.imageHeroTransition) return false;
  const phase = root.dataset.imageHeroState;
  if (phase && phase !== 'gallery-idle' && phase !== 'detail-idle') return false;
  return !document.querySelector('[data-route-transit]');
}

/** Subscribe to `isScreenQuiet` (a `useSyncExternalStore` source). */
export function subscribeScreenQuiet(listener: () => void): () => void {
  modalListeners.add(listener);
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-image-hero-transition', 'data-image-hero-state'],
  });
  const scroller = getAppScroller();
  if (scroller) observer.observe(scroller, { attributes: true, attributeFilter: ['data-route-transit'] });
  return () => {
    modalListeners.delete(listener);
    observer.disconnect();
  };
}

function isHeroTransitionActive(): boolean {
  const phase = getImageHeroRuntime().phase;
  return phase !== 'gallery-idle' && phase !== 'detail-idle';
}

/**
 * Release focus left on a gallery card behind a live detail overlay without forcing layout:
 * `useOverlayLayer` defers `panel.focus()` to the next rAF past `detail-idle` so Open settle
 * stays layout-free, and the covered `<main>` avoids `inert` (which would blur on its own).
 * Releasing the covered card immediately ensures `ArrowLeft`/`ArrowRight`/`Enter` pressed on
 * the first frame of `detail-idle` never target the hidden gallery link underneath.
 */
function blurCoveredGalleryFocus(): void {
  const active = document.activeElement;
  if (
    active instanceof HTMLElement &&
    typeof active.blur === 'function' &&
    Boolean(active.closest('[data-image-hero-gallery-scroll]'))
  ) {
    active.blur();
  }
}

/**
 * Registers one committed layer for Escape and, for modal surfaces, focus entry,
 * containment and restoration. Call with `open && mounted && rendering` for portals.
 * Focus waits for a hero's initially hidden destination to become visible.
 */
export function useOverlayLayer(isOpen: boolean, panelRef: ElementRef, options: OverlayOptions): OverlayLayer {
  const latest = useRef(options);
  const parent = useContext(OverlayLayerContext);
  const historyParent = useMemo(() => {
    for (let candidate = parent; candidate; candidate = candidate.parent) {
      if (candidate.options.current.history) return candidate.history;
    }
    return null;
  }, [parent]);
  const history = useHistoryLayer(isOpen, () => latest.current.onClose(), {
    enabled: Boolean(options.history),
    dismissible: options.closeOnEscape !== false,
    parent: historyParent,
  });
  const layer = useMemo(
    () => ({ panelRef, options: latest, parent, depth: (parent?.depth ?? -1) + 1, history }),
    [panelRef, parent, history],
  );
  useLayoutEffect(() => {
    latest.current = options;
  });
  useEffect(() => {
    if (!isOpen) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const isDetailOverlay = Boolean(panelRef.current?.hasAttribute('data-image-detail-overlay'));
    const childIndex = layers.findIndex((candidate) => descendsFrom(candidate, layer));
    if (childIndex < 0) layers.push(layer);
    else layers.splice(childIndex, 0, layer);
    if (layers.length === 1) {
      // Bubble lets the focused control consume its own keys first. In
      // particular, the rich-text editor handles Tab inside lists and tables with preventDefault.
      document.addEventListener('keydown', onOverlayKeyDown);
      document.addEventListener('focusin', onOverlayFocus, true);
    }
    syncBackground();
    let frame = 0;
    let stopHeroWait: (() => void) | null = null;
    let cancelled = false;
    const clearHeroWait = () => {
      stopHeroWait?.();
      stopHeroWait = null;
    };
    const waitForHeroSettle = () => {
      if (cancelled || stopHeroWait) return;
      stopHeroWait = subscribeImageHeroRuntime(() => {
        if (cancelled || isHeroTransitionActive()) return;
        clearHeroWait();
        if (isDetailOverlay && getImageHeroRuntime().phase === 'detail-idle') {
          blurCoveredGalleryFocus();
        }
        if (!frame) frame = requestAnimationFrame(enter);
      });
    };
    const enter = () => {
      frame = 0;
      if (cancelled || latest.current.modal === false) return;
      const panel = panelRef.current;
      // Avoid polling layout or moving focus on a detail overlay while Hero owns the flight.
      if (panel?.hasAttribute('data-image-detail-overlay') && isHeroTransitionActive()) {
        waitForHeroSettle();
        return;
      }
      if (!panel || !available(panel)) {
        if (isHeroTransitionActive()) {
          waitForHeroSettle();
          return;
        }
        frame = requestAnimationFrame(enter);
        return;
      }
      const isTopModal = (layers.length === 1 && layers[0] === layer) || focusScope()?.layer === layer;
      if (isTopModal && !rootsOf(layer).some((root) => root.contains(document.activeElement))) focusPanel(layer, true);
    };
    if (isDetailOverlay && isHeroTransitionActive()) {
      waitForHeroSettle();
    } else {
      if (isDetailOverlay && !panelRef.current?.hasAttribute('data-image-hero-leaving')) {
        blurCoveredGalleryFocus();
      }
      frame = requestAnimationFrame(enter);
    }
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      clearHeroWait();
      const departingRoots = rootsOf(layer);
      const index = layers.indexOf(layer);
      // React has already made the departing panel inert by cleanup time, so
      // its former place in the modal stack cannot be read from activeLayers.
      const wasTopModal = layers.findLast((candidate) => candidate.options.current.modal !== false) === layer;
      if (index >= 0) layers.splice(index, 1);
      if (layers.length === 0) {
        document.removeEventListener('keydown', onOverlayKeyDown);
        document.removeEventListener('focusin', onOverlayFocus, true);
      }
      // Before the focus restore below: the trigger lives in the root being released.
      syncBackground();
      if (latest.current.modal === false) return;

      const isDetailSuperseded = () =>
        isDetailOverlay &&
        (isHeroTransitionActive() ||
          layers.some((candidate) => candidate.panelRef.current?.hasAttribute('data-image-detail-overlay')));

      const restoreFocus = () => {
        // Stand down if a newer Hero flight or detail overlay already took over before restoration ran.
        if (isDetailSuperseded()) return;
        const scope = focusScope();
        const active = document.activeElement;
        /* Focus already inside the surface now in charge is not ours to move — including this
           same dialog opened again before this frame, whose panel is the very node that just
           departed (it stays mounted through its exit), so the departing-roots test below
           cannot tell them apart. Moving it pulled focus to the first field mid-typing: text
           meant for a second field landed in the first. */
        if (active instanceof HTMLElement && scope && scope.roots.some((root) => root.contains(active))) return;
        // A hero return exposes the gallery before its old route unmounts. Preserve a
        // new focus choice made there (or in a newer overlay) during that interval.
        if (
          active instanceof HTMLElement &&
          active !== document.body &&
          !departingRoots.some((root) => root.contains(active)) &&
          available(active)
        )
          return;
        const preferred = latest.current.returnFocus?.();
        const target = preferred ?? previous;
        /* A surface that does not contain focus leaves the rest of the app live, so a control out
           there — the app bar's 登录 under the image detail — is a place focus may return to. */
        if (
          target &&
          target !== document.body &&
          target.isConnected !== false &&
          (!scope || !scope.contained || scope.roots.some((root) => root.contains(target))) &&
          available(target)
        ) {
          target.focus({ preventScroll: true });
          /* A landing target (a page heading `focusLanding` gave a temporary tabindex) lost that
             tabindex when this dialog took the focus, so focusing it again is a silent no-op.
             After a password change the sign-out remount had landed on the heading, the
             sign-in dialog opened from there, and closing it left focus on the body. */
          if (document.activeElement !== target && !focusLanding(target) && wasTopModal && !scope) focusPageLanding();
        } else if (wasTopModal && scope) {
          focusPanel(scope.layer);
        } else if (wasTopModal) {
          /* The opener is gone and no surface is left to hold focus: land on the page, as a
             route change does, rather than on the body. */
          focusPageLanding();
        }
      };

      if (!isDetailOverlay) {
        // Wait for the closing commit to remove background inert. Never steal
        // focus from a newer dialog opened in the same commit.
        requestAnimationFrame(restoreFocus);
        return;
      }

      // Hero detail overlay teardown commits beside `gallery-idle` (removing `will-change`,
      // restoring thumbnail visibility and revealing bottom chrome). Running `returnFocus()` +
      // `available(target)` + `target.focus()` on that immediate rAF forces synchronous layout
      // right on the close settle frame. Yield two clean frames past `gallery-idle` into an
      // idle slice (or macrotask fallback) while flushing immediately on keyboard navigation.
      let restored = false;
      let f1 = 0;
      let f2 = 0;
      let idleId = 0;
      let timerId: ReturnType<typeof setTimeout> | 0 = 0;
      let stopHeroSettle: (() => void) | null = null;
      const cleanupDeferred = () => {
        if (f1) cancelAnimationFrame(f1);
        if (f2) cancelAnimationFrame(f2);
        if (idleId && typeof cancelIdleCallback === 'function') cancelIdleCallback(idleId);
        if (timerId) clearTimeout(timerId);
        stopHeroSettle?.();
        stopHeroSettle = null;
        f1 = 0;
        f2 = 0;
        idleId = 0;
        timerId = 0;
        document.removeEventListener('keydown', onEarlyKey, true);
      };
      const finishRestore = () => {
        if (restored) return;
        restored = true;
        cleanupDeferred();
        restoreFocus();
      };
      const onEarlyKey = (event: KeyboardEvent) => {
        if (isHeroTransitionActive()) return;
        if (event.key !== 'Tab' && event.key !== 'Enter' && event.key !== ' ') return;
        finishRestore();
      };
      document.addEventListener('keydown', onEarlyKey, true);

      const scheduleAfterSettle = () => {
        if (restored || f1 || f2 || idleId || timerId) return;
        f1 = requestAnimationFrame(() => {
          f1 = 0;
          if (restored) return;
          if (isDetailSuperseded()) {
            restored = true;
            cleanupDeferred();
            return;
          }
          f2 = requestAnimationFrame(() => {
            f2 = 0;
            if (restored) return;
            if (isDetailSuperseded()) {
              restored = true;
              cleanupDeferred();
              return;
            }
            if (typeof requestIdleCallback === 'function') {
              idleId = requestIdleCallback(finishRestore, { timeout: 120 });
            } else if (typeof setTimeout === 'function') {
              timerId = setTimeout(finishRestore, 0);
            } else {
              finishRestore();
            }
          });
        });
      };

      if (isHeroTransitionActive()) {
        stopHeroSettle = subscribeImageHeroRuntime(() => {
          if (isHeroTransitionActive()) return;
          stopHeroSettle?.();
          stopHeroSettle = null;
          if (getImageHeroRuntime().phase !== 'gallery-idle') {
            restored = true;
            cleanupDeferred();
            return;
          }
          scheduleAfterSettle();
        });
      } else {
        scheduleAfterSettle();
      }
    };
  }, [isOpen, layer, panelRef]);
  return layer;
}

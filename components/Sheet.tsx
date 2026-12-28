'use client';
'use no memo';

import { useEffect, useId, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { Observer, gsap } from '@/lib/motion';
import { clamp, cn } from '@/lib/utils';
import ScrollArea from './ScrollArea';
import { useEdgePanelMotion } from './useEdgePanelMotion';
import { useOverlayLayer, useScrollLock, OverlayLayerContext } from '@/lib/overlay';
import { useKeyboardViewport } from '@/lib/keyboardInset';

interface SheetProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  /** The sheet's name when it shows no `title`. */
  'aria-label'?: string;
  children: ReactNode;
  /** Cap the panel's height. A sheet taller than this is a dialog. */
  maxHeight?: string;
  closeOnOverlayClick?: boolean;
  /** Disable drag dismissal while an action must keep the sheet open. */
  closeOnSwipe?: boolean;
  /** Esc — and the system Back, which follows the same rule. */
  closeOnEscape?: boolean;
  /** Whether the system/browser Back closes the sheet (`lib/historyLayers.ts`). On by default. */
  closeOnBack?: boolean;
  bodyClassName?: string;
  /** Disable scrolling on the sheet body when an inner child owns scrolling. */
  bodyScrollable?: boolean;
  className?: string;
  /** Hide the drag handle for a sheet that is not draggable (rare). */
  hideHandle?: boolean;
  /**
   * Fires once the panel has left — `Modal`'s twin. For content that must hold still while the
   * sheet goes (a cart that was just checked out keeps its lines on the way down) and only then
   * reset.
   */
  onExited?: () => void;
}

/** Fraction of the panel's height you must cross for a slow drag to dismiss. */
const COMMIT_RATIO = 0.35;
/** px/s past which a flick dismisses regardless of distance travelled. */
const FLICK_VELOCITY = 500;
/** Matches GSAP Observer's `dragMinimum` when arbitrating horizontal vs downward sheet drags. */
const SHEET_AXIS_LOCK_PX = 8;

/** True when a touch began inside a scrollable descendant that still has room to scroll upward. */
function hasScrolledAncestor(target: EventTarget | null, boundary: HTMLElement): boolean {
  if (typeof Element === 'undefined' || !(target instanceof Element)) return false;
  for (let el: Element | null = target; el && el !== boundary; el = el.parentElement) {
    if (el.scrollTop > 0.5) return true;
  }
  return false;
}

function findTouchById(touches: TouchList, id: number): Touch | null {
  for (let index = 0; index < touches.length; index += 1) {
    if (touches[index].identifier === id) return touches[index];
  }
  return null;
}

/**
 * M3 modal bottom sheet.
 *
 * Three things make it a sheet rather than a dialog wearing different classes:
 *
 * - **Shape.** `rounded-t-2xl` (28dp) on the two visible corners, none on the two
 *   flush with the screen edge — the shape scale's dialog/sheet step.
 * - **Motion.** Compose's `ModalBottomSheet` pair: it arrives on **DefaultSpatial**
 *   (its overshoot past the bottom edge lands on `edge-skirt-b`, so no gap opens),
 *   leaves (and dismisses from drag) on **FastEffects**, and settles back open on
 *   **DefaultSpatial** (`anchoredDraggableMotion`); the scrim fades on DefaultEffects.
 *   Reduced keeps a fade and 8dp of travel; the finger stays in control on every tier.
 *   GSAP owns the transform for the whole
 *   lifetime rather than CSS keyframes, because the drag below writes the same
 *   property — two owners meant a released drag snapped back to zero before the
 *   exit keyframe could take it down.
 * - **The drag.** The panel tracks the finger; commits past 35% of its height or
 *   on a flick at any distance.
 *
 * The drag yields to an inner scroller: a downward drag only starts a dismiss when
 * the body is at the top, so a long list scrolls normally and only pulls the sheet
 * once it has nothing left to scroll.
 *
 * Focus, Escape, Back and the refcounted scroll lock come from `lib/overlay.ts`,
 * shared with `Modal`.
 */
export default function Sheet({
  isOpen,
  onClose,
  title,
  'aria-label': ariaLabel,
  children,
  maxHeight = 'max-h-[85dvh]',
  closeOnOverlayClick = true,
  closeOnSwipe = true,
  closeOnEscape = true,
  closeOnBack = true,
  bodyClassName = '',
  bodyScrollable = true,
  className = '',
  hideHandle = false,
  onExited,
}: SheetProps) {
  const { rendering, panelRef, scrimRef, cancel, settle } = useEdgePanelMotion('y', isOpen, onExited);
  const headerRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const pressOnScrim = useRef(false);
  const titleId = useId();

  useScrollLock(isOpen);
  const { inset: keyboardInset, viewportHeight } = useKeyboardViewport(isOpen && rendering);
  const layer = useOverlayLayer(isOpen && rendering, panelRef, {
    onClose,
    closeOnEscape,
    history: closeOnBack,
  });

  const onCloseRef = useRef(onClose);
  useLayoutEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  // Direct manipulation stays available even with motion off. Only the release is animated.
  const swiping = useRef(false);
  useLayoutEffect(() => {
    const restore = () => {
      swiping.current = false;
      settle(true);
    };
    if (!rendering || !isOpen || !closeOnSwipe) {
      // A busy surface can revoke dismissal under the finger or during the release.
      if (rendering && isOpen && swiping.current) restore();
      swiping.current = false;
      return;
    }
    const panel = panelRef.current;
    const scrim = scrimRef.current;
    if (!panel || !scrim) return;

    let height = 0;
    let originY = 0;
    let y = 0;
    let place: ((offset: number) => void) | null = null;
    let pending = false;
    let startedInBody = false;
    let touchId: number | null = null;
    let touchStartX = 0;
    let touchStartY = 0;

    const readRenderedY = () => {
      const matrix = getComputedStyle(panel).transform;
      if (!matrix || matrix === 'none') return 0;
      return clamp(new DOMMatrixReadOnly(matrix).m42, 0, height);
    };

    /* Suppress native vertical rubber-band bounce / pull-to-refresh on iOS Safari and Firefox
       Android once a downward pull begins or claims at `scrollTop <= 0.5`, while keeping upward
       body scrolling, horizontal swipes, multi-touch pinch, and `[data-no-sheet-drag]` native. */
    const onTouchStart = (event: TouchEvent) => {
      touchId = null;
      if (event.touches.length !== 1) return;
      const target = event.target;
      if (typeof Element !== 'undefined' && target instanceof Element && target.closest('[data-no-sheet-drag]')) {
        return;
      }
      if (hasScrolledAncestor(target, panel)) return;
      const touch = event.touches[0];
      touchId = touch.identifier;
      touchStartX = touch.clientX;
      touchStartY = touch.clientY;
    };

    const onTouchMove = (event: TouchEvent) => {
      if (event.touches.length !== 1) {
        touchId = null;
        return;
      }
      if (place) {
        if (event.cancelable) event.preventDefault();
        return;
      }
      if (touchId === null) return;
      const touch = findTouchById(event.touches, touchId);
      if (!touch || hasScrolledAncestor(event.target, panel)) {
        touchId = null;
        return;
      }
      const deltaX = touch.clientX - touchStartX;
      const deltaY = touch.clientY - touchStartY;
      if (deltaY < 0) {
        touchId = null;
        return;
      }
      if (Math.max(Math.abs(deltaX), Math.abs(deltaY)) >= SHEET_AXIS_LOCK_PX && Math.abs(deltaX) > deltaY) {
        touchId = null;
        return;
      }
      if (deltaY > 0 && deltaY >= Math.abs(deltaX) && event.cancelable) {
        event.preventDefault();
      }
    };

    const onTouchEnd = (event: TouchEvent) => {
      if (touchId !== null && !findTouchById(event.touches, touchId)) touchId = null;
    };

    const onTouchCancel = () => {
      touchId = null;
    };

    panel.addEventListener('touchstart', onTouchStart, { passive: true });
    panel.addEventListener('touchmove', onTouchMove, { passive: false });
    panel.addEventListener('touchend', onTouchEnd, { passive: true });
    panel.addEventListener('touchcancel', onTouchCancel, { passive: true });

    const observer = Observer.create({
      // Observer caches scroll targets globally. Never put a short-lived portal in that cache.
      target: document.body,
      // Touch only, like the drawer. A pointer-drag on desktop would fight
      // text selection inside the sheet, and those users have Esc and the scrim.
      type: 'touch',
      dragMinimum: SHEET_AXIS_LOCK_PX,
      lockAxis: true,
      tolerance: 4,
      ignoreCheck: (event) => {
        if (event.type !== 'touchstart' && event.type !== 'pointerdown' && event.type !== 'mousedown') return false;
        const target = event.target;
        return (
          !(target instanceof Element && panel.contains(target)) || Boolean(target.closest('[data-no-sheet-drag]'))
        );
      },
      onDragStart: (self) => {
        /* A sheet whose body (or an inner scroller, e.g. AssistantPanel's message log) is
           scrolled is being read, not dragged. Only once it has nothing left to scroll does a
           downward pull belong to the sheet. Anything outside the scroller — the handle, the
           header — can always start a drag. A leaving sheet takes none. */
        const body = bodyRef.current;
        startedInBody = self.event.target instanceof Node && Boolean(body?.contains(self.event.target));
        pending = self.isEnabled && (!startedInBody || !hasScrolledAncestor(self.event.target, panel));
      },
      onDrag: (self) => {
        const deltaY = (self.y ?? 0) - (self.startY ?? 0);
        if (pending) {
          if (!self.axis) return;
          pending = false;
          // Leave horizontal swipes and upward scrolling inside the body to the browser.
          if (self.axis !== 'y' || (startedInBody && deltaY < 0)) return;
          height = panel.offsetHeight;
          if (height <= 0) return;
          // Convert a partially completed percentage entrance to its rendered pixel offset once.
          originY = readRenderedY();
          cancel();
          gsap.set(panel, { yPercent: 0, y: originY });
          const setY = gsap.quickSetter(panel, 'y', 'px');
          const setOpacity = gsap.quickSetter(scrim, 'opacity');
          place = (offset) => {
            y = clamp(originY + offset, 0, height);
            setY(y);
            setOpacity(1 - y / height);
          };
          swiping.current = true;
        }
        place?.(deltaY);
      },
      onDragEnd: (self) => {
        pending = false;
        touchId = null;
        if (!place) return;
        place = null;
        const cancelled = self.event.type === 'touchcancel' || self.event.type === 'pointercancel';
        const dismiss = self.velocityY > FLICK_VELOCITY || y / height > COMMIT_RATIO;
        if (cancelled || !dismiss) {
          restore();
          return;
        }
        settle(false, () => {
          // A controlled parent can decline this close. Restore unless the commit disabled the gesture.
          flushSync(() => onCloseRef.current());
          if (observer.isEnabled) restore();
        });
      },
    });

    return () => {
      panel.removeEventListener('touchstart', onTouchStart);
      panel.removeEventListener('touchmove', onTouchMove);
      panel.removeEventListener('touchend', onTouchEnd);
      panel.removeEventListener('touchcancel', onTouchCancel);
      observer.kill();
      pending = false;
      place = null;
    };
  }, [cancel, closeOnSwipe, isOpen, panelRef, rendering, scrimRef, settle]);

  useEffect(() => {
    if (!rendering) return;
    const body = bodyRef.current;
    if (!body) return;
    const update = () => headerRef.current?.toggleAttribute('data-divided', body.scrollTop > 0);
    body.addEventListener('scroll', update, { passive: true });
    update();
    return () => body.removeEventListener('scroll', update);
  }, [rendering, hideHandle, title]);

  if (!rendering) return null;

  const overlayStyle: CSSProperties | undefined =
    layer.depth || keyboardInset > 0
      ? {
          ...(layer.depth ? { zIndex: `calc(var(--z-dialog) + ${layer.depth})` } : null),
          ...(keyboardInset > 0 ? { paddingBottom: `${keyboardInset}px` } : null),
        }
      : undefined;

  return createPortal(
    <OverlayLayerContext.Provider value={layer}>
      <div
        style={overlayStyle}
        /* A sheet is a dialog that docks to the bottom edge, so it shares the
         dialog layer — see the stacking-order block in globals.css. */
        className={cn('fixed inset-0 flex flex-col justify-end z-dialog')}
        onPointerDown={(event) => {
          pressOnScrim.current = event.target === scrimRef.current;
        }}
        /* `inert` while leaving — same reason as `Modal`'s: the panel outlives its
         own `isOpen` so the exit tween has a target, and `pointer-events` alone
         would leave a focusable, screen-reader-visible subtree on screen for
         those 200ms. */
        inert={!isOpen}
      >
        <div
          ref={scrimRef}
          className="bg-scrim-veil absolute inset-0"
          onClick={
            closeOnOverlayClick
              ? () => {
                  const started = pressOnScrim.current;
                  pressOnScrim.current = false;
                  if (started) onClose();
                }
              : undefined
          }
        />
        <div
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={title ? titleId : undefined}
          aria-label={title ? undefined : (ariaLabel ?? '对话框')}
          tabIndex={-1}
          style={
            keyboardInset > 0 && viewportHeight > 0
              ? { maxHeight: `${Math.max(160, viewportHeight - 16)}px` }
              : undefined
          }
          className={cn(
            'overlay-column @container/page relative flex w-full flex-col overflow-hidden focus-visible:outline-hidden',
            /* M3 puts the modal bottom sheet at elevation level 1 (`edge-skirt-b` carries
             `--shadow-e1` alongside the bottom skirt). Level 3 is the dialog/FAB/search
             step — a heavier shadow than the thing a sheet is a quieter alternative to. */
            'bg-surface-container-low text-on-surface rounded-t-2xl edge-skirt-b forced-boundary',
            // A sheet on a tablet or a desktop window should not run the whole
            // width of a 1600px screen; it stays a phone-width dock, centred.
            'mx-auto sm:max-w-lg',
            maxHeight,
            className,
          )}
        >
          {(!hideHandle || title) && (
            <div
              ref={headerRef}
              className="relative shrink-0 after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:h-px after:transition-[background-color] after:spring-fast-effects data-divided:after:bg-outline-variant"
            >
              {!hideHandle && (
                /* M3's drag handle: a 32×4dp bar in `on-surface-variant`, inside a 48dp
                 touch strip — the spec's unmodified `OnSurfaceVariant` (no alpha) at
                 the touch-target floor, so the one affordance telling a phone user
                 this panel can be pushed back down is at full strength. */
                /* No browser touch action on the strip or the title: the drag is the
                 sheet's, and a downward pan that reached the browser as well would start
                 its overscroll glow or pull-to-refresh under the finger. */
                <div className="flex h-12 shrink-0 touch-none items-center justify-center" aria-hidden="true">
                  <span className="bg-on-surface-variant h-1 w-8 rounded-full" />
                </div>
              )}
              {title && (
                <h2
                  id={titleId}
                  className={cn(
                    'text-title-l text-on-surface min-w-0 shrink-0 touch-none wrap-anywhere px-6 pb-2',
                    hideHandle ? 'pt-6' : 'pt-1',
                  )}
                >
                  {title}
                </h2>
              )}
            </div>
          )}
          <ScrollArea
            axis="both"
            enabled={bodyScrollable}
            className="os-slot-overlay flex min-h-0 flex-1 flex-col"
            slotProps={{ 'data-os-round-top': hideHandle && !title ? '' : undefined }}
            viewportRef={bodyRef}
            /* `data-app-scroll-container`, like `Modal`'s body: this is the box that
             scrolls, so anything inside that wants to scroll to an element has to
             find this rather than the page behind the sheet. */
            viewportProps={{ 'data-app-scroll-container': '' }}
            /* Overscroll is contained: a list that reaches its end keeps the rest of
             the fling rather than handing it to the page (or the browser) beneath. */
            viewportClassName={cn(
              'popover-scrollbar min-h-0 flex-1',
              bodyScrollable ? 'overflow-y-auto overscroll-y-contain' : 'overflow-hidden',
              bodyClassName || cn('px-6', !hideHandle || title ? 'pt-2' : 'pt-6'),
            )}
          >
            {children}
          </ScrollArea>
          {/* The dock sits against the screen edge, so it owns the home-indicator
            inset. `max()` rather than a flat value: on a device with no inset
            the sheet would otherwise carry 34px of dead space. */}
          <div className={cn(keyboardInset > 0 ? 'h-4' : 'h-[max(1rem,env(safe-area-inset-bottom))]', 'shrink-0')} />
        </div>
      </div>
    </OverlayLayerContext.Provider>,
    document.body,
  );
}

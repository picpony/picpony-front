'use client';
/* `'use no memo'` for the same reason `lib/motion.ts` carries it: this component passes a
   hand-tuned `useGSAP` dependency list and deliberately omits `revertOnUpdate`, so it sits on the
   one path where a change in memoised identity changes when the GSAP context is torn down. Lift
   it with the tab and hero probes as guardrails. */ 'use no memo';

import { useCallback, useEffect, useId, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Observer, gsap, spring, useGSAP } from '@/lib/motion';
import { motionTier } from '@/lib/appearance';
import { SPRING_MS } from '@/lib/spring';
import { clamp, cn } from '@/lib/utils';
import ScrollArea from './ScrollArea';
import { useExitAnimation, useOverlayLayer, useMounted, useScrollLock, OverlayLayerContext } from '@/lib/overlay';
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
/** The longest exit clock — the scrim's DefaultEffects fade (the panel leaves sooner, on
 * FastEffects) — so the sheet stays mounted until both have gone. */
const EXIT_MS = SPRING_MS.defaultEffects;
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
 *   **DefaultSpatial** (`anchoredDraggableMotion`); the scrim fades on DefaultEffects. GSAP owns the transform for the whole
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
  closeOnEscape = true,
  closeOnBack = true,
  bodyClassName = '',
  bodyScrollable = true,
  className = '',
  hideHandle = false,
  onExited,
}: SheetProps) {
  const mounted = useMounted();
  const rendering = useExitAnimation(isOpen, EXIT_MS);
  const exited = useRef(onExited);
  useLayoutEffect(() => {
    exited.current = onExited;
  });
  /* The exit hold is the wall-clock bound at the slowest speed (`useExitAnimation`), so the panel
     is off screen by the time `rendering` falls. */
  const wasRendering = useRef(rendering);
  useEffect(() => {
    if (wasRendering.current && !rendering) exited.current?.();
    wasRendering.current = rendering;
  }, [rendering]);
  const panelRef = useRef<HTMLDivElement>(null);
  const placedPanel = useRef<HTMLDivElement | null>(null);
  const enterFrame = useRef(0);
  const scrimRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const pressOnScrim = useRef(false);
  const swipedClosed = useRef(false);
  const titleId = useId();

  useScrollLock(isOpen);
  const { inset: keyboardInset, viewportHeight } = useKeyboardViewport(isOpen && mounted && rendering);
  const layer = useOverlayLayer(isOpen && mounted && rendering, panelRef, {
    onClose,
    closeOnEscape,
    history: closeOnBack,
  });

  const handleClose = useCallback(() => onClose(), [onClose]);
  /* Read through a ref inside the Observer, for the reason `useDrawerSwipe`
     documents: a dependency that flips on every toggle leaves a second Observer
     alive holding a stale closure, because `useGSAP` defers cleanup to unmount
     unless `revertOnUpdate` is set. Written in an effect rather than in the
     render body — a render may be discarded, and a ref mutated during one that
     never commits is a write the committed tree does not know about. */
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  /* `isOpen` for the drag, `useDrawerSwipe`'s shape: written in a layout effect, in the commit
     that changes it, and a change made elsewhere while a finger holds the panel — Back, Esc, the
     caller — handed to the gesture there (`interrupt`). The enter/exit tween already carries the
     panel from where it is to React's state, so the gesture only has to end: it used to follow
     the finger for the rest of the exit hold, the panel jumping back up under it with the scrim
     returning, and its release then sprang the leaving sheet open or asked to close it again. */
  const openRef = useRef(isOpen);
  const interrupt = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    const changed = openRef.current !== isOpen;
    openRef.current = isOpen;
    if (changed) interrupt.current?.();
  });

  /* Enter on DefaultSpatial, exit on FastEffects — the pair `BottomSheet.kt` assigns.
   *
   * `overwrite: true` rather than `revertOnUpdate`: reverting would restore the
   * panel to its unanimated position — which for the enter tween is off-screen —
   * in the same frame the exit is trying to start from rest. */
  useGSAP(
    (_context, contextSafe) => {
      /* This hook does not revert on update (see above), so a returned cleanup would only
         run at unmount: the pending start is cancelled here, by the next run. */
      cancelAnimationFrame(enterFrame.current);
      enterFrame.current = 0;
      const panel = panelRef.current;
      const scrim = scrimRef.current;
      if (!rendering) {
        placedPanel.current = null;
        return;
      }
      if (!panel) return;

      if (isOpen) swipedClosed.current = false;
      if (!isOpen && swipedClosed.current) return;

      /* Seed only a newly mounted surface. Reopening during its exit keeps the
         current pose; a fromTo here sent it back to the bottom edge first. */
      if (placedPanel.current !== panel) {
        placedPanel.current = panel;
        gsap.set(panel, { y: '100%' });
        if (scrim) gsap.set(scrim, { opacity: 0 });
      }

      if (motionTier('overlay') === 'off') {
        gsap.killTweensOf(panel);
        if (scrim) gsap.killTweensOf(scrim);
        gsap.set(panel, { y: isOpen ? 0 : '100%' });
        if (scrim) gsap.set(scrim, { opacity: isOpen ? 1 : 0 });
        return;
      }

      /* The reduced tier rises like the standard one (its spatial spring loses the overshoot,
         `spring()`), and a panel that appears in
         the middle of the screen without arriving from anywhere reads as a
         dialog — the travel *is* what says which edge it belongs to.

         Started from the next frame, not from this effect: the sheet mounts in the
         same commit as whatever opened it, and a tween created here took its start
         time before that commit's work — a 380ms stall was consumed as elapsed
         motion, so the first frame drawn was the panel already docked. From the
         first frame the browser can produce, a stall only delays the travel. */
      const start = contextSafe!(() => {
        enterFrame.current = 0;
        /* Compose's pair (`BottomSheet.kt` / the side sheet): the panel arrives on DefaultSpatial
           (`showMotion`) — its ~1.5% overshoot lands on the edge skirt, never a gap — and leaves
           on FastEffects (`hideMotion`). The scrim fades on DefaultEffects both ways, as
           `ModalBottomSheet`'s `ScrimAlphaAnimation`. */
        const timing = isOpen ? spring('defaultSpatial', 'overlay') : spring('fastEffects', 'overlay');
        const scrimTiming = spring('defaultEffects', 'overlay');
        gsap.to(panel, { y: isOpen ? 0 : '100%', ...timing, overwrite: true });
        /* The panel's clock: the scrim is the other half of this same movement. */
        if (scrim) gsap.to(scrim, { opacity: isOpen ? 1 : 0, ...scrimTiming, overwrite: true });
      });
      if (isOpen) enterFrame.current = requestAnimationFrame(start);
      else start();
    },
    { dependencies: [isOpen, rendering] },
  );
  useEffect(() => () => cancelAnimationFrame(enterFrame.current), []);

  /* Drag to dismiss. Separate hook from the tweens above because this one has a
     real teardown — an Observer on the panel — and therefore genuinely needs
     `revertOnUpdate` to avoid stacking one per toggle.

     **Not gated on the motion preference, and that is the fix**: gating it
     removed drag-to-dismiss from every sheet on every phone, and a direct
     manipulation is not an animation — the panel following a finger is the
     finger's motion. What the preference owns is the *settle* after release, so
     that is where it branches: `settle()` jumps to the target instead of
     tweening to it. `useDrawerSwipe` has the same shape for the same reason. */
  useGSAP(
    (_context, contextSafe) => {
      const panel = panelRef.current;
      if (!panel || !rendering) return;

      let height = 0;
      let originY = 0;
      let active = false;
      let pending = false;
      let startedInBody = false;
      let touchId: number | null = null;
      let touchStartX = 0;
      let touchStartY = 0;

      const place = contextSafe!((y: number) => {
        gsap.set(panel, { y });
        const scrim = scrimRef.current;
        // The scrim thins as the sheet goes, so the page behind it comes back
        // progressively rather than all at once on release.
        if (scrim) gsap.set(scrim, { opacity: height > 0 ? 1 - y / height : 1 });
      });

      const readRenderedY = () => {
        const matrix = getComputedStyle(panel).transform;
        if (!matrix || matrix === 'none') return 0;
        return clamp(new DOMMatrixReadOnly(matrix).m42, 0, height);
      };

      const settle = contextSafe!((dismiss: boolean) => {
        active = false;
        pending = false;
        const target = dismiss ? height : 0;
        const scrim = scrimRef.current;

        /* Off keeps the gesture and drops the flight: land on the target in one
           frame, `gsap.set` rather than a 1ms tween so no competing tween can be
           created. Only `off` — under `reduced` a drag release still springs,
           because the finger has already carried the panel most of the way and
           cutting the remainder reads as the gesture being dropped. */
        if (motionTier('overlay') === 'off') {
          gsap.set(panel, { y: target });
          if (scrim) gsap.set(scrim, { opacity: dismiss ? 0 : 1 });
          if (dismiss) {
            swipedClosed.current = true;
            onCloseRef.current();
          }
          return;
        }

        const panelRelease = dismiss ? spring('fastEffects', 'overlay') : spring('defaultSpatial', 'overlay');
        const scrimRelease = spring('defaultEffects', 'overlay');

        if (scrim)
          gsap.to(scrim, {
            opacity: dismiss ? 0 : 1,
            ...scrimRelease,
            overwrite: true,
          });

        gsap.to(panel, {
          y: target,
          ...panelRelease,
          overwrite: true,
          onComplete: () => {
            /* Only tell React once the panel has actually left. Calling it at
               release would flip `isOpen`, and the exit tween above would then
               start a second, competing animation from wherever the finger was. */
            if (dismiss) {
              swipedClosed.current = true;
              onCloseRef.current();
            }
          },
        });
      });

      /* Closed (or reopened) from elsewhere mid-gesture: the drag is over, and its release, when
         the finger lifts, finds nothing to do. A release already springing is turned round by
         the exit tween's `overwrite`. */
      interrupt.current = () => {
        active = false;
        pending = false;
        touchId = null;
      };

      /* Suppress native vertical rubber-band bounce / pull-to-refresh on iOS Safari and Firefox
         Android once a downward pull begins or claims at `scrollTop <= 0.5`, while keeping upward
         body scrolling, horizontal swipes, multi-touch pinch, and `[data-no-sheet-drag]` native. */
      const onTouchStart = (event: TouchEvent) => {
        touchId = null;
        if (!openRef.current || event.touches.length !== 1) return;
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
        if (!openRef.current || event.touches.length !== 1) {
          touchId = null;
          return;
        }
        if (active) {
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
        target: panel,
        // Touch only, like the drawer. A pointer-drag on desktop would fight
        // text selection inside the sheet, and those users have Esc and the scrim.
        type: 'touch',
        dragMinimum: SHEET_AXIS_LOCK_PX,
        lockAxis: true,
        tolerance: 4,
        ignore: '[data-no-sheet-drag]',
        onDragStart: (self) => {
          /* A sheet whose body (or an inner scroller, e.g. AssistantPanel's message log) is
             scrolled is being read, not dragged. Only once it has nothing left to scroll does a
             downward pull belong to the sheet. Anything outside the scroller — the handle, the
             header — can always start a drag. A leaving sheet takes none. */
          const body = bodyRef.current;
          startedInBody = self.event.target instanceof Node && Boolean(body?.contains(self.event.target));
          pending = openRef.current && (!startedInBody || !hasScrolledAncestor(self.event.target, panel));
        },
        onDrag: (self) => {
          if (pending) {
            // A horizontal drag is not a dismiss; let it go.
            if (self.axis === 'y') {
              const deltaY = (self.y ?? 0) - (self.startY ?? 0);
              /* Inside a body at scrollTop <= 0, swiping upward scrolls content downward rather
                 than pulling the sheet; release pending so native scroll owns the gesture. */
              if (startedInBody && deltaY < 0) {
                pending = false;
                return;
              }
              height = panel.offsetHeight;
              if (height <= 0) return;
              /* Read the live rendered pixel offset via DOMMatrixReadOnly so grabbing a sheet
                 mid-entrance (when GSAP holds a percentage y) never returns NaN and snaps to 0. */
              originY = readRenderedY();
              gsap.killTweensOf(panel);
              if (scrimRef.current) gsap.killTweensOf(scrimRef.current);
              gsap.set(panel, { yPercent: 0, y: originY });
              active = true;
              pending = false;
            } else if (self.axis === 'x') {
              pending = false;
              return;
            } else {
              return;
            }
          }
          if (!active) return;
          // Downward only. Clamped at 0 so an upward drag does not lift the
          // sheet off its dock and expose the page beneath it.
          place(gsap.utils.clamp(0, height, originY + (self.y ?? 0) - (self.startY ?? 0)));
        },
        onDragEnd: (self) => {
          pending = false;
          touchId = null;
          if (!active) return;
          const y = readRenderedY();
          const flick = self.velocityY > FLICK_VELOCITY;
          settle(flick || y / height > COMMIT_RATIO);
        },
      });

      return () => {
        panel.removeEventListener('touchstart', onTouchStart);
        panel.removeEventListener('touchmove', onTouchMove);
        panel.removeEventListener('touchend', onTouchEnd);
        panel.removeEventListener('touchcancel', onTouchCancel);
        observer.kill();
        interrupt.current = null;
      };
    },
    { dependencies: [rendering], revertOnUpdate: true },
  );

  useEffect(() => {
    if (!mounted || !rendering) return;
    const body = bodyRef.current;
    if (!body) return;
    const update = () => headerRef.current?.toggleAttribute('data-divided', body.scrollTop > 0);
    body.addEventListener('scroll', update, { passive: true });
    update();
    return () => body.removeEventListener('scroll', update);
  }, [mounted, rendering, hideHandle, title]);

  if (!mounted || !rendering) return null;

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
                  if (started) handleClose();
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
            'relative flex w-full flex-col overflow-hidden focus-visible:outline-hidden',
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

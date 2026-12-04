'use client';
/* `'use no memo'` for the same reason `Sheet` carries it: this component passes a hand-tuned
   `useGSAP` dependency list and deliberately omits `revertOnUpdate`. */ 'use no memo';

import { useCallback, useEffect, useId, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { MdClose } from 'react-icons/md';
import { gsap, spring, useGSAP } from '@/lib/motion';
import { motionTier } from '@/lib/appearance';
import { SPRING_MS } from '@/lib/spring';
import { cn } from '@/lib/utils';
import IconButton from './IconButton';
import ScrollArea from './ScrollArea';
import { useExitAnimation, useOverlayLayer, useMounted, useScrollLock, OverlayLayerContext } from '@/lib/overlay';
import { useKeyboardViewport } from '@/lib/keyboardInset';

interface SidePanelProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  /** The panel's name when it shows no `title`. */
  'aria-label'?: string;
  children: ReactNode;
  closeOnOverlayClick?: boolean;
  /** Esc — and the system Back, which follows the same rule. */
  closeOnEscape?: boolean;
  /** Whether the system/browser Back closes the panel (`lib/historyLayers.ts`). On by default. */
  closeOnBack?: boolean;
  bodyClassName?: string;
  /** Disable scrolling on the panel body when an inner child owns scrolling. */
  bodyScrollable?: boolean;
  className?: string;
  /** Drops the ✕ — for a panel whose body already carries its dismiss. */
  hideCloseButton?: boolean;
  /** Fires once the panel has left — `Modal`'s and `Sheet`'s twin. */
  onExited?: () => void;
}

/** The longest exit clock — the scrim's DefaultEffects fade (the panel leaves sooner, on
 * FastEffects) — so the panel stays mounted until both have gone. */
const EXIT_MS = SPRING_MS.defaultEffects;

/**
 * M3 modal side sheet, docked to the right edge at full height.
 *
 * The bottom `Sheet`'s sibling on the other axis, sharing its three defining moves:
 *
 * - **Shape.** `rounded-l-2xl` (28dp) on the two corners facing the page, none on the
 *   two flush with the screen edge.
 * - **Motion.** The bottom sheet's Compose pair: it arrives on **DefaultSpatial** (its
 *   overshoot past the right edge lands on `edge-skirt-r`) and leaves on **FastEffects**;
 *   the scrim fades on DefaultEffects. The travel is the whole
 *   statement of which edge it belongs to, so even the reduced tier keeps it, exactly
 *   as the bottom sheet keeps its rise. GSAP owns the transform for the whole lifetime,
 *   as the sheet's does.
 * - **Container.** `surface-container-low` at elevation 1 — the side sheet sits on the
 *   same row of the spec's scale as the modal bottom sheet, a quieter surface than the
 *   dialog's `high` at 3.
 *
 * No drag to dismiss: the panel is the desktop surface (its phone twin is the bottom
 * sheet), and Esc, the scrim and the ✕ are already there — a pointer drag would fight
 * text selection in a chat transcript.
 *
 * Focus, Escape, Back and the refcounted scroll lock come from `lib/overlay.ts`,
 * shared with `Modal` and `Sheet`.
 */
export default function SidePanel({
  isOpen,
  onClose,
  title,
  'aria-label': ariaLabel,
  children,
  closeOnOverlayClick = true,
  closeOnEscape = true,
  closeOnBack = true,
  bodyClassName = '',
  bodyScrollable = true,
  className = '',
  hideCloseButton = false,
  onExited,
}: SidePanelProps) {
  const mounted = useMounted();
  const rendering = useExitAnimation(isOpen, EXIT_MS);
  const exited = useRef(onExited);
  useLayoutEffect(() => {
    exited.current = onExited;
  });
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
  const titleId = useId();

  useScrollLock(isOpen);
  const { inset: keyboardInset, offsetTop: keyboardOffsetTop } = useKeyboardViewport(isOpen && mounted && rendering);
  const layer = useOverlayLayer(isOpen && mounted && rendering, panelRef, {
    onClose,
    closeOnEscape,
    history: closeOnBack,
  });

  const handleClose = useCallback(() => onClose(), [onClose]);

  /* Enter and exit on `default-effects` both ways, seeded only on a newly mounted
     surface — the same shape as `Sheet`'s tweens, on the x axis instead of the y.
     `overwrite: true` rather than `revertOnUpdate`: reverting would restore the
     panel to its unanimated position — off-screen right — in the same frame the
     exit tries to start from rest. Started from the next frame when opening, for
     the same stall `Sheet` documents. */
  useGSAP(
    (_context, contextSafe) => {
      cancelAnimationFrame(enterFrame.current);
      enterFrame.current = 0;
      const panel = panelRef.current;
      const scrim = scrimRef.current;
      if (!rendering) {
        placedPanel.current = null;
        return;
      }
      if (!panel) return;

      if (placedPanel.current !== panel) {
        placedPanel.current = panel;
        gsap.set(panel, { x: '100%' });
        if (scrim) gsap.set(scrim, { opacity: 0 });
      }

      if (motionTier('overlay') === 'off') {
        gsap.killTweensOf(panel);
        if (scrim) gsap.killTweensOf(scrim);
        gsap.set(panel, { x: isOpen ? 0 : '100%' });
        if (scrim) gsap.set(scrim, { opacity: isOpen ? 1 : 0 });
        return;
      }

      const start = contextSafe!(() => {
        enterFrame.current = 0;
        /* Compose's pair (`BottomSheet.kt` / the side sheet): the panel arrives on DefaultSpatial
           (`showMotion`) — its ~1.5% overshoot lands on the edge skirt, never a gap — and leaves
           on FastEffects (`hideMotion`). The scrim fades on DefaultEffects both ways, as
           `ModalBottomSheet`'s `ScrimAlphaAnimation`. */
        const timing = isOpen ? spring('defaultSpatial', 'overlay') : spring('fastEffects', 'overlay');
        const scrimTiming = spring('defaultEffects', 'overlay');
        gsap.to(panel, { x: isOpen ? 0 : '100%', ...timing, overwrite: true });
        if (scrim) gsap.to(scrim, { opacity: isOpen ? 1 : 0, ...scrimTiming, overwrite: true });
      });
      if (isOpen) enterFrame.current = requestAnimationFrame(start);
      else start();
    },
    { dependencies: [isOpen, rendering] },
  );
  useEffect(() => () => cancelAnimationFrame(enterFrame.current), []);

  useEffect(() => {
    if (!mounted || !rendering) return;
    const body = bodyRef.current;
    if (!body) return;
    const update = () => headerRef.current?.toggleAttribute('data-divided', body.scrollTop > 0);
    body.addEventListener('scroll', update, { passive: true });
    update();
    return () => body.removeEventListener('scroll', update);
  }, [mounted, rendering, title, hideCloseButton]);

  if (!mounted || !rendering) return null;

  const hasHeader = Boolean(title) || !hideCloseButton;
  const overlayStyle: CSSProperties | undefined =
    layer.depth || keyboardInset > 0
      ? {
          ...(layer.depth ? { zIndex: `calc(var(--z-dialog) + ${layer.depth})` } : null),
          ...(keyboardInset > 0
            ? {
                paddingBottom: `${keyboardInset}px`,
                ...(keyboardOffsetTop > 0 ? { paddingTop: `${keyboardOffsetTop}px` } : null),
              }
            : null),
        }
      : undefined;

  return createPortal(
    <OverlayLayerContext.Provider value={layer}>
      <div
        style={overlayStyle}
        /* A side sheet is a dialog docked to the right edge, so it shares the dialog
         layer — see the stacking-order block in globals.css. */
        className={cn('fixed inset-0 flex z-dialog')}
        /* A drag selection that starts inside the panel and releases on the scrim must not dismiss it. */
        onPointerDown={(event) => {
          pressOnScrim.current = event.target === scrimRef.current;
        }}
        /* `inert` while leaving — the panel outlives its own `isOpen` so the exit
         tween has a target, as on `Modal` and `Sheet`. */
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
          style={keyboardInset > 0 ? { height: '100%' } : undefined}
          className={cn(
            'relative ml-auto flex h-dvh w-full max-w-md flex-col overflow-hidden focus-visible:outline-hidden',
            'bg-surface-container-low text-on-surface rounded-l-2xl edge-skirt-r forced-boundary',
            className,
          )}
        >
          {hasHeader && (
            <div
              ref={headerRef}
              className="relative flex shrink-0 items-center justify-between gap-4 pl-6 pr-[max(1rem,env(safe-area-inset-right))] pt-[max(1.25rem,env(safe-area-inset-top))] pb-2 after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:h-px after:transition-[background-color] after:spring-fast-effects data-divided:after:bg-outline-variant"
            >
              {title ? (
                <h2 id={titleId} className="text-title-l min-w-0 wrap-anywhere text-on-surface">
                  {title}
                </h2>
              ) : (
                <span />
              )}
              {!hideCloseButton && <IconButton onClick={handleClose} aria-label="关闭" dismiss icon={<MdClose />} />}
            </div>
          )}
          <ScrollArea
            axis="both"
            enabled={bodyScrollable}
            className="os-slot-overlay flex min-h-0 flex-1 flex-col"
            viewportRef={bodyRef}
            /* `data-app-scroll-container`, like `Modal`'s and `Sheet`'s bodies: this is
             the box that scrolls, so anything inside that wants to scroll to an
             element has to find this rather than the page behind the panel. */
            viewportProps={{ 'data-app-scroll-container': '' }}
            viewportClassName={cn(
              'popover-scrollbar min-h-0 flex-1',
              bodyScrollable ? 'overflow-y-auto overscroll-y-contain' : 'overflow-hidden',
              bodyClassName ||
                cn(
                  'pb-4 pl-6 pr-[max(1.5rem,env(safe-area-inset-right))]',
                  hasHeader ? 'pt-2' : 'pt-[max(1.5rem,env(safe-area-inset-top))]',
                ),
            )}
          >
            {children}
          </ScrollArea>
          {/* Docked to the screen edge, so the panel owns the home-indicator inset,
            as the bottom sheet's dock does. */}
          <div className={cn(keyboardInset > 0 ? 'h-4' : 'h-[max(1rem,env(safe-area-inset-bottom))]', 'shrink-0')} />
        </div>
      </div>
    </OverlayLayerContext.Provider>,
    document.body,
  );
}

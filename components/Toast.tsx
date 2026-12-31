'use client';

import { useState, useEffect, useLayoutEffect, useCallback, useRef, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { MdCheckCircle, MdError, MdInfo, MdWarning } from '@/components/icons/shell';
import { HANDOFF_MS, TRAVEL_PX } from '@/lib/motionTokens';
import { SPRING_MS } from '@/lib/spring';
import { motionTier, scaledMs } from '@/lib/appearance';
import { springTiming, surfaceArrival } from '@/lib/springTiming';
import { ICON } from '@/lib/icons';
import { cn } from '@/lib/utils';
import Button from './Button';

import { subscribeToasts, type ToastListener, type ToastNotice, type ToastType } from '@/lib/toast';

export { showToast } from '@/lib/toast';
export type { ToastAction, ToastOptions, ToastType } from '@/lib/toast';

interface ToastMessage extends ToastNotice {
  /** Bumped when an identical toast is raised again: restarts its reading time. */
  version: number;
  /** Dismissed by timeout, action or overflow; kept only for the exit animation. */
  leaving: boolean;
}

/** At most this many on screen; a newer one sends the oldest away. */
const MAX_VISIBLE = 3;

// A lightbox makes its body siblings inert. Keep one portal host (and therefore one set of
// live regions, action guards and dismissal clocks) and move it under the foremost viewer.
// Its controls live inside the fullscreen element even before native fullscreen is requested.
const viewerSlots = new Set<HTMLDivElement>();
let placeStack: (() => void) | undefined;

export function lightboxToastSlot(node: HTMLDivElement | null) {
  if (!node) return;
  viewerSlots.add(node);
  placeStack?.();
  return () => {
    viewerSlots.delete(node);
    placeStack?.();
  };
}

/* The four severities keep the colours this app has always used — green, red,
   blue, amber — but from the scheme-independent `*-fill` tokens rather than
   Tailwind's palette, so a toast is the same colour in both themes and its white
   label is guaranteed 4.5:1. (`inverse-surface` is textbook M3 for a snackbar and
   wrong here: that token flips with the theme, so the same message arrived as a
   dark chip or a light one depending on the scheme.) */
const severityStyles: Record<ToastType, { bg: string; icon: React.ReactNode }> = {
  success: {
    bg: 'bg-success-fill',
    icon: <MdCheckCircle size={ICON.control} />,
  },
  error: {
    bg: 'bg-error-fill',
    icon: <MdError size={ICON.control} />,
  },
  info: {
    bg: 'bg-info-fill',
    icon: <MdInfo size={ICON.control} />,
  },
  warning: {
    bg: 'bg-warning-fill',
    icon: <MdWarning size={ICON.control} />,
  },
};

/**
 * The snackbar stack: below the app bar (`--app-chrome-bottom`, which the shell keeps at
 * the bottom edge of the top chrome, including notices and the safe area), centred, never over
 * the bar's controls.
 *
 * **Not hit-testable.** A toast is a report, not a surface: it used to swallow taps on
 * whatever it covered — the theme button, a dialog's ✕ — for its whole dwell. Only an
 * explicit `action` takes pointer events.
 *
 * **One copy of a message.** Raising a toast identical to one on screen restarts that one's
 * reading time instead of stacking a second; at most three are on screen, the oldest
 * leaving early for a newer one.
 *
 * **Two live regions, present from mount.** An announcement needs its region in the
 * document before its content changes, so the regions are rendered empty and never swapped:
 * errors go to the assertive one, everything else waits its turn in the polite one. The
 * painted toast is `aria-hidden` apart from its action, which is described by the message.
 */
export function ToastContainer() {
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [inViewer, setInViewer] = useState(false);
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const [host] = useState(() => {
    if (typeof document === 'undefined') return null;
    const node = document.createElement('div');
    node.className = 'contents';
    return node;
  });
  useLayoutEffect(() => {
    if (!host) return;
    // Only the empty home can be marked inert by the viewer, never the portable host.
    const home = document.createElement('div');
    document.body.append(home);
    placeStack = () => {
      const destination = [...viewerSlots].at(-1) ?? home;
      if (host.parentNode !== destination) destination.append(host);
      setInViewer(destination !== home);
    };
    placeStack();
    return () => {
      placeStack = undefined;
      host.remove();
      home.remove();
    };
  }, [host]);

  useEffect(() => {
    if (!mounted) return;
    const listener: ToastListener = (toast) => {
      setToasts((prev) => {
        const same = prev.find(
          (item) =>
            !item.leaving &&
            item.type === toast.type &&
            item.message === toast.message &&
            item.action?.label === toast.action?.label,
        );
        if (same) {
          return prev.map((item) =>
            item === same
              ? {
                  ...item,
                  action: toast.action,
                  duration: toast.duration,
                  version: item.version + 1,
                }
              : item,
          );
        }
        const next = [...prev, { ...toast, version: 0, leaving: false }];
        let excess = next.filter((item) => !item.leaving).length - MAX_VISIBLE;
        return next.map((item) => {
          if (excess > 0 && !item.leaving) {
            excess -= 1;
            return { ...item, leaving: true };
          }
          return item;
        });
      });
    };
    return subscribeToasts(listener);
  }, [mounted]);

  // A repeat replaces the snapshot but keeps its key. Only the exact snapshot that
  // scheduled a timeout or animation may start or finish its exit.
  const advanceExit = useCallback((toast: ToastMessage) => {
    setToasts((prev) =>
      toast.leaving
        ? prev.filter((item) => item !== toast)
        : prev.map((item) => (item === toast ? { ...item, leaving: true } : item)),
    );
  }, []);

  if (!mounted || !host) return null;

  const region = (urgent: boolean) =>
    toasts
      .filter((toast) => (toast.type === 'error') === urgent)
      .map((toast) => (
        // Re-keyed per raise, so a repeated message is announced again.
        <p key={`${toast.id}:${toast.version}`} id={`toast-${toast.id}`}>
          {toast.message}
        </p>
      ));

  return createPortal(
    <>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="false">
        {region(false)}
      </div>
      <div className="sr-only" role="alert" aria-live="assertive" aria-atomic="false">
        {region(true)}
      </div>
      <div
        className="pointer-events-none fixed inset-x-4 z-toast mx-auto flex max-w-140 flex-col items-center"
        style={{ top: 'var(--toast-top, calc(var(--app-chrome-bottom, 4rem) + 0.5rem))' }}
      >
        {toasts.map((toast) => (
          <ToastItem key={toast.id} toast={toast} inViewer={inViewer} onExit={advanceExit} />
        ))}
      </div>
    </>,
    host,
  );
}

/** The stack closes up this long into the card's FastEffects fade (ms at the default speed), with
 *  the card about two thirds gone, so the gap closes behind it rather than under it. A lag
 *  between two parts of one gesture, not a duration, so it is not a step on the scale. */
const COLLAPSE_LAG_MS = HANDOFF_MS;

function ToastItem({
  toast,
  inViewer,
  onExit,
}: {
  toast: ToastMessage;
  inViewer: boolean;
  onExit: (toast: ToastMessage) => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const acted = useRef<ToastMessage | null>(null);
  /** The action is hovered or focused: the reading time waits. */
  const [held, setHeld] = useState(false);
  // Background actions can open a dialog behind fullscreen. Keep the report and its
  // normal lifetime, but only offer actions that work within the viewer.
  const action = inViewer && !toast.action?.viewerSafe ? undefined : toast.action;
  if (!action && held) setHeld(false);

  /* A **layout** effect, because `enter` carries a backwards fill: created in a
     passive effect the browser paints the card at its CSS resting position first
     and only then snaps it back to the start of the slide — one frame of the
     settled toast. `components/Reveal.tsx` records the same choice. */
  useLayoutEffect(() => {
    const card = wrapRef.current?.firstElementChild as HTMLElement | null;
    const tier = motionTier('overlay');
    if (!card || tier === 'off') return;
    /* A short drop from under the app bar, with the shared small travel under reduced motion.
       Only the arrival owns these frames. A toast is a small surface, so it arrives as the menu
       does (`surfaceArrival('fast')`): the drop on the fast spatial spring, with its give, the
       fade on fast effects — two animations, since an opacity on an under-damped spring is
       clipped above 1. */
    const arrival = surfaceArrival('fast', 'overlay');
    const travel = tier === 'reduced' ? TRAVEL_PX.small : TRAVEL_PX.standard;
    const enter = card.animate([{ transform: `translateY(${-travel}px)` }, { transform: 'none' }], {
      ...arrival.spatial,
      fill: 'backwards',
    });
    const fadeIn = card.animate([{ opacity: 0 }, { opacity: 1 }], {
      ...arrival.effects,
      fill: 'backwards',
    });
    // Backwards fill leaves the resting pose to CSS once the two tracks finish.
    return () => {
      enter.cancel();
      fadeIn.cancel();
    };
  }, []);

  useLayoutEffect(() => {
    if (!toast.leaving) return;
    const wrap = wrapRef.current;
    const card = wrap?.firstElementChild as HTMLElement | null;
    if (!wrap || !card || motionTier('overlay') === 'off') {
      onExit(toast);
      return;
    }
    /* Created when it starts, not at mount: the message can wrap to more lines, or
       the motion preference change, while it is being read. */
    const wrapHeight = wrap.offsetHeight;
    const pose = getComputedStyle(card);
    const from = { transform: pose.transform, opacity: pose.opacity };
    /* `SnackbarHost`'s `FadeInFadeOutWithScale`: the transform keeps its arrival spring
       (FastSpatial) on the way out and only the opacity rides FastEffects — one spec per
       property in both directions. Two animations, since an opacity on an under-damped spring is
       clipped above 1. Both start on the frame after the dismissal. */
    const leaveSpatial = springTiming('fastSpatial', 'overlay');
    const leaveFade = springTiming('fastEffects', 'overlay');
    for (const animation of card.getAnimations()) animation.cancel();
    const exit = card.animate([{ transform: from.transform }, { transform: `translateY(${-TRAVEL_PX.small}px)` }], {
      ...leaveSpatial,
      fill: 'forwards',
    });
    const fadeOut = card.animate([{ opacity: from.opacity }, { opacity: 0 }], {
      ...leaveFade,
      fill: 'forwards',
    });
    /* Closing the gap is the toasts below re-placing, so it is the layout spring — they dock into
       the departed card's slot. It begins a moment into the fade, with the card mostly gone, so
       the stack closes up behind it rather than under it. Clip only once collapse starts so
       resting elevation (`shadow-e3`) and arrival/departure travel are never sheared at the edges. */
    const collapseDelay = scaledMs(COLLAPSE_LAG_MS, 'overlay');
    const clipTimer = setTimeout(() => {
      wrap.style.overflow = 'hidden';
    }, collapseDelay);
    const collapse = wrap.animate([{ height: `${wrapHeight}px` }, { height: '0px' }], {
      ...springTiming('layout', 'overlay'),
      delay: collapseDelay,
      fill: 'forwards',
    });
    collapse.finished.then(
      () => onExit(toast),
      () => {},
    );
    return () => {
      clearTimeout(clipTimer);
      exit.cancel();
      fadeOut.cancel();
      collapse.cancel();
    };
  }, [onExit, toast]);

  /* Reading time is not motion, so only the entrance goes through `scaledMs`. Restarted
     by a repeat of the same message; suspended while the action is under the pointer
     or the keyboard. */
  useEffect(() => {
    if (toast.leaving || held) return;
    const timer = setTimeout(() => onExit(toast), scaledMs(SPRING_MS.fastSpatial, 'overlay') + toast.duration);
    return () => clearTimeout(timer);
  }, [held, onExit, toast]);

  const style = severityStyles[toast.type];

  return (
    <div ref={wrapRef} inert={toast.leaving} className="max-w-full">
      <div
        /* M3's snackbar, by its own tokens: extra-small corner (4dp), `body-medium`
           for the message, elevation level 3, and a cap so a long sentence wraps.
           The container stays a `*-fill` tone rather than the spec's
           `inverse-surface` — the documented divergence at the top of this file:
           that role flips between schemes, so the same message would arrive as a
           dark chip or a light one depending on the theme. */
        className={cn(
          style.bg,
          'text-on-fill mb-3 flex min-h-12 max-w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-xs py-2 pl-4 shadow-e3 forced-boundary',
          action ? 'pr-2' : 'pr-4',
        )}
      >
        <span className="flex min-w-0 flex-auto items-start gap-3" aria-hidden="true">
          <span className="shrink-0 [&>svg]:block">{style.icon}</span>
          <span className="text-body-m min-w-0 wrap-anywhere">{toast.message}</span>
        </span>
        {action && (
          <Button
            size="xs"
            variant="on-fill"
            aria-describedby={`toast-${toast.id}`}
            className="touch-size pointer-events-auto ms-auto rounded-xs"
            onPointerEnter={() => setHeld(true)}
            onPointerLeave={() => setHeld(false)}
            onFocus={() => setHeld(true)}
            onBlur={() => setHeld(false)}
            onClick={(event) => {
              // Guard synchronous re-entry before React commits inert. The action may itself raise a repeat.
              if (toast.leaving || acted.current === toast || (viewerSlots.size && !action.viewerSafe)) return;
              acted.current = toast;
              // In the viewer, hand keyboard input back before the departing action becomes inert.
              if (event.currentTarget === document.activeElement) {
                event.currentTarget.closest<HTMLElement>('.yarl__container')?.focus({ preventScroll: true });
              }
              onExit(toast);
              action.onClick();
            }}
          >
            {action.label}
          </Button>
        )}
      </div>
    </div>
  );
}

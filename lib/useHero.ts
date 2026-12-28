'use client';

import {
  useCallback,
  useEffect,
  useRef,
  type ComponentProps,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
} from 'react';
import type Link from 'next/link';
import type { ImagePreview } from '@/lib/types/image';
import { afterFirstFrame } from '@/lib/afterFirstFrame';
import { primeImageDetailFromRow } from '@/lib/detail';
import { canWarmDetail } from '@/lib/detailAccess';
import { warmDetailFinal } from '@/lib/hero/finalWarm';
import { isScrollMoving } from '@/lib/hero/input';
import { getImageHeroNavigation, warmImageHeroStage } from '@/lib/hero/runtime';
import type { HeroNavigation, ImageHeroSnapshot } from '@/lib/hero/types';
import { prefetchRoutePayload } from '@/lib/routePayload';

type HeroEngine = typeof import('@/lib/hero');

let heroEngine: HeroEngine | null = null;
let heroEngineLoading: Promise<HeroEngine | null> | null = null;

/**
 * Load the Hero engine behind a dynamic import so gallery pages keep the controller, motion
 * solver and frame cache out of their initial document `<script>` tags. Once resolved, every
 * gesture and activation path below executes synchronously with zero extra ticks.
 */
export function warmHeroEngine(): Promise<HeroEngine | null> {
  if (heroEngine) return Promise.resolve(heroEngine);
  if (!heroEngineLoading) {
    heroEngineLoading = import('@/lib/hero')
      .then((module) => {
        heroEngine = module;
        return module;
      })
      .catch(() => {
        heroEngineLoading = null;
        return null;
      });
  }
  return heroEngineLoading;
}

let heroEngineWarmScheduled = false;
/**
 * Pull both the Hero engine and the active Stage chunk right after the gallery's first painted
 * frame (or ahead of the first pointer/key input), so neither blocks initial hydration while both
 * are already resident before a visitor taps a card. Once per document.
 */
function scheduleHeroEngineWarm() {
  if (heroEngineWarmScheduled || typeof window === 'undefined') return;
  heroEngineWarmScheduled = true;
  afterFirstFrame(() => {
    void warmHeroEngine();
    void warmImageHeroStage();
  });
}

type HeroLinkKind = 'card' | 'featured';
type NavigateHandler = NonNullable<ComponentProps<typeof Link>['onNavigate']>;

const SNAPSHOT_REUSE_MS = 1500;
/**
 * **A touch tap opens on its release, not on its click** — Flutter's `onTap` is the pointer-up
 * the gesture arena resolves, not a synthesized event a frame or more later. Between a touch's
 * `pointerup` and its `click` Blink renders a frame, then runs the compatibility mouse events
 * (`mouseover`/`mousemove`/`mousedown`/`mouseup`), moves focus, restyles `:hover`/`:active`/
 * `:focus` and hit-tests again: traced on a production build at 4× CPU, 29–122ms (median ~65)
 * before the click handler ran — all of it between the finger lifting and the picture moving.
 *
 * The release opens only when it is unmistakably the tap the browser would have clicked: the
 * press armed the Stage (so it did not land on a fling — Blink swallows that tap's click too),
 * the pointer stayed inside Chrome's tap slop, and it was not held long enough to become a long
 * press (whose release fires `contextmenu`, never `click`). The click that follows is then
 * swallowed (`TOUCH_CLICK_SWALLOW_MS`); when it lands on the Stage instead of the link, the Stage
 * already ignores a click on the card it is opening (`forwardOpeningCardClick`). A mouse keeps
 * the click: its `click` follows `mouseup` in the same task, so there is nothing to win, and a
 * keyboard activation never has a pointer at all.
 */
const TAP_SLOP_PX = 15;
const TAP_MAX_HOLD_MS = 450;
const TOUCH_CLICK_SWALLOW_MS = 1000;

/** Warm shared code once, never a particular card’s route, record or media on idle. */
const DETAIL_GLYPHS = '赞踩';
let detailCodeWarmScheduled = false;
function scheduleDetailCodeWarm() {
  if (detailCodeWarmScheduled || typeof window === 'undefined') return;
  detailCodeWarmScheduled = true;
  const idle = (window as { requestIdleCallback?: Window['requestIdleCallback'] }).requestIdleCallback;
  const later = (run: () => void) => {
    if (idle) idle.call(window, run, { timeout: 4000 });
    else setTimeout(run, 1500);
  };
  const steps: Array<() => unknown> = [
    () => warmHeroEngine().then((engine) => engine?.warmImageHero()),
    () => warmImageHeroStage(),
    () =>
      warmHeroEngine()
        .then((engine) => engine?.warmImageHero())
        .then((detail) =>
          (detail as { warmDetailDeferredCode?: () => Promise<unknown> } | undefined)?.warmDetailDeferredCode?.(),
        ),
    () => {
      const family = getComputedStyle(document.body).fontFamily;
      return document.fonts?.load(`400 16px ${family}`, DETAIL_GLYPHS).catch(() => undefined);
    },
  ];
  const next = () => {
    const step = steps.shift();
    if (!step) return;
    const advance = () => later(next);
    void Promise.resolve().then(step).then(advance, advance);
  };
  later(next);
}

/* Before the shell has handed its router over (it does in its first effect, long before a press):
   the document's own navigation, as the controller's own fallback does. */
const LOCATION_NAVIGATION: HeroNavigation = {
  push: (href) => window.location.assign(href),
  replace: (href) => window.location.replace(href),
};

export function useHeroLink<T extends HTMLElement>({
  image,
  sourceRef,
  canAnimate,
  kind,
  onActivate,
}: {
  image: ImagePreview | null;
  sourceRef: RefObject<T | null>;
  canAnimate: boolean;
  kind: HeroLinkKind;
  /**
   * What the caller does with every plain activation before the open launches (a card names its
   * list). A click runs the caller's own handler; a touch tap that opens on its release has no
   * click yet, so it runs this instead.
   */
  onActivate?: () => void;
}) {
  /* No `useRouter()` here: it reads `LayoutRouterContext`, a new object on every router change, so
     every mounted card re-rendered on every URL write. The shell's router is read when it is
     used (`getImageHeroNavigation`), and a card renders only when its own props change. */
  const preparedRef = useRef<ImageHeroSnapshot | null>(null);
  const expiryTimerRef = useRef(0);
  const pressedRef = useRef(false);
  const capturedPointerRef = useRef<number | null>(null);
  const clickOwnedRef = useRef(false);
  /** The touch press that armed the Stage, so its release can open (see `TAP_SLOP_PX`). */
  const tapRef = useRef<{ pointerId: number; x: number; y: number; at: number } | null>(null);
  /** When a touch release opened the picture: the click that trails it is swallowed. */
  const releaseOpenedAtRef = useRef(-Infinity);
  const href = image ? `/pic/${image.id}` : '#';

  const clearPrepared = useCallback(() => {
    if (expiryTimerRef.current) window.clearTimeout(expiryTimerRef.current);
    expiryTimerRef.current = 0;
    preparedRef.current = null;
  }, []);

  // The row is already enough to paint. Only an actual selection needs fresh data and a route.
  const warmSelection = useCallback(() => {
    if (!image || !canWarmDetail(image)) return;
    primeImageDetailFromRow(image);
    prefetchRoutePayload(href);
    warmDetailFinal(image);
    void warmImageHeroStage();
    if (heroEngine) void heroEngine.warmImageHero(image.id);
    else void warmHeroEngine().then((engine) => engine?.warmImageHero(image.id));
  }, [href, image]);

  const prepare = useCallback(() => {
    if (!image || !sourceRef.current || !heroEngine || !canWarmDetail(image)) return null;
    const cached = preparedRef.current;
    if (cached && Date.now() - cached.createdAt < SNAPSHOT_REUSE_MS) return cached;
    clearPrepared();
    const snapshot = heroEngine.prepareImageHero(image, sourceRef.current, canAnimate);
    preparedRef.current = snapshot;
    if (snapshot) {
      expiryTimerRef.current = window.setTimeout(() => {
        if (preparedRef.current === snapshot) preparedRef.current = null;
        expiryTimerRef.current = 0;
      }, SNAPSHOT_REUSE_MS + 100);
    }
    return snapshot;
  }, [canAnimate, clearPrepared, image, sourceRef]);

  const takePrepared = useCallback(() => {
    const cached = preparedRef.current;
    clearPrepared();
    return cached && Date.now() - cached.createdAt < SNAPSHOT_REUSE_MS ? cached : prepare();
  }, [clearPrepared, prepare]);

  const activateHero = useCallback(() => {
    if (!image || !heroEngine || !canWarmDetail(image)) return false;
    const source = sourceRef.current;
    const snapshot = takePrepared();
    if (!source || !snapshot || !heroEngine.canAnimateImageHero(snapshot)) return false;
    const background = {
      pathname: window.location.pathname,
      search: window.location.search,
    };
    return heroEngine.requestImageHeroOpen({
      snapshot,
      source,
      detailHref: href,
      background,
      navigation: getImageHeroNavigation() ?? LOCATION_NAVIGATION,
    });
  }, [href, image, sourceRef, takePrepared]);

  const activateOnRelease = () => {
    warmSelection();
    onActivate?.();
    return activateHero() === true;
  };

  const handleNavigate: NavigateHandler = useCallback(
    (event) => {
      if (clickOwnedRef.current) {
        event.preventDefault();
        return;
      }
      if (activateHero()) event.preventDefault();
    },
    [activateHero],
  );

  const handleClick = useCallback(
    (event: MouseEvent<HTMLAnchorElement>) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      /* The trailing click of a tap whose release already opened the picture. */
      if (event.detail !== 0 && performance.now() - releaseOpenedAtRef.current < TOUCH_CLICK_SWALLOW_MS) {
        releaseOpenedAtRef.current = -Infinity;
        event.preventDefault();
        event.nativeEvent.stopImmediatePropagation();
        return;
      }
      if (!pressedRef.current || event.detail === 0) warmSelection();
      pressedRef.current = false;
      if (!activateHero()) return;
      clickOwnedRef.current = true;
      event.preventDefault();
      /* The hero owns this navigation: stop sibling document click listeners attached after
         React's handler so nothing else starts navigation chrome on this click. */
      event.nativeEvent.stopImmediatePropagation();
      queueMicrotask(() => {
        clickOwnedRef.current = false;
      });
    },
    [activateHero, warmSelection],
  );

  useEffect(() => clearPrepared, [clearPrepared, image]);

  useEffect(() => {
    if (!image) return;
    scheduleHeroEngineWarm();
    scheduleDetailCodeWarm();
  }, [image]);

  return {
    href,
    sourceKey: image ? `${kind}:${image.id}` : '',
    prefetch: false as const,
    scroll: false as const,
    onNavigate: handleNavigate,
    onClick: handleClick,
    onPointerDown: (event: PointerEvent<HTMLAnchorElement>) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      // A touch down can still become a scroll. Prepare its local frame now, fetch on a confirmed tap.
      pressedRef.current = event.pointerType === 'mouse' && !isScrollMoving();
      if (pressedRef.current) warmSelection();
      const source = sourceRef.current;
      const willPrepare = Boolean(source && heroEngine && !isScrollMoving());
      /* Lay the Stage out now, in the gap before the click (`armOpen`) — not while a fling is
         still running, where this press is far more likely to stop the scroll than to open. */
      tapRef.current = null;
      releaseOpenedAtRef.current = -Infinity;
      if (willPrepare && source && heroEngine) {
        const snapshot = prepare();
        if (
          snapshot &&
          heroEngine.canAnimateImageHero(snapshot) &&
          heroEngine.armImageHeroOpen(snapshot, source, event.pointerType) &&
          event.pointerType !== 'mouse' &&
          event.isPrimary
        ) {
          tapRef.current = {
            pointerId: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            at: event.timeStamp,
          };
        }
      }
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
        capturedPointerRef.current = event.pointerId;
      } catch {
        capturedPointerRef.current = null;
      }
    },
    onPointerUp: (event: PointerEvent<HTMLAnchorElement>) => {
      const tap = tapRef.current;
      tapRef.current = null;
      if (
        tap &&
        tap.pointerId === event.pointerId &&
        event.button === 0 &&
        !event.defaultPrevented &&
        event.timeStamp - tap.at < TAP_MAX_HOLD_MS &&
        Math.hypot(event.clientX - tap.x, event.clientY - tap.y) <= TAP_SLOP_PX &&
        activateOnRelease()
      ) {
        releaseOpenedAtRef.current = performance.now();
      }
      if (capturedPointerRef.current !== event.pointerId) return;
      capturedPointerRef.current = null;
      try {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
      } catch {
        // The browser may release capture when native scrolling wins.
      }
    },
    onPointerCancel: (event: PointerEvent<HTMLAnchorElement>) => {
      // The press became a scroll (or the system took it): the click is not coming.
      pressedRef.current = false;
      tapRef.current = null;
      heroEngine?.disarmImageHeroOpen();
      if (capturedPointerRef.current !== event.pointerId) return;
      capturedPointerRef.current = null;
    },
  };
}

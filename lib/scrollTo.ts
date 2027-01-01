'use client';

import { getAppScroller } from '@/lib/appScroller';
import { motionTier, scaledMs } from '@/lib/appearance';
import { stripProgress, STRIP_LAUNCH } from '@/lib/tabStrip';
import { clamp } from '@/lib/utils';

/**
 * Programmatic scrolling, on rAF rather than GSAP's ScrollToPlugin.
 *
 * `scrollTop` is not a CSS property, so this is the one motion Web Animations cannot express —
 * it is a per-frame write either way. The plugin's cost was its host: `components/Pagination.tsx`
 * is on ten screens and imported `lib/motion` for these two functions alone, pulling GSAP into
 * every route's first document. Same square-root duration band; GSAP's `lagSmoothing` is
 * deliberately not kept — a stalled frame is charged to the scroll rather than delaying it, and
 * arriving late at the right place beats arriving on time at the wrong one.
 *
 * **The glide is the tab strip's response** (`lib/tabStrip.ts`): critically damped, launched at
 * half its family's rate, so it leaves at its top speed with no jerk and only slows from there —
 * a page turn starts on the frame after the press, as a fling does. It was `cubic-bezier(0.33, 0,
 * 0, 1)`, which leaves from rest: 0.1–0.8% of the way in its first frame and 10% only after
 * 48–146ms, the same hesitation the strip was rid of. Over the same band it is now 5–15% of the
 * way in the first frame, halfway at 17% of its length and 90% at 49%.
 */

/** The glide's shape: progress at `t ∈ [0, 1]` of its duration. */
const glide = stripProgress(STRIP_LAUNCH);

/** One owner per scroller, including its input listeners and scroll-anchor lease. */
const running = new WeakMap<HTMLElement, { stop: () => void; shift: number; held: boolean }>();
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

/** Release just this scroller, including its anchor lease, without changing the offset. */
export function cancelScroll(scroller: HTMLElement) {
  running.get(scroller)?.stop();
}

/** Only a retained page can move both ends of its glide with the changing layout. */
export function shiftScroll(scroller: HTMLElement, delta: number) {
  const run = running.get(scroller);
  if (!run?.held || Math.abs(delta) < 1) return;
  run.shift += delta;
  scroller.scrollTop += delta;
}

/** Acquire a hold for a real glide only. Its cleanup runs on arrival or interruption. */
export type ScrollHold = () => () => void;

function runScroll(scroller: HTMLElement, destination: number | 'end', jump: boolean, hold?: ScrollHold) {
  cancelScroll(scroller);

  const target = () =>
    destination === 'end' ? Math.max(0, scroller.scrollHeight - scroller.clientHeight) : destination;
  const from = scroller.scrollTop;
  const initial = target();
  const distance = Math.abs(from - initial);
  if (jump || distance < 4) {
    if (from !== initial) scroller.scrollTop = initial;
    return;
  }

  /* Duration follows the square root of the distance (distance law): perceived travel speed
     scales sub-linearly, so a linear map makes short hops sluggish and long ones frantic —
     a fixed length would instead make the *speed* scale with distance, a whip-pan from the
     bottom of a long gallery and a crawl from near the top. The band keeps even a whole-page
     jump under about a second. There is deliberately no fixed-length escape hatch. */
  const duration = scaledMs(clamp(280 * Math.sqrt(distance / 300), 360, 1100), 'scroll');

  /* Scroll anchoring normally keeps the gallery steady as thumbnails decode above the
     viewport; during a deliberate programmatic scroll it fights us — the incoming page
     re-lays out mid-tween, the browser "corrects" scrollTop, and the result is a visible
     lurch. Suspended for the length of the tween only. */
  const previousAnchor = scroller.style.overflowAnchor;
  scroller.style.overflowAnchor = 'none';
  const release = hold?.();

  /* A wheel, finger or scrollbar takes ownership immediately. Continuing to
     write scrollTop after that input made the glide pull the page back under
     the user for up to the whole slow-speed duration. The input is never
     prevented; cancellation just gives the browser its scroller back. */
  let frame = 0;
  const slot = scroller.parentElement;
  const onSlotPointerDown = (event: PointerEvent) => {
    if (event.target instanceof Element && event.target.closest('.os-scrollbar')) stop();
  };
  const stop = () => {
    cancelAnimationFrame(frame);
    running.delete(scroller);
    scroller.style.overflowAnchor = previousAnchor;
    scroller.removeEventListener('wheel', stop);
    scroller.removeEventListener('pointerdown', stop);
    slot?.removeEventListener('pointerdown', onSlotPointerDown);
    document.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('popstate', stop);
    release?.();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (!SCROLL_KEYS.has(event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target;
    /* Editing keys and a range's arrow keys belong to their control, not to
       scrolling. A keyboard page-scroll outside a field takes over as usual. */
    if (
      target instanceof HTMLElement &&
      (target.isContentEditable || target.closest('input, textarea, select, [role="slider"]'))
    )
      return;
    stop();
  };
  const run = { stop, shift: 0, held: !!hold };
  running.set(scroller, run);
  scroller.addEventListener('wheel', stop, { passive: true });
  scroller.addEventListener('pointerdown', stop, { passive: true });
  slot?.addEventListener('pointerdown', onSlotPointerDown, { passive: true });
  document.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('popstate', stop);

  // Committing the retained rows can take a frame. Count a held glide from
  // the first presented pose, not from before that work (docs/scrolling.md#paging).
  let start = hold ? undefined : performance.now();
  const step = (now: number) => {
    if (!scroller.isConnected) {
      stop();
      return;
    }
    start ??= now;
    const p = duration <= 0 ? 1 : Math.min(1, (now - start) / duration);
    // A streaming reply or a keyboard resize can move the end during the glide.
    // A log already pinned by its own observer must not be pulled back up.
    const next = from + (target() - from) * glide(p);
    scroller.scrollTop = destination === 'end' ? Math.max(scroller.scrollTop, next) : next + run.shift;
    if (p < 1) {
      frame = requestAnimationFrame(step);
      return;
    }
    stop();
  };
  frame = requestAnimationFrame(step);
}

/** Follow the live end of a conversation until arrival or explicit user input. */
export function scrollToEnd(scroller: HTMLElement) {
  runScroll(scroller, 'end', motionTier('scroll') === 'off');
}

/**
 * Scrolls the app's real scroll container back to the top.
 *
 * A tween rather than `scrollTo({ behavior: 'smooth' })`: native smooth scrolling janks over
 * a long masonry list while thumbnails decode, and this way the easing matches the rest of
 * the app's motion. Falls back to the window for any surface rendered outside the shell.
 *
 * A scroll offset is *state*, not decoration: every tier still lands on it — only the travel
 * is dropped, and only by the tier that drops all travel. Same distinction as
 * `applyInstantTabScroll` — the preference asks for less movement, not for less positioning.
 */
export function scrollAppToTop({ smooth = true }: { smooth?: boolean } = {}) {
  const scroller = getAppScroller();
  const jump = !smooth || motionTier('scroll') === 'off';

  if (!scroller) {
    window.scrollTo(jump ? { top: 0 } : { top: 0, behavior: 'smooth' });
    return;
  }

  runScroll(scroller, 0, jump);
}

/**
 * Resolves the element named by `window.location.hash` when it lives inside `container`.
 * Invalid percent-encoding returns `null` instead of throwing.
 */
export function findHashAnchor(container: Element | null): HTMLElement | null {
  if (!container || typeof window === 'undefined') return null;
  const raw = window.location.hash.slice(1);
  if (!raw) return null;
  let id: string;
  try {
    id = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (!id) return null;
  const target = document.getElementById(id);
  return target && container.contains(target) ? target : null;
}

/**
 * Ideal top offset inside a scroller when jumping directly to a targeted item (e.g. `#reply-N` or
 * `#comment-N`): places short/medium rows comfortably around the upper third of the viewport so
 * surrounding context above remains visible, centers taller rows, and never pushes a very tall
 * row's top edge past `minOffset`. When the page has less room above or below,
 * `scrollAppToElement` clamps naturally to `[0, maxScroll]`.
 */
export function comfortableAnchorOffset(targetHeight: number, viewportHeight: number, minOffset = 88): number {
  if (!(viewportHeight > 0)) return minOffset;
  const preferred = Math.round(viewportHeight * 0.34);
  const centered = Math.round((viewportHeight - Math.max(0, targetHeight)) / 2);
  return Math.max(minOffset, Math.min(preferred, centered));
}

/**
 * Scrolls so that `target`'s top edge sits at the top of the viewport (or comfortably around the
 * upper third when `align === 'comfortable'`).
 *
 * Paginating should land on the first row of the new page, not back above the featured banner —
 * you already chose to move past it.
 *
 * `scroller` overrides which element is moved: not everything that scrolls is the app scroller
 * (an image-detail overlay brings its own), and the callers that reach for this could not name
 * it — `element.scrollIntoView({ behavior: 'smooth' })` got the browser's own curve, the one
 * scrolling motion that did not match the rest.
 *
 * The glide survives the reduced tier — a scroll's destination only makes sense in terms of
 * where you came from, and it costs nothing but a composited offset. Only `off` teleports.
 */
export function scrollAppToElement(
  target: Element | null,
  {
    smooth = true,
    offset,
    align = 'top',
    scroller: override,
    hold,
  }: {
    smooth?: boolean;
    offset?: number;
    /** `'top'` pins the target near the top edge (pagers/headers); `'comfortable'` places a targeted row around the upper third of the viewport unless constrained by available scroll room. */
    align?: 'top' | 'comfortable';
    scroller?: HTMLElement | null;
    hold?: ScrollHold;
  } = {},
) {
  if (!target) return;
  const scroller = override ?? getAppScroller();
  const jump = !smooth || motionTier('scroll') === 'off';
  const targetRect = target.getBoundingClientRect();
  // Match native focus scrolling under a sticky header (e.g. split detail replies).
  const topInset =
    scroller && align === 'top' && offset === undefined
      ? Number.parseFloat(getComputedStyle(scroller).scrollPaddingTop) || 0
      : 0;
  const minOffset = offset ?? (align === 'comfortable' ? 88 : topInset + 8);

  if (!scroller) {
    const effective =
      align === 'comfortable' ? comfortableAnchorOffset(targetRect.height, window.innerHeight, minOffset) : minOffset;
    const top = Math.max(0, window.scrollY + targetRect.top - effective);
    window.scrollTo(jump ? { top } : { top, behavior: 'smooth' });
    return;
  }

  const effective =
    align === 'comfortable' ? comfortableAnchorOffset(targetRect.height, scroller.clientHeight, minOffset) : minOffset;
  const delta = targetRect.top - scroller.getBoundingClientRect().top;
  const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  const next = clamp(scroller.scrollTop + delta - effective, 0, max);
  runScroll(scroller, next, jump, hold);
}

'use client';

import { playSharedAxis, supportsEdgeMask } from '@/lib/motion/sharedAxis';
import { HANDOFF_MS, TRAVEL_PX } from '@/lib/motionTokens';
import { motionTier, scaledMs } from '@/lib/appearance';
import { springTiming } from '@/lib/springTiming';
import { getAppScroller } from '@/lib/appScroller';
import { setContainerHoldUntil, setRouteTransit, takeRouteContainerExpectation } from '@/lib/pageTransit';
import { arm, cancelRouteCrossFade, routeMove, settleEntryAnimations } from '@/lib/routeCrossFade';
import { restoreSnapshotScroll, type RouteSnapshot } from '@/lib/pageSnapshot';
import { columnWindow } from '@/lib/tabStrip';
import { maskProperty } from '@/lib/maskStyle';

/**
 * **On a wide screen a route move slides past the pages' columns and a faded margin**, as a tab
 * switch does (`columnWindow`): the window is both pages' columns together, and as far again as a
 * tab's on either side. The leaving page is a clone in the cross-fade's layer and the arriving one
 * sits in the scroller's plane; both of those are wider than the window already, so each is masked
 * to it where it lies rather than widened. Returns the window's width, the strip's travel, and
 * what gives the two their masks back — or null where the scroller stays the window.
 */
function maskRouteWindow(layer: HTMLElement, clone: HTMLElement, page: HTMLElement) {
  const scroller = getAppScroller();
  const plane = page.parentElement;
  /* A page's column is its root, inside the content wrapper; the clone has the same structure. */
  const column = (root: HTMLElement) => root.firstElementChild?.firstElementChild?.getBoundingClientRect() ?? null;
  const leaving = column(clone);
  const arriving = column(page);
  if (!scroller || !plane || !leaving || !arriving) return null;
  const view = scroller.getBoundingClientRect();
  const inner = view.left + scroller.clientLeft;
  const left = Math.min(leaving.left, arriving.left);
  const span = columnWindow(
    { left, right: Math.max(leaving.right, arriving.right) },
    { left: inner, right: inner + scroller.clientWidth },
  );
  if (!span) return null;
  const from = left - span.reach;
  const image = `linear-gradient(to right, transparent, black ${span.fade}px, black calc(100% - ${span.fade}px), transparent)`;
  const properties = (['image', 'size', 'position', 'repeat'] as const).map(maskProperty);
  const masked = [layer, plane].map((node) => {
    const style = node.style;
    const before = properties.map((property) => style.getPropertyValue(property));
    const offset = from - node.getBoundingClientRect().left;
    return { style, before, offset };
  });
  for (const { style, offset } of masked) {
    const values = [image, `${span.width}px 100%`, `${offset}px 0`, 'no-repeat'];
    properties.forEach((property, index) => style.setProperty(property, values[index]));
  }
  return {
    distance: span.width,
    restore: () => {
      for (const { style, before } of masked) {
        properties.forEach((property, index) => style.setProperty(property, before[index]));
      }
    },
  };
}

/**
 * How long a route change a container transform rides waits for its page past the route's
 * fallback (`takeRouteContainerExpectation`): the rest of a round trip and the page's render.
 * Past it the page fades in as any other does — onto the fallback, which says the wait is a wait.
 */
const CONTAINER_HOLD_MS = 600;

/**
 * Calls `arrived` once `page` holds more than the route's fallback (`data-route-fallback`), or
 * after `bound` ms (passing `timedOut: true`). Returns what calls it off. The commit that replaces
 * the fallback is the one that mounts what the container lands on, which asks for its first frame
 * from its ref, inside the commit; this answers after the commit, so its frame comes after the
 * container's in the same frame — the list's still frame is still whole when the container takes
 * its row from it.
 */
function whenPageArrives(page: HTMLElement, arrived: (timedOut: boolean) => void, bound: number): () => void {
  let done = false;
  const stop = () => {
    done = true;
    observer.disconnect();
    window.clearTimeout(timer);
  };
  const go = (timedOut: boolean) => {
    if (done) return;
    stop();
    arrived(timedOut);
  };
  const observer = new MutationObserver(() => {
    if (!page.querySelector('[data-route-fallback]')) go(false);
  });
  observer.observe(page, { childList: true, subtree: true });
  const timer = window.setTimeout(() => go(true), bound);
  return stop;
}

/** An interrupted entrance may have reached only part of its target opacity. */
function fadeOut(clone: HTMLElement, timing: KeyframeAnimationOptions) {
  return clone.animate([{ opacity: clone.style.opacity || '1' }, { opacity: 0 }], { ...timing, fill: 'forwards' });
}

/**
 * The animated half of the route cross-fade, loaded on demand on Web Animations (zero GSAP). The
 * split is about *when*: the front half is mounted on every route, so keeping playback, shared-axis
 * and container-fade choreography here keeps them out of every route's first document, since
 * nothing on a cold document has navigated yet. `warmRouteCrossFade()` pulls it in after first
 * paint; if it is absent, `captureRouteSnapshot` declines to clone and the navigation is a cut.
 */
export function playRouteCrossFade(layer: HTMLElement, snapshot: RouteSnapshot, from: string, to: string) {
  /* A second navigation mid-fade drops the older frame rather than stacking two stale layers;
     the snapshot just taken is of whatever was on screen a moment ago, the truer thing to fade. */
  cancelRouteCrossFade();
  setRouteTransit(true);
  /* Read once, by this route change, whichever way it plays. */
  const containerExpected = takeRouteContainerExpectation(to);

  /* Before the clone goes in, so this cannot resolve into it — belt and braces beside the
     attribute strip in `pageSnapshot`. */
  const page = document.querySelector<HTMLElement>('[data-page-content]');
  layer.appendChild(snapshot.node);
  /* In the document now, so its scrollers have a range: the detail leaves where it was read. */
  restoreSnapshotScroll(snapshot);

  /* **The back affordance leaves and arrives with its page.** It is chrome outside the page (a
     portal into the slot), so it used to vanish in the frame the route changed and to appear a
     frame ahead of the page that brings it. Now the leaving page's copy fades out on the page's
     own clock, and an arriving one fades in on the incoming page's. Between two pages that both
     have one it stays put, as it always did (`PageBack`): the copy is dropped and the live one
     is not faded. */
  const slot = document.querySelector<HTMLElement>('[data-page-back-slot]');
  const incomingBack = slot !== null && slot.childElementCount > 0;
  const backLeaves = snapshot.chrome && !incomingBack ? snapshot.chrome : null;
  const backArrives = snapshot.chrome === null && incomingBack ? slot : null;
  if (backLeaves) layer.appendChild(backLeaves);

  /* An image detail leaves on a plain fade, never the shared axis: the axis is a move *within*
     the app's plane, but the pathnames handed here are the background's — while the overlay is
     open that is `/`, so closing an image into /search would read as the gallery sliding with
     the picture pasted on top. A detail is a layer above the plane, not a cell in it. */
  const fadeOnly = snapshot.node.dataset.routeFadeOnly !== undefined;
  const move = from === to || fadeOnly ? null : routeMove(from, to);
  // The persistent site footer is outside both the snapshot and the masked route plane.
  if (move && page) {
    /* The entry keyframe has to go: it is an opacity fade under a `both` fill, and left in place
       it would fade the page in on a clock of its own while the strip slides it. Never restore
       it either — the node is keyed on the pathname and discarded at the
       next navigation, and clearing the animation at settle would re-arm its fill and replay
       the whole fade. */
    page.style.animation = 'none';
    settleEntryAnimations(page);
    const edge =
      move.axis === 'x' && motionTier('page') === 'standard' && supportsEdgeMask()
        ? maskRouteWindow(layer, snapshot.node, page)
        : null;
    const handle = playSharedAxis({
      leaving: snapshot.node,
      entering: page,
      axis: move.axis,
      direction: move.direction,
      distance: edge?.distance,
      category: 'page',
      /* The page moves as one piece — the only kind of run there is: a route change swaps the
         page's whole subtree the moment its data lands, and only `[data-page-content]` itself
         is guaranteed to survive. */
      onSettle: () => {
        edge?.restore();
        cancelRouteCrossFade();
      },
    });
    /* Nothing may leave a residual transform on an ancestor of a gallery card — the hero flight
       reads a plain `getBoundingClientRect` on press. This node is such an ancestor, and the
       strip starts it a full viewport off, so the pointerdown fast-finishes the move
       rather than letting cards sit pressable-but-offset. `arm()` releases the handle and
       its snapshot on both completion and interruption. */
    page.addEventListener('pointerdown', handle.finish, { capture: true });
    const fast = springTiming('fastEffects', 'page');
    const slow = springTiming('slowEffects', 'page');
    const backAnimations: Animation[] = [];
    if (backLeaves) backAnimations.push(fadeOut(backLeaves, fast));
    if (backArrives) {
      backAnimations.push(
        backArrives.animate([{ opacity: 0 }, { opacity: 1 }], {
          ...slow,
          delay: scaledMs(HANDOFF_MS, 'page'),
          fill: 'backwards',
        }),
      );
    }
    arm(layer, () => {
      page.removeEventListener('pointerdown', handle.finish, { capture: true });
      for (const animation of backAnimations) animation.cancel();
      handle.finish();
    });
    return;
  }

  if (containerExpected) {
    playUnderContainer(layer, snapshot.node, page, snapshot.chrome ?? null, slot);
    return;
  }

  /* Reduced halves the outgoing leg's rise rather than removing it — the travel was never the
     performative part (the clone is), and a screen that leaves without moving at all reads as
     a cut with a fade on it. The shared entrance travel, mirrored: 16px, 8px reduced. */
  const rise = -(motionTier('page') === 'reduced' ? TRAVEL_PX.small : TRAVEL_PX.standard);
  const handoff = scaledMs(HANDOFF_MS, 'page');
  const fast = springTiming('fastEffects', 'page');
  const def = springTiming('defaultEffects', 'page');
  const slow = springTiming('slowEffects', 'page');

  /* The incoming page's entrance is driven here, on opacity alone, instead of `pageIn`, so
     it runs on the same clock as the outgoing leg. It must never carry a transform:
     `[data-page-content]` is an ancestor of every gallery card, and the hero flight measures
     the pressed card with a plain `getBoundingClientRect`, so a residual offset there launches
     the flyer from a box above the thumbnail (the reason `pageIn` itself is opacity-only).
     Hold incoming nodes hidden from the commit through `handoff` so focus and clicks cannot
     reach an invisible page; inline styles are cleared when animations finish or cancel. */
  if (page) {
    page.style.animation = 'none';
    settleEntryAnimations(page);
  }
  const incoming = [page, backArrives].filter((el): el is HTMLElement => el !== null);
  for (const el of incoming) {
    el.style.opacity = '0';
    el.style.visibility = 'hidden';
  }
  snapshot.node.style.willChange = 'transform, opacity';

  const animations: Animation[] = [];
  /* **Played from the first frame after the commit, not from the commit.** The commit is a
     long task, and a clock started inside it spent that task before anything was painted: on a
     development build the page being left was most of the way gone in the first frame that
     showed it leaving, and a transform started with that frame ran a beat behind the page around
     it. Pure WAAPI keeps the fade on the compositor without pulling GSAP into idle warmup. */
  const start = requestAnimationFrame(() => {
    /* Outgoing leg: fade on FastEffects so by `HANDOFF_MS` the outgoing screen is ~90% gone and
       never shows through the arriving one; rise on DefaultEffects underneath it. The back
       affordance's copy fades in place without rising. */
    animations.push(
      fadeOut(snapshot.node, fast),
      snapshot.node.animate([{ transform: 'translate3d(0, 0px, 0)' }, { transform: `translate3d(0, ${rise}px, 0)` }], {
        ...def,
        fill: 'forwards',
      }),
    );
    if (backLeaves) animations.push(fadeOut(backLeaves, fast));
    /* Incoming leg: `fill: 'forwards'` leaves the inline hidden state in effect during `delay`,
       then reveals and fades `0 -> 1` on SlowEffects after the handoff. */
    for (const el of incoming) {
      animations.push(
        el.animate(
          [
            { opacity: 0, visibility: 'visible' },
            { opacity: 1, visibility: 'visible' },
          ],
          { ...slow, delay: handoff, fill: 'forwards' },
        ),
      );
    }
    void Promise.all(animations.map((animation) => animation.finished)).then(
      () => cancelRouteCrossFade(),
      () => {},
    );
  });
  arm(layer, () => {
    cancelAnimationFrame(start);
    for (const animation of animations) animation.cancel();
    snapshot.node.style.willChange = '';
    /* A theme wipe or hero press can cancel before the incoming leg completes.
       Land the live page and back affordance on the same clean state as a completed fade
       before releasing the transition. */
    for (const el of incoming) {
      el.style.opacity = '';
      el.style.visibility = '';
    }
  });
}

/**
 * **The fade a container transform rides, on the container's clock** — a forum post or a folder
 * opening from its list and closing back into it (`takeRouteContainerExpectation`).
 *
 * The page fade's own clock is 400ms — 80ms of overlap and 320ms of `emphasized-decelerate` — and
 * the container's is 250ms on the flight's curve (`lib/forumContainer.ts`): played side by side,
 * a post's card had landed in its row while the list it was landing in was still on its way, and
 * the thread it came from still on screen around it; a second motion after the first. So under a
 * container the fade keeps its own shape — the leaving page out over the first 27% on the
 * FastEffects shape, the arriving one in from a fifth of the way on the emphasized decelerate,
 * the same shares of the same curves — over the container's length, and the two land together.
 *
 * **On the compositor**, as the container is: on the main thread the fade stood still through the
 * long frames a route change starts with while the container went on without it, which is what
 * made them two motions on screen even when they were one on paper. Started in the same frame as
 * the container — both are asked for by the commit that mounts what the container lands on — and
 * one frame ahead, as its legs are, so their first presented frames are one.
 *
 * **And when the route has committed only its fallback, from the frame its page arrives in**
 * (`whenPageArrives`): until then the list stays whole over the hidden page, and the container
 * grows out of its row with the fade around it, as it does when the page commits at once.
 */
function playUnderContainer(
  layer: HTMLElement,
  clone: HTMLElement,
  page: HTMLElement | null,
  chrome: HTMLElement | null,
  slot: HTMLElement | null,
) {
  if (page) {
    page.style.animation = 'none';
    settleEntryAnimations(page);
  }
  /* **The back affordance is settled when the page arrives, not when the route commits**: a page
     held behind the route's fallback brings its own a commit later, which would otherwise have
     popped in over the list. So the slot is hidden with the page, and `play` reads it then —
     unless both pages already have one, which stays put. */
  const staysPut = chrome !== null && slot !== null && slot.childElementCount > 0;
  const hidden = [page, staysPut ? null : slot].filter((el): el is HTMLElement => el !== null);
  /* Hidden from the commit on, as `autoAlpha` would have it: a focus cannot land in a page no
     one can see yet, and a fallback held under the list is not on screen at all. */
  for (const el of hidden) {
    el.style.opacity = '0';
    el.style.visibility = 'hidden';
  }
  const animations: Animation[] = [];
  let frame = 0;
  const play = (timedOut = false) => {
    setContainerHoldUntil(0);
    /* Once the hold times out and the route starts fading into its loading fallback, mark the
       leaving snapshot so a late-arriving card does not launch a headless container transform
       over the loading transition. */
    if (timedOut) clone.setAttribute('data-container-hold-expired', '');
    frame = requestAnimationFrame(() => {
      const arrivingBack = slot !== null && slot.childElementCount > 0;
      /* Between two pages that both have one it stays put, as `PageBack` does: the live one shows
         and its copy goes, with no fade. */
      if (chrome && arrivingBack) chrome.remove();
      const leaving = [clone, chrome && !arrivingBack ? chrome : null].filter(
        (el): el is HTMLElement => el?.isConnected ?? false,
      );
      const arriving = [page, slot && arrivingBack && !chrome ? slot : null].filter(
        (el): el is HTMLElement => el !== null,
      );
      for (const el of hidden) {
        el.style.visibility = '';
        if (!arriving.includes(el)) el.style.opacity = '';
      }
      /* The same fade through as every route change, on the page's springs: the container lands
         on the layout spring a moment after the page has arrived around it. */
      const fast = springTiming('fastEffects', 'page');
      const slow = springTiming('slowEffects', 'page');
      const handoff = scaledMs(HANDOFF_MS, 'page');
      for (const el of leaving) animations.push(fadeOut(el, fast));
      for (const el of arriving) {
        animations.push(
          el.animate([{ opacity: 0 }, { opacity: 1 }], {
            ...slow,
            delay: handoff,
            /* Held at its end too, until the stop below clears the inline 0 it was hidden with:
               otherwise the frame between its end and that stop shows the page hidden again. */
            fill: 'both',
          }),
        );
      }
      const leadMs = Math.min(1000 / 60, fast.duration * 0.12);
      for (const animation of animations) animation.currentTime = leadMs;
      void Promise.all(animations.map((animation) => animation.finished)).then(
        () => cancelRouteCrossFade(),
        () => {},
      );
    });
  };
  const held = page?.querySelector('[data-route-fallback]') ? page : null;
  // While the snapshot covers a short fallback, its temporary scrollbar belongs to
  // neither screen. Let the real track update underneath and reveal it at handoff.
  const scrollSlot = held ? getAppScroller()?.parentElement : null;
  scrollSlot?.setAttribute('data-route-hold', '');
  if (held) setContainerHoldUntil(performance.now() + CONTAINER_HOLD_MS);
  const cancelHold = held ? whenPageArrives(held, play, CONTAINER_HOLD_MS) : null;
  if (!held) play();
  arm(
    layer,
    () => {
      scrollSlot?.removeAttribute('data-route-hold');
      setContainerHoldUntil(0);
      cancelHold?.();
      cancelAnimationFrame(frame);
      for (const animation of animations) animation.cancel();
      for (const el of hidden) {
        el.style.opacity = '';
        el.style.visibility = '';
      }
    },
    held ? CONTAINER_HOLD_MS : 0,
  );
}

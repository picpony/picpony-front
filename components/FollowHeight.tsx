'use client';

import { Component, type ReactNode } from 'react';
import { motionTier } from '@/lib/appearance';
import { getImageHeroRuntime, isImageHeroStepAnimating, isImageHeroTransitionRunning } from '@/lib/hero/runtime';
import type { SpringName } from '@/lib/spring';
import { springTiming } from '@/lib/springTiming';

interface FollowHeightProps {
  children: ReactNode;
  className?: string;
  /**
   * The response a change of height takes, one for both directions. The layout spring by default —
   * Compose's `animateContentSize` — the response `PresenceList` gives a list's rows and what
   * follows them, so a box around such a list keeps its edge on the content it holds; critically
   * damped, so a box that two regions resize together never overshoots in one.
   */
  spring?: SpringName;
  /**
   * When given, only a commit that changes this value is followed: for a box whose parent also
   * re-renders for reasons that cannot change its height (a gallery's page turn under a
   * heading), so those commits read no layout here.
   */
  watch?: string | number | boolean | null;
  /**
   * Follow every change of the content's height, not only a commit of this component's: for a
   * box whose content is resized outside React — a tab panel whose panes the motion layer shows
   * and conceals by attribute, a pane whose data lands in a child's own commit. A
   * `ResizeObserver` on an inner box reports the new height after layout and before paint, so the
   * box is pinned back at the height on screen and springs from there in the same frame; nothing
   * ever paints at the new height first. The commit path (`getSnapshotBeforeUpdate`) stands down,
   * since the observer already covers every commit.
   *
   * **It moves once when shrinking, and never slices growing content.** While a tab switch is only
   * primed on press (`data-tab-primed`, arriving pane held off-screen), the box stays at its
   * outgoing height so a cancelled press never bounces height. Once a switch or load is actually
   * visible, a shrink during an unsettled phase (`data-tab-pane-leaving` or `data-page-loading`)
   * holds the taller height until settled (at most `HOLD_MAX_MS`) so the card does not dip to a
   * skeleton and jump back up; a growth expands immediately rather than clipping arriving content.
   *
   * `rows` keeps the commit path for watched mode switches and also observes flex wrapping
   * between commits. Unlike an entire tab pane, a row viewport reveals even tall lists from
   * its current edge. Pair it with a local `PresenceList` to move followers only once.
   */
  track?: boolean | 'rows';
}

/**
 * A box whose height follows what it holds instead of jumping to it — Compose's
 * `animateContentSize`, for a surface whose content changes in place: the docked cart's card and
 * the cart sheet as lines come and go (M1-015), the tag dialog as its entry lands and its two
 * views swap (M1-019, M1-020), a subscription's heading as the line it held for a name goes.
 * Nothing inside is scaled or faded here; that is the content's own business (`PresenceList`,
 * `PresenceBlock`, the pane-swap keyframe).
 *
 * **The old height is held across the commit.** Before React mutates the DOM
 * (`getSnapshotBeforeUpdate`, the one lifecycle that sees the old layout — so a class) the box is
 * pinned at the height it has on screen, a running change included; the children's layout
 * effects then measure against the box as it was. That is what keeps a `PresenceList` inside a
 * bottom-anchored sheet honest: released at once, the sheet's top edge would drop by a removed
 * line in the commit and every row's FLIP would be measured against the wrong box. Then the box
 * is released, its natural height read, and it springs from one to the other, its bottom edge
 * clipped for the run so content laid out at its final size is revealed by the moving edge rather
 * than painted past it — the only edge clipped, so a focus ring or an overhanging control on the
 * other three sides stays whole (`SizeSwap`'s arrangement, `app/upload/SizeSwap.tsx`).
 *
 * Interruptible: a change during a run starts from the height on screen. Under 关闭 it is a cut;
 * under 减弱 it keeps its travel (a box fitting its content is basic motion) on the critically
 * damped shape `springTiming` substitutes.
 *
 * Its sibling for a box that swaps what it shows, rather than changing it in place, is `SizeSwap`
 * (`AnimatedContent`, which also fades the arriving content and knows about the page's end).
 */
/** The longest the box keeps its height for content that has not settled (`track`). */
const HOLD_MAX_MS = 1200;

/** Enclosing scroll viewports whose `OverlayScrollbars` ResizeObserver suspends while `height` animates. */
const FOLLOW_HEIGHT_SCROLLER_SELECTOR =
  '[data-os-axis], [data-overlayscrollbars-viewport], [data-app-scroll-container], .image-detail-overlay-scroll, .app-scroller';
const FOLLOW_HEIGHT_RUNNING_ATTR = 'data-follow-height-running';
/** Ignore sub-1px DPR rounding noise so static rows never spawn redundant WAAPI height runs. */
const MIN_HEIGHT_DELTA_PX = 1;
const activeFollowHeightCounts = new WeakMap<HTMLElement, number>();

/** Hero flights and picture steps own transitions; skip competing height animations while active. */
function isHeroHeightSuppressed(): boolean {
  if (isImageHeroTransitionRunning()) return true;
  if (isImageHeroStepAnimating()) return true;
  const runtime = getImageHeroRuntime();
  if (runtime.phase !== 'gallery-idle' && runtime.phase !== 'detail-idle') return true;
  return false;
}

type FollowHeightSnapshot = {
  from: number;
  pinned: boolean;
};

type PendingHeightAnimation = {
  owner: FollowHeight;
  node: HTMLDivElement;
  from: number;
  to: number;
};

let pendingHeightAnimations: PendingHeightAnimation[] = [];
let flushHeightAnimationsScheduled = false;

function flushPendingHeightAnimations() {
  flushHeightAnimationsScheduled = false;
  const batch = pendingHeightAnimations;
  pendingHeightAnimations = [];
  for (let i = 0; i < batch.length; i += 1) {
    const entry = batch[i]!;
    entry.owner.startBatchedAnimation(entry);
  }
}

function enqueueHeightAnimation(entry: PendingHeightAnimation) {
  pendingHeightAnimations.push(entry);
  if (flushHeightAnimationsScheduled) return;
  flushHeightAnimationsScheduled = true;
  if (typeof queueMicrotask === 'function') queueMicrotask(flushPendingHeightAnimations);
  else void Promise.resolve().then(flushPendingHeightAnimations);
}

/** A visible placeholder on screen inside `root`. */
function hasVisibleLoading(root: HTMLElement): boolean {
  for (const node of root.querySelectorAll<HTMLElement>('[data-page-loading]')) {
    /* A concealed pane keeps its subtree, placeholders included; only one on screen counts. */
    if (typeof node.checkVisibility !== 'function' || node.checkVisibility()) return true;
  }
  return false;
}

/** A tab press has un-concealed a destination pane off-screen, before the switch starts. */
function hasPrimedTab(root: HTMLElement): boolean {
  return Boolean(root.querySelector('[data-tab-primed]'));
}

/** A switch in flight, or a placeholder on screen, inside `root`. */
function unsettled(root: HTMLElement): boolean {
  return Boolean(root.querySelector('[data-tab-pane-leaving]')) || hasVisibleLoading(root);
}

/**
 * A child inside `root` already animates this height change on its own clock (`DataTable` row
 * presence, `InlineEditorPanel`, or a CSS `Collapse` transition). Following it here would double-move
 * the shell's footer, clip rows mid-glide, or restart a WAAPI height tween on every frame of a
 * `grid-template-rows` transition.
 */
function hasOwnedLayoutMotion(root: HTMLElement): boolean {
  if (root.querySelector('[data-layout-owned]')) return true;
  for (const node of root.querySelectorAll<HTMLElement>('.m3-collapse')) {
    if (typeof node.getAnimations !== 'function') continue;
    if (
      node
        .getAnimations()
        .some(
          (animation) =>
            animation.playState === 'running' &&
            (animation as CSSTransition).transitionProperty === 'grid-template-rows',
        )
    ) {
      return true;
    }
  }
  return false;
}

/**
 * The minimum content height the parent container already reserves — both CSS `min-height`
 * (`min-h-150` / `min-h-96`) and any sibling floor marker (`[data-follow-height-floor]`, such as
 * the desktop admin console's sticky rail stretching its flex row). Clamping tracked endpoints
 * against this true floor prevents slicing an arriving taller pane inside space the card already
 * occupies, and skips dead-zone animations between two short panes whose enclosing card never
 * changes height.
 */
function parentFloorHeight(node: HTMLElement): number {
  const parent = node.parentElement;
  if (!parent || typeof getComputedStyle !== 'function') return 0;
  const style = getComputedStyle(parent);
  let floor = parseFloat(style.minHeight) || 0;
  const row = parent.parentElement;
  if (row && typeof row.querySelectorAll === 'function') {
    for (const marker of row.querySelectorAll<HTMLElement>(':scope > * > [data-follow-height-floor]')) {
      if (typeof parent.contains === 'function' && parent.contains(marker)) continue;
      floor = Math.max(floor, marker.getBoundingClientRect().height);
    }
  }
  if (floor <= 0) return 0;
  const pad = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
  return Math.max(0, floor - pad);
}

function parentPaddingBottom(node: HTMLElement): number {
  const parent = node.parentElement;
  if (!parent || typeof getComputedStyle !== 'function') return 0;
  return parseFloat(getComputedStyle(parent).paddingBottom) || 0;
}

/**
 * When a growing transition happens while the page scroller is scrolled down (for example returning
 * to a previously scrolled tall tab), never pin the box shorter than what the active scroll offset
 * needs — doing so would both clamp `scrollTop` back toward 0 and clip content visible in the
 * viewport.
 */
function requiredScrollFloor(node: HTMLElement, targetScrollTop?: number, rows = false): number {
  if (typeof node.closest !== 'function') return 0;
  const scroller = node.closest<HTMLElement>('.app-scroller');
  if (!scroller) return 0;
  const scrollTop = targetScrollTop ?? scroller.scrollTop;
  if (scrollTop <= 0) return 0;
  const scrollerRect = scroller.getBoundingClientRect();
  const nodeRect = node.getBoundingClientRect();
  // A visible row list expands from its own edge. A list above the viewport may be
  // restoring an offscreen position after a temporary preview.
  if (rows && nodeRect.top >= scrollerRect.top) return 0;
  /* `nodeRect.top` reflects `scroller.scrollTop`; adjust if a primed switch is about to scroll to `scrollTop`. */
  const shift = scrollTop - scroller.scrollTop;
  const visibleReach = Math.ceil(scrollerRect.bottom - (nodeRect.top - shift) - parentPaddingBottom(node));
  const outside = scroller.scrollHeight - node.offsetHeight;
  const scrollNeed = Math.ceil(scrollTop + scroller.clientHeight - outside);
  return Math.max(0, visibleReach, scrollNeed);
}

/**
 * When a tracked box grows past the bottom of the app viewport (such as entering a tall admin tab
 * on a narrow screen or under a short rail), start the animation at least at the visible viewport
 * reach so arriving content is never clipped mid-card and expanded downward from the middle.
 * Short-to-short transitions whose destination fits inside the viewport keep animating from `start`.
 */
function visibleGrowthFloor(node: HTMLElement, end: number): number {
  if (typeof node.closest !== 'function') return 0;
  const scroller = node.closest<HTMLElement>('.app-scroller');
  if (!scroller) return 0;
  const visibleReach = Math.max(
    0,
    Math.ceil(scroller.getBoundingClientRect().bottom - node.getBoundingClientRect().top),
  );
  return end > visibleReach + 0.5 ? visibleReach : 0;
}

export default class FollowHeight extends Component<FollowHeightProps> {
  private node: HTMLDivElement | null = null;
  private readonly setNode = (node: HTMLDivElement | null) => {
    this.node = node;
  };
  private run: Animation | null = null;
  private activeScroller: HTMLElement | null = null;
  private pendingAnimation: PendingHeightAnimation | null = null;
  private targetEnd: number | null = null;
  private inner: HTMLDivElement | null = null;
  private readonly setInner = (node: HTMLDivElement | null) => {
    this.inner = node;
  };
  private observer: ResizeObserver | null = null;
  /** The content's height the box last settled on (`track`). */
  private settled: number | null = null;
  /** `track`: the box is holding its height for content that has not settled. */
  private holding = false;
  /** The height held while `holding` is true, so taller arriving content releases immediately. */
  private heldHeight = 0;
  private holdTimer: ReturnType<typeof setTimeout> | null = null;
  private holdFrame = 0;
  private mutations: MutationObserver | null = null;
  private stopTabPlay: (() => void) | null = null;
  private stopTabSettle: (() => void) | null = null;

  componentDidMount() {
    if (this.props.track) this.observe();
  }

  /**
   * Release a hold as soon as the press is no longer merely primed AND either the content has
   * settled or visible content has grown taller than the held height (never slice arriving pages).
   */
  private shouldReleaseHold(inner: HTMLDivElement, currentTo?: number): boolean {
    if (hasPrimedTab(inner)) return false;
    if (!unsettled(inner)) return true;
    const node = this.node;
    const floor = node ? parentFloorHeight(node) : 0;
    const to = currentTo ?? inner.getBoundingClientRect().height;
    return Math.max(to, floor) > this.heldHeight + 0.5;
  }

  /**
   * Synchronize the outer box to `to` (the inner box's current natural height). Called both by
   * `ResizeObserver` and synchronously on `picpony:tab-settle` so the box is pinned before any
   * `requestAnimationFrame` callback (such as a smooth scroll or scrollbar sync) sees a collapsed
   * intermediate height when a leaving pane is concealed.
   */
  private syncHeight(node: HTMLDivElement, inner: HTMLDivElement, to: number) {
    const rows = this.props.track === 'rows';
    // A watched commit already read this size and started its own spring.
    if (rows && this.settled === to) return;
    if (motionTier('list') === 'off' || hasOwnedLayoutMotion(inner)) {
      this.settled = to;
      this.endHold();
      return this.stop();
    }
    if (this.holding) {
      if (this.shouldReleaseHold(inner, to)) this.release();
      return;
    }
    const floor = parentFloorHeight(node);
    const end = Math.max(to, floor);
    /* A synchronous `picpony:tab-settle` starts the shrink before `ResizeObserver` fires for the
       same frame; skip the observer's duplicate notification so the running spring is not reset. */
    if (
      this.run &&
      this.settled !== null &&
      Math.abs(to - this.settled) < 0.5 &&
      this.targetEnd !== null &&
      Math.abs(end - this.targetEnd) < 0.5
    ) {
      return;
    }
    const from = this.run ? node.getBoundingClientRect().height : this.settled;
    this.settled = to;
    if (from === null) return this.stop();
    let start = Math.max(from, floor);
    if (end > start) {
      start = Math.min(
        end,
        Math.max(start, requiredScrollFloor(node, undefined, rows), rows ? 0 : visibleGrowthFloor(node, end)),
      );
    }
    if (Math.abs(end - start) < MIN_HEIGHT_DELTA_PX) return this.stop();
    if (hasPrimedTab(inner) || (unsettled(inner) && end <= start)) {
      return this.hold(node, inner, start);
    }
    this.stop();
    /* Pinned inline as well as animated: the observer's own re-layout then lays the page out at
       the old height in this frame, whatever the engine does with an animation created this late. */
    node.style.height = `${start}px`;
    this.animate(node, start, end);
  }

  /**
   * `track`: the content box is observed and the outer box follows it. At rest the outer box is
   * `auto`, so by the time the observer is told the layout already holds the new height; the run
   * starts from the height that was on screen (the running one, mid-run), before that frame paints.
   */
  private observe() {
    const inner = this.inner;
    if (!inner || typeof ResizeObserver === 'undefined') return;
    this.settled = inner.getBoundingClientRect().height;
    if (this.props.track === 'rows' && this.node) this.restHeight(this.node);
    if (typeof inner.addEventListener === 'function') {
      const onTabSettle = () => {
        const node = this.node;
        if (!node || !this.inner) return;
        this.syncHeight(node, this.inner, this.inner.getBoundingClientRect().height);
      };
      inner.addEventListener('picpony:tab-settle', onTabSettle);
      this.stopTabSettle = () => inner.removeEventListener('picpony:tab-settle', onTabSettle);
    }
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      const node = this.node;
      if (!entry || !node) return;
      const to = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
      this.syncHeight(node, inner, to);
    });
    observer.observe(inner);
    this.observer = observer;
  }

  /**
   * Keep the box at `height` until the content settles (or a primed press starts/cancels). The end
   * of a switch and a placeholder's replacement usually resize the content, which the resize
   * observer reports; one that lands at the same height — or a primed press whose `data-tab-primed`
   * flag comes off on click — does not, so those attributes are watched as well.
   */
  private hold(node: HTMLDivElement, inner: HTMLDivElement, height: number) {
    this.stop();
    this.holding = true;
    this.heldHeight = height;
    node.style.height = `${height}px`;
    node.style.clipPath = 'inset(-100vmax -100vmax 0 -100vmax)';
    const armTimer = () => {
      if (this.holdTimer) clearTimeout(this.holdTimer);
      this.holdTimer = setTimeout(() => {
        this.holdTimer = null;
        if (!this.holding || !this.inner) return;
        /* A primed press is still waiting on release (`PRIME_MAX_MS` caps it); stay held so a long
           press never grows the box before a switch starts. */
        if (hasPrimedTab(this.inner)) return;
        this.release();
      }, HOLD_MAX_MS);
    };
    armTimer();
    if (typeof inner.addEventListener === 'function') {
      /* Release a primed hold synchronously when the tab starts playing, before `tabs.ts` writes
         any restored scroll offset so a shorter held height never clamps `scroller.scrollTop`. */
      const onTabPlay = (event: Event) => {
        if (!this.holding) return;
        const targetScroll = (event as CustomEvent<{ scrollTop?: number }>).detail?.scrollTop;
        if (this.shouldReleaseHold(inner)) this.release(targetScroll);
      };
      inner.addEventListener('picpony:tab-play', onTabPlay);
      this.stopTabPlay = () => inner.removeEventListener('picpony:tab-play', onTabPlay);
    }
    if (typeof MutationObserver === 'undefined') return;
    const mutations = new MutationObserver(() => {
      if (this.holdFrame) return;
      this.holdFrame = requestAnimationFrame(() => {
        this.holdFrame = 0;
        if (!this.holding) return;
        if (this.shouldReleaseHold(inner)) {
          this.release();
        } else if (!hasPrimedTab(inner) && !this.holdTimer) {
          armTimer();
        }
      });
    });
    mutations.observe(inner, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['data-tab-primed', 'data-tab-pane-leaving', 'data-page-loading'],
    });
    this.mutations = mutations;
  }

  /** The content has settled (or the hold ran out): spring from the held height to it. */
  private release(targetScrollTop?: number) {
    const node = this.node;
    const inner = this.inner;
    const wasHolding = this.holding;
    this.endHold();
    if (!wasHolding || !node || !inner) return;
    const floor = parentFloorHeight(node);
    const held = Math.max(node.getBoundingClientRect().height, floor);
    node.style.height = '';
    const to = inner.getBoundingClientRect().height;
    this.settled = to;
    const end = Math.max(to, floor);
    let from = held;
    if (end > from) {
      from = Math.min(end, Math.max(from, requiredScrollFloor(node, targetScrollTop), visibleGrowthFloor(node, end)));
    }
    if (Math.abs(end - from) < MIN_HEIGHT_DELTA_PX) {
      node.style.clipPath = '';
      return;
    }
    node.style.height = `${from}px`;
    this.animate(node, from, end);
  }

  private endHold() {
    this.holding = false;
    this.heldHeight = 0;
    if (this.holdTimer) clearTimeout(this.holdTimer);
    this.holdTimer = null;
    if (this.holdFrame) cancelAnimationFrame(this.holdFrame);
    this.holdFrame = 0;
    this.stopTabPlay?.();
    this.stopTabPlay = null;
    this.mutations?.disconnect();
    this.mutations = null;
  }

  getSnapshotBeforeUpdate(previous: FollowHeightProps): FollowHeightSnapshot | null {
    const node = this.node;
    if (!node || this.props.track === true || motionTier('list') === 'off') return null;
    if (this.props.watch !== undefined && Object.is(previous.watch, this.props.watch)) return null;
    if (isHeroHeightSuppressed()) {
      if (this.run || this.pendingAnimation) this.stop();
      return null;
    }
    /* Read with a running change included. Only pin inline height across the commit when handing
       off an active height animation or when a descendant `PresenceList` measures FLIP against
       this box in its own `componentDidUpdate` (e.g. a bottom-anchored sheet). Skipping the
       otherwise dead inline write keeps sibling `<FollowHeight>` updates as pure reads. */
    const pendingFrom = this.pendingAnimation?.from;
    const from = pendingFrom ?? node.getBoundingClientRect().height;
    const wasRunning = this.run !== null;
    const needsCommitPin =
      this.props.track === 'rows' ||
      wasRunning ||
      pendingFrom !== undefined ||
      (typeof node.querySelector === 'function' && Boolean(node.querySelector('[data-presence-key]')));
    if (wasRunning || pendingFrom !== undefined) this.stop();
    if (needsCommitPin) node.style.height = `${from}px`;
    return { from, pinned: needsCommitPin };
  }

  componentDidUpdate(_previous: FollowHeightProps, _state: unknown, snapshot: FollowHeightSnapshot | null) {
    const node = this.node;
    if (!snapshot || !node) return;
    if (snapshot.pinned) node.style.height = '';
    const to = node.getBoundingClientRect().height;
    if (this.props.track === 'rows') {
      this.settled = to;
      node.style.height = `${to}px`;
    }
    if (Math.abs(to - snapshot.from) < MIN_HEIGHT_DELTA_PX) return;
    /* Defer animation writes to one shared microtask after all sibling `componentDidUpdate`
       height reads complete, collapsing interleaved read-write-read layout thrash to one pass. */
    const entry: PendingHeightAnimation = { owner: this, node, from: snapshot.from, to };
    this.pendingAnimation = entry;
    enqueueHeightAnimation(entry);
  }

  /** @internal Runs from the shared post-commit microtask batch. */
  startBatchedAnimation(entry: PendingHeightAnimation) {
    if (this.pendingAnimation !== entry) return;
    this.pendingAnimation = null;
    if (entry.node.isConnected === false || motionTier('list') === 'off' || isHeroHeightSuppressed()) {
      return;
    }
    // A cancelled preview can restore a deep scroll between commit and playback.
    // Do not immediately clamp it by pinning a viewport shorter than that offset.
    const from =
      this.props.track === 'rows' && entry.to > entry.from
        ? Math.max(entry.from, requiredScrollFloor(entry.node, undefined, true))
        : entry.from;
    if (entry.to > entry.from && entry.to - from < MIN_HEIGHT_DELTA_PX) return;
    this.animate(entry.node, from, entry.to);
  }

  private acquireScroller(node: HTMLElement) {
    const scroller =
      typeof node.closest === 'function' ? node.closest<HTMLElement>(FOLLOW_HEIGHT_SCROLLER_SELECTOR) : null;
    if (this.activeScroller === scroller) return;
    if (this.activeScroller) this.releaseScroller();
    if (!scroller) return;
    this.activeScroller = scroller;
    const next = (activeFollowHeightCounts.get(scroller) ?? 0) + 1;
    activeFollowHeightCounts.set(scroller, next);
    if (next === 1) scroller.setAttribute(FOLLOW_HEIGHT_RUNNING_ATTR, 'true');
  }

  private releaseScroller() {
    const scroller = this.activeScroller;
    if (!scroller) return;
    this.activeScroller = null;
    const remaining = (activeFollowHeightCounts.get(scroller) ?? 1) - 1;
    if (remaining <= 0) {
      activeFollowHeightCounts.delete(scroller);
      scroller.removeAttribute(FOLLOW_HEIGHT_RUNNING_ATTR);
    } else {
      activeFollowHeightCounts.set(scroller, remaining);
    }
  }

  private animate(node: HTMLDivElement, from: number, to: number) {
    node.setAttribute('data-layout-owned', '');
    this.acquireScroller(node);
    node.style.clipPath = 'inset(-100vmax -100vmax 0 -100vmax)';
    /* `fill: 'both'` holds `to` past animation completion until `release()` clears the inline
       `height: ${from}px` pin and cancels the animation in the same microtask — preventing a
       single-frame snap back to `from` at the end of every tracked shrink or growth. */
    const run = node.animate([{ height: `${from}px` }, { height: `${to}px` }], {
      ...springTiming(this.props.spring ?? 'layout', 'list'),
      fill: 'both',
    });
    const release = () => {
      if (this.run !== run) return;
      this.run = null;
      this.targetEnd = null;
      this.releaseScroller();
      node.removeAttribute('data-layout-owned');
      node.style.clipPath = '';
      this.restHeight(node);
      run.cancel();
    };
    run.finished.then(release, release);
    this.run = run;
    this.targetEnd = to;
  }

  componentWillUnmount() {
    this.observer?.disconnect();
    this.observer = null;
    this.stopTabSettle?.();
    this.stopTabSettle = null;
    this.endHold();
    this.stop();
  }

  // Flex wrapping can happen between commits. Keep the observed edge at its last size
  // until ResizeObserver has read the next one, including the first frame after a click.
  private restHeight(node: HTMLElement) {
    if (this.props.track)
      node.style.height =
        this.props.track === 'rows' && this.settled !== null && motionTier('list') !== 'off' ? `${this.settled}px` : '';
  }

  private stop() {
    this.pendingAnimation = null;
    const run = this.run;
    this.run = null;
    this.targetEnd = null;
    this.releaseScroller();
    run?.cancel();
    if (this.node) {
      this.node.removeAttribute('data-layout-owned');
      this.node.style.clipPath = '';
      this.restHeight(this.node);
    }
  }

  render() {
    return (
      <div ref={this.setNode} className={this.props.className}>
        {this.props.track ? (
          <div ref={this.setInner} className={this.props.track === 'rows' ? 'flow-root' : undefined}>
            {this.props.children}
          </div>
        ) : (
          this.props.children
        )}
      </div>
    );
  }
}

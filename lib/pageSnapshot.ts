'use client';

/**
 * A still frame of a DOM subtree, for cross-fading a page out after React has already
 * deleted it. The alternative — keeping the outgoing React tree mounted in a second slot —
 * remounts it (a different tree position is a different component instance, so every page's
 * `useEffect` would re-run and re-fetch just to animate its exit); an inert clone costs one
 * `cloneNode` and has no React attached at all.
 *
 * Four things make the clone safe to put on the page:
 *
 * - pruned to what was visible, so a 50-card gallery does not decode fifty images twice;
 * - it fetches nothing: an image the page had not finished loading is disarmed in the copy,
 *   not re-pointed, so leaving a page does not download what the user never scrolled to;
 * - every query hook stripped (`id`, `data-image-hero-*`, `data-tab-*`), so
 *   `document.querySelector` and `getElementById` cannot resolve into it;
 * - `inert` and `pointer-events: none`, so it is invisible to the accessibility tree, to tab
 *   order and to hit-testing.
 */

/** Above this the clone's own layout costs more than the fade is worth. */
const MAX_CLONE_NODES = 2000;
/** Hard ceiling on the raw source tree before off-screen pruning runs. */
const MAX_SOURCE_NODES = 12000;
/** How many rect reads to spend finding off-screen subtrees. */
const PRUNE_BUDGET = 600;
/** How deep to descend looking for prunable subtrees. */
const PRUNE_DEPTH = 16;
/** Keep this much beyond the scrollport, so an in-flight lazy row survives. */
const PRUNE_MARGIN_PX = 200;

/** Attributes that must never resolve inside a clone. */
const STRIP_ATTRS = [
  'id',
  'data-page-content',
  'data-tab-panel',
  'data-tab-pane',
  'data-tab-pane-active',
  'data-tab-pane-leaving',
  'data-tab-pane-entering',
  'data-pagination-anchor',
  'data-ripple',
  'data-autofocus',
];
const STRIP_PREFIXES = ['data-image-hero-', 'data-image-detail-'];

/** Cloned and then reloaded, blank, or autoplaying. Replaced by a sized box. */
const REPLACE_TAGS = new Set(['VIDEO', 'IFRAME', 'CANVAS', 'SCRIPT', 'AUDIO', 'OBJECT']);

export interface RouteSnapshot {
  node: HTMLElement;
  /**
   * The page's back affordance, copied — it lives outside the page (a portal into the back
   * slot), so the page's clone cannot carry it. `null` when the page had none; absent when the
   * snapshot did not look.
   */
  chrome?: HTMLElement | null;
  /**
   * Scrollers inside the source and where they were — the image detail's own column. A clone
   * opens every scroller at its top, and a detached one has no range to set, so these are
   * applied once the clone is in the document (`restoreSnapshotScroll`).
   */
  scroll?: { node: Element; top: number; left: number }[];
}

/** Put the source's inner scroll offsets back on its clone; call once the clone is attached. */
export function restoreSnapshotScroll(snapshot: RouteSnapshot) {
  for (const { node, top, left } of snapshot.scroll ?? []) {
    node.scrollTop = top;
    node.scrollLeft = left;
  }
}

type SpacerSpec =
  | { hidden: true; m3Row?: boolean }
  | {
      hidden: false;
      width: number;
      height: number;
      marginTop: string;
      marginRight: string;
      marginBottom: string;
      marginLeft: string;
      display?: string;
      verticalAlign?: string;
      float?: string;
      clear?: string;
      gridColumn?: string;
      gridRow?: string;
      alignSelf?: string;
      justifySelf?: string;
      m3Row?: boolean;
      tableHeader?: boolean;
    };

function mergeCollapsedMargin(a: number, b: number): number {
  if (a >= 0 && b >= 0) return Math.max(a, b);
  if (a <= 0 && b <= 0) return Math.min(a, b);
  return a + b;
}

function isNonBfcBlock(style: CSSStyleDeclaration): boolean {
  if (style.display !== 'block' && style.display !== 'list-item') return false;
  if (style.position === 'absolute' || style.position === 'fixed') return false;
  if (style.float !== 'none') return false;
  if (style.overflowY !== 'visible' && style.overflowY !== 'clip') return false;
  if (style.overflowX !== 'visible' && style.overflowX !== 'clip') return false;
  const contain = style.contain;
  if (contain && /\b(?:layout|paint|content|strict)\b/.test(contain)) return false;
  if (style.containerType && style.containerType !== 'normal') return false;
  return true;
}

function hasEdgeText(el: Element, side: 'top' | 'bottom'): boolean {
  let node = side === 'top' ? el.firstChild : el.lastChild;
  while (node) {
    if (node.nodeType === 1) return false;
    if (node.nodeType === 3 && /\S/.test(node.textContent ?? '')) return true;
    node = side === 'top' ? node.nextSibling : node.previousSibling;
  }
  return false;
}

/**
 * Resolves the effective outer margin of a block container on `side`, including margins of
 * first/last in-flow block descendants that collapse through a borderless, paddingless edge.
 */
function collapsedBlockMargin(el: Element, side: 'top' | 'bottom', style: CSSStyleDeclaration): string {
  const prop = side === 'top' ? 'marginTop' : 'marginBottom';
  if (!isNonBfcBlock(style)) return style[prop];
  let best = parseFloat(style[prop]) || 0;
  let cur: Element = el;
  let curStyle = style;
  for (let depth = 0; depth < 6; depth += 1) {
    const pad = parseFloat(side === 'top' ? curStyle.paddingTop : curStyle.paddingBottom) || 0;
    const border = parseFloat(side === 'top' ? curStyle.borderTopWidth : curStyle.borderBottomWidth) || 0;
    if (pad !== 0 || border !== 0 || hasEdgeText(cur, side)) break;
    let edge: Element | null = side === 'top' ? cur.firstElementChild : cur.lastElementChild;
    let edgeStyle: CSSStyleDeclaration | null = null;
    while (edge) {
      const candidate = getComputedStyle(edge);
      if (candidate.display !== 'none' && candidate.position !== 'absolute' && candidate.position !== 'fixed') {
        edgeStyle = candidate;
        break;
      }
      edge = side === 'top' ? edge.nextElementSibling : edge.previousElementSibling;
    }
    if (!edge || !edgeStyle || edgeStyle.float !== 'none') break;
    if (edgeStyle.display !== 'block' && edgeStyle.display !== 'list-item') break;
    best = mergeCollapsedMargin(best, parseFloat(edgeStyle[prop]) || 0);
    if (!isNonBfcBlock(edgeStyle)) break;
    cur = edge;
    curStyle = edgeStyle;
  }
  return `${best}px`;
}

/**
 * Measures how an element contributes to its parent's flow so a pruned spacer keeps every surviving
 * visible sibling at its exact pixel position.
 *
 * Out-of-flow (`position: absolute` / `fixed`) and unrendered (`display: none`) elements take no
 * space in normal, flex or grid flow — turning an off-screen absolute profile avatar or masonry
 * card into a static sized box would inject its height into its parent and shift the visible page
 * on the frame the clone mounts. In-flow elements keep their resolved border-box size, margins
 * (including collapsed block-edge margins), flex/grid placement and `.m3-row` run membership so
 * adjacent visible rows keep their 2px seams and corner radii.
 */
function measureSpacer(el: Element | null): SpacerSpec {
  if (!el) return { hidden: true };
  const m3Row = el.classList.contains('m3-row');
  const style = getComputedStyle(el);
  if (style.display === 'none' || style.position === 'absolute' || style.position === 'fixed') {
    return { hidden: true, m3Row };
  }
  const rect = el.getBoundingClientRect();
  const parentStyle = el.parentElement ? getComputedStyle(el.parentElement) : null;
  const parentDisplay = parentStyle?.display ?? '';
  const inFlexOrGrid = parentDisplay.includes('flex') || parentDisplay.includes('grid');
  const inGrid = parentDisplay.includes('grid');
  const spec: SpacerSpec = {
    hidden: false,
    width: rect.width,
    height: rect.height,
    marginTop: inFlexOrGrid ? style.marginTop : collapsedBlockMargin(el, 'top', style),
    marginRight: style.marginRight,
    marginBottom: inFlexOrGrid ? style.marginBottom : collapsedBlockMargin(el, 'bottom', style),
    marginLeft: style.marginLeft,
    m3Row,
    tableHeader: el.hasAttribute('data-table-header'),
  };
  if (style.display.startsWith('inline')) {
    spec.display = 'inline-block';
    spec.verticalAlign = style.verticalAlign;
  }
  if (style.float !== 'none') {
    spec.float = style.float;
    spec.clear = style.clear;
  }
  if (inGrid) {
    if (style.gridColumn && style.gridColumn !== 'auto') spec.gridColumn = style.gridColumn;
    if (style.gridRow && style.gridRow !== 'auto') spec.gridRow = style.gridRow;
    if (style.alignSelf && style.alignSelf !== 'auto') spec.alignSelf = style.alignSelf;
    if (style.justifySelf && style.justifySelf !== 'auto') spec.justifySelf = style.justifySelf;
  }
  return spec;
}

function spacer(spec: SpacerSpec) {
  const box = document.createElement('div');
  if (spec.m3Row) box.className = 'm3-row';
  box.setAttribute('aria-hidden', 'true');
  if (spec.hidden) {
    box.style.display = 'none';
    return box;
  }
  if (spec.tableHeader) box.setAttribute('data-table-header', '');
  box.style.boxSizing = 'border-box';
  box.style.width = `${spec.width}px`;
  box.style.height = `${spec.height}px`;
  box.style.marginTop = spec.marginTop;
  box.style.marginRight = spec.marginRight;
  box.style.marginBottom = spec.marginBottom;
  box.style.marginLeft = spec.marginLeft;
  box.style.flex = 'none';
  if (spec.m3Row) box.style.outline = 'none';
  if (spec.display) box.style.display = spec.display;
  if (spec.verticalAlign) box.style.verticalAlign = spec.verticalAlign;
  if (spec.float) box.style.float = spec.float;
  if (spec.clear) box.style.clear = spec.clear;
  if (spec.gridColumn) box.style.gridColumn = spec.gridColumn;
  if (spec.gridRow) box.style.gridRow = spec.gridRow;
  if (spec.alignSelf) box.style.alignSelf = spec.alignSelf;
  if (spec.justifySelf) box.style.justifySelf = spec.justifySelf;
  return box;
}

/** Shows a decoded image inside a `FadeInImage` or rich-text clone and hides its sibling shimmer immediately. */
export function revealCloneImage(img: HTMLImageElement) {
  img.removeAttribute('data-loading');
  img.style.transition = 'none';
  img.style.opacity = '1';
  img.style.visibility = 'visible';
  const shimmer = img.previousElementSibling;
  if (shimmer instanceof HTMLElement && shimmer.getAttribute('aria-hidden') === 'true') {
    shimmer.style.transition = 'none';
    shimmer.style.opacity = '0';
  }
}

/** Index path from `root` to `node`, so the same node can be found in a clone. */
function pathTo(root: Element, node: Element): number[] | null {
  const path: number[] = [];
  let current: Element | null = node;
  while (current && current !== root) {
    const parent: Element | null = current.parentElement;
    if (!parent) return null;
    path.unshift([...parent.children].indexOf(current));
    current = parent;
  }
  return current === root ? path : null;
}

function nodeAt(root: Element, path: number[]): Element | null {
  let current: Element = root;
  for (const index of path) {
    const next = current.children[index];
    if (!next) return null;
    current = next;
  }
  return current;
}

/**
 * Ancestors of any vertically scrolled or overflowing element inside `source` (excluding `skip`).
 * An element wholly inside the scrollport cannot house off-screen descendants unless it — or a
 * nested scroller inside it (such as `ScrollArea` around `.image-detail-overlay-scroll`) — overflows
 * vertically. Skipping descent into non-overflowing visible subtrees keeps `PRUNE_BUDGET` for the
 * off-screen siblings and deep comment rows that actually need pruning.
 */
function overflowAncestorsOf(source: HTMLElement, skip: ReadonlySet<Element>): Set<Element> {
  const ancestors = new Set<Element>();
  const stack: Element[] = [...source.children];
  while (stack.length > 0) {
    const el = stack.pop()!;
    if (skip.has(el)) continue;
    const hasMetrics = typeof el.scrollHeight === 'number' && typeof el.clientHeight === 'number';
    if (el.scrollTop !== 0 || (hasMetrics && el.scrollHeight > el.clientHeight + 1)) {
      for (let cur: Element | null = el; cur && cur !== source; cur = cur.parentElement) {
        if (ancestors.has(cur)) break;
        ancestors.add(cur);
      }
    }
    for (let i = el.children.length - 1; i >= 0; i -= 1) {
      stack.push(el.children[i]);
    }
  }
  return ancestors;
}

/**
 * Finds subtrees entirely outside the scrollport so the clone can replace them with
 * same-size spacers. All reads happen before any write: one forced layout, not one per node.
 */
function offscreenPaths(
  source: HTMLElement,
  viewTop: number,
  viewBottom: number,
  /* Concealed tab panes, pruned whole by the caller. A rect read inside one would make the
     engine lay out the subtree it is keeping skipped. */
  skip: ReadonlySet<Element>,
  overflowAncestors: ReadonlySet<Element>,
): { nodes: Element[]; paths: number[][] } {
  const nodes: Element[] = [];
  const paths: number[][] = [];
  let budget = PRUNE_BUDGET;
  /* Breadth-first so shallow off-screen sections and deep comment/reply rows are pruned before
     spending rect reads inside visible cards' nested markup. */
  const queue: { element: Element; depth: number }[] = [{ element: source, depth: 0 }];
  for (let head = 0; head < queue.length && budget > 0; head += 1) {
    const { element, depth } = queue[head];
    if (depth > PRUNE_DEPTH) continue;
    for (const child of element.children) {
      if (skip.has(child)) continue;
      if (budget-- <= 0) break;
      const rect = child.getBoundingClientRect();
      if (rect.height === 0 && rect.width === 0) continue;
      if (rect.bottom < viewTop || rect.top > viewBottom) {
        const path = pathTo(source, child);
        if (path) {
          nodes.push(child);
          paths.push(path);
        }
        continue;
      }
      const hasMetrics = typeof child.scrollHeight === 'number' && typeof child.clientHeight === 'number';
      if (hasMetrics && rect.top >= viewTop && rect.bottom <= viewBottom && !overflowAncestors.has(child)) {
        continue;
      }
      if (depth < PRUNE_DEPTH && child.children.length > 0) {
        queue.push({ element: child, depth: depth + 1 });
      }
    }
  }
  return { nodes, paths };
}

/**
 * Clones `source` into a detached, sanitised, viewport-pinned element.
 * Returns `null` when the subtree is too large to be worth cloning.
 *
 * `keepLoading` is for a copy taken in the commit that mounts its source — a container
 * transform's arriving content — whose pictures were created in that same commit and are still
 * loading, often from the memory cache, a task from showing. Disarmed like any picture that is not
 * showing, the copy carried an empty well for the whole run; kept, an eager one paints in the copy
 * the moment it lands, on the live picture's own fetch (same address, same document: joined, not
 * repeated). A lazy one, or one that failed, is still disarmed.
 *
 * `keepImages` extends that to visible (non-pruned) `FadeInImage` pictures in a newly mounted
 * route container (folder page grids and folder cards), whose live `<img loading="lazy">` starts
 * hidden inside `[data-page-content]` during the commit: surviving visible copies switch to eager
 * so cached pictures paint immediately instead of blank shimmer wells, and reveal themselves on
 * `load` without React handlers attached; pruned off-screen copies are still disarmed.
 */
export function captureVisualClone(
  source: HTMLElement,
  host: HTMLElement,
  { keepLoading = false, keepImages = false }: { keepLoading?: boolean; keepImages?: boolean } = {},
): RouteSnapshot | null {
  /* Which tab panes are concealed, found before the budget below.
   *
   * `STRIP_ATTRS` removes the tab markers so a query cannot resolve into the clone — and
   * with them the only thing concealing the inactive pane. The panel no longer holds the
   * panes in one cell, so the clone stacks them as ordinary blocks with none concealed;
   * `clip-path` then keeps whatever band was on screen, now always the first pane in
   * document order (leave the forum tab for /search and the clone that slides out is the
   * *gallery*). So which pane is concealed must be baked in before the markers go.
   *
   * Pruned to 0×0 spacers rather than carried as inline `display: none`: a concealed pane
   * contributes nothing to layout either way, but this way it is not *cloned* — the home
   * route mounts its forum pane ahead of the tap, so `cloneNode` was copying a whole second
   * page, counting against `MAX_CLONE_NODES`, and going over the budget is a cliff (capture
   * returns `null`, no transition at all).
   *
   * Computed style off the live source rather than re-deriving the CSS here: the rule
   * has four conditions across two selectors, and a duplicate would drift.
   */
  const hiddenPanes: HTMLElement[] = [];
  for (const panel of source.querySelectorAll<HTMLElement>('[data-tab-panel]')) {
    for (const pane of panel.querySelectorAll<HTMLElement>(':scope > [data-tab-pane]')) {
      /* Concealed is `content-visibility: hidden` (the pane keeps its layout for the next
         switch), `display: none` in an engine without the property, or a pane still finishing its
         tab-strip exit (`data-tab-pane-leaving`) when the user navigates before the tail settles:
         leaving it unpruned after stripping `data-tab-panel` stacks it above the active pane. */
      const style = getComputedStyle(pane);
      if (
        style.display !== 'none' &&
        style.contentVisibility !== 'hidden' &&
        !pane.hasAttribute('data-tab-pane-leaving')
      ) {
        continue;
      }
      /* Nested groups exist (the admin console has a `TabPanes` inside one of its own panes),
         and a pane inside a concealed pane computes `display: none` from the same rule — both
         would be collected and the discount below would subtract the inner subtree twice,
         under-reporting the count the cap enforces. The outer one already accounts for
         everything under it. */
      if (hiddenPanes.some((outer) => outer.contains(pane))) continue;
      hiddenPanes.push(pane);
    }
  }
  const sourceAll = source.getElementsByTagName('*');
  let sourceNodes = sourceAll.length;
  /* Descendants only: the pane element itself survives the prune as a 0×0 spacer, so it is
     still a node in the clone and counting it as saved is the same under-report. */
  for (const pane of hiddenPanes) sourceNodes -= pane.getElementsByTagName('*').length;
  if (sourceNodes > MAX_SOURCE_NODES) return null;

  const sourceRect = source.getBoundingClientRect();
  if (sourceRect.width === 0 || sourceRect.height === 0) return null;
  const hostRect = host.getBoundingClientRect();

  // --- reads ---------------------------------------------------------------
  // Everything measured here comes from the LIVE source, before any mutation:
  // a detached clone has no layout, so rect reads on one return zeroes, and
  // sizing media spacers from it collapsed every video and canvas to 0×0.
  const hiddenPaneSet = new Set<Element>(hiddenPanes);
  const overflowAncestors = overflowAncestorsOf(source, hiddenPaneSet);
  const offscreen = offscreenPaths(
    source,
    hostRect.top - PRUNE_MARGIN_PX,
    hostRect.bottom + PRUNE_MARGIN_PX,
    hiddenPaneSet,
    overflowAncestors,
  );
  const prune: number[][] = [...offscreen.paths];
  /* Gate `MAX_CLONE_NODES` on the surviving (post-prune) tree rather than the raw source: a
     comment-heavy image detail or long forum thread easily exceeds 2,000 live nodes while only a
     few hundred survive on screen once off-screen rows become spacers. `offscreen.nodes` are
     pairwise disjoint and never enter `hiddenPanes`, so skipping concealed panes already nested
     under an off-screen ancestor keeps the subtraction exact without double-counting. */
  let survivingNodes = sourceAll.length;
  for (const node of offscreen.nodes) survivingNodes -= node.getElementsByTagName('*').length;
  /* Appended to the same list, so both kinds of removal go through one pass. Concealed panes
     are always replaced with a hidden placeholder without reading their rect, so the engine keeps
     their layout skipped. */
  const hiddenPanePaths = new Set<number[]>();
  for (const pane of hiddenPanes) {
    if (offscreen.nodes.some((ancestor) => ancestor.contains(pane))) continue;
    survivingNodes -= pane.getElementsByTagName('*').length;
    const path = pathTo(source, pane);
    if (path) {
      prune.push(path);
      hiddenPanePaths.add(path);
    }
  }
  if (survivingNodes > MAX_CLONE_NODES) return null;
  const pruneSpecs = prune.map((path) =>
    hiddenPanePaths.has(path) ? ({ hidden: true } as const) : measureSpacer(nodeAt(source, path)),
  );
  const sourceStyle = getComputedStyle(source);
  const sourceOpacity = sourceStyle.opacity;
  /* The page column is a size container by an attribute the strip below removes, and what is
     inside it queries it (the back affordance's reserved room). Kept on the clone, which has the
     source's width, so those queries answer as they did — without it the room came back and the
     leaving page dropped by it in the frame its clone appeared. */
  const containerType = sourceStyle.containerType;
  const containerName = sourceStyle.containerName;

  /* Indexed against `getElementsByTagName('*')` on the untouched source: the clone is an
     exact copy at that moment, so the same index identifies the same node. The clone's side
     is turned into references before anything is replaced, which is what keeps the pairing
     good through the prune.

     An image is recorded with the resource it is showing, or `null` when it is not showing
     one yet — `complete && naturalWidth > 0`, since `complete` alone is also true of a
     failed image. Under `keepLoading`, an eager one still on its way is recorded apart and its
     copy left as it was cloned. */
  const imgSrcByIndex = new Map<number, string | null>();
  const loadingImgIndices: number[] = [];
  const mediaSpecByIndex = new Map<number, SpacerSpec>();
  const scrolledByIndex = new Map<number, { top: number; left: number }>();
  for (let i = 0; i < sourceAll.length; i += 1) {
    const element = sourceAll[i];
    const inHiddenPane = hiddenPanes.length > 0 && hiddenPanes.some((pane) => pane.contains(element));
    /* Layout is already clean from the rect reads above, so these are plain reads — except inside
       a concealed `content-visibility: hidden` tab pane, which is replaced by a 0×0 spacer anyway
       and must not be forced into layout. */
    if (!inHiddenPane && (element.scrollTop || element.scrollLeft)) {
      scrolledByIndex.set(i, { top: element.scrollTop, left: element.scrollLeft });
    }
    if (REPLACE_TAGS.has(element.tagName)) {
      mediaSpecByIndex.set(i, inHiddenPane ? { hidden: true } : measureSpacer(element));
    } else if (element.tagName === 'IMG') {
      const img = element as HTMLImageElement;
      if (img.complete && img.naturalWidth > 0) imgSrcByIndex.set(i, img.currentSrc || img.src || null);
      else if (
        keepImages &&
        !img.complete &&
        /* Intrinsic-size rich-text pictures (`img[data-loading]`) have no aspect box until they
           decode: revealing one mid-flight inside a fixed-height container clone either pins it to
           the 16rem placeholder well or reflows and clips content beneath it. Already-decoded
           copies enter `imgSrcByIndex` above; still-loading ones stay disarmed here and fade in
           smoothly on the live card once ready. */
        !img.hasAttribute('data-loading') &&
        (img.hasAttribute('src') || img.hasAttribute('srcset'))
      )
        loadingImgIndices.push(i);
      else if (keepLoading && !img.complete && img.loading !== 'lazy') loadingImgIndices.push(i);
      else imgSrcByIndex.set(i, null);
    }
  }

  // --- writes --------------------------------------------------------------
  const clone = source.cloneNode(true) as HTMLElement;
  /* References, not indices: taken before anything is replaced, they stay good however the
     tree changes below. */
  const cloneAll = [...clone.getElementsByTagName('*')];

  // Paths still align: nothing has been replaced yet.
  prune.forEach((path, i) => {
    const node = nodeAt(clone, path);
    node?.replaceWith(spacer(pruneSpecs[i]));
  });

  /* A loading picture kept for the copy is kept only where the copy shows it: a pruned one is
     disarmed below with the rest, since a detached copy still loads. */
  for (const i of loadingImgIndices) {
    if (!clone.contains(cloneAll[i])) imgSrcByIndex.set(i, null);
  }

  /* Disarm every copy of an image that was not showing anything, pruned or not, before this
     task ends. `cloneNode` copies each `src`, and a copy outside the document is not gated on
     being seen: an eager one queues its fetch for the next microtask, and the fix-up below
     used to turn every lazy one eager as well — leaving the gallery for /search fetched 44
     pictures the user had never scrolled to, 18 of them in the forum pane nobody had
     opened. Removing the sources in the
     same task replaces that queued load with one that has nothing to fetch; pruning alone
     does not, since a detached copy still loads. The empty `alt` keeps a source-less image
     from painting its text: the live one was showing a placeholder, and so does the clone. */
  for (const [i, src] of imgSrcByIndex) {
    if (src !== null) continue;
    const img = cloneAll[i] as HTMLElement;
    img.removeAttribute('srcset');
    img.removeAttribute('sizes');
    img.removeAttribute('src');
    img.setAttribute('alt', '');
    /* An image whose source is taken away is in the *broken* state, not the empty one, and a
       sized broken image paints the engine's broken-picture glyph at its corner (measured: a
       copy of the detail's still-loading picture showed it through a whole container transform).
       The live one was showing nothing, so the copy shows nothing. */
    img.style.visibility = 'hidden';
  }

  for (const [i, spec] of mediaSpecByIndex) {
    const media = cloneAll[i];
    // A copied video with a source runs its own load; take the sources before discarding it.
    media.removeAttribute('src');
    media.removeAttribute('poster');
    media.replaceChildren();
    // Cloned and then reloaded / blank / autoplaying — a sized box instead.
    if (clone.contains(media)) media.replaceWith(spacer(spec));
  }

  for (const [i, src] of imgSrcByIndex) {
    if (!src) continue;
    const img = cloneAll[i] as HTMLImageElement;
    // Inside a pruned subtree: nothing left to point.
    if (!clone.contains(img)) continue;
    // Point at the exact resource the browser already decoded, stripping srcset/sizes first
    // so the clone paints from cache instead of re-running srcset selection.
    img.removeAttribute('srcset');
    img.removeAttribute('sizes');
    img.setAttribute('src', src);
    img.setAttribute('loading', 'eager');
    /* `async` for full-page route cross-fades (a 50-card gallery's `componentDidUpdate` must
       not block on fifty decodes), `sync` for bounded container-transform clones (`keepImages`)
       and folder card covers so the first animated frame never flashes blank. */
    const syncDecode = keepImages || img.closest('[data-folder-cover]') !== null;
    img.setAttribute('decoding', syncDecode ? 'sync' : 'async');
    if (keepImages) revealCloneImage(img);
  }

  if (keepImages) {
    for (const i of loadingImgIndices) {
      const img = cloneAll[i] as HTMLImageElement;
      if (!clone.contains(img)) continue;
      img.setAttribute('loading', 'eager');
      if (img.getAttribute('decoding') !== 'sync') img.setAttribute('decoding', 'async');
      if (img.complete && img.naturalWidth > 0) {
        revealCloneImage(img);
      } else {
        img.addEventListener(
          'load',
          () => {
            if (img.naturalWidth > 0) revealCloneImage(img);
          },
          { once: true },
        );
        img.addEventListener(
          'error',
          () => {
            img.style.visibility = 'hidden';
          },
          { once: true },
        );
      }
    }
  }

  /* A ripple mid-press must not be carried into the clone: the wave is sized to reach its
   * host's farthest corner and kept inside it by the clipping the ripple host supplies —
   * but that attribute is stripped below (it must be: a clone may not answer a press), and
   * a wave that had been growing invisibly inside a 254px card lands as an 853px disc
   * across the page on the frame the clone appears. Removing it is right rather than
   * merely expedient: the press belongs to the page being left, its wave is 120ms from the
   * fade that erases it, and the live element keeps its own ripple. */
  clone.querySelectorAll('.ripple, .os-scrollbar').forEach((node) => node.remove());

  const walker = document.createTreeWalker(clone, NodeFilter.SHOW_ELEMENT);
  let node = walker.currentNode as Element | null;
  while (node) {
    for (const attr of STRIP_ATTRS) node.removeAttribute(attr);
    for (const attr of [...node.attributes]) {
      if (STRIP_PREFIXES.some((prefix) => attr.name.startsWith(prefix))) {
        node.removeAttribute(attr.name);
      }
    }
    node = walker.nextNode() as Element | null;
  }

  // The page container carries the entry keyframe; without this the clone would
  // replay it from opacity 0 — the exact blank this mechanism exists to remove. The image
  // detail's root has one too under the lower motion tiers (its arrive keyframe).
  clone.classList.remove('animate-page-transition');
  clone.style.animation = 'none';
  clone.style.opacity = sourceOpacity;
  if (containerType && containerType !== 'normal') {
    clone.style.containerType = containerType;
    if (containerName && containerName !== 'none') clone.style.containerName = containerName;
  }

  /* Pin the clone where the content visually was. `getBoundingClientRect`
     already includes the scroll offset, so a page scrolled to 2000px yields
     `top: -2000px` and the clone shows exactly the pixels the user was looking
     at. Width comes from the source's own rect, not from the host box, so
     whatever `scrollbar-gutter` was reserving is already accounted for. */
  clone.style.position = 'absolute';
  clone.style.top = `${sourceRect.top - hostRect.top}px`;
  clone.style.left = `${sourceRect.left - hostRect.left}px`;
  clone.style.width = `${sourceRect.width}px`;
  clone.style.height = `${sourceRect.height}px`;
  clone.style.margin = '0';
  /* The rect already includes an in-flight route's root transform. Carrying
     that inline transform into the pinned clone applies the same travel twice
     on a rapid second navigation. Descendant poses stay intact; only this
     root's position and dimensions have been baked into the box above. */
  clone.style.transform = 'none';
  clone.style.translate = 'none';
  clone.style.scale = 'none';
  clone.style.rotate = 'none';
  // Its parent would otherwise shrink it to its content size.
  clone.style.flex = 'none';

  /* Crop it to the band that was actually on screen. The clone is the page's full height and
   * the host layer only clips it where it currently sits; the moment a shared-axis run
   * slides it a whole window upwards, the strip below the fold (the 200px of real content
   * `PRUNE_MARGIN_PX` deliberately keeps, then blank spacers) is dragged through the
   * viewport. `clip-path` rather than a wrapper that clips, because it is expressed in the
   * element's own box edges and therefore travels with the transform — the band stays
   * exactly the pixels the user was looking at for the whole flight. Horizontal needs no
   * crop — the page is never wider than its window — but the same edge offsets cover it
   * for free if that ever changes.
   */
  const visibleTop = Math.max(0, hostRect.top - sourceRect.top);
  const visibleBottom = Math.min(sourceRect.height, hostRect.bottom - sourceRect.top);
  clone.style.clipPath = `inset(${visibleTop}px 0px ${Math.max(0, sourceRect.height - visibleBottom)}px 0px)`;

  /* A pruned subtree took its scrollers with it; a spacer keeps the height, so an offset on a
     surviving scroller still lands on the same pixels. */
  const scroll = [...scrolledByIndex]
    .map(([i, offset]) => ({ node: cloneAll[i], ...offset }))
    .filter(({ node }) => clone.contains(node));

  return { node: clone, scroll };
}

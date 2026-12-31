import { flushSync } from 'react-dom';
import { getAppScroller } from '@/lib/appScroller';
import { motionTier } from '@/lib/appearance';
import { springTiming } from '@/lib/springTiming';
import { clamp } from '@/lib/utils';

type Box = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>;

/** An optional drop surface outside the reorderable list. The grip owns capture and cleanup. */
export interface GroupDropTarget {
  frame: HTMLElement;
  /** Return the temporary folder, or null for the original list. */
  update: (x: number, y: number, elapsed: number, bounds: DOMRect) => string | null;
  show: (folder: string | null) => void;
  end: (commit: boolean, order?: string[]) => boolean;
}

/** The list, not the page or the pointer, owns the travel of the entire item. */
function contentBox(list: HTMLElement): Box {
  const rect = list.getBoundingClientRect();
  const css = getComputedStyle(list);
  return {
    left: rect.left + list.clientLeft + parseFloat(css.paddingLeft),
    right: rect.right - parseFloat(css.borderRightWidth) - parseFloat(css.paddingRight),
    top: rect.top + list.clientTop + parseFloat(css.paddingTop),
    bottom: rect.bottom - parseFloat(css.borderBottomWidth) - parseFloat(css.paddingBottom),
  };
}

function contains(box: Box, x: number, y: number, slop = 0) {
  return x >= box.left - slop && x <= box.right + slop && y >= box.top - slop && y <= box.bottom + slop;
}

/** Prefer the visible intersection, but never push a tall row beyond the actual list. */
function fit(start: number, size: number, min: number, max: number, near: number, far: number) {
  const lo = Math.max(min, near);
  const hi = Math.min(max, far) - size;
  return lo <= hi ? clamp(start, lo, hi) : clamp(start, min, Math.max(min, max - size));
}

function edgeScroll(y: number, list: Box, view: Box, elapsed: number) {
  const edge = Math.min(48, (view.bottom - view.top) / 3);
  const by = Math.max(0, y - view.bottom + edge) - Math.max(0, view.top + edge - y);
  const room = by < 0 ? view.top - list.top : list.bottom - view.bottom;
  // Same distance per second on 60 and 120 Hz screens, with no jump after a stalled frame.
  const step = (Math.abs(by) * Math.min(elapsed, 32)) / 50;
  return Math.sign(by) * Math.max(0, Math.min(room, Math.ceil(step)));
}

// CSS translate is independent of PresenceList’s transform. Read live poses before replacing a glide.
const glides = new WeakMap<HTMLElement, Animation>();

function flip(list: HTMLElement, items: HTMLElement[], change: () => void, held?: HTMLElement, lifted?: HTMLElement) {
  const move = motionTier('list') === 'standard' ? springTiming('layout', 'list') : null;
  const before = move && items.map((item) => item.getBoundingClientRect());
  for (const item of items) glides.get(item)?.cancel();
  change();
  if (!move || !before) return;
  // Flex wrapping can also remove a line. Start the return inside the new box.
  const bounds = contentBox(list);
  const after = items.map((item) => item.getBoundingClientRect());
  items.forEach((item, i) => {
    if (item === held || !item.isConnected) return;
    const box = after[i];
    const dx =
      (item === lifted ? before[i].left : clamp(before[i].left, bounds.left, bounds.right - box.width)) - box.left;
    const dy =
      (item === lifted ? before[i].top : clamp(before[i].top, bounds.top, bounds.bottom - box.height)) - box.top;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
    const animation = item.animate([{ translate: `${dx}px ${dy}px` }, { translate: 'none' }], move);
    glides.set(item, animation);
    const clear = () => {
      if (glides.get(item) !== animation) return;
      glides.delete(item);
      delete item.dataset.returning;
    };
    animation.finished.then(clear, clear);
  });
}

/** Preview with CSS order. React keeps the captured grip mounted until the order is committed. */
export function startGroupDrag(
  grip: HTMLButtonElement,
  { pointerId, clientX: x, clientY: y }: PointerEvent,
  keys: string[],
  index: number,
  compact: boolean,
  release: (dragged: boolean) => void,
  move: (to: number) => void,
  beginDrop?: () => GroupDropTarget | undefined,
) {
  const row = grip.closest<HTMLElement>('li[data-presence-key]');
  const list = row?.parentElement;
  const scroll = getAppScroller();
  if (!row || !list || !scroll) return null;
  const members = () =>
    Array.from(list.children).filter(
      (el): el is HTMLElement => el instanceof HTMLElement && !el.inert && el.dataset.presenceKey !== undefined,
    );
  let rows = members();
  if (
    rows[index] !== row ||
    rows.length !== keys.length ||
    rows.some((item, i) => item.dataset.presenceKey !== keys[i])
  )
    return null;

  const controller = new AbortController();
  const { signal } = controller;
  const start = row.getBoundingClientRect();
  const prior = glides.get(row);
  prior?.pause();
  let preview = rows.slice();
  let rowTops: number[] | undefined;
  const { minHeight, alignContent } = list.style;
  let target = index;
  let lock: { box: Box; item: HTMLElement } | null = null;
  let hitX = Infinity,
    hitY = Infinity;
  let frame = 0;
  let last = 0;
  let clientX = x,
    clientY = y;
  let dx = 0,
    dy = 0;
  let dragging = false;
  let drop: GroupDropTarget | undefined;
  let folder: string | null = null;
  const sourceScroll = scroll.scrollTop;

  const hover = (next: number) => {
    if (next === target) return;
    preview.splice(next, 0, ...preview.splice(target, 1));
    flip(
      list,
      rows,
      () => {
        preview.forEach((item, i) => {
          const order = String(i);
          if (item.style.order === order) return;
          item.style.order = order;
          if (!compact) item.dataset.orderEdge = i === 0 ? 'first' : i === preview.length - 1 ? 'last' : '';
        });
      },
      row,
    );
    target = next;
  };

  // The list and grabbed node survive a spring-loaded folder switch. Other entries
  // can change entirely: rebuild the live slots, not the capture or the drag origin.
  const switchFolder = (surface: GroupDropTarget, name: string | null, rail: DOMRect) => {
    for (const item of rows) {
      item.style.order = '';
      glides.get(item)?.cancel();
    }
    list.style.minHeight = minHeight;
    if (name !== null) {
      // Bring the top of a long editor back under its sticky strip before changing rows.
      const naturalTop = surface.frame.parentElement!.getBoundingClientRect().top;
      scroll.scrollTop -= Math.max(0, rail.top - naturalTop);
    }
    folder = name;
    flushSync(() => surface.show(name));
    rows = members();
    preview = rows.slice();
    target = rows.indexOf(row);
    lock = null;
    hitX = Infinity;
    list.style.minHeight = getComputedStyle(list).height;
    if (name === null) scroll.scrollTop = sourceScroll;
    if (motionTier('list') !== 'off') {
      const fade = springTiming('defaultEffects', 'list');
      const incoming = rows.filter((item) => item !== row && item.getBoundingClientRect().top < window.innerHeight);
      for (const item of incoming) item.animate([{ opacity: 0 }, { opacity: 1 }], fade);
    }
  };

  // Hit-test layout slots, not animated neighbours. Keep a crossed slot latched while the pointer
  // rests inside it: unlike equal-size icons, a wide tag can still be under the grip after it moves.
  const hit = () => {
    const rect = list.getBoundingClientRect();
    const px = clientX - rect.left - list.clientLeft;
    const py = clientY - rect.top - list.clientTop;
    if (Math.abs(px - hitX) < 4 && Math.abs(py - hitY) < 4) return;
    hitX = px;
    hitY = py;
    // Unlike a wrapping chip, a full-width row always has one vertical slot. Use the initial
    // breaks so a taller neighbour sliding under a stationary grip cannot reverse the move.
    if (rowTops) {
      const slot = rowTops.findLastIndex((top) => top <= py);
      return hover(Math.max(0, slot));
    }
    if (lock && !contains(lock.box, px, py, 4)) lock = null;
    for (let i = 0; i < preview.length; i++) {
      const item = preview[i];
      const left = item.offsetLeft,
        top = item.offsetTop;
      const box = { left, top, right: left + item.offsetWidth, bottom: top + item.offsetHeight };
      if (!contains(box, px, py, 4)) continue;
      if (i === target || item === lock?.item) return;
      lock = { box, item };
      return hover(i);
    }
    // Empty space after the final row is an append target, not a dead area.
    if (folder !== null) {
      const tail = preview.at(-1)!;
      if (py > tail.offsetTop + tail.offsetHeight || (py >= tail.offsetTop && px >= tail.offsetLeft + tail.offsetWidth))
        hover(preview.length - 1);
    }
  };

  const place = (elapsed: number) => {
    const { left: near, right: far, top: edge, bottom } = scroll.getBoundingClientRect();
    const rail = drop?.frame.getBoundingClientRect();
    const next = drop && rail ? drop.update(clientX, clientY, elapsed, rail) : null;
    const changed = next !== folder;
    if (changed && drop && rail) switchFolder(drop, next, rail);
    const bounds = contentBox(list);
    const topEdge = Math.max(edge, rail?.bottom ?? edge);
    const view = { left: near, right: far, top: topEdge, bottom };
    const inside = contains(bounds, clientX, clientY) && contains(view, clientX, clientY);
    const previous = target;
    const by = inside && elapsed && edgeScroll(clientY, bounds, view, elapsed);
    if (inside) {
      if (by) scroll.scrollTop += by;
      hit();
    } else {
      lock = null;
      hitX = Infinity;
      if (folder === null) hover(index);
    }
    const area = by || previous !== target ? contentBox(list) : bounds;
    const box = row.getBoundingClientRect();
    // Use one continuous area from the list to the rail. Constrain the painted chip,
    // not the pointer that chooses a tab or scrolls the strip at either edge.
    const ceiling = rail ? Math.min(area.top, rail.top - (y - start.top)) : area.top;
    const left = fit(start.left + clientX - x, box.width, area.left, area.right, near, far);
    const top = fit(start.top + clientY - y, box.height, ceiling, area.bottom, edge, bottom);
    // Keep a translucent footprint, not two labels printed over one another.
    const overRail = !!rail && top < rail.bottom && top + box.height > rail.top;
    if (row.hasAttribute('data-over-rail') !== overRail) row.toggleAttribute('data-over-rail', overRail);
    if ((compact && Math.abs(left - box.left) > 0.01) || Math.abs(top - box.top) > 0.01) {
      if (compact) dx += left - box.left;
      dy += top - box.top;
      row.style.translate = `${dx}px ${dy}px`;
    }
    return inside;
  };

  const finish = (commit: boolean, dropped = false) => {
    controller.abort();
    cancelAnimationFrame(frame);
    if (grip.hasPointerCapture(pointerId)) grip.releasePointerCapture(pointerId);
    delete grip.dataset.gripping;
    release(dragging || !commit);
    if (!dragging) {
      prior?.play();
      return;
    }
    delete list.dataset.placing;
    delete row.dataset.dragging;
    delete row.dataset.overRail;
    if (folder !== null && drop) {
      // Only a release inside the preview supplies an insertion order. A release on a
      // tab uses the normal quick-drop order, even if another folder was open before it.
      const order = commit ? preview.map((item) => item.dataset.presenceKey!) : undefined;
      flip(
        list,
        [row],
        () => {
          list.style.minHeight = minHeight;
          const finishDrop = () => drop?.end(dropped || commit, order);
          const accepted = grip.isConnected ? flushSync(finishDrop) : finishDrop();
          for (const item of rows) item.style.order = '';
          list.style.alignContent = alignContent;
          if (!accepted && grip.isConnected) scroll.scrollTop = sourceScroll;
          row.style.translate = '';
        },
        undefined,
        row,
      );
      if (glides.has(row)) row.dataset.returning = '';
      return;
    }
    // Keep the preview in force across the commit. PresenceList sees identical boxes on either
    // side of a successful flex reorder, so it cannot replay a second move over this one.
    if (commit && target !== index) flushSync(() => move(target));
    const landed = commit && target !== index && members()[target] === row;
    flip(
      list,
      landed ? [row] : rows,
      () => {
        row.style.translate = '';
        for (const item of rows) {
          item.style.order = '';
          if (!compact) delete item.dataset.orderEdge;
        }
        if (compact) {
          list.style.minHeight = minHeight;
          list.style.alignContent = alignContent;
        }
      },
      undefined,
      drop ? row : undefined,
    );
    // Keep the moving grip above crossing siblings so a second press can actually catch it.
    if (glides.has(row)) row.dataset.returning = '';
    // A drop can remove the source from this filter. Restore the preview before it does.
    drop?.end(dropped);
  };
  const cancel = () => finish(false);
  const track = (time: number) => {
    if (!grip.isConnected || grip.closest('[inert], [hidden]')) return cancel();
    place(last ? time - last : 0);
    last = time;
    frame = requestAnimationFrame(track);
  };

  grip.setPointerCapture(pointerId);
  grip.dataset.gripping = '';
  grip.addEventListener(
    'pointermove',
    (event) => {
      if (event.pointerId !== pointerId) return;
      clientX = event.clientX;
      clientY = event.clientY;
      if (dragging || Math.hypot(clientX - x, clientY - y) < 6) return;
      dragging = true;
      drop = beginDrop?.();
      if (!compact) rowTops = rows.map((item) => item.offsetTop);
      if (drop || !compact) list.dataset.placing = '';
      prior?.cancel();
      delete row.dataset.returning;
      if (compact) {
        // A different wrap may be one line shorter. Do not let the last drop zone vanish.
        list.style.minHeight = getComputedStyle(list).height;
        list.style.alignContent = 'start';
      }
      row.dataset.dragging = '';
      frame = requestAnimationFrame(track);
    },
    { signal },
  );
  grip.addEventListener(
    'pointerup',
    (event) => {
      if (event.pointerId !== pointerId) return;
      clientX = event.clientX;
      clientY = event.clientY;
      if (dragging) {
        const inside = place(0);
        finish(inside, !inside);
      } else finish(Math.hypot(clientX - x, clientY - y) < 6);
    },
    { signal },
  );
  const interrupt = (event: PointerEvent) => {
    if (event.pointerId === pointerId) cancel();
  };
  grip.addEventListener('pointercancel', interrupt, { signal });
  grip.addEventListener('lostpointercapture', interrupt, { signal });
  window.addEventListener('blur', cancel, { signal });
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    },
    { signal, capture: true },
  );
  return cancel;
}

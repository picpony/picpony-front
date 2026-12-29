'use client';

import { useLayoutEffect, useRef } from 'react';
import { motionTier } from '@/lib/appearance';
import { TRAVEL_PX } from '@/lib/motionTokens';
import type { QuickTagPlacement } from '@/lib/quickTagFolders';
import { springTiming } from '@/lib/springTiming';

type ChipPose = { box: DOMRect; inset: number };

/** The label can shift relative to its shell when the grip or checkmark changes. */
function pose(item: HTMLElement, box = item.getBoundingClientRect()): ChipPose {
  const label = item.querySelector('[data-shortcut-label]')!;
  return { box, inset: label.getBoundingClientRect().left - box.left };
}

function readLayout(body: HTMLElement) {
  const list = body.querySelector<HTMLElement>('[data-shortcut-list] ul')!;
  const chips = new Map<HTMLElement, ChipPose>();
  for (const item of list.children) {
    if (!(item instanceof HTMLElement) || item.inert || item.style.position === 'absolute') continue;
    const box = item.getBoundingClientRect();
    if (box.width && box.bottom > 0 && box.top < window.innerHeight) chips.set(item, pose(item, box));
  }
  return { top: list.getBoundingClientRect().top, chips };
}

/** A linear tween between inverse endpoints would stretch the text halfway through.
 * Sample the reciprocal once, then let the compositor run the whole track. */
function counterScale(ratio: number, inset: number) {
  const intervals = 8;
  return Array.from({ length: intervals + 1 }, (_, i) => {
    const remaining = 1 - i / intervals;
    const scale = 1 + (ratio - 1) * remaining;
    return { transform: `scaleX(${1 / scale}) translateX(${inset * remaining}px)` };
  });
}

/** A check grows inside the chip over several frames. Let CSS handle that continuous
 * motion; only invert the frame where flex moves a chip to a different line. Offsets
 * are relative to the list so scrolling, an edit morph or a running glide never feed
 * back into the measurement. A new list/order gets its own observer. */
export function trackShortcutWrap(list: Element) {
  const items = Array.from(list.children).filter(
    (el): el is HTMLElement => el instanceof HTMLElement && el.style.position !== 'absolute',
  );
  const read = () => items.map((el) => ({ x: el.offsetLeft, y: el.offsetTop }));
  let slots = read();
  let width = list.clientWidth;
  const running = new Map<HTMLElement, Animation>();
  const measure = () => {
    const before = slots;
    slots = read();
    const resized = width !== list.clientWidth;
    width = list.clientWidth;
    if (resized || list.querySelector('[data-dragging]')) return;
    const first = slots.findIndex((slot, index) => slot.y !== before[index].y);
    if (first < 0) return;
    const tier = motionTier('list');
    if (tier === 'off') return;
    // All later neighbours displaced by the wrap move together. On a quick reversal,
    // retain the outstanding part of the old transform before replacing it.
    const moves = [];
    for (let i = first; i < items.length; i++) {
      const el = items[i];
      if (el.inert || !el.isConnected) continue;
      let dx = before[i].x - slots[i].x;
      let dy = before[i].y - slots[i].y;
      if (!dx && !dy) continue;
      const previous = running.get(el);
      let opacity = 1;
      if (previous) {
        const style = getComputedStyle(el);
        const matrix = new DOMMatrixReadOnly(style.transform === 'none' ? undefined : style.transform);
        dx += matrix.m41;
        dy += matrix.m42;
        opacity = Number(style.opacity);
      }
      moves.push({ el, dx, dy, opacity, previous });
    }
    const timing = springTiming(tier === 'standard' ? 'layout' : 'defaultEffects', 'list');
    for (const { el, dx, dy, opacity, previous } of moves) {
      previous?.cancel();
      const transform = [`translate(${dx}px, ${dy}px)`, 'none'];
      // The next row slides sideways underneath the crossing label, never over its text.
      const crosses = tier === 'standard' && dy !== 0 && dx !== 0;
      el.toggleAttribute('data-crossing', crosses);
      const frames =
        tier === 'reduced' ? { opacity: [0, 1] } : crosses ? { transform, opacity: [opacity, 0.25, 1] } : { transform };
      const run = el.animate(frames, timing);
      running.set(el, run);
      run.onfinish = () => {
        if (running.get(el) !== run) return;
        running.delete(el);
        delete el.dataset.crossing;
      };
    }
  };
  return {
    measure,
    stop: () => {
      for (const [el, run] of running) {
        run.cancel();
        delete el.dataset.crossing;
      }
    },
  };
}

/** The list moves with the editor. Within it, morph the visible shells between flex lines.
 * Counter-scale the contents on the same clock so even a short label keeps its type size. */
export function useShortcutEdit(editing: boolean) {
  const content = useRef<HTMLDivElement>(null);
  const before = useRef<ReturnType<typeof readLayout> | null>(null);
  const capture = () => {
    const body = content.current;
    if (!body) return;
    if (motionTier('list') === 'standard') before.current = readLayout(body);
    // Read the new wrap with checks at their destination, not midway through a padding transition.
    body.dataset.switching = '';
  };

  useLayoutEffect(() => {
    const body = content.current;
    const from = before.current;
    before.current = null;
    if (!body?.hasAttribute('data-switching')) return;
    const tier = motionTier('list');
    const list = body.querySelector<HTMLElement>('[data-shortcut-list] ul')!;
    const top = list.getBoundingClientRect().top;
    if (tier !== 'standard' || !from?.chips.size) {
      delete body.dataset.switching;
      if (tier === 'off') return;
      const fade = body.animate([{ opacity: 0 }, { opacity: 1 }], springTiming('defaultEffects', 'list'));
      return () => fade.cancel();
    }
    const timing = springTiming('layout', 'list');
    const moves = [...from.chips]
      .filter(([el]) => el.parentElement === list)
      .map(([el, start]) => ({ el, start, end: pose(el) }));
    const shift = from.top - top;
    const viewport = body.parentElement!;
    delete body.dataset.switching;
    body.dataset.morphing = '';
    viewport.style.clipPath = 'inset(0 -100vmax -100vmax)';
    const runs = [body.animate([{ transform: `translateY(${shift}px)` }, { transform: 'none' }], timing)];
    const exit = { ...springTiming('fastEffects', 'list'), fill: 'forwards' as const };
    for (const { el, start, end } of moves) {
      if (!end.box.width) continue;
      const dx = start.box.left - end.box.left;
      const dy = start.box.top - end.box.top - shift;
      const ratio = start.box.width / end.box.width;
      const inset = start.inset - end.inset;
      el.style.overflow = 'clip';
      const first = `translate(${dx}px, ${dy}px) scaleX(${ratio})`;
      const inner = el.firstElementChild!;
      // Outgoing rows fade where they were, instead of crossing the surviving labels.
      if (el.inert) {
        const inverse = `scaleX(${1 / ratio}) translateX(${inset}px)`;
        runs.push(el.animate({ transform: [first, first], opacity: [1, 0] }, exit));
        runs.push(inner.animate({ transform: [inverse, inverse] }, exit));
        continue;
      }
      const transform = [first, 'none'];
      const crosses = Math.abs(dy) >= end.box.height && Math.abs(dx) > end.box.width;
      runs.push(el.animate(crosses ? { transform, opacity: [1, 0.25, 1] } : { transform }, timing));
      if (ratio !== 1 || inset) runs.push(inner.animate(counterScale(ratio, inset), timing));
    }
    const stop = () => {
      body.removeEventListener('pointerdown', stop, true);
      runs[0].onfinish = null;
      delete body.dataset.morphing;
      viewport.style.clipPath = '';
      for (const { el } of moves) el.style.overflow = '';
      for (const run of runs) run.cancel();
    };
    body.addEventListener('pointerdown', stop, true);
    runs[0].onfinish = stop;
    return stop;
  }, [editing]);
  return { content, capture };
}

/** A folder replaces its contents as one surface; there are no shared positions. */
export function useShortcutArrival(key: string, preview: boolean, editing: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const previous = useRef({ key, preview });
  useLayoutEffect(() => {
    const from = previous.current;
    previous.current = { key, preview };
    // During a drag only the incoming neighbours fade, never the held tag.
    if (from.key === key || preview || from.preview) return;
    const node = ref.current;
    const tier = motionTier('list');
    if (!node || tier === 'off') return;
    const fade = node.animate([{ opacity: 0 }, { opacity: 1 }], springTiming('defaultEffects', 'list'));
    // In the editor the top is fixed. The row height alone carries the controls below it.
    const move =
      !editing && tier === 'standard'
        ? node.animate(
            [{ transform: `translateY(${TRAVEL_PX.small}px)` }, { transform: 'none' }],
            springTiming('layout', 'list'),
          )
        : null;
    return () => {
      fade.cancel();
      move?.cancel();
    };
  }, [key, preview, editing]);
  return ref;
}

/** Both siblings remain live in reading order. Their old offsets are the opposite block’s
 * height plus the gap, so a position change needs no measurement during ordinary editing. */
export function useShortcutPlacement(placement: QuickTagPlacement, ready: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const previous = useRef(ready ? placement : null);
  useLayoutEffect(() => {
    if (!ready) return;
    const swap = previous.current !== null && previous.current !== placement;
    previous.current = placement;
    if (!swap || !ref.current || motionTier('list') === 'off') return;
    const [first, second] = ref.current.children;
    if (!first || !second) return;
    const a = first.getBoundingClientRect();
    const b = second.getBoundingClientRect();
    const slide = motionTier('list') === 'standard' && b.bottom - a.top < window.innerHeight;
    const runs = [first, second].map((element, i) =>
      slide
        ? element.animate(
            [{ transform: `translateY(${i ? a.top - b.top : b.bottom - a.bottom}px)` }, { transform: 'none' }],
            springTiming('layout', 'list'),
          )
        : element.animate([{ opacity: 0.5 }, { opacity: 1 }], springTiming('defaultEffects', 'list')),
    );
    return () => runs.forEach((run) => run.cancel());
  }, [placement, ready]);
  return ref;
}

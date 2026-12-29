'use client';

import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { MdChevronLeft, MdChevronRight } from 'react-icons/md';
import Button from '@/components/Button';
import type { GroupDropTarget } from '@/components/groups/groupDrag';
import IconButton from '@/components/IconButton';
import { motionTier, scaledMs } from '@/lib/appearance';
import { ALL } from '@/lib/quickTagFolders';
import { LAYOUT_SPRING, SPRING_MS, springEase } from '@/lib/spring';
import { useScrollFade } from '@/lib/useScrollFade';
import { useSlidingIndicator } from '@/lib/slidingIndicator';
import { clamp, cn } from '@/lib/utils';

interface FolderFilterProps {
  frame: RefObject<HTMLDivElement | null>;
  names: string[];
  active: string;
  onChange: (name: string) => void;
}

function scroll(row: HTMLElement, left: number) {
  row.scrollTo({ left, behavior: motionTier('scroll') === 'standard' ? 'smooth' : 'auto' });
}

function reveal(row: HTMLElement, button: HTMLElement) {
  const room = Math.min(32, (row.clientWidth - button.offsetWidth) / 2);
  const start = button.offsetLeft - room;
  const end = button.offsetLeft + button.offsetWidth + room - row.clientWidth;
  if (start < row.scrollLeft) scroll(row, start);
  else if (end > row.scrollLeft) scroll(row, end);
}

function revealSelection(row: HTMLElement) {
  // Cancelling a preview reselects the source tab, which may already have been offscreen.
  if (row.dataset.restoreLeft !== undefined) {
    row.scrollLeft = Number(row.dataset.restoreLeft);
    delete row.dataset.restoreLeft;
    return;
  }
  const current = row.querySelector<HTMLElement>('[aria-pressed=true]');
  if (current) reveal(row, current);
}

// Intent threshold, not an animation duration. Crossing a tab must not open it.
const FOLDER_DWELL_MS = 450;

/** A quick drop files the tag without leaving its source. A deliberate hold opens a
 * temporary view that stays open as the pointer travels down into its rows. */
export function trackFolderDrop(
  frame: HTMLElement,
  origin: string,
  source: string,
  show: (name: string | null) => void,
  move: (name: string, opened: boolean, order?: string[]) => boolean,
): GroupDropTarget {
  const strip = frame.querySelector<HTMLElement>('[data-folder-strip]')!;
  const initialLeft = strip.scrollLeft;
  let target: HTMLElement | null = null;
  let entered = 0;
  let opened: string | null = null;
  const highlight = (next: HTMLElement | null) => {
    if (target === next) return;
    if (target) delete target.dataset.dropTarget;
    target = next;
    entered = performance.now();
    if (target) target.dataset.dropTarget = '';
  };
  frame.dataset.receiving = '';
  return {
    frame,
    show,
    update(x, y, elapsed, bounds) {
      if (y < bounds.top || y > bounds.bottom || x < bounds.left || x > bounds.right) {
        highlight(null);
        return opened;
      }
      const rail = strip.getBoundingClientRect();
      const direction = x < rail.left ? -1 : x > rail.right ? 1 : 0;
      if (direction) {
        highlight(null);
        if (elapsed) strip.scrollLeft += direction * Math.ceil(Math.min(elapsed, 32) / 2);
        return opened;
      }
      const hit = document.elementFromPoint(x, y)?.closest<HTMLElement>('button[data-tab]');
      const name = hit?.dataset.tab;
      // The original tab also lets a drag back out of a preview without dropping.
      const eligible = name !== ALL || origin === ALL;
      highlight(hit && strip.contains(hit) && eligible && (name !== origin || opened) ? hit : null);
      if (target && name && performance.now() - entered >= FOLDER_DWELL_MS) {
        opened = name === origin ? null : name;
      }
      return opened;
    },
    end(commit, order) {
      const name = order ? opened : target?.isConnected && target.dataset.tab;
      highlight(null);
      delete frame.dataset.receiving;
      if (opened) show(null);
      if (commit && name && name !== ALL && (name !== source || order) && move(name, name === opened, order)) {
        // A preview already selected its tab, so the active-key effect will not run again.
        if (name === opened) revealSelection(strip);
        return true;
      }
      if (opened) strip.dataset.restoreLeft = String(initialLeft);
      else strip.scrollLeft = initialLeft;
      return false;
    },
  };
}

/** The whole strip owns its wheel gesture, even over a disabled arrow or at an end stop.
 * High-resolution pans already carry inertia. A wheel notch adds travel to a shared
 * spring without resetting the velocity of preceding notches. */
function bindFolderWheel(host: HTMLElement, row: HTMLElement) {
  const ease = springEase(LAYOUT_SPRING);
  const impulses: { delta: number; start: number; duration: number }[] = [];
  let frame = 0;
  let goal = 0;
  const stop = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    impulses.length = 0;
  };
  const advance = (now: number) => {
    let position = goal;
    for (let i = impulses.length - 1; i >= 0; i--) {
      const { start, delta, duration } = impulses[i];
      const t = (now - start) / duration;
      if (t >= 1) impulses.splice(i, 1);
      else position -= delta * (1 - ease(t));
    }
    row.scrollLeft = position;
    frame = impulses.length ? requestAnimationFrame(advance) : 0;
  };
  const wheel = (event: WheelEvent) => {
    if (event.ctrlKey || event.metaKey || !host.hasAttribute('data-scrollable')) return;
    const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY);
    const delta = horizontal ? event.deltaX : event.deltaY;
    if (!delta) return;
    event.preventDefault();
    event.stopPropagation();
    const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? row.clientWidth : 1;
    const distance = delta * scale;
    const direct = event.deltaMode === 0 && (horizontal || Math.abs(delta) < 48);
    if (direct || motionTier('scroll') !== 'standard') {
      stop();
      row.scrollLeft += distance;
      return;
    }
    if (frame && impulses[0].delta * distance < 0) stop();
    if (!frame) goal = row.scrollLeft;
    const next = clamp(goal + distance, 0, row.scrollWidth - row.clientWidth);
    if (next === goal) return;
    impulses.push({ delta: next - goal, start: performance.now(), duration: scaledMs(SPRING_MS.layout, 'scroll') });
    goal = next;
    if (!frame) frame = requestAnimationFrame(advance);
  };
  host.addEventListener('wheel', wheel, { passive: false });
  host.addEventListener('pointerdown', stop, true);
  host.addEventListener('keydown', stop, true);
  return () => {
    stop();
    host.removeEventListener('wheel', wheel);
    host.removeEventListener('pointerdown', stop, true);
    host.removeEventListener('keydown', stop, true);
  };
}

/** Native touch and trackpad panning; a mouse can also drag the strip or use its wheel. */
export default function FolderFilter({ frame, names, active, onChange }: FolderFilterProps) {
  const { containerRef, indicatorRef } = useSlidingIndicator(active);
  const drag = useRef<{ x: number; left: number; id: number } | null>(null);
  const [edges, setEdges] = useState({ overflow: false, left: false, right: false });
  useScrollFade(containerRef);
  const namesKey = JSON.stringify(names);
  useLayoutEffect(() => {
    const row = containerRef.current;
    const host = frame.current;
    if (!row || !host) return;
    const buttons = [...row.querySelectorAll('button')];
    const labels = [...row.querySelectorAll<HTMLElement>('[data-folder-label]')];
    let overflow = false;
    const updateEdges = () => {
      const left = row.scrollLeft > 1;
      const right = row.scrollLeft + row.clientWidth < row.scrollWidth - 1;
      setEdges((prev) =>
        prev.overflow === overflow && prev.left === left && prev.right === right ? prev : { overflow, left, right },
      );
    };
    const measure = () => {
      // Compare intrinsic text widths with the whole rail. Neither the arrows, the
      // ellipsis they cause nor the moving indicator may change the overflow decision.
      const last = buttons.at(-1);
      const clipped = labels.reduce((sum, label) => sum + label.scrollWidth - label.clientWidth, 0);
      overflow =
        buttons.length > 2 &&
        !!last &&
        last.offsetLeft + last.offsetWidth + buttons[0].offsetLeft + clipped > host.clientWidth + 1;
      updateEdges();
    };
    const unbindWheel = bindFolderWheel(host, row);
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    observer.observe(row);
    buttons.forEach((button) => observer.observe(button));
    row.addEventListener('scroll', updateEdges, { passive: true });
    measure();
    return () => {
      observer.disconnect();
      unbindWheel();
      row.removeEventListener('scroll', updateEdges);
    };
  }, [containerRef, frame, namesKey]);

  useLayoutEffect(() => {
    const row = containerRef.current;
    // Sliding the strip under a stationary finger could open the next tab by accident.
    if (row && !frame.current?.hasAttribute('data-receiving')) revealSelection(row);
  }, [active, containerRef, edges.overflow, frame, namesKey]);

  const page = (direction: number) => {
    const row = containerRef.current;
    if (row) scroll(row, row.scrollLeft + direction * (row.clientWidth - 32));
  };
  return (
    <div
      ref={frame}
      data-scrollable={edges.overflow ? '' : undefined}
      className="flex min-w-0 items-center gap-1 data-scrollable:touch-pan-x data-scrollable:touch-pinch-zoom data-receiving:sticky data-receiving:top-14 data-receiving:z-20 data-receiving:bg-surface-container-low"
      role="group"
      aria-label="快捷标签分组"
    >
      {edges.overflow && (
        <IconButton
          aria-label="向左滚动分组"
          className="pointer-coarse:mx-1"
          size="sm"
          icon={<MdChevronLeft />}
          disabled={!edges.left}
          onClick={() => page(-1)}
        />
      )}
      <div
        ref={containerRef}
        data-folder-strip=""
        data-scrollable={edges.overflow ? '' : undefined}
        className="scrollbar-hide scroll-fade-x relative flex min-w-0 flex-1 items-center gap-2 overflow-x-auto data-scrollable:overscroll-contain data-scrollable:touch-pan-x data-scrollable:touch-pinch-zoom px-1 py-2"
        onPointerDown={(event) => {
          if (edges.overflow && event.pointerType === 'mouse' && event.button === 0) {
            drag.current = { x: event.clientX, left: event.currentTarget.scrollLeft, id: event.pointerId };
          }
        }}
        onPointerMove={(event) => {
          const hold = drag.current;
          if (!hold || hold.id !== event.pointerId || !(event.buttons & 1)) return;
          const row = event.currentTarget;
          const dx = event.clientX - hold.x;
          if (!row.hasPointerCapture(hold.id)) {
            if (Math.abs(dx) < 6) return;
            row.setPointerCapture(hold.id);
          }
          row.scrollLeft = hold.left - dx;
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
        onKeyDown={(event) => {
          const buttons = [...event.currentTarget.querySelectorAll('button')];
          const index = buttons.indexOf(event.target as HTMLButtonElement);
          const to =
            event.key === 'ArrowLeft'
              ? index - 1
              : event.key === 'ArrowRight'
                ? index + 1
                : event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? buttons.length - 1
                    : null;
          if (to === null || index < 0) return;
          event.preventDefault();
          const button = buttons[clamp(to, 0, buttons.length - 1)];
          button.focus({ preventScroll: true });
          reveal(event.currentTarget, button);
        }}
      >
        <span
          ref={indicatorRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-2 left-0 rounded-full bg-secondary-container"
        />
        {names.map((name) => (
          <Button
            key={name}
            size="xs"
            data-tab={name}
            className={cn(
              'ripple-secondary relative data-drop-target:bg-secondary-container data-drop-target:text-on-secondary-container',
              names.length === 2 && name !== ALL
                ? 'min-w-0 shrink!'
                : edges.overflow
                  ? 'max-w-[calc(100%-4rem)]'
                  : 'max-w-full',
            )}
            variant={active === name ? 'on-container' : 'text'}
            aria-pressed={active === name}
            onClick={() => onChange(name)}
          >
            <span
              data-folder-label=""
              className={active === name ? 'truncate text-on-secondary-container' : 'truncate'}
            >
              {name}
            </span>
          </Button>
        ))}
      </div>
      {edges.overflow && (
        <IconButton
          aria-label="向右滚动分组"
          className="pointer-coarse:mx-1"
          size="sm"
          icon={<MdChevronRight />}
          disabled={!edges.right}
          onClick={() => page(1)}
        />
      )}
    </div>
  );
}

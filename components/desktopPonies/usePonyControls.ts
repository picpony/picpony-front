import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { MEDIA } from '@/lib/constants';
import type { PonyConfig } from '@/lib/api/desktopPonies';

const DRAG_SLOP = 8;
const NUDGES: Record<string, [number, number]> = {
  ArrowLeft: [-16, 0],
  ArrowRight: [16, 0],
  ArrowUp: [0, -16],
  ArrowDown: [0, 16],
};

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Press {
  name: string;
  pointerId: number;
  x: number;
  y: number;
  dragging: boolean;
}

type Command = 'mouseover' | 'mouseout' | 'press' | 'drag' | 'release' | 'focus' | 'blur' | 'speak' | 'nudge';

/** Only the pointer target and the keyboard focus ring follow their sprites in the host DOM. */
export function usePonyControls(
  layer: RefObject<HTMLDivElement | null>,
  configs: readonly PonyConfig[],
  paused: boolean,
  send: (type: Command, payload: { name: string; x?: number; y?: number; dx?: number; dy?: number }) => void,
) {
  const targets = useRef(new Map<string, HTMLButtonElement>());
  const rects = useRef(new Map<string, Rect>());
  const hovered = useRef<string | null>(null);
  const focused = useRef<string | null>(null);
  const press = useRef<Press | null>(null);

  const place = useCallback((name: string) => {
    const button = targets.current.get(name);
    const rect = rects.current.get(name);
    if (!button || !rect) return;
    button.style.transform = `translate(${rect.x}px, ${rect.y}px)`;
    button.style.width = `${rect.width}px`;
    button.style.height = `${rect.height}px`;
  }, []);

  const report = useCallback(
    (name: string, rect: Rect) => {
      const first = !rects.current.has(name);
      rects.current.set(name, rect);
      if (first || hovered.current === name || focused.current === name) place(name);
      if (first) targets.current.get(name)?.setAttribute('data-placed', '');
    },
    [place],
  );

  const hover = useCallback(
    (next: string | null) => {
      const name = hovered.current;
      if (name === next) return;
      if (name !== null) {
        targets.current.get(name)?.removeAttribute('data-active');
        send('mouseout', { name });
      }
      hovered.current = next;
      if (next !== null) {
        place(next);
        targets.current.get(next)?.setAttribute('data-active', '');
        send('mouseover', { name: next });
      }
    },
    [place, send],
  );

  const cancel = useCallback(() => {
    const held = press.current;
    press.current = null;
    if (held) {
      send('release', { name: held.name });
      const button = targets.current.get(held.name);
      if (button?.hasPointerCapture(held.pointerId)) button.releasePointerCapture(held.pointerId);
    }
    hover(null);
  }, [hover, send]);

  useEffect(() => {
    /* Removing a focused button need not fire blur. Release the hold before sending the new lineup. */
    for (const name of rects.current.keys()) {
      if (configs.some((config) => config.name === name)) continue;
      rects.current.delete(name);
      if (hovered.current === name) cancel();
      if (focused.current === name) {
        focused.current = null;
        send('blur', { name });
      }
    }
  }, [configs, cancel, send]);

  useEffect(() => {
    if (paused) return;
    const fine = window.matchMedia(MEDIA.pointerFine);
    let frame = 0;
    let x = 0,
      y = 0;
    const check = () => {
      frame = 0;
      if (press.current) return;
      const bounds = layer.current?.getBoundingClientRect();
      if (!bounds) return;
      const px = x - bounds.left,
        py = y - bounds.top;
      /* The engine stacks overlapping ponies by their feet. Only the front one takes input. */
      let hit = null;
      let front = -Infinity;
      for (const [name, rect] of rects.current) {
        const bottom = rect.y + rect.height;
        if (bottom >= front && px >= rect.x && px < rect.x + rect.width && py >= rect.y && py < bottom) {
          hit = name;
          front = bottom;
        }
      }
      hover(hit);
    };
    const move = (event: PointerEvent) => {
      if (!fine.matches || event.pointerType === 'touch' || event.buttons || press.current) return;
      x = event.clientX;
      y = event.clientY;
      if (!frame) frame = requestAnimationFrame(check);
    };
    const reset = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      cancel();
    };
    window.addEventListener('pointermove', move, { passive: true });
    window.addEventListener('blur', reset);
    fine.addEventListener('change', reset);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('blur', reset);
      fine.removeEventListener('change', reset);
      reset();
    };
  }, [cancel, hover, layer, paused]);

  function movePress(event: ReactPointerEvent<HTMLButtonElement>) {
    const held = press.current;
    if (!held || held.pointerId !== event.pointerId) return;
    const { clientX: x, clientY: y } = event;
    if (!held.dragging && Math.hypot(x - held.x, y - held.y) <= DRAG_SLOP) return held;
    if (held.dragging && x === held.x && y === held.y) return held;
    held.dragging = true;
    held.x = x;
    held.y = y;
    send('drag', { name: held.name, x, y });
    return held;
  }

  function controlProps(
    name: string,
  ): React.ButtonHTMLAttributes<HTMLButtonElement> & React.RefAttributes<HTMLButtonElement> {
    return {
      ref: (node) => {
        if (node) targets.current.set(name, node);
        else targets.current.delete(name);
      },
      'aria-label': `${name}，方向键移动，回车或空格查看台词，Esc 继续漫步`,
      onFocus: () => {
        focused.current = name;
        place(name);
        send('focus', { name });
      },
      onBlur: () => {
        focused.current = null;
        send('blur', { name });
      },
      onKeyDown: (event) => {
        if (event.key === 'Escape') event.currentTarget.blur();
        const direction = NUDGES[event.key];
        if (!direction) return;
        event.preventDefault();
        send('nudge', { name, dx: direction[0], dy: direction[1] });
      },
      onPointerLeave: () => {
        if (!press.current && hovered.current === name) hover(null);
      },
      onPointerDown: (event) => {
        if (press.current || !event.isPrimary || event.button !== 0 || event.pointerType === 'touch') return;
        event.preventDefault(); // A pointer press must not leave a keyboard hold behind.
        if (focused.current) targets.current.get(focused.current)?.blur();
        const { pointerId, clientX: x, clientY: y } = event;
        event.currentTarget.setPointerCapture(pointerId);
        press.current = { name, pointerId, x, y, dragging: false };
        send('press', { name, x, y });
      },
      onPointerMove: movePress,
      onPointerUp: (event) => {
        const held = movePress(event);
        if (!held) return;
        press.current = null;
        send('release', { name });
        if (!held.dragging) send('speak', { name });
      },
      onPointerCancel: (event) => {
        if (press.current?.pointerId === event.pointerId) cancel();
      },
      onLostPointerCapture: (event) => {
        if (press.current?.pointerId === event.pointerId) cancel();
      },
      /* Keyboard and assistive activations have no pointer sequence. */
      onClick: (event) => {
        if (event.detail === 0) send('speak', { name });
      },
    };
  }
  return { controlProps, report };
}

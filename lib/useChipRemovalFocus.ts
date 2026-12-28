'use client';

import { useLayoutEffect, useRef, type MouseEvent } from 'react';

/** A row of input chips has one button per item: its remove action. */
export function useChipRemovalFocus(fallbackFocus: () => void) {
  const pending = useRef<{ source: HTMLButtonElement; neighbors: HTMLButtonElement[] } | null>(null);

  useLayoutEffect(() => {
    const plan = pending.current;
    // A committed query may arrive later, or the last condition may be refused.
    if (!plan || plan.source.isConnected) return;
    pending.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    const next = plan.neighbors.find((button) => button.isConnected && !button.disabled);
    if (next) next.focus({ preventScroll: true });
    else fallbackFocus();
  });

  return {
    onClickCapture(event: MouseEvent<HTMLElement>) {
      pending.current = null;
      // Keyboard activation of the focused button, not a mouse or touch dismissal.
      if (event.detail !== 0 || event.target !== document.activeElement) return;
      const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
      const index = buttons.findIndex((button) => button === event.target);
      if (index < 0) return;
      pending.current = {
        source: buttons[index],
        neighbors: [...buttons.slice(index + 1), ...buttons.slice(0, index).reverse()],
      };
    },
    onBlurCapture() {
      // A newer focus choice wins, even if it too disappears before the query lands.
      pending.current = null;
    },
  };
}

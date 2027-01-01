import { useSyncExternalStore } from 'react';

/** The settings preview and the lazy frame share a temporary hold, not an account preference. */
let paused = false;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setPreviewPaused(next: boolean) {
  if (next === paused) return;
  paused = next;
  for (const listener of listeners) listener();
}

export function usePreviewPaused() {
  return useSyncExternalStore(
    subscribe,
    () => paused,
    () => false,
  );
}

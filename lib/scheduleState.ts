import type { Schedule } from './routePlan';
export let schedule: Schedule | undefined;
export let scheduleReceivedAt = 0;
const listeners = new Set<() => void>();
export const notify = () => listeners.forEach((fn) => fn());
export function subscribeGallery(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export function acceptSchedule(value?: Schedule) {
  if (!value || !Number.isSafeInteger(value.revision) || value.revision < (schedule?.revision ?? 0)) return;
  if (schedule?.revision !== value.revision) {
    schedule = { revision: value.revision, plan: value.plan };
    scheduleReceivedAt = Date.now();
    notify();
  }
}

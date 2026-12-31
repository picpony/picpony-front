import { getGlossaryPolicy } from '@/lib/api/picpony';

export interface GlossaryPolicy {
  hit_seconds: number;
  miss_seconds: number;
  revision: number;
}

export const DEFAULT_GLOSSARY_POLICY: GlossaryPolicy = { hit_seconds: 2_592_000, miss_seconds: 86_400, revision: 0 };
export const MAX_HIT_SECONDS = 7_776_000;
export const MAX_MISS_SECONDS = 604_800;

export function validGlossaryPolicy(value: GlossaryPolicy): boolean {
  return (
    Number.isSafeInteger(value?.revision) &&
    value.revision >= 0 &&
    Number.isInteger(value.hit_seconds) &&
    value.hit_seconds >= 0 &&
    value.hit_seconds <= MAX_HIT_SECONDS &&
    Number.isInteger(value.miss_seconds) &&
    value.miss_seconds >= 0 &&
    value.miss_seconds <= MAX_MISS_SECONDS
  );
}

const POLL_MS = 15_000;
let pending: Promise<void> | undefined;
let lastCheck = -Infinity;

/** Returning to a mounted reader should not repeat a check just supplied by a lookup. */
export function recordGlossaryCheck(at = Date.now()) {
  lastCheck = Math.max(lastCheck, Math.min(at, Date.now()));
}

/** One poller per document, active only while a surface actually needs glossary data. */
export function watchGlossaryPolicy(adopt: (policy: GlossaryPolicy) => void, hasCachedAnswers: boolean) {
  const check = (force = false) => {
    if (pending || document.visibilityState !== 'visible' || navigator.onLine === false) return;
    const now = Date.now();
    if (!force && now - lastCheck < POLL_MS) return;
    lastCheck = now;
    pending = getGlossaryPolicy()
      .then(adopt)
      .catch(() => {
        /* Keep the last confirmed policy on transport or validation failure. */
      })
      .finally(() => {
        pending = undefined;
      });
  };
  const resume = () => check(true);
  const timer = window.setInterval(resume, POLL_MS);
  document.addEventListener('visibilitychange', resume);
  window.addEventListener('focus', resume);
  window.addEventListener('online', resume);
  // The first cold batch already carries its policy. Only reused answers need an immediate check.
  if (hasCachedAnswers) check();
  return () => {
    window.clearInterval(timer);
    document.removeEventListener('visibilitychange', resume);
    window.removeEventListener('focus', resume);
    window.removeEventListener('online', resume);
  };
}

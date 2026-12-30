export interface GlossaryPolicy {
  hit_seconds: number;
  miss_seconds: number;
  revision: number;
}
let snapshot = 0;
let timer: ReturnType<typeof setInterval> | null = null;
const focus = () => void checkGlossaryPolicy(true);
let checked = 0;
let latestRevision = -1;
let pending: Promise<void> | null = null;
const listeners = new Set<() => void>();
export const glossaryEpoch = () => snapshot;
export function subscribeGlossary(listener: () => void) {
  listeners.add(listener);
  if (timer === null && typeof window !== 'undefined') {
    timer = setInterval(() => {
      if (document.visibilityState === 'visible') void checkGlossaryPolicy();
    }, 15000);
    window.addEventListener('focus', focus);
    window.addEventListener('online', focus);
  }
  void checkGlossaryPolicy();
  return () => {
    listeners.delete(listener);
    if (!listeners.size && timer !== null) {
      clearInterval(timer);
      timer = null;
      window.removeEventListener('focus', focus);
      window.removeEventListener('online', focus);
    }
  };
}
let apply: ((p: GlossaryPolicy) => void) | null = null;
export function bindGlossaryPolicy(fn: (p: GlossaryPolicy) => void) {
  apply = fn;
}
export function notifyGlossary() {
  snapshot++;
  for (const l of listeners) l();
}
export function adoptGlossaryPolicy(p: GlossaryPolicy) {
  if (
    !Number.isSafeInteger(p.revision) ||
    p.revision < 0 ||
    !Number.isInteger(p.hit_seconds) ||
    !Number.isInteger(p.miss_seconds) ||
    p.hit_seconds < 0 ||
    p.hit_seconds > 7776000 ||
    p.miss_seconds < 0 ||
    p.miss_seconds > 604800
  )
    throw Error('Invalid glossary cache policy');
  if (p.revision < latestRevision) return;
  latestRevision = p.revision;
  apply?.(p);
}
export function checkGlossaryPolicy(force = false): Promise<void> {
  if (pending) return pending;
  if (!force && Date.now() - checked < 15000) return Promise.resolve();
  checked = Date.now();
  pending = import('@/lib/api/http')
    .then(({ api }) => api<GlossaryPolicy>('GET', '/dictionary/cache-policy', { cache: 'no-store', timeoutMs: 5000 }))
    .then(adoptGlossaryPolicy)
    .catch(() => {})
    .finally(() => {
      pending = null;
    });
  return pending;
}

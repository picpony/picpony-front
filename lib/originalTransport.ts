import { SESSION_KEYS } from '@/lib/constants';
import { directMediaUrl } from '@/lib/mediaRoute';

// Older entries may describe a different connection or even a different network.
const MAX_TIMING_AGE_MS = 60_000;

/** On a confirmed open only. A different credentials mode can let the browser negotiate
 * a new connection; it cannot choose the protocol or the address family. */
export function claimAnonymousOriginal(detail: string, original: string): boolean {
  if (!detail || !original || detail === original) return false;
  // Only two distinct public Worker URLs. Never act on a CDN fallback or private URL.
  if (directMediaUrl(detail) === detail || directMediaUrl(original) === original) return false;
  try {
    const timing = performance.getEntriesByName(detail, 'resource').at(-1) as PerformanceResourceTiming | undefined;
    if (timing?.nextHopProtocol !== 'h2' || !(timing.transferSize > 0)) return false;
    if (timing.initiatorType !== 'img' && timing.initiatorType !== 'link') return false;
    // H2 alone does not tell us which family the browser actually used.
    if (!timing.serverTiming?.some((metric) => metric.name === 'ppaf' && metric.description === 'IPv6')) return false;
    const age = performance.now() - timing.responseEnd;
    if (!(age >= 0 && age <= MAX_TIMING_AGE_MS)) return false;
    if (performance.getEntriesByName(original, 'resource').length) return false;
    if (sessionStorage.getItem(SESSION_KEYS.originalAttempted)) return false;
    sessionStorage.setItem(SESSION_KEYS.originalAttempted, '1');
    return true;
  } catch {
    // Timing may be restricted or tab storage disabled. Keep the ordinary image request.
    return false;
  }
}

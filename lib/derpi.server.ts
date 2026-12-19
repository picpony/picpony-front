import { DERPIBOORU_API_BASE } from '@/lib/constants';
import { withDerpiContentFilter } from '@/lib/searchQuery';

const UPSTREAM = process.env.PICPONY_DERPI_ORIGIN || DERPIBOORU_API_BASE;
export const DERPI_SEED_TIMEOUT_MS = 2_500;
let backoffUntil = 0;

/** Feed, featured and detail requests share one anonymous server IP. No retries during SSR. */
export async function fetchDerpiSeed(path: string, contentFilter?: string): Promise<Response | null> {
  if (Date.now() < backoffUntil) return null;
  const response = await fetch(withDerpiContentFilter(UPSTREAM + path, contentFilter), {
    cache: 'no-store',
    signal: AbortSignal.timeout(DERPI_SEED_TIMEOUT_MS),
    headers: { 'User-Agent': 'PicPony/1.0' },
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    if (response.status === 429 || response.status >= 500) {
      const now = Date.now();
      const header = response.headers.get('retry-after') ?? '';
      const seconds = Number(header);
      const ms = Number.isFinite(seconds) ? seconds * 1_000 : Date.parse(header) - now;
      const delay = ms > 0 ? Math.min(ms, 60_000) : 15_000;
      // Another in-flight response may already have requested a longer pause.
      backoffUntil = Math.max(backoffUntil, now + delay);
    }
  }
  return response;
}

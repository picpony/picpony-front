import { requestGalleryPause } from './blockFilters.server';
import { beforeGallery } from './galleryGate.server';
import { publicGalleryUrl, retryAt, untilTime } from './routePlan';
import { createServerMemo } from './serverMemo';
import { DERPIBOORU_API_BASE } from '@/lib/constants';
import { withDerpiContentFilter } from '@/lib/searchQuery';

const UPSTREAM = process.env.PICPONY_DERPI_ORIGIN || DERPIBOORU_API_BASE;
export const DERPI_SEED_TIMEOUT_MS = 2_500;
let backoffUntil = 0;

// Only anonymous SSR reads share this in-flight check. Relay checks are per address.
const readSharedPause = createServerMemo({
  ttlMs: 0,
  keyOf: () => 'gallery-protection',
  load: async () => (await beforeGallery()) !== null,
});

/** Feed, featured and detail requests share one anonymous server IP. No retries during SSR. */
export async function fetchDerpiSeed(path: string, contentFilter?: string): Promise<Response | null> {
  if (Date.now() < backoffUntil) return null;
  const url = publicGalleryUrl(UPSTREAM + path);
  if (!url) return null;
  const deadline = Date.now() + DERPI_SEED_TIMEOUT_MS;
  // Feed and featured renders share the same fresh bootstrap rather than
  // adding one state round-trip for each independent SSR request.
  const pause = await requestGalleryPause();
  if ((pause ?? (await readSharedPause())) || Date.now() < backoffUntil) return null;
  const remaining = deadline - Date.now();
  if (remaining <= 0) return null;
  const response = await fetch(withDerpiContentFilter(url.href, contentFilter), {
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(remaining),
    headers: { 'User-Agent': 'PicPony/1.0' },
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    if (response.status === 429 || response.status >= 500) {
      const now = Date.now();
      const header = response.headers.get('retry-after') ?? '';
      const status = response.status;
      const until =
        status === 500 || status === 501
          ? untilTime(now, status, 0, header)
          : Math.max(now + 15_000, retryAt(now, header));
      // Another in-flight response may already have requested a longer pause.
      backoffUntil = Math.max(backoffUntil, until);
    }
  }
  return response;
}

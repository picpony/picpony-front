import { readBlockFilters } from '@/lib/blockFilters.server';
import { DERPI_SEED_TIMEOUT_MS, fetchDerpiSeed } from '@/lib/derpi.server';
import { detailRequirement, isWithheldBy } from '@/lib/imageFilters';
import { parseBrowsingFingerprint, UNMIRRORABLE_FINGERPRINT } from '@/lib/searchQuery';
import type { DetailSeed, PonyImage, RestrictedDetail } from '@/lib/types/image';
import { createServerMemo } from '@/lib/serverMemo';
import { tagTranslationKey, type TagGlossary } from '@/lib/tagTranslations';
import { upstreamOrigin } from '@/lib/upstream.server';

/**
 * The opened picture's record, read on the server for a direct `/pic/:id` — a shared link, a
 * reload, a new tab — so the document arrives with the picture's header, a media box already at
 * its aspect ratio, and the body under it. Read in the browser instead, the page sat on skeletons
 * for the relay's round trip (over six seconds measured) and then re-laid itself out when the
 * record landed: the media well grew from its placeholder height to the picture's, and the body
 * placeholder collapsed (R12-015).
 *
 * The glossary's names for the picture's tags ride along when they land in time, so the tag list
 * in that first paint is the one the browser will keep rather than English words that change width
 * a moment later.
 *
 * Safe to share across visitors: an `images/<id>` read is anonymous and the same for everyone,
 * and so is the glossary. Rows keep canonical `derpicdn.net` URLs so the server and browser
 * always agree. Not `proxyFetch`, for `lib/feed.server.ts`'s reasons: the server goes direct,
 * and a server read may not wait on the browser's line policy.
 *
 * Only the page presentation reads this. The overlay (an intercepted navigation from a list)
 * already has the list's row, and a server read in its RSC payload would sit inside the hero
 * flight's window.
 */

/** Matches `lib/detail.ts`'s own TTL, so both sides of the handoff share a clock. */
const TTL_MS = 2 * 60 * 1000;

/**
 * The glossary's names get what is left of the read's budget, up to this. Worth waiting for: a
 * name that misses the first paint cannot be swapped in while the tag list is on screen (it would
 * re-flow the chips under the reader), so it waits for the list to leave the screen.
 */
const TRANSLATION_BUDGET_MS = 1200;

/** Distinct pictures held. One is a record of a few KB. */
const MAX_SLOTS = 64;

/** Derpibooru's ids are positive integers well inside this. */
const MAX_ID = 2 ** 31 - 1;

/** The absolute origin of PicPony's backend (`/api/v1`): Node's `fetch` rejects a relative URL. */
const PICPONY_UPSTREAM = upstreamOrigin();

/**
 * The record fields the detail reads. Derpibooru sends about twice as many (hashes, tag ids,
 * intensities, processing flags); none reaches the screen, and every one would ride in the RSC
 * payload.
 */
const DETAIL_FIELDS = [
  'id',
  'width',
  'height',
  'aspect_ratio',
  'representations',
  'format',
  'name',
  'view_url',
  'source_url',
  'source_urls',
  'uploader',
  'uploader_id',
  'created_at',
  'updated_at',
  'first_seen_at',
  'size',
  'score',
  'comment_count',
  'tags',
  'description',
  'upvotes',
  'downvotes',
  'faves',
  'animated',
  'duration',
  'mime_type',
  'spoilered',
] as const;

function trimRecord(image: PonyImage): PonyImage {
  const source = image as unknown as Record<string, unknown>;
  const row: Record<string, unknown> = {};
  for (const field of DETAIL_FIELDS) if (field in source) row[field] = source[field];
  return row as unknown as PonyImage;
}

async function readGlossary(tags: string[], deadline: number): Promise<TagGlossary | null> {
  const keys = [...new Set(tags.map(tagTranslationKey).filter(Boolean))].slice(0, 500);
  if (keys.length === 0) return { translations: {}, categories: {} };
  const budget = Math.min(TRANSLATION_BUDGET_MS, deadline - Date.now());
  if (budget <= 50) return null;
  try {
    const res = await fetch(`${PICPONY_UPSTREAM}/api/v1/dictionary/translations`, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tags: keys }),
      signal: AbortSignal.timeout(budget),
    });
    if (!res.ok) {
      void res.body?.cancel().catch(() => {});
      return null;
    }
    /* An untranslated tag is absent from `translations` (`dictionary::translations`). */
    const { translations, categories, cache_policy } = (await res.json()) as TagGlossary;
    if (!translations || typeof translations !== 'object' || Array.isArray(translations)) return null;
    return {
      translations: Object.fromEntries(
        keys.map((key) => [key, typeof translations[key] === 'string' ? translations[key] : null]),
      ),
      categories: categories ?? {},
      cache_policy,
      fetchedAt: Date.now(),
    };
  } catch {
    return null;
  }
}

const read = createServerMemo<[number], DetailSeed>({
  ttlMs: TTL_MS,
  max: MAX_SLOTS,
  keyOf: (id) => String(id),
  load: async (id: number): Promise<DetailSeed | null> => {
    const deadline = Date.now() + DERPI_SEED_TIMEOUT_MS;
    try {
      const res = await fetchDerpiSeed(`/images/${id}`);
      if (res?.status === 404) return { id, image: null, glossary: null, generatedAt: Date.now() };
      if (!res?.ok) return null;
      const body = (await res.json()) as { image?: unknown };
      const image = body?.image as PonyImage | undefined;
      if (!image || typeof image !== 'object' || image.id !== id) return null;
      const tags = Array.isArray(image.tags) ? image.tags.filter((tag): tag is string => typeof tag === 'string') : [];
      const glossary = await readGlossary(tags, deadline);
      return { id, image: trimRecord(image), glossary, generatedAt: Date.now() };
    } catch {
      /* A timeout, an offline upstream, an HTML error page: no seed, and the page reads the
         record in the browser as it always could. Not logged — it would log on every miss. */
      return null;
    }
  },
});

/** The memo holds anonymous records, never a visitor’s verdict. Check outside it on every request. */
export async function readImageDetailSeed(
  rawId: string | number,
  fingerprint?: string,
): Promise<DetailSeed | RestrictedDetail | null> {
  const id = typeof rawId === 'number' ? rawId : Number(rawId);
  if (!Number.isSafeInteger(id) || id <= 0 || id > MAX_ID || String(id) !== String(rawId).trim()) return null;
  const seed = await read(id);
  if (!seed?.image) return seed;
  const filters = await readBlockFilters();
  const requiredFilter = detailRequirement(seed.image.tags, filters);
  // The browsing cookie can withhold more, never authorize more. RSC props are public too.
  if (requiredFilter) return { id, requiredFilter };
  if (fingerprint === UNMIRRORABLE_FINGERPRINT) return null;
  return isWithheldBy(seed.image.tags, parseBrowsingFingerprint(fingerprint), filters) ? null : seed;
}

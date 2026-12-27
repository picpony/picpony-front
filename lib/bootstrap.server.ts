import { cache } from 'react';
import { cookies } from 'next/headers';
import { SITE_STATUS_CACHE_TAG } from '@/lib/constants';
import { readForcedMediaMethod } from '@/lib/mediaQuota.server';
import { cacheSeconds } from '@/lib/serverMemo';
import { upstreamOrigin } from '@/lib/upstream.server';
import {
  DEFAULT_BLOCK_FILTERS,
  parseBlockFilters,
  parsePublicBlacklist,
  PUBLIC_BLACKLIST_PAGE_LIMIT,
  type BlockFilters,
  type PublicBlacklist,
  type PublicBlacklistPage,
} from '@/lib/blockFilters';
import { BLOCK_FILTERS_CACHE_TAG, PUBLIC_BLACKLIST_CACHE_TAG, setRequestBootstrap } from '@/lib/blockFilters.server';
import {
  computeDefaultSeasonalThemes,
  parseBootstrapSeasonalThemes,
  seasonalThemeStateToPublic,
  type SeasonalThemeState,
} from '@/lib/seasonalThemes';
import type { InlineRoutePolicy } from '@/lib/route.server';
import type { MaintenanceState } from '@/lib/types/site';

export type { MaintenanceState };

/**
 * Consolidated SSR public startup read (`GET /api/v1/bootstrap`, `site::bootstrap`): fetches
 * routing policy, maintenance status, system block-tag definitions and page 1 of the public image
 * blocklist in one round-trip, tagged with all three invalidation tags so any admin write through
 * `/api/v1/[...path]` expires it immediately. Fails open with safe defaults when the backend is
 * unreachable instead of cascading into separate legacy endpoint reads.
 */

const BOOTSTRAP_TIMEOUT_MS = 1500;
const BOOTSTRAP_REVALIDATE_S = 30;
const MAX_MESSAGE_LENGTH = 500;
const MAX_BLACKLIST_PAGES = 50;
const DEV_PREVIEW_COOKIE = 'devMaintenancePreview';
const UPSTREAM_ORIGIN = upstreamOrigin();

const OPEN_MAINTENANCE: MaintenanceState = { active: false, message: '' };
/**
 * Inlined when SSR `/bootstrap` fails: empty `api` tells `adoptInlinePolicy()` to fall back to
 * `loadRoutePolicy()`, and omitting `blockFilters`/`blacklist` ensures the browser fetches the
 * live public rules and blacklist rather than treating built-in defaults as authoritative
 * (`currentBlockFilters()` and `currentPublicBlacklist()` still return defaults before they land).
 */
const FALLBACK_ROUTE_POLICY: InlineRoutePolicy = {
  api: '',
  thirdPartyUrl: '',
  thirdPartyPassApiKey: false,
  forceMediaAcceleration: false,
};

export interface SiteBootstrap {
  protection?: { at: number; until: number };
  routePolicy: InlineRoutePolicy;
  maintenance: MaintenanceState;
  blockFilters: BlockFilters;
  blacklist: PublicBlacklist;
  seasonalThemes: readonly SeasonalThemeState[];
}

interface RawBootstrap {
  gallery_pause_until?: number;
  routing_policy?: {
    scheduler?: import('./routePlan').Schedule;
    policy?: {
      api_policy?: unknown;
      third_party_url?: unknown;
      third_party_pass_api_key?: unknown;
      force_media_acceleration?: unknown;
    };
  };
  maintenance?: {
    maintenance_mode?: unknown;
    maintenance_message?: unknown;
  };
  block_tags?: unknown;
  image_blocklist?: Partial<PublicBlacklistPage> & { blocks?: unknown };
  seasonal_themes?: unknown;
}

async function readDevMaintenanceOverride(): Promise<MaintenanceState | null> {
  if (process.env.NODE_ENV !== 'development') return null;
  const preview = (await cookies()).get(DEV_PREVIEW_COOKIE)?.value;
  if (preview === undefined) return null;
  let message = preview;
  try {
    message = decodeURIComponent(preview);
  } catch {
    /* Not percent-encoded: taken as typed. */
  }
  return { active: true, message: message.slice(0, MAX_MESSAGE_LENGTH) };
}

/** Re-reads the public image blocklist from page 1 with `cache: 'no-store'` when a cached
 *  bootstrap revision collides with a newer snapshot (`409`). Bounded to `MAX_BLACKLIST_PAGES`. */
async function readFreshBlacklist(signal: AbortSignal): Promise<number[] | null> {
  const ids = new Set<number>();
  let revision: number | undefined;
  for (let page = 1; page <= MAX_BLACKLIST_PAGES; page += 1) {
    const revParam =
      page > 1 && typeof revision === 'number' && Number.isSafeInteger(revision) ? `&revision=${revision}` : '';
    const response = await fetch(
      `${UPSTREAM_ORIGIN}/api/v1/image-blocklist?page=${page}&limit=${PUBLIC_BLACKLIST_PAGE_LIMIT}${revParam}`,
      { signal, cache: 'no-store' },
    );
    if (!response.ok) return null;
    const body = (await response.json()) as Partial<PublicBlacklistPage>;
    const blocks = parsePublicBlacklist(body);
    if (!blocks) return null;
    if (page === 1 && typeof body.revision === 'number' && Number.isSafeInteger(body.revision)) {
      revision = body.revision;
    }
    for (const id of blocks) ids.add(id);
    if (!body.has_more) break;
  }
  return [...ids].sort((a, b) => a - b);
}

async function readRemainingBlacklistPages(
  firstPage: number[],
  revision: number | undefined,
  signal: AbortSignal,
): Promise<number[] | null> {
  const ids = new Set<number>(firstPage);
  const revParam = typeof revision === 'number' && Number.isSafeInteger(revision) ? `&revision=${revision}` : '';
  for (let page = 2; page <= MAX_BLACKLIST_PAGES; page += 1) {
    const response = await fetch(
      `${UPSTREAM_ORIGIN}/api/v1/image-blocklist?page=${page}&limit=${PUBLIC_BLACKLIST_PAGE_LIMIT}${revParam}`,
      {
        signal,
        next: {
          revalidate: cacheSeconds(BOOTSTRAP_REVALIDATE_S),
          tags: [PUBLIC_BLACKLIST_CACHE_TAG],
        },
      },
    );
    if (response.status === 409) {
      return readFreshBlacklist(signal);
    }
    if (!response.ok) return null;
    const body = (await response.json()) as Partial<PublicBlacklistPage>;
    const blocks = parsePublicBlacklist(body);
    if (!blocks) return null;
    for (const id of blocks) ids.add(id);
    if (!body.has_more) break;
  }
  return [...ids].sort((a, b) => a - b);
}

async function fetchSiteBootstrapRaw(): Promise<SiteBootstrap | null> {
  try {
    const signal = AbortSignal.timeout(BOOTSTRAP_TIMEOUT_MS);
    const res = await fetch(`${UPSTREAM_ORIGIN}/api/v1/bootstrap`, {
      next: {
        revalidate: cacheSeconds(BOOTSTRAP_REVALIDATE_S),
        tags: [SITE_STATUS_CACHE_TAG, BLOCK_FILTERS_CACHE_TAG, PUBLIC_BLACKLIST_CACHE_TAG],
      },
      signal,
    });
    if (!res.ok) return null;
    const raw = (await res.json()) as RawBootstrap;
    const policy = raw?.routing_policy?.policy;
    if (!policy || typeof policy.api_policy !== 'string') {
      return null;
    }
    const maint = raw?.maintenance;
    if (!maint || typeof maint.maintenance_mode !== 'boolean') return null;
    const blockFilters = parseBlockFilters(raw?.block_tags);
    if (!blockFilters) return null;
    const page1 = parsePublicBlacklist(raw?.image_blocklist);
    if (!page1) return null;
    let blacklist: number[] = [...new Set(page1)].sort((a, b) => a - b);
    if (raw.image_blocklist?.has_more) {
      try {
        const whole = await readRemainingBlacklistPages(blacklist, raw.image_blocklist.revision, signal);
        /* Preserve valid maintenance, routing policy, block filters and page-1 blacklist even if
           a later blacklist page fails or times out. */
        if (whole) blacklist = whole;
      } catch {
        /* Keep page-1 blacklist rather than dropping the entire bootstrap snapshot. */
      }
    }
    const maintenance: MaintenanceState = maint.maintenance_mode
      ? {
          active: true,
          message: typeof maint.maintenance_message === 'string' ? maint.maintenance_message.trim() : '',
        }
      : { active: false, message: '' };
    const seasonalThemes = parseBootstrapSeasonalThemes(raw?.seasonal_themes);
    const forceMediaAcceleration = policy.force_media_acceleration === true;
    const routePolicy: InlineRoutePolicy = {
      api: policy.api_policy,
      ...(raw.routing_policy?.scheduler ? { scheduler: raw.routing_policy.scheduler } : {}),
      thirdPartyUrl: typeof policy.third_party_url === 'string' ? policy.third_party_url : '',
      thirdPartyPassApiKey: policy.third_party_pass_api_key === true,
      forceMediaAcceleration,
      // The cached Rust response owns the switch; only the selected method is public.
      forcedMediaMethod: forceMediaAcceleration ? readForcedMediaMethod() : null,
      blockFilters,
      blacklist,
      seasonalThemes: seasonalThemes.map(seasonalThemeStateToPublic),
    };
    const at = Date.parse(res.headers?.get?.('date') ?? '');
    const until = raw.gallery_pause_until;
    const protection = typeof until === 'number' && Number.isFinite(at) ? { at, until } : undefined;
    return { routePolicy, maintenance, blockFilters, blacklist, seasonalThemes, protection };
  } catch {
    return null;
  }
}

export async function readSiteBootstrap(): Promise<{
  routePolicy: InlineRoutePolicy;
  maintenance: MaintenanceState;
  seasonalThemes: readonly SeasonalThemeState[];
}> {
  /* Register the shared promises synchronously before awaiting so parallel server children
     (`readBlockFilters`, `readPublicBlacklist`) attach to this single read
     instead of launching separate requests, including fail-open defaults on upstream outage. */
  const rawPromise = fetchSiteBootstrapRaw();
  setRequestBootstrap(
    rawPromise.then((boot) =>
      boot
        ? { blockFilters: boot.blockFilters, blacklist: boot.blacklist, protection: boot.protection }
        : { blockFilters: DEFAULT_BLOCK_FILTERS, blacklist: [] },
    ),
  );

  const [devOverride, boot] = await Promise.all([readDevMaintenanceOverride(), rawPromise]);
  if (boot) {
    return {
      routePolicy: boot.routePolicy,
      maintenance: devOverride ?? boot.maintenance,
      seasonalThemes: boot.seasonalThemes,
    };
  }
  return {
    routePolicy: FALLBACK_ROUTE_POLICY,
    maintenance: devOverride ?? OPEN_MAINTENANCE,
    seasonalThemes: computeDefaultSeasonalThemes(),
  };
}

/** Once per SSR request. */
export const readSiteBootstrapOnce = cache(readSiteBootstrap);

import { guardGallery, guardRelay, restricted, scheduled } from './galleryScheduler';
import { LS_KEYS } from '@/lib/constants';
import { buildSearchQueryFrom, parseContentFilter, parseSortField, withDerpiContentFilter } from '@/lib/searchQuery';
import { defaultSearchSort, searchSort } from '@/lib/searchState';
import { currentBlockFilters, currentPublicBlacklist } from '@/lib/blockFilters';
import { ApiError, toApiError } from './errors';
import { deadlineSignal } from './http';
import { applyApiLineToWrite, buildApiLineUrl, ensureRoutePolicy, resolveApiLine } from '@/lib/route';

/**
 * What the user asked to *see*. The API line preferences are not here — `lib/route.ts`
 * owns those; which host answers is a different question from what the answer contains.
 */
export interface BrowsingSettings {
  contentFilter: 'safe' | 'spoilers' | 'developer';
  banAnthro: boolean;
  banDiscomfort: boolean;
  onlyPony: boolean;
  homeSort: string;
  searchSort: string;
}

/**
 * Device browsing settings, with defaults on the server.
 *
 * The guarded `localStorage` is a crash fix, not defensiveness: resource-cache keys read this
 * during render, and Next renders client components on the server too — an unguarded read
 * there took whole routes into client-only rendering. The server has no device to ask.
 */
export function getBrowsingSettings(): BrowsingSettings {
  const ls = (k: string, def: string) => {
    try {
      return typeof window === 'undefined' ? def : (localStorage.getItem(k) ?? def);
    } catch {
      return def;
    }
  };
  return {
    contentFilter: parseContentFilter(ls(LS_KEYS.contentFilter, 'safe')),
    banAnthro: ls(LS_KEYS.banAnthro, 'false') === 'true',
    banDiscomfort: ls(LS_KEYS.banDiscomfort, 'true') !== 'false',
    onlyPony: ls(LS_KEYS.onlyPony, 'false') === 'true',
    homeSort: parseSortField(ls(LS_KEYS.homeSort, 'created_at')),
    searchSort: defaultSearchSort(ls(LS_KEYS.searchSort, 'created_at')),
  };
}

/** This device's blocked-tag list, trimmed and lower-cased; a corrupt or blocked list is empty. */
export function readHiddenTags(): string[] {
  try {
    if (typeof window === 'undefined') return [];
    const active: unknown = JSON.parse(localStorage.getItem(LS_KEYS.activeHiddenTags) || '[]');
    if (!Array.isArray(active)) return [];
    return active
      .filter((t): t is string => typeof t === 'string' && Boolean(t.trim()))
      .map((t) => t.trim().toLowerCase());
  } catch {
    return [];
  }
}

/**
 * The search query, from this device's current settings (server callers use `lib/feed.server.ts`).
 *
 * `contentFilter` pins the filter a keyed resource was read under, so a preference changed while
 * the request waited for the route policy cannot put another mode's pictures under its key.
 */
export function buildSearchQuery(search?: string, contentFilter?: string): string {
  const s = getBrowsingSettings();
  return buildSearchQueryFrom(
    {
      contentFilter: contentFilter ?? s.contentFilter,
      banAnthro: s.banAnthro,
      banDiscomfort: s.banDiscomfort,
      onlyPony: s.onlyPony,
      hiddenTags: readHiddenTags(),
    },
    search,
    currentBlockFilters(),
    currentPublicBlacklist(),
  );
}

/**
 * The random sort's seed, one per document.
 *
 * Philomena reshuffles `sf=random` on every request, so an unseeded random sort gave page 2
 * pictures page 1 had already shown (and omitted others), and every background revalidation
 * replaced what was on screen with a different random page. `random:<seed>` is a stable
 * shuffle. Per document rather than per session: paging and refreshes keep the order, a reload
 * reshuffles — which is what reloading a random view is for. Never used on the server (the
 * home seed skips the random sort, see `lib/feed.server.ts`).
 */
let randomSeed = 0;

export function randomSortParam(): string {
  if (!randomSeed) {
    const cell = new Uint32Array(1);
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(cell);
    } else {
      cell[0] = Math.floor(Math.random() * 0xffffffff);
    }
    randomSeed = cell[0] || 1;
  }
  return `random:${randomSeed}`;
}

/** `sf=…&sd=…` for a validated sort field; the random sort takes the document's seed and no direction. */
export function sortQuery(field: string, direction: 'asc' | 'desc' = 'desc'): string {
  return field === 'random' ? `sf=${randomSortParam()}` : `sf=${field}&sd=${direction === 'asc' ? 'asc' : 'desc'}`;
}

function getSortParams(isSearch: boolean): string {
  const s = getBrowsingSettings();
  return sortQuery(isSearch ? s.searchSort : s.homeSort);
}

/** In-place attempts per request on the active API line. */
const MAX_ATTEMPTS = 3;
const RETRY_STATUSES = [502, 503, 504];
export const DERPI_ATTEMPT_DEADLINE_MS = 12_000;
export const DERPI_TOTAL_BUDGET_MS = 25_000;

function sleep(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', cancel);
      resolve();
    }, ms);
    const cancel = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener('abort', cancel, { once: true });
  });
}

/** One caller leaving must stop waiting without aborting the shared policy read for others. */
function waitForRoutePolicy(signal?: AbortSignal | null): Promise<void> {
  signal?.throwIfAborted();
  const ready = ensureRoutePolicy();
  if (!signal) return ready;
  return new Promise((resolve, reject) => {
    const cancel = () => reject(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
    ready.then(
      () => {
        signal.removeEventListener('abort', cancel);
        resolve();
      },
      (error) => {
        signal.removeEventListener('abort', cancel);
        reject(error);
      },
    );
  });
}

type DerpiOptions = RequestInit & { requiresKey?: boolean };

/** Queries that depend on the public rules build their URL only after this wait. */
export async function prepareDerpiRead(signal?: AbortSignal) {
  await waitForRoutePolicy(signal);
  return (url: string, contentFilter?: string) => fetchOnLine(url, { cache: 'no-store', signal }, contentFilter);
}

/** Wait for the site policy before selecting a destination. See docs/request-lines.md#failure-and-recovery. */
export async function proxyFetch(url: string, options: DerpiOptions = {}, contentFilter?: string): Promise<Response> {
  await waitForRoutePolicy(options.signal);
  return fetchOnLine(url, options, contentFilter);
}

async function fetchOnLine(
  url: string,
  { requiresKey, ...options }: DerpiOptions,
  contentFilter?: string,
): Promise<Response> {
  const callerSignal = options.signal;
  callerSignal?.throwIfAborted();

  const method = (options.method ?? 'GET').toUpperCase();
  await guardGallery();
  callerSignal?.throwIfAborted();
  if (method !== 'GET' && method !== 'HEAD') {
    // Writes bypass the read relay and are never replayed, even on a transport error.
    try {
      const response = await fetch(applyApiLineToWrite(url), options);
      restricted(response);
      return response;
    } catch (error) {
      if (callerSignal?.aborted) throw error;
      throw toApiError(error);
    }
  }

  const line = resolveApiLine(requiresKey);
  url = withDerpiContentFilter(url, contentFilter ?? getBrowsingSettings().contentFilter);
  const request = scheduled(url, options, requiresKey === true);
  if (request) return request;
  const target = buildApiLineUrl(url, line);
  const end = Date.now() + DERPI_TOTAL_BUDGET_MS;
  let lastError: ApiError;

  for (let attempt = 1; ; attempt++) {
    const deadline = deadlineSignal(callerSignal, Math.min(DERPI_ATTEMPT_DEADLINE_MS, end - Date.now()));
    try {
      if (attempt > 1) await guardGallery();
      if (line === 'picpony_api') guardRelay();
      const res = await fetch(target, { ...options, signal: deadline.signal });
      /* The deadline stays armed for the body: a stalled body read is as stuck as a stalled
         connection, and the adapter's decoder turns our abort into a `timeout`. */
      if (res.ok) return res;
      deadline.dispose();
      if (restricted(res, { owned: line === 'picpony_api' })) {
        void res.body?.cancel().catch(() => {});
        throw new ApiError('http', { status: res.status, retryable: false });
      }
      lastError = new ApiError('http', { status: res.status });
      /* An unused failure body still owns its upstream connection until it is consumed or
         cancelled. A retry must release it before opening another connection. */
      void res.body?.cancel().catch(() => {});
      if (line === 'picpony_api') guardRelay();
    } catch (err) {
      deadline.dispose();
      /* A cancellation is not a failure of anything. Retrying re-`fetch`es an already-aborted
         signal, so the loop would just burn its budget and throw something other than AbortError. */
      if (callerSignal?.aborted) throw err;
      const failure = toApiError(err, deadline.timedOut());
      if (!(failure instanceof ApiError) || (failure.kind !== 'network' && failure.kind !== 'timeout')) throw failure;
      lastError = failure;
    }

    if (lastError.status !== undefined && !RETRY_STATUSES.includes(lastError.status)) throw lastError;
    const delay = 300 * attempt;
    if (attempt >= MAX_ATTEMPTS || end - Date.now() < delay + 1_000) throw lastError;
    await sleep(delay, callerSignal);
    callerSignal?.throwIfAborted();
    // A backgrounded tab can wake after the budget expires. Never replay a key after permission changes.
    if (end - Date.now() < 1_000) throw lastError;
    if (line === 'third_party' && (resolveApiLine() !== line || buildApiLineUrl(url, line) !== target)) throw lastError;
  }
}

export interface DerpiSearchParams {
  query: string;
  page?: number;
  perPage?: number;
  sortField?: string;
  sortDir?: 'desc' | 'asc';
  isSearch?: boolean;
}

export async function fetchDerpiImages(
  baseUrl: string,
  params: DerpiSearchParams,
  signal?: AbortSignal,
  contentFilter?: string,
): Promise<Response> {
  const read = await prepareDerpiRead(signal);
  const query = buildSearchQuery(params.query || undefined, contentFilter);
  const sortStr = params.sortField
    ? sortQuery(searchSort(params.sortField), params.sortDir)
    : getSortParams(!!params.query || (params.isSearch ?? false));

  try {
    return await read(
      `${baseUrl}/search/images?q=${query}&page=${params.page || 1}&per_page=${params.perPage || 50}&${sortStr}`,
      contentFilter,
    );
  } catch (error) {
    /* A 400 on a search that carried the user's own text is the text's fault — Derpibooru could
       not parse it — so it becomes a `syntax` error: no 重试, and a message about the query
       rather than the network. Unbalanced parentheses never get this far (see
       `balanceUserQuery`); this covers whatever else the grammar rejects. */
    if (params.query && error instanceof ApiError && error.kind === 'http' && error.status === 400) {
      throw new ApiError('syntax', { status: 400, cause: error });
    }
    throw error;
  }
}

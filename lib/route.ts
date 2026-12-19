/**
 * The API and media policies share a bootstrap snapshot but are resolved independently.
 * Only an `auto` API policy consults the visitor’s API preference. Media acceleration has
 * a separate override that never changes the stored preference or canonical image records.
 * See docs/request-lines.md.
 */

import { LS_KEYS, PICPONY_RELAY_PATH } from '@/lib/constants';
import type { SeasonalThemePublic, SiteStatusResponse, WebsiteRoutingPolicy } from '@/lib/types/site';
import { installSeasonalThemes } from '@/lib/seasonalThemes';
import {
  installBlockFilters,
  installPublicBlacklist,
  parseBlockFilters,
  readWholeBlacklist,
  PUBLIC_BLACKLIST_PAGE_LIMIT,
  type BlockFilters,
} from '@/lib/blockFilters';

// --- The catalogue ----------------------------------------------------------

export type ApiLine = 'direct' | 'picpony_api' | 'third_party';
export type ApiPolicy = 'auto' | ApiLine;

const API_POLICIES: readonly string[] = ['auto', 'direct', 'picpony_api', 'third_party'];

const API_LINE_LABELS: Record<ApiLine, string> = {
  direct: '直连',
  picpony_api: 'PicPony API',
  third_party: '第三方 API',
};

// --- The user's own line preference -----------------------------------------

/** Read straight from `localStorage` per call, like `getBrowsingSettings` does. */
function readUseHongKongRelay(): boolean {
  try {
    return typeof localStorage === 'undefined'
      ? true
      : (localStorage.getItem(LS_KEYS.useHongKongRelay) ?? 'true') !== 'false';
  } catch {
    return true;
  }
}

// --- State: the server's policy ---------------------------------------------

const policy = {
  api: 'auto' as ApiPolicy,
  thirdPartyUrl: '',
  thirdPartyPassApiKey: false,
  forceMediaAcceleration: false,
};

// --- Subscription, for /settings' picker and status line --------------------

const listeners = new Set<() => void>();

function emit() {
  for (const fn of listeners) fn();
}

export function subscribeRouteState(onChange: () => void) {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
}

// --- The policy, from the server --------------------------------------------

/**
 * A third-party origin is only honoured if it is clean: `https:`, a hostname, and no
 * credentials, path, query or fragment of its own — the path and search come from the
 * Derpibooru URL being rewritten, so anything already there would be overwritten. An
 * unusable value degrades the policy to `auto` rather than being clamped into shape, which
 * is why a stray path is a rejection and not a silent `origin` read.
 */
function validThirdPartyOrigin(raw: string): string {
  try {
    const u = new URL(raw);
    if (
      u.protocol === 'https:' &&
      u.hostname &&
      !u.username &&
      !u.password &&
      !u.search &&
      !u.hash &&
      (u.pathname === '' || u.pathname === '/')
    ) {
      return u.origin;
    }
  } catch {
    /* not a URL */
  }
  return '';
}

function applyRoutePolicy(status: SiteStatusResponse) {
  const thirdParty = validThirdPartyOrigin(status.global_api_third_party_url ?? '');
  const api = status.global_api_route_policy ?? 'auto';
  const usable = API_POLICIES.includes(api) && (api !== 'third_party' || thirdParty !== '');
  policy.api = usable ? (api as ApiPolicy) : 'auto';
  policy.thirdPartyUrl = thirdParty;
  policy.thirdPartyPassApiKey = status.global_api_third_party_pass_api_key === true;
  policy.forceMediaAcceleration = status.global_force_media_acceleration === true;

  syncLinePrefs();
}

let ready: Promise<void> | null = null;
let policyReadGeneration = 0;

/**
 * How long a request may wait for a policy the document did not carry. The client fetch has a
 * 10s ceiling of its own, and every `proxyFetch` awaits this — so a failed server read used to hold
 * the first Derpibooru request of the page for up to ten seconds. Past this the request goes out
 * on the defaults, and the policy re-routes everything after it the moment it lands.
 */
const POLICY_WAIT_MS = 2_000;

function boundedWait(load: Promise<void>): Promise<void> {
  if (typeof window === 'undefined') return load;
  return new Promise((resolve) => {
    const timer = window.setTimeout(resolve, POLICY_WAIT_MS);
    void load.finally(() => {
      window.clearTimeout(timer);
      resolve();
    });
  });
}

/** Where the server left the policy, if the server read one. Inlined by `app/layout.tsx` as a
 *  head script, so it is in force before the first effect in the tree runs. */
declare global {
  interface Window {
    __picponyRoutePolicy?: {
      api?: string;
      thirdPartyUrl?: string;
      thirdPartyPassApiKey?: boolean;
      forceMediaAcceleration?: boolean;
      blockFilters?: BlockFilters;
      /** The public image blacklist, sorted ids (`lib/blockFilters.ts`). */
      blacklist?: number[];
      /** Seasonal limited-edition theme snapshot from `GET /api/v1/bootstrap` (`lib/seasonalThemes.ts`). */
      seasonalThemes?: SeasonalThemePublic[];
    };
  }
}

/**
 * Resolve the policy once, before anything is allowed to pick a line.
 *
 * `proxyFetch` awaits this on every call — that await is what stops the first cold-load request
 * going out on the wrong host, and it cannot be left to a boundary whose mount order varies.
 * The document normally already carries the answer (`lib/bootstrap.server.ts` reads it during SSR
 * and `app/layout.tsx` inlines it via `lib/route.server.ts`), in which case this sends nothing;
 * the client fetch is the fallback for a server read that timed out or failed.
 *
 * **It never rejects**: any failure leaves the `auto` defaults in place, because a rejection
 * would lock every Derpibooru request behind one dead fetch. And it never holds a request longer
 * than `POLICY_WAIT_MS` for a policy the document lacked (see there).
 */
export function ensureRoutePolicy(): Promise<void> {
  ready ??= adoptInlinePolicy() ?? boundedWait(loadRoutePolicy());
  return ready;
}

/** Take the server's answer, or `null` if there is none. Synchronous, so even the very first
 *  `await ensureRoutePolicy()` settles in a microtask. */
function adoptInlinePolicy(): Promise<void> | null {
  if (typeof window === 'undefined') return null;
  const inline = window.__picponyRoutePolicy;
  if (!inline) return null;
  if (inline.blockFilters) installBlockFilters(inline.blockFilters);
  if (Array.isArray(inline.blacklist)) installPublicBlacklist(inline.blacklist);
  if (Array.isArray(inline.seasonalThemes)) installSeasonalThemes(inline.seasonalThemes);
  if (!inline.api) return null;
  applyRoutePolicy({
    global_api_route_policy: inline.api,
    global_api_third_party_url: inline.thirdPartyUrl,
    global_api_third_party_pass_api_key: inline.thirdPartyPassApiKey,
    global_force_media_acceleration: inline.forceMediaAcceleration,
  });
  return Promise.resolve();
}

/** Re-read the policy for /settings' refresh control — always a real request, since the inlined
 *  document is up to `BOOTSTRAP_REVALIDATE_S` old (`lib/bootstrap.server.ts`). The global is
 *  dropped so nothing can later adopt the value this call just superseded. */
export function refreshRoutePolicy(): Promise<void> {
  if (typeof window !== 'undefined') delete window.__picponyRoutePolicy;
  ready = loadRoutePolicy();
  return ready;
}

/** Apply only the acknowledged fields, superseding older reads. */
export function applySavedRoutePolicy(patch: Partial<SiteStatusResponse>): void {
  if (typeof window === 'undefined') return;
  if (!ready) adoptInlinePolicy();
  delete window.__picponyRoutePolicy;
  policyReadGeneration += 1;
  const merged: SiteStatusResponse = {
    global_api_route_policy: policy.api,
    global_api_third_party_url: policy.thirdPartyUrl,
    global_api_third_party_pass_api_key: policy.thirdPartyPassApiKey,
    global_force_media_acceleration: policy.forceMediaAcceleration,
  };
  for (const key of ['global_api_route_policy', 'global_api_third_party_url'] as const) {
    if (typeof patch[key] === 'string') merged[key] = patch[key];
  }
  if (typeof patch.global_api_third_party_pass_api_key === 'boolean') {
    merged.global_api_third_party_pass_api_key = patch.global_api_third_party_pass_api_key;
  }
  if (typeof patch.global_force_media_acceleration === 'boolean') {
    merged.global_force_media_acceleration = patch.global_force_media_acceleration;
  }
  applyRoutePolicy(merged);
  ready = Promise.resolve();
}

/** `AbortSignal.timeout` where the engine has it; older Safari simply waits (the read still
 *  cannot hold a request past `POLICY_WAIT_MS`). */
function timeout(ms: number): AbortSignal | undefined {
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(ms)
    : undefined;
}

/**
 * `GET /api/v1/routing-policy` → the internal policy record. The backend has already sanitised
 * it (`Website::safe`): `auto` is a real value (the client picks the line, as it does without a
 * policy), and the visitor's API key travels to a third-party line only when
 * `third_party_pass_api_key` says so.
 */
export function routePolicyFromWire(data: WebsiteRoutingPolicy): SiteStatusResponse {
  return {
    global_api_route_policy: data.policy.api_policy,
    global_api_third_party_url: data.policy.third_party_url ?? '',
    global_api_third_party_pass_api_key: data.policy.third_party_pass_api_key,
    global_force_media_acceleration: data.policy.force_media_acceleration === true,
  };
}

/** The browser's path to the backend (`app/api/v1/[...path]`); spelled here rather than imported
 *  from `lib/api/http`, which would pull the session layer into the request-line module. */
const API_V1 = '/api/v1';

async function loadRoutePolicy(): Promise<void> {
  if (typeof window === 'undefined') return;
  const generation = ++policyReadGeneration;
  try {
    /* No `Authorization` header: all three resources are public. The filter and blacklist
       bodies are read by `lib/blockFilters.ts`, as on the server. */
    const inlineFilters = window.__picponyRoutePolicy?.blockFilters;
    const inlineBlacklist = window.__picponyRoutePolicy?.blacklist;
    /* Each read settles on its own — started inside a promise, so even a transport that throws
       synchronously cannot abort its siblings and settle the policy before its own read lands. */
    const settle = <T>(read: () => Promise<T | null>): Promise<T | null> =>
      Promise.resolve()
        .then(read)
        .catch(() => null);
    const json = async <T>(path: string): Promise<T | null> => {
      const response = await fetch(`${API_V1}${path}`, {
        cache: 'no-store',
        signal: timeout(10_000),
      });
      return response.ok ? ((await response.json()) as T) : null;
    };
    const [data, filters, blacklist] = await Promise.all([
      settle(() => json<WebsiteRoutingPolicy>('/routing-policy')),
      inlineFilters
        ? Promise.resolve(inlineFilters)
        : settle(async () => parseBlockFilters(await json<unknown>('/filters/block-tags'))),
      Array.isArray(inlineBlacklist)
        ? Promise.resolve(inlineBlacklist)
        : settle(() =>
            readWholeBlacklist((page) =>
              json<unknown>(`/image-blocklist?page=${page}&limit=${PUBLIC_BLACKLIST_PAGE_LIMIT}`),
            ),
          ),
    ]);
    if (filters && generation === policyReadGeneration) installBlockFilters(filters);
    if (blacklist && generation === policyReadGeneration) installPublicBlacklist(blacklist);
    if (data && generation === policyReadGeneration) applyRoutePolicy(routePolicyFromWire(data));
  } catch {
    /* Offline or an unreadable body — all mean "no policy", which is what the defaults already
       say. Swallowed rather than logged loudly; this runs on every cold load. */
  }
  /* Unconditional, so the failure path still notifies `/settings` to re-read stored prefs. */
  if (generation === policyReadGeneration) syncLinePrefs();
}

// --- Resolution -------------------------------------------------------------

export const apiPolicy = () => policy.api;
export const isApiForced = () => policy.api !== 'auto';

/** Hydration can read the effective line before the shell adopts the inline snapshot. */
export function isMediaForced(): boolean {
  if (!ready && typeof window !== 'undefined' && window.__picponyRoutePolicy?.api) {
    return window.__picponyRoutePolicy.forceMediaAcceleration === true;
  }
  return policy.forceMediaAcceleration;
}

/** Notify subscribers (such as `/settings`) after the policy or stored preference changes. */
export function syncLinePrefs() {
  emit();
}

export function resolveApiLine(): ApiLine {
  /* The window test comes first: the relay line is a browser-relative URL that Node's
     `fetch` rejects outright, and a *forced* `picpony_api` would otherwise slip past it. */
  if (typeof window === 'undefined') return 'direct';
  if (policy.api !== 'auto') return policy.api;
  return readUseHongKongRelay() ? 'picpony_api' : 'direct';
}

/** The active API line label `/settings` shows. */
export function currentLineLabels() {
  const api = resolveApiLine();
  return {
    api: API_LINE_LABELS[api],
    apiForced: isApiForced(),
  };
}

// --- Applying a line to a URL -----------------------------------------------

/** Read inline rather than through `readUserInfo`, to keep `lib/hooks.ts` out of here. */
function currentUsername(): string {
  try {
    if (typeof localStorage === 'undefined') return '';
    const raw = localStorage.getItem(LS_KEYS.userInfo);
    if (!raw) return '';
    const info = JSON.parse(raw) as { username?: string };
    return typeof info?.username === 'string' ? info.username : '';
  } catch {
    return '';
  }
}

/**
 * The canonical spelling of a Derpibooru URL: its **host** moved from `trixiebooru.org` (or
 * `www.trixiebooru.org`) to `derpibooru.org`, and nothing else touched. A bare string replace
 * used to rewrite the first occurrence anywhere — inside a query (`q=source_url:*trixiebooru.org*`,
 * a search a user typed) as readily as in the host — and to leave the host alone when the query
 * came first (review P1-F17 / P2-F3). A string that is not an absolute URL is returned as it is.
 */
export function canonicalDerpiUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== 'trixiebooru.org' && host !== 'www.trixiebooru.org') return url;
  parsed.hostname = 'derpibooru.org';
  return parsed.toString();
}

/**
 * Rewrite a Derpibooru URL for one line. Every line starts from the canonical `derpibooru.org`
 * spelling: `trixiebooru.org` is the same site, and the relay keys its cache on the canonical one.
 */
export function buildApiLineUrl(url: string, line: ApiLine): string {
  const derpiUrl = canonicalDerpiUrl(url);
  switch (line) {
    case 'picpony_api': {
      /* Our own path, not `cdn.picpony.top` — `app/api/relay/route.ts` explains why the browser
         cannot reach the relay directly. `xp_user` is the relay's per-user accounting,
         absent for a signed-out visitor. */
      let out = `${PICPONY_RELAY_PATH}?url=${encodeURIComponent(derpiUrl)}`;
      const user = currentUsername();
      if (user) out += `&xp_user=${encodeURIComponent(user)}`;
      return out;
    }
    case 'third_party': {
      try {
        const from = new URL(derpiUrl);
        const to = new URL(policy.thirdPartyUrl);
        to.pathname = from.pathname;
        to.search = from.search;
        to.hash = '';
        if (!policy.thirdPartyPassApiKey) to.searchParams.delete('key');
        return to.toString();
      } catch {
        throw new Error('第三方 API 地址无效');
      }
    }
    default:
      return url;
  }
}

/**
 * The write path's line: a POST cannot travel through the GET-only relay, so an upload has
 * exactly two possibilities — a third-party origin that speaks the whole Philomena API, or
 * Derpibooru itself.
 */
export function applyApiLineToWrite(url: string): string {
  /* A write is the key's whole point: a third-party line that is not trusted with keys would strip
     it and turn every write into a certain 401 (review P2-O1). Such a write goes to Derpibooru
     itself — the policy withholds the key from the third party, not from Derpibooru. */
  if (policy.api !== 'third_party') return url;
  if (!policy.thirdPartyPassApiKey && carriesApiKey(url)) return url;
  return buildApiLineUrl(url, 'third_party');
}

/** Whether a Derpibooru URL carries a user's API key (`key=` in its query). */
export function carriesApiKey(url: string): boolean {
  try {
    return new URL(url).searchParams.has('key');
  } catch {
    return /[?&]key=/.test(url);
  }
}

// --- Retryable API statuses -------------------------------------------------

/**
 * Statuses that indicate a transient upstream or relay failure worth retrying in place.
 *
 * 429 is deliberately excluded (rate limits surface immediately), and `proxyFetch` never retries
 * a 403 on a request that carried an API key (a revoked credential will not change on retry).
 */
export const API_RETRY_STATUSES: readonly number[] = [500, 502, 504, 403, 503, 501];

// --- Image reachability probe (used by admin service-line checks) -----------

const PROBE_TIMEOUT_MS = 8_000;

/**
 * Probe an image host with a decoded `Image()`, never an opaque `no-cors` `fetch` (which resolves
 * on a 500 as readily as a 200). Used by admin service-line checks for direct `derpicdn.net`.
 */
export function probeImage(url: string, timeout = PROBE_TIMEOUT_MS): Promise<void> {
  return new Promise((resolve, reject) => {
    if (typeof Image === 'undefined') {
      reject(new Error('no Image'));
      return;
    }
    const img = new Image();
    let settled = false;
    const timer = window.setTimeout(() => finish(false), timeout);
    function finish(ok: boolean) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      img.onload = null;
      img.onerror = null;
      if (ok) resolve();
      else reject(new Error('probe failed'));
    }
    img.onload = () => finish(true);
    img.onerror = () => finish(false);
    img.src = url;
  });
}

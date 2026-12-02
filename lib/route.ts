/**
 * Request lines: which host answers a Derpibooru API request, and who decides.
 *
 * Applies only to Derpibooru `/api/` calls; PicPony's own API base, avatars, banners and
 * Derpibooru media (`derpicdn.net`, direct) are not part of it. A line is a server-pushed
 * policy, not a user preference: only when it says `auto` do the user's own toggles get a
 * vote — and when it is forced, settings hide the API switches and report the forced value.
 * The line is applied per request over the canonical URL (the base constants stay immutable
 * string literals — a bundler folds an `export const` into every call site, so reassigning
 * the module binding changes nothing), and the policy is inlined into the document (read by
 * `lib/bootstrap.server.ts` and serialized by `lib/route.server.ts`) so `proxyFetch` never waits
 * on a client round trip for it.
 */

import { DERPIBOORU_API_BASE, LS_KEYS, PICPONY_RELAY_PATH, PROXY_API_BASE } from '@/lib/constants';
import type { SiteStatusResponse, WebsiteRoutingPolicy } from '@/lib/types/site';
import {
  installBlockFilters,
  installPublicBlacklist,
  parseBlockFilters,
  readWholeBlacklist,
  PUBLIC_BLACKLIST_PAGE_LIMIT,
  type BlockFilters,
} from '@/lib/blockFilters';

// --- The catalogue ----------------------------------------------------------

export type ApiLine = 'direct' | 'api_accel' | 'picpony_api' | 'third_party';
export type ApiPolicy = 'auto' | ApiLine;

const API_POLICIES: readonly string[] = ['auto', 'direct', 'api_accel', 'picpony_api', 'third_party'];

const API_LINE_LABELS: Record<ApiLine, string> = {
  direct: '直连',
  api_accel: 'API 加速（Derpibooru）',
  picpony_api: 'PicPony API',
  third_party: '第三方 API',
};

// --- The user's own line preferences ----------------------------------------

/**
 * Read straight from `localStorage` per call, like `getBrowsingSettings` does. These live here
 * rather than in `BrowsingSettings` because they steer which host answers the Derpibooru API.
 */
interface LinePrefs {
  useApiAccel: boolean;
  useHongKongRelay: boolean;
}

function readLinePrefs(): LinePrefs {
  const ls = (k: string, def: string) => {
    try {
      return typeof localStorage === 'undefined' ? def : (localStorage.getItem(k) ?? def);
    } catch {
      return def;
    }
  };
  return {
    useApiAccel: ls(LS_KEYS.useApiAccel, 'true') !== 'false',
    useHongKongRelay: ls(LS_KEYS.useHongKongRelay, 'true') !== 'false',
  };
}

// --- State: the server's policy, and the health `auto` resolves against -----

const policy = {
  api: 'auto' as ApiPolicy,
  thirdPartyUrl: '',
  thirdPartyPassApiKey: false,
};

/**
 * Which API line `auto` is currently on, plus the cooldown that keeps a failed one out. The
 * runtime flags are moved by failover alone, so resolution and announcement always agree.
 */
const apiState = {
  hongKong: true,
  derpi: false,
  cooldownUntil: 0,
  revertTimer: 0,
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

/** How a switch announces itself. Registered by `AppLayout`, so `lib/` keeps out of `components/`. */
export type LineNotice = 'warning' | 'success';

let notifier: ((message: string, tone: LineNotice) => void) | null = null;

export function setLineNotifier(fn: (message: string, tone: LineNotice) => void) {
  notifier = fn;
}

/* One severity per direction — a recovery arriving as a warning misreports itself. */
function announce(message: string | null, tone: LineNotice = 'warning') {
  if (message) notifier?.(message, tone);
}

/**
 * The API line's notices, each at most once per session. A visitor whose direct line is blocked
 * used to get a pair of snackbars every forty seconds for as long as they browsed — the switch
 * is worth saying once; after that it is the app's business, and /settings shows the live line.
 */
const announcedOnce = new Set<string>();

function announceOnce(message: string, tone: LineNotice = 'warning') {
  if (announcedOnce.has(message)) return;
  announcedOnce.add(message);
  announce(message, tone);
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
      blockFilters?: BlockFilters;
      /** The public image blacklist, sorted ids (`lib/blockFilters.ts`). */
      blacklist?: number[];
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
  if (!inline.api) return null;
  applyRoutePolicy({
    global_api_route_policy: inline.api,
    global_api_third_party_url: inline.thirdPartyUrl,
    global_api_third_party_pass_api_key: inline.thirdPartyPassApiKey,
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
  };
  for (const key of ['global_api_route_policy', 'global_api_third_party_url'] as const) {
    if (typeof patch[key] === 'string') merged[key] = patch[key];
  }
  if (typeof patch.global_api_third_party_pass_api_key === 'boolean') {
    merged.global_api_third_party_pass_api_key = patch.global_api_third_party_pass_api_key;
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
  /* Unconditional, so the failure path still brings the runtime line into step with what the
     device has stored; the emit also wakes /settings. */
  if (generation === policyReadGeneration) syncLinePrefs();
}

// --- Resolution -------------------------------------------------------------

export const apiPolicy = () => policy.api;
export const isApiForced = () => policy.api !== 'auto';

/**
 * Bring the runtime line back in step with the stored preferences; called after a policy lands
 * and whenever /settings writes a toggle. Preferring the relay takes the accel line out of the
 * running — which is also why /settings shows 启用 API 加速 disabled while it is on.
 */
export function syncLinePrefs() {
  const prefs = readLinePrefs();
  apiState.hongKong = prefs.useHongKongRelay;
  if (prefs.useHongKongRelay) {
    apiState.derpi = false;
    cancelApiRevert();
  }
  emit();
}

export function resolveApiLine(): ApiLine {
  /* The window test comes first: the relay line is a browser-relative URL that Node's
     `fetch` rejects outright, and a *forced* `picpony_api` would otherwise slip past it. */
  if (typeof window === 'undefined') return 'direct';
  if (policy.api !== 'auto') return policy.api;
  const prefs = readLinePrefs();
  if (prefs.useHongKongRelay && apiState.hongKong) return 'picpony_api';
  if (prefs.useApiAccel && apiState.derpi) return 'api_accel';
  return 'direct';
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
 * spelling: `trixiebooru.org` is the same site, and the accel worker and the relay both key
 * their caches on the canonical one.
 */
export function buildApiLineUrl(url: string, line: ApiLine): string {
  const derpiUrl = canonicalDerpiUrl(url);
  switch (line) {
    case 'api_accel':
      /* Key policy (review P1-F11 / P2-O1): the accel worker is a third party's, so a user's
         Derpibooru key never travels through it. A keyed read takes our own relay instead — the
         same `?url=` shape, operated by PicPony — so the answer is still the user's own (their
         filter, `my:faves`) rather than an anonymous one. */
      if (carriesApiKey(derpiUrl)) return buildApiLineUrl(derpiUrl, 'picpony_api');
      return PROXY_API_BASE + encodeURIComponent(derpiUrl);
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
 * The write path's line, deliberately narrower: a POST cannot travel through a
 * `?url=`-style worker — the accel line answers `GET`/`HEAD`/`OPTIONS` only — so an upload has
 * exactly two possibilities, a third-party origin that speaks the whole Philomena API, or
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

// --- API failover — `auto` only ---------------------------------------------

/**
 * Statuses that mean "this line is not working", rather than "this request was wrong".
 *
 * 429 is deliberately excluded: a rate limit is counted against the caller, so failover does
 * not escape it — it spreads one visitor's limit onto every visitor of the line, and a 429
 * surfaces as itself. A 403 stays, because a proxy legitimately 403s when *it* is the problem —
 * but `proxyFetch` never fails over a 403 on a request that carried a key: that is a credential
 * answer, and no other host will answer it differently.
 */
export const API_FAILOVER_STATUSES: readonly number[] = [500, 502, 504, 403, 503, 501];

const COOLDOWN_MS = 30_000;
/** A backup line answering 403/503 is overloaded, not broken; keep off it for longer. */
const COOLDOWN_BUSY_MS = 600_000;
/** How long `auto` first sits on the backup line before checking whether home works again. */
const BACKUP_TTL_MS = 10_000;
/** Each failed check doubles the wait, up to this. */
const BACKUP_TTL_MAX_MS = 600_000;
/** The check's own ceiling. */
const DIRECT_PROBE_TIMEOUT_MS = 5_000;

let backupTtl = BACKUP_TTL_MS;

function cancelApiRevert() {
  if (apiState.revertTimer) {
    clearTimeout(apiState.revertTimer);
    apiState.revertTimer = 0;
  }
}

/**
 * Whether the direct line answers at all — one tiny tag search, which any working route to
 * Derpibooru returns in milliseconds.
 */
async function probeDirectApi(): Promise<boolean> {
  try {
    const response = await fetch(`${DERPIBOORU_API_BASE}/search/tags?q=name:safe&per_page=1`, {
      cache: 'no-store',
      signal: timeout(DIRECT_PROBE_TIMEOUT_MS),
    });
    void response.body?.cancel().catch(() => {});
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Leave the backup line only once home is proven to work. The timed revert it replaces switched
 * back blind every ten seconds, so a visitor whose direct line was blocked spent the next thirty
 * seconds of every cycle on failing requests — and got a snackbar pair each time. Now a failed
 * check doubles the wait (10s, 20s, 40s … 10min) and nothing the user asked for is spent on it.
 */
function scheduleApiRevert() {
  cancelApiRevert();
  if (typeof window === 'undefined') return;
  apiState.revertTimer = window.setTimeout(() => {
    apiState.revertTimer = 0;
    void checkDirectThenRevert();
  }, backupTtl);
}

async function checkDirectThenRevert() {
  if (!apiState.derpi || policy.api !== 'auto') return;
  /* A hidden tab does not need a line; check when it is looked at again. */
  if (typeof document !== 'undefined' && document.hidden) {
    scheduleApiRevert();
    return;
  }
  const home = await probeDirectApi();
  if (!apiState.derpi || policy.api !== 'auto') return;
  if (!home) {
    backupTtl = Math.min(backupTtl * 2, BACKUP_TTL_MAX_MS);
    scheduleApiRevert();
    return;
  }
  apiState.derpi = false;
  backupTtl = BACKUP_TTL_MS;
  emit();
  announceOnce('直连已恢复', 'success');
}

/**
 * Move `auto` off the line that just failed; returns whether there was anywhere to go (`false`
 * means fall back on plain retries — every allowed line has been tried or is cooling down).
 * Under a **forced** policy this does nothing: a line the administrator pinned is not ours to
 * leave, and quietly reverting to direct is what would make 全站强制 meaningless.
 */
export function stepApiFailover(status?: number): boolean {
  if (policy.api !== 'auto') return false;
  const prefs = readLinePrefs();
  const busy = status === 403 || status === 503;

  /* Restore the invariant first: a runtime flag must never be set for a line the preference
     forbids. `syncLinePrefs` normally keeps it, but a preference written in another tab reaches
     `readLinePrefs` without reaching this state — the branches below would then announce leaving
     a line this session was never on, while resolving to the same host it just failed on. */
  if (!prefs.useHongKongRelay) apiState.hongKong = false;
  if (!prefs.useApiAccel) apiState.derpi = false;

  if (apiState.derpi) {
    apiState.derpi = false;
    cancelApiRevert();
    if (prefs.useHongKongRelay) {
      apiState.hongKong = true;
      emit();
      announceOnce('API 加速异常，已切换至 PicPony 代理中转');
      return true;
    }
    apiState.cooldownUntil = Date.now() + (busy ? COOLDOWN_BUSY_MS : COOLDOWN_MS);
    emit();
    announceOnce(busy ? '备用 API 压力过大，已切回直连' : '备用 API 异常，已切回直连');
    return true;
  }

  if (apiState.hongKong) {
    /* Unreachable: `hongKong` implies the preference is on (the invariant above), which implies
       `resolveApiLine` returned `picpony_api` and `proxyFetch` took its retry-in-place path. If
       the relay is ever allowed to fail over, this is where its step goes. */
    return false;
  }

  if (prefs.useApiAccel && Date.now() >= apiState.cooldownUntil) {
    apiState.derpi = true;
    /* A fresh stay on the backup line starts the home check from its first step. The doubling
       belongs to one stay: left by a failure of the backup itself, the wait it had reached (up
       to ten minutes) used to carry into the next stay, which then sat on the backup that long
       before checking home even once (review P2-F4). */
    backupTtl = BACKUP_TTL_MS;
    scheduleApiRevert();
    emit();
    announceOnce('直连异常，已切换至备用 API');
    return true;
  }

  return false;
}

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

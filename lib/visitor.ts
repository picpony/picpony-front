/**
 * Visitor statistics (`POST /api/v1/site-visits`) — pure rules, with no browser in them, so they
 * can be tested; `components/VisitorTracker.tsx` supplies the browser.
 *
 * - An anonymous random id in `LS_KEYS.visitorId`, valid when it matches `/^[A-Za-z0-9_-]{16,64}$/`
 *   (`site::visitor_id`) and replaced when it does not.
 * - `{visitor_id, path}` once at load, then every ten minutes while the tab is in view and on
 *   returning to it — never while hidden, never with one already in flight, never within a minute
 *   of the last.
 * - Signed-in visitors, non-production builds, automated/headless browsers, and internal tool
 *   routes (`/perf`, `/admin`) are never counted.
 * - Only the sanitized pathname is sent (no query or hash; private route segments are masked to
 *   their route template).
 */

/** The backend's validity rule for a visitor id (`site::visitor_id`): 16–64 URL-safe characters. */
const VISITOR_ID = /^[A-Za-z0-9_-]{16,64}$/;
/** The backend's cap on a path, in UTF-8 bytes (`site::visit_path`). */
const MAX_PATH = 512;
const MAX_PATH_BYTES = 512;
/** Between two counts while the tab is in view. */
export const VISIT_INTERVAL_MS = 10 * 60 * 1000;
/** The least time between two counts. */
export const VISIT_MIN_GAP_MS = 60 * 1000;

export function isVisitorId(value: unknown): value is string {
  return typeof value === 'string' && VISITOR_ID.test(value);
}

/**
 * A fresh anonymous id (`v<time>-<random>-<random>`), using `crypto.getRandomValues` when available.
 */
export function newVisitorId(now: number = Date.now(), random: (bytes: Uint8Array) => void = fillRandom): string {
  const bytes = new Uint8Array(16);
  random(bytes);
  const alphabet = '0123456789abcdefghijklmnopqrstuvwxyz';
  const part = (from: number) =>
    Array.from(bytes.subarray(from, from + 8), (byte) => alphabet[byte % alphabet.length]).join('');
  return `v${now.toString(36)}-${part(0)}-${part(8)}`;
}

function fillRandom(bytes: Uint8Array) {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
    return;
  }
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
}

/** Paths whose segments carry a visitor's words or a share's identity, and what they become. */
const PRIVATE_SEGMENTS: readonly [RegExp, string][] = [
  [/^\/subscriptions\/[^/]+\/?$/, '/subscriptions/[tag]'],
  [/^\/favorites\/folder\/[^/]+\/?$/, '/favorites/folder/[id]'],
  [/^\/favorites\/shared\/[^/]+\/[^/]+\/?$/, '/favorites/shared/[ownerId]/[folderId]'],
  [/^\/favorites\/privacy\/[^/]+\/?$/, '/favorites/privacy/[ownerId]'],
];

/** Internal / tool routes that are never counted as site visits. */
const IGNORED_PATH = /^\/(?:perf|admin)(?:\/|$)/i;

/** Whether visits on this pathname should be counted (excludes internal `/perf` and `/admin`). */
export function isTrackablePath(pathname: string): boolean {
  let path = pathname.split(/[?#]/)[0] || '/';
  if (!path.startsWith('/')) path = `/${path}`;
  return !IGNORED_PATH.test(path);
}

/** What `POST /api/v1/site-visits` is told about where the visitor is: see the module note. Control
 *  characters (which the backend refuses) cannot occur in a `location.pathname`. */
export function visitorPath(pathname: string): string {
  let path = pathname.split(/[?#]/)[0] || '/';
  if (!path.startsWith('/')) path = `/${path}`;
  for (const [pattern, name] of PRIVATE_SEGMENTS) {
    if (pattern.test(path)) {
      path = name;
      break;
    }
  }
  const chars = Array.from(path).slice(0, MAX_PATH);
  /* A pathname is normally percent-encoded ASCII, but one that is not must still fit the
     backend's byte cap, or the count is refused; cut by character, never inside one. */
  const encoder = new TextEncoder();
  while (encoder.encode(chars.join('')).length > MAX_PATH_BYTES) chars.pop();
  return chars.join('');
}

/**
 * Whether this build, in this browser, may count visits at all: a production build, in a browser
 * that is neither under automation nor headless. A headless browser is a script rather than a
 * visitor, and it is how the repo's own probes run — `net:*` and `perf:*` drive Edge over plain
 * CDP, where `webdriver` is false (measured: headless Edge 154 reports `webdriver: false` and a
 * `HeadlessChrome/154` user agent), so without this test every such run against a production
 * build would count itself.
 */
export function trackingAllowed(
  env: string | undefined,
  navigatorLike: { webdriver?: boolean; userAgent?: string } | undefined,
): boolean {
  if (env !== 'production' || !navigatorLike || navigatorLike.webdriver === true) return false;
  return !/Headless/.test(navigatorLike.userAgent ?? '');
}

export interface VisitorTrackerDeps {
  now: () => number;
  /** `document.visibilityState === 'hidden'`. */
  isHidden: () => boolean;
  isSignedIn: () => boolean;
  /** The stored id, or `null`; `store` keeps a new one. */
  readId: () => string | null;
  storeId: (id: string) => void;
  pathname: () => string;
  /** The request. Must never reject; its settling ends the in-flight guard. */
  send: (visitorId: string, path: string) => Promise<void>;
}

/** One tracker per page life. */
export function createVisitorTracker(deps: VisitorTrackerDeps) {
  let inFlight = false;
  let lastSent: number | null = null;

  const id = () => {
    const stored = deps.readId();
    if (isVisitorId(stored)) return stored;
    const fresh = newVisitorId(deps.now());
    deps.storeId(fresh);
    return fresh;
  };

  return {
    /** Count this visit unless a guard says not to; resolves once the request settled (or at once). */
    async visit(): Promise<boolean> {
      if (deps.isHidden() || inFlight || deps.isSignedIn()) return false;
      const rawPath = deps.pathname();
      if (!isTrackablePath(rawPath)) return false;
      if (lastSent !== null && deps.now() - lastSent < VISIT_MIN_GAP_MS) return false;
      inFlight = true;
      lastSent = deps.now();
      try {
        await deps.send(id(), visitorPath(rawPath));
      } finally {
        inFlight = false;
      }
      return true;
    },
  };
}

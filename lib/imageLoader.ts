/** One optional optimizer or accelerator attempt, then at most two direct CDN attempts. */
import { MEDIA } from '@/lib/constants';
import { directMediaUrl } from '@/lib/mediaRoute';

export interface LoadAttempt {
  /** Canonical for the optimizer; the selected media host for browser requests and retries. */
  url: string;
  /** Whether this attempt goes through the server's `/_next/image` optimizer. */
  optimized: boolean;
  /** Direct CDN attempts including the current one. A size change does not reset this count. */
  directAttempts: number;
  /** Stop automatic requests and show the failure state. */
  giveUp: boolean;
  /** How long to wait before this attempt starts — the backoff; 0 for the first attempt. */
  delayMs: number;
}

/**
 * Whether `/_next/image` is live. Mirrors `images.unoptimized` in `next.config.ts`, which is on
 * in development — there `next/image` renders the source as it is.
 */
export const OPTIMIZER_ACTIVE = process.env.NODE_ENV !== 'development';

const MAX_DIRECT_ATTEMPTS = 2;
const RETRY_DELAY_MS = 500;
export const LOAD_TIMEOUT_MS = 15_000;

/**
 * Whether the user asked the browser to save data (Data Saver / `Save-Data`). A decorative
 * download — a video banner's autoplay, a card's hover preview — stands down; a picture the
 * user is looking at does not.
 */
export function saveDataRequested(): boolean {
  if (typeof navigator === 'undefined') return false;
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (connection?.saveData) return true;
  return typeof window !== 'undefined' && window.matchMedia?.(MEDIA.reducedData).matches === true;
}

/** Only Derpibooru media gets the retry ladder, never a URL that merely mentions its host. */
export function isResilientImageUrl(url: string): boolean {
  return /^https:\/\/(?:derpicdn\.net|(?:www\.)?(?:trixiebooru|derpibooru)\.org)\/img\//i.test(url);
}

/** Strip any `?retry=` cache-bust parameter added by the direct retry ladder. */
export function getRawImageUrl(url: string): string {
  return url.replace(/([?&])retry=\d+(&|(?=#|$))/g, (_, prefix, next) => (next ? prefix : ''));
}

export interface InitialAttemptOptions {
  /** Start at `/_next/image`. False for callers rendering `unoptimized` (animated, detail, video). */
  optimize?: boolean;
  /** Reusing a previously decoded CDN URL counts as the first direct attempt. */
  cachedSrc?: string;
}

/**
 * The first attempt: `/_next/image` on the canonical URL when live and requested, else direct.
 * Deterministic on both server and client, so SSR and hydration never disagree.
 */
export function createInitialAttempt(rawUrl: string, options: InitialAttemptOptions = {}): LoadAttempt {
  const { cachedSrc } = options;
  const cachedDirect = cachedSrc && isResilientImageUrl(cachedSrc);
  const optimized = !cachedDirect && (options.optimize ?? true) && OPTIMIZER_ACTIVE;
  const url = cachedDirect ? cachedSrc : getRawImageUrl(rawUrl);
  const directAttempts = optimized || directMediaUrl(url) !== url ? 0 : 1;
  return { url, optimized, directAttempts, giveUp: false, delayMs: 0 };
}

/** Image errors carry no status. Use the completed request if exposed, never probe the URL. */
export function imageReturned404(img: HTMLImageElement | null): boolean {
  if (!img?.complete || !performance.getEntriesByName) return false;
  const entries = performance.getEntriesByName(img.currentSrc || img.src, 'resource') as PerformanceResourceTiming[];
  return entries.at(-1)?.responseStatus === 404;
}

/** Insert the cache buster before any media fragment. */
function retryUrl(url: string): string {
  const fragment = url.indexOf('#');
  const path = fragment < 0 ? url : url.slice(0, fragment);
  return `${path}${path.includes('?') ? '&' : '?'}retry=${Date.now()}${url.slice(path.length)}`;
}

/** A confirmed 404 supplies a fallback URL or null to stop. Other errors leave it undefined. */
export function resolveNextAttempt(rawUrl: string, attempt: LoadAttempt, fallbackSrc?: string | null): LoadAttempt {
  if (attempt.giveUp) return attempt;
  const direct = getRawImageUrl(directMediaUrl(attempt.optimized ? rawUrl : attempt.url));
  if (!direct || attempt.directAttempts >= MAX_DIRECT_ATTEMPTS || fallbackSrc === null || fallbackSrc === direct) {
    return { ...attempt, giveUp: true };
  }

  // Switching host or size is immediate. Only a repeat of the same CDN file waits.
  const repeat = attempt.directAttempts > 0 && fallbackSrc === undefined;
  return {
    url: repeat ? retryUrl(direct) : (fallbackSrc ?? direct),
    optimized: false,
    directAttempts: attempt.directAttempts + 1,
    giveUp: false,
    delayMs: repeat ? Math.round(RETRY_DELAY_MS * (0.75 + Math.random() * 0.5)) : 0,
  };
}

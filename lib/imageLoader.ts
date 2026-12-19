/** One optional optimizer attempt, then at most three browser attempts. See docs/request-lines.md#media-delivery. */
import { MEDIA } from '@/lib/constants';
import { directMediaUrl } from '@/lib/mediaRoute';

export interface LoadAttempt {
  /** Canonical for the optimizer; the selected media host for browser requests and retries. */
  url: string;
  /** Whether this attempt goes through the server's `/_next/image` optimizer. */
  optimized: boolean;
  /** Browser retries spent, including an immediate Worker → CDN switch. */
  retries: number;
  /** Every rung failed: the caller shows its failure plate. */
  giveUp: boolean;
  /** How long to wait before this attempt starts — the backoff; 0 for the first attempt. */
  delayMs: number;
}

/**
 * Whether `/_next/image` is live. Mirrors `images.unoptimized` in `next.config.ts`, which is on
 * in development — there `next/image` renders the source as it is.
 */
export const OPTIMIZER_ACTIVE = process.env.NODE_ENV !== 'development';

const MAX_RETRIES = 2;
const BACKOFF_BASE_MS = 500;
const BACKOFF_CAP_MS = 8_000;
export const LOAD_TIMEOUT_MS = 15_000; // 单次加载超时（ms），超时视同失败

function jitter(ms: number): number {
  return Math.round(ms * (0.75 + Math.random() * 0.5));
}

/** The wait before direct retry number `n` (1-based). */
export function backoffDelay(n: number): number {
  return jitter(Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, n - 1)));
}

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
}

/**
 * The first attempt: `/_next/image` on the canonical URL when live and requested, else direct.
 * Deterministic on both server and client, so SSR and hydration never disagree.
 */
export function createInitialAttempt(rawUrl: string, options: InitialAttemptOptions = {}): LoadAttempt {
  const optimized = (options.optimize ?? true) && OPTIMIZER_ACTIVE;
  return { url: getRawImageUrl(rawUrl), optimized, retries: 0, giveUp: false, delayMs: 0 };
}

/** Only the first browser attempt may use the Worker. Never spend backoff waiting to change hosts. */
export function resolveNextAttempt(rawUrl: string, attempt: LoadAttempt): LoadAttempt {
  if (attempt.giveUp) return attempt;
  if (attempt.retries >= MAX_RETRIES || !rawUrl) return { ...attempt, giveUp: true };
  const clean = getRawImageUrl(directMediaUrl(rawUrl));
  if (attempt.optimized) return createInitialAttempt(clean, { optimize: false });
  const retries = attempt.retries + 1;
  if (directMediaUrl(attempt.url) !== attempt.url) {
    return { ...attempt, url: clean, retries, delayMs: 0 };
  }
  const fragment = clean.indexOf('#');
  const path = fragment < 0 ? clean : clean.slice(0, fragment);
  const hash = fragment < 0 ? '' : clean.slice(fragment);
  return {
    url: clean ? `${path}${path.includes('?') ? '&' : '?'}retry=${Date.now()}${hash}` : '',
    optimized: false,
    retries,
    giveUp: false,
    delayMs: backoffDelay(retries),
  };
}

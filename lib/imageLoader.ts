// 图片分层加载的"梯子"：某张图失败后下一次试什么、隔多久再试。
//
// Two kinds of rung, in order:
//
// 1. **The optimizer** (`/_next/image`), handed the picture's *raw* `derpicdn.net` URL. One
//    attempt only: an `<img>` cannot see a status, and a 4xx from the optimizer is deterministic,
//    so retrying the same URL is three identical failures (R4-026).
// 2. **Browser-direct** (`derpicdn.net`, unoptimized): the whole ladder in development (where
//    `images.unoptimized` is on) and for media that bypass `/_next/image` (animated images,
//    `large` gallery cards, detail views, videos), plus the fallback when the optimizer fails in
//    production — an optimizer outage cannot take out thumbnails when each is one direct request
//    away (R12-007).
//
// Every direct retry waits an exponential backoff with jitter (`0.5s·2ⁿ ±25%`, capped at 8s) and
// adds a `?retry=` cache-buster so a brief CDN hiccup recovers cleanly instead of burning all
// attempts in milliseconds.

import { MEDIA } from '@/lib/constants';

export interface LoadAttempt {
  /** The URL `next/image` or `<video>` loads: canonical `derpicdn.net` URL (with `?retry=` on direct retries). */
  url: string;
  /** Whether this attempt goes through the server's `/_next/image` optimizer. */
  optimized: boolean;
  /** Direct retries already spent. */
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

/** Direct retries before giving up, and their backoff (0.5s·2ⁿ ±25%, capped). */
const DIRECT_MAX_RETRIES = 4;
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

/** Whether a URL belongs to Derpibooru media (`derpicdn.net` / `trixiebooru.org` / `derpibooru.org`). */
export function isResilientImageUrl(url: string): boolean {
  if (!url) return false;
  return /derpicdn\.net|trixiebooru\.org|derpibooru\.org/i.test(url);
}

/** Strip any `?retry=` cache-bust parameter added by the direct retry ladder. */
export function getRawImageUrl(url: string): string {
  return url ? url.replace(/[&?]retry=\d+/g, '') : '';
}

export interface InitialAttemptOptions {
  /** Start at `/_next/image`. False for callers rendering `unoptimized` (animated, large, detail, video). */
  optimize?: boolean;
}

/**
 * The first attempt: `/_next/image` on the canonical URL when live and requested, else direct.
 * Deterministic on both server and client, so SSR and hydration never disagree.
 */
export function createInitialAttempt(rawUrl: string, options: InitialAttemptOptions = {}): LoadAttempt {
  const { optimize = true } = options;
  const clean = getRawImageUrl(rawUrl);
  if (optimize && OPTIMIZER_ACTIVE) {
    return { url: clean, optimized: true, retries: 0, giveUp: false, delayMs: 0 };
  }
  return { url: clean, optimized: false, retries: 0, giveUp: false, delayMs: 0 };
}

/**
 * The attempt after a failure (an `error` event or the load timeout):
 * - Optimizer → browser-direct on the canonical `derpicdn.net` URL (no delay).
 * - Browser-direct → exponential backoff with `?retry=` cache-bust, then give up.
 */
export function resolveNextAttempt(rawUrl: string, attempt: LoadAttempt): LoadAttempt {
  if (attempt.giveUp) return attempt;
  const clean = getRawImageUrl(rawUrl);

  if (attempt.optimized) {
    return { url: clean, optimized: false, retries: 0, giveUp: false, delayMs: 0 };
  }

  if (attempt.retries >= DIRECT_MAX_RETRIES) return { ...attempt, giveUp: true };
  const retries = attempt.retries + 1;
  return {
    url: clean ? `${clean}${clean.includes('?') ? '&' : '?'}retry=${Date.now()}` : '',
    optimized: false,
    retries,
    giveUp: false,
    delayMs: backoffDelay(retries),
  };
}

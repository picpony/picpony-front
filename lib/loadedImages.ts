'use client';

/**
 * Session-level cache mapping a canonical `<FadeInImage>` request to the exact
 * `img.currentSrc` the browser has already decoded into its memory cache.
 *
 * Client navigations unmount and remount route trees (e.g. `FolderCard` ⇄
 * `ImageGridSkeleton` ⇄ `ImageCard`). Remembering the winning `currentSrc` —
 * whether it came from `/_next/image`, a proxy/CDN line or direct — lets
 * client-mounted instances render that concrete URL directly (`unoptimized`,
 * no `srcset`, `loading="eager"`, `decoding="sync"`), hitting the browser
 * memory cache synchronously on Frame 1 without re-running `srcset` selection
 * or the retry ladder. SSR and initial hydration stay untouched (`mounted ===
 * false`), and any `error` evicts the entry so the normal ladder takes over.
 */

const MAX_LOADED_IMAGES = 512;

const resolvedSrc = new Map<string, string>();

export interface LoadedImageKeyOptions {
  quality?: number | `${number}`;
  sizes?: string;
  width?: number | `${number}`;
  proxyThumb?: boolean;
  forcedLine?: string;
}

/**
 * Canonical cache key for one logical `<FadeInImage>` request.
 * Optimized requests include `quality`, `sizes` (or `width` when `sizes` is absent) and
 * display DPR because `/_next/image` picks its width candidate from those; direct/unoptimized
 * requests depend on the raw URL and `proxyThumb`. When an administrator forces a specific
 * image line, `forcedLine` scopes entries to that policy.
 */
export function loadedImageKey(rawUrl: string, allowOptimize: boolean, options: LoadedImageKeyOptions = {}): string {
  if (!rawUrl || rawUrl.startsWith('data:') || rawUrl.startsWith('blob:')) return '';
  const { quality, sizes, width, proxyThumb, forcedLine } = options;
  const scope = `${proxyThumb ? '|t' : ''}${forcedLine ? `|f:${forcedLine}` : ''}`;
  if (!allowOptimize) return `d|${rawUrl}${scope}`;
  const dpr =
    typeof window !== 'undefined' && typeof window.devicePixelRatio === 'number' && window.devicePixelRatio > 0
      ? Math.round(window.devicePixelRatio * 10)
      : 10;
  const sizing = sizes ? `s:${sizes}` : width ? `w:${width}` : '';
  return `o|${rawUrl}|${quality ?? ''}|${sizing}|${dpr}${scope}`;
}

export function getLoadedImageSrc(key: string): string | undefined {
  return key ? resolvedSrc.get(key) : undefined;
}

export function rememberLoadedImageSrc(key: string, currentSrc: string, width: number, height: number): void {
  if (!key || !currentSrc || !(width > 0) || !(height > 0)) return;
  resolvedSrc.delete(key);
  resolvedSrc.set(key, currentSrc);
  if (resolvedSrc.size > MAX_LOADED_IMAGES) {
    const oldest = resolvedSrc.keys().next().value;
    if (oldest !== undefined) resolvedSrc.delete(oldest);
  }
}

export function forgetLoadedImageSrc(key: string): void {
  if (key) resolvedSrc.delete(key);
}

export function clearLoadedImages(): void {
  resolvedSrc.clear();
}

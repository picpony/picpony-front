/**
 * Video codec probing and Derpicdn `.mp4` / `.gif` poster derivation.
 *
 * Derpibooru (Philomena) pre-transcodes every uploaded `.webm` to an H.264/AAC `.mp4` twin at the
 * exact same `derpicdn.net/img/...` path, and generates `.gif` posters for `thumb*` derivatives.
 * iOS/iPadOS Safari 16.4–17.3 lacks WebM `<video>` playback altogether, and macOS Safari 16.4–17.3
 * lacks Vorbis-audio WebM; routing both to the pre-transcoded `.mp4` avoids any server-side
 * transcoding while keeping smaller `.webm` streams on Chrome, Firefox >= 115, and Safari >= 17.4.
 */

import type { MediaImageCandidate } from '@/lib/mediaSize';

export interface VideoSource {
  src: string;
  type: 'video/mp4' | 'video/webm';
}

const DERPICDN_WEBM_RE = /^https:\/\/derpicdn\.net\/img\/.+\.webm$/i;
const DERPICDN_THUMB_WEBM_RE = /^https:\/\/derpicdn\.net\/img\/.+\/thumb(?:_small|_tiny)?\.webm$/i;

let webmSupportCache: boolean | null = null;

/**
 * Whether this browser natively plays Derpibooru WebM videos (both VP9+Opus and VP8+Vorbis).
 *
 * Returns `true` during SSR (when `document` is absent) so initial HTML never mismatches hydration.
 * Cached on the client after the first probe.
 */
export function supportsWebmVideo(): boolean {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') return true;
  if (webmSupportCache !== null) return webmSupportCache;
  try {
    const video = document.createElement('video');
    if (typeof video?.canPlayType !== 'function') {
      webmSupportCache = false;
      return false;
    }
    webmSupportCache =
      video.canPlayType('video/webm; codecs="vp9, opus"') !== '' &&
      video.canPlayType('video/webm; codecs="vp8, vorbis"') !== '';
    return webmSupportCache;
  } catch {
    webmSupportCache = false;
    return false;
  }
}

/**
 * Whether an `HTMLMediaElement` error code indicates a codec/container compatibility failure
 * (`MEDIA_ERR_DECODE` = 3 or `MEDIA_ERR_SRC_NOT_SUPPORTED` = 4) where retrying the `.mp4` twin
 * can recover playback.
 */
export function isVideoCodecError(code: number | null | undefined): boolean {
  return code === 3 || code === 4;
}

/**
 * Rewrites a Derpicdn `.webm` representation URL (with optional `#t=` hash or `?retry=` query)
 * to its pre-transcoded `.mp4` twin on `derpicdn.net`.
 *
 * Returns `null` for non-Derpicdn hosts, `blob:` URLs, or URLs that do not end in `.webm`.
 * Never synthesizes rendition paths from scratch (Derpibooru omits intermediate sizes when `full`
 * already fits).
 */
export function derpiMp4Url(url: string | null | undefined): string | null {
  if (!url) return null;
  const raw = url.split(/[?#]/, 1)[0];
  if (!DERPICDN_WEBM_RE.test(raw)) return null;
  return raw.replace(/\.webm$/i, '.mp4');
}

/**
 * Derives Derpicdn's `.gif` poster thumbnail for a WebM video by checking
 * `[thumb, thumb_small, thumb_tiny]` in order for the first generated `thumb*.webm` derivative
 * and swapping `.webm` → `.gif`.
 *
 * Returns `null` if none matches (e.g. when every slot falls back to `full.webm` — `full.gif`
 * returns 404 on Derpicdn).
 */
export function derpiVideoPosterUrl(
  image: Pick<MediaImageCandidate, 'representations'> | null | undefined,
): string | null {
  const reps = image?.representations;
  if (!reps) return null;
  const candidates = [reps.thumb, reps.thumb_small, reps.thumb_tiny];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !candidate) continue;
    const raw = candidate.split(/[?#]/, 1)[0];
    if (!DERPICDN_THUMB_WEBM_RE.test(raw)) continue;
    return raw.replace(/\.webm$/i, '.gif');
  }
  return null;
}

/**
 * Builds ordered `<source>` candidates (for YARL's Video plugin or multi-source players) combining
 * `.webm` and Derpicdn's pre-transcoded `.mp4` twin.
 *
 * Ordered by `preferWebm` (defaults to `supportsWebmVideo()`): WebM-capable browsers keep the
 * smaller `.webm` first with `.mp4` fallback; Safari 16.4–17.3 receives `.mp4` first.
 */
export function buildVideoSources(
  url: string | null | undefined,
  format?: string | null,
  options?: { preferWebm?: boolean },
): VideoSource[] {
  if (!url) return [];
  const basePath = url.split(/[?#]/, 1)[0];
  const mp4Src = derpiMp4Url(basePath);

  if (mp4Src) {
    const webmSource: VideoSource = { src: basePath, type: 'video/webm' };
    const mp4Source: VideoSource = { src: mp4Src, type: 'video/mp4' };
    const preferWebm = options?.preferWebm ?? supportsWebmVideo();
    return preferWebm ? [webmSource, mp4Source] : [mp4Source, webmSource];
  }

  const ext = (format || basePath.split('.').pop() || '').toLowerCase();
  const normalizedSrc = url.split('#', 1)[0];
  if (ext === 'mp4') return [{ src: normalizedSrc, type: 'video/mp4' }];
  if (ext === 'webm') return [{ src: normalizedSrc, type: 'video/webm' }];
  return [];
}

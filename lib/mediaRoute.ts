/** Only change the delivery route of public DerpiCDN objects. Never route DTOs or API requests. */
const DIRECT = 'https://derpicdn.net';
const EDGE = 'https://derpicdn.muyni.dpdns.org';
const RELAY = '/api/media';

export type MediaMethod = 'worker' | 'relay';
export const DEFAULT_MEDIA_METHOD: MediaMethod = 'worker';
export const parseMediaMethod = (value: string | null | undefined): MediaMethod =>
  value === 'relay' ? value : DEFAULT_MEDIA_METHOD;

/** The relay uses the existing same-origin connection, not an extra DNS name. */
export function mediaOrigin(accelerated: boolean, method: MediaMethod = DEFAULT_MEDIA_METHOD): string {
  if (!accelerated) return DIRECT;
  return method === 'relay' ? RELAY : EDGE;
}

// Match the public object shapes served by workers/derpi-media.mjs. In particular, never
// disclose private image keys, foreign paths or query strings to either accelerator.
const PUBLIC_IMAGE =
  /^\/img\/(view\/)?(20\d{2})\/(0?[1-9]|1[0-2])\/(0?[1-9]|[12]\d|3[01])\/([a-z0-9_+\/-]+)\.(?:jpe?g|png|apng|gif|webp|avif|webm|mp4)$/;
const ORIGINAL = /^[1-9]\d{0,9}(?:__[a-z0-9_+-]{0,151})?$/;
const RENDITION = /^[1-9]\d{0,9}\/(?:thumb(?:_tiny|_small)?|small|medium|large|tall|full)$/;

function mediaDelivery(pathname: string) {
  const match = PUBLIC_IMAGE.exec(pathname);
  if (!match) return;
  const [, view, year, month, day, file] = match;
  if (!(view ? ORIGINAL : RENDITION).test(file) || new Date(Date.UTC(+year, +month - 1, +day)).getUTCDate() !== +day)
    return;
  return view || /\/(?:large|tall|full)$/.test(file) ? 'accelerated' : 'direct';
}

/** Strict server allowlist: a bare CDN pathname, without a query or browser fragment. */
export function isRelayMediaPath(pathname: string): boolean {
  return mediaDelivery(pathname) === 'accelerated';
}

function sourcePrefix(src: string) {
  if (src.startsWith(DIRECT)) return DIRECT;
  if (src.startsWith(EDGE)) return EDGE;
  if (src.startsWith(RELAY)) return RELAY;
  // A browser expands a relative src to an absolute currentSrc. Do not accept other sites.
  if (typeof window !== 'undefined' && window.location?.origin) {
    const absolute = window.location.origin + RELAY;
    if (src.startsWith(absolute)) return absolute;
  }
}

/** Relay responses are no-store: a speculative image cannot count on cache reuse. */
export function isRelayMediaUrl(src: string) {
  return src.startsWith(RELAY + '/img/');
}

/** Only the named original has a published file digest. A resized image cannot use it. */
export function isPublicOriginalImage(src: string): boolean {
  const prefix = sourcePrefix(src);
  if (!prefix) return false;
  const path = src.slice(prefix.length);
  return (
    mediaDelivery(path) === 'accelerated' &&
    (path.startsWith('/img/view/') || path.includes('/full.')) &&
    !/\.(?:webm|mp4)$/.test(path)
  );
}

function routedMediaUrl(src: string, target: string): string {
  const prefix = sourcePrefix(src);
  if (!prefix || (prefix === DIRECT && target === DIRECT)) return src;
  const path = src.slice(prefix.length);
  // The fragment never reaches the server. Keep it intact even on a direct retry.
  const fragment = path.indexOf('#');
  const resource = fragment < 0 ? path : path.slice(0, fragment);
  const retry = /\?retry=\d{1,16}$/.exec(resource);
  const delivery = mediaDelivery(retry ? resource.slice(0, retry.index) : resource);
  if (!delivery) return src;
  const destination = retry || delivery === 'direct' ? DIRECT : target;
  return destination === prefix ? src : destination + path;
}

/** A previously decoded frame can still carry a different route after a preference change. */
export const directMediaUrl = (src: string) => routedMediaUrl(src, DIRECT);
export const acceleratedMediaUrl = (src: string) => routedMediaUrl(src, EDGE);
export const relayMediaUrl = (src: string) => routedMediaUrl(src, RELAY);
export function mediaUrlFor(accelerated: boolean, method: MediaMethod = DEFAULT_MEDIA_METHOD) {
  if (!accelerated) return directMediaUrl;
  return method === 'relay' ? relayMediaUrl : acceleratedMediaUrl;
}

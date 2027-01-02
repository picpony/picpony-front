/** Only change the delivery route of public DerpiCDN objects. Never route DTOs or API requests. */
const DIRECT = 'https://derpicdn.net';
const EDGE = 'https://derpicdn.muyni.dpdns.org';
const LOCAL_RELAY_PATH = '/api/media';

// Public at build time. A disabled or malformed endpoint must not create a dead choice,
// start a probe or accidentally send a request to a relative /img/ URL.
function parseMediaRelayOrigin(value: string): string {
  if (value === 'off') return '';
  try {
    const { protocol, origin } = new URL(value);
    if (protocol === 'https:' && origin !== DIRECT && origin !== EDGE && (value === origin || value === origin + '/'))
      return origin;
  } catch {
    // Leave the existing two accelerators alone.
  }
  return '';
}
export const DEFAULT_REMOTE_RELAY_ORIGIN = 'https://api.picponycdn.top:14705';
export const REMOTE_RELAY_ORIGIN = parseMediaRelayOrigin(
  process.env.NEXT_PUBLIC_PICPONY_MEDIA_RELAY_ORIGIN || DEFAULT_REMOTE_RELAY_ORIGIN,
);

// This method ID is shared by saved preferences, routing policy and existing ledgers.
export const REMOTE_RELAY_METHOD = 'taiwan';
export type MediaMethod = 'worker' | 'relay' | typeof REMOTE_RELAY_METHOD;
export const DEFAULT_MEDIA_METHOD: MediaMethod = 'worker';
export function isMediaMethod(value: unknown): value is MediaMethod {
  return value === 'worker' || value === 'relay' || (value === REMOTE_RELAY_METHOD && !!REMOTE_RELAY_ORIGIN);
}
export const parseMediaMethod = (value: string | null | undefined): MediaMethod =>
  isMediaMethod(value) ? value : DEFAULT_MEDIA_METHOD;

/** Only the local relay reuses the site connection. */
export function mediaOrigin(accelerated: boolean, method: MediaMethod = DEFAULT_MEDIA_METHOD): string {
  if (!accelerated) return DIRECT;
  if (method === REMOTE_RELAY_METHOD && REMOTE_RELAY_ORIGIN) return REMOTE_RELAY_ORIGIN;
  return method === 'relay' ? LOCAL_RELAY_PATH : EDGE;
}

// Match the public object shapes served by workers/derpi-media.mjs. In particular, never
// disclose private image keys, foreign paths or query strings to any accelerator.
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
  if (src.startsWith(DIRECT + '/img/')) return DIRECT;
  if (src.startsWith(EDGE + '/img/')) return EDGE;
  if (REMOTE_RELAY_ORIGIN && src.startsWith(REMOTE_RELAY_ORIGIN + '/img/')) return REMOTE_RELAY_ORIGIN;
  if (src.startsWith(LOCAL_RELAY_PATH)) return LOCAL_RELAY_PATH;
  // A browser expands a relative src to an absolute currentSrc. Do not accept other sites.
  if (typeof window !== 'undefined' && window.location?.origin) {
    const absolute = window.location.origin + LOCAL_RELAY_PATH;
    if (src.startsWith(absolute)) return absolute;
  }
}

/** Reject ambiguous or stale freshness instead of extending it while relaying or assembling. */
export function originalMaxAge(policy: string) {
  if (/no-store|no-cache/i.test(policy)) return 0;
  const ages = policy.split(',').filter((part) => /^\s*max-age\b/i.test(part));
  if (!ages.length) return undefined;
  const seconds = Number(/^\s*max-age=(\d+)\s*$/i.exec(ages[0])?.[1]);
  return ages.length === 1 && Number.isSafeInteger(seconds) ? seconds : 0;
}

/** Do not speculate on a relay: only eligible originals can opt into private browser caching. */
export function isRelayMediaUrl(src: string) {
  return (
    src.startsWith(LOCAL_RELAY_PATH + '/img/') ||
    (!!REMOTE_RELAY_ORIGIN && src.startsWith(REMOTE_RELAY_ORIGIN + '/img/'))
  );
}

/** Only the named original has a published file digest. Never use it for a rendition. */
export function isPublicOriginalMedia(src: string): boolean {
  const prefix = sourcePrefix(src);
  if (!prefix) return false;
  const path = src.slice(prefix.length);
  return mediaDelivery(path) === 'accelerated' && (path.startsWith('/img/view/') || path.includes('/full.'));
}

/** Native video seeks stay outside the relay’s image cache policy. */
export function isPublicOriginalImage(src: string): boolean {
  return isPublicOriginalMedia(src) && !/\.(?:webm|mp4)$/.test(src);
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
export const relayMediaUrl = (src: string) => routedMediaUrl(src, LOCAL_RELAY_PATH);
const remoteRelayMediaUrl = (src: string) => routedMediaUrl(src, REMOTE_RELAY_ORIGIN);
export function mediaUrlFor(accelerated: boolean, method: MediaMethod = DEFAULT_MEDIA_METHOD) {
  if (!accelerated) return directMediaUrl;
  if (method === REMOTE_RELAY_METHOD && REMOTE_RELAY_ORIGIN) return remoteRelayMediaUrl;
  return method === 'relay' ? relayMediaUrl : acceleratedMediaUrl;
}

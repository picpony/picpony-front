/** Only change the delivery host of public DerpiCDN objects. Never route DTOs or API requests. */
const DIRECT = 'https://derpicdn.net';
const EDGE = 'https://derpicdn.muyni.dpdns.org';

export const mediaOrigin = (accelerated: boolean) => (accelerated ? EDGE : DIRECT);

// Match the public object shapes served by workers/derpi-media.mjs. In particular, never
// disclose private image keys, foreign paths or query strings to the edge.
const PUBLIC_IMAGE =
  /^\/img\/(view\/)?(20\d{2})\/(0?[1-9]|1[0-2])\/(0?[1-9]|[12]\d|3[01])\/([a-z0-9_+\/-]+)\.(?:jpe?g|png|apng|gif|webp|avif|webm|mp4)(?:\?retry=\d{1,16})?(?:#.*)?$/;
const ORIGINAL = /^[1-9]\d{0,9}(?:__[a-z0-9_+-]{0,151})?$/;
const RENDITION = /^[1-9]\d{0,9}\/(?:thumb(?:_tiny|_small)?|small|medium|large|tall|full)$/;

function routedMediaUrl(src: string, accelerated: boolean): string {
  const origin = src.startsWith(EDGE) ? EDGE : DIRECT;
  if (origin === DIRECT && (!accelerated || !src.startsWith(DIRECT))) return src;
  const path = src.slice(origin.length);
  const match = PUBLIC_IMAGE.exec(path);
  if (!match) return src;
  const [, view, year, month, day, file] = match;
  if (!(view ? ORIGINAL : RENDITION).test(file) || new Date(Date.UTC(+year, +month - 1, +day)).getUTCDate() !== +day)
    return src;
  // Decide by rendition without a size probe. A retry always stays on the CDN.
  const large = view || /\/(?:large|tall|full)$/.test(file);
  const host = accelerated && large && !path.includes('?retry=') ? EDGE : DIRECT;
  return host === origin ? src : host + path;
}

/** A previously decoded frame can still carry the other host after a preference change. */
export const directMediaUrl = (src: string) => routedMediaUrl(src, false);
export const acceleratedMediaUrl = (src: string) => routedMediaUrl(src, true);
export const mediaUrlFor = (accelerated: boolean) => (accelerated ? acceleratedMediaUrl : directMediaUrl);

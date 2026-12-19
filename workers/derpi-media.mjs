/**
 * Standalone Cloudflare module Worker for derpicdn.muyni.dpdns.org. No bindings,
 * server relay or fallback. Keep the public path grammar in sync with PicPony.
 */
const EDGE = 'https://derpicdn.muyni.dpdns.org';
const CDN = 'https://derpicdn.net';
const METHODS = 'GET, HEAD, OPTIONS';
const REQUEST_HEADERS = ['range', 'if-range', 'if-match', 'if-none-match', 'if-modified-since', 'if-unmodified-since'];
const VALIDATORS = ['ETag', 'Last-Modified', 'Accept-Ranges'];
const EXPOSE = 'Accept-Ranges, Content-Length, Content-Range, ETag, Last-Modified, Retry-After';

// Philomena ImageView emits PNG for SVG previews and view URLs. Never serve raw SVG,
// /img/download or the id-key paths used for hidden files.
const MEDIA_PATH = /^\/img\/(view\/)?(20\d{2})\/(0?[1-9]|1[0-2])\/(0?[1-9]|[12]\d|3[01])\/(.+)\.([a-z0-9]{3,4})$/;
const RENDITION = /^[1-9]\d{0,9}\/(?:thumb(?:_tiny|_small)?|small|medium|large|tall|full)$/;
const ORIGINAL = /^[1-9]\d{0,9}(?:__[a-z0-9_+-]{0,151})?$/;
const RETRY = /^\?retry=\d{1,16}$/;
const TYPES = new Map([
  ['jpg', ['image/jpeg']],
  ['jpeg', ['image/jpeg']],
  ['png', ['image/png', 'image/apng']],
  ['apng', ['image/png', 'image/apng']],
  ['gif', ['image/gif']],
  ['webp', ['image/webp']],
  ['avif', ['image/avif']],
  ['webm', ['video/webm']],
  ['mp4', ['video/mp4']],
]);

function mediaTypes({ pathname, search }) {
  if (search && !RETRY.test(search)) return;
  const match = MEDIA_PATH.exec(pathname);
  if (!match) return;
  const [, view, year, month, day, file, extension] = match;
  if (new Date(Date.UTC(+year, +month - 1, +day)).getUTCDate() !== +day) return;
  if ((view ? ORIGINAL : RENDITION).test(file)) return TYPES.get(extension);
}

const SITE_HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*picpony\.top$/;

function trustedSite(value, originOnly) {
  try {
    const url = new URL(value);
    if (url.username || url.password || (originOnly && url.origin !== value)) return false;
    if (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
      return url.protocol === 'http:' || url.protocol === 'https:';
    }
    return url.protocol === 'https:' && !url.port && SITE_HOST.test(url.hostname);
  } catch {
    return false;
  }
}

// A browser hotlink guard, not authentication. A referrer policy may remove BOTH
// provenance headers from a plain <img>/<video>. Never relax a present, bad header.
function allowedCaller(headers) {
  const origin = headers.get('Origin');
  const referer = headers.get('Referer');
  const dest = headers.get('Sec-Fetch-Dest');
  const mode = headers.get('Sec-Fetch-Mode');
  const media = dest === 'image' || dest === 'video';
  if (origin === null && referer === null) return media && (mode === null || mode === 'no-cors');
  if (origin !== null && !trustedSite(origin, true)) return false;
  if (referer !== null && !trustedSite(referer, false)) return false;
  return media || dest === null || dest === 'empty';
}

function preflight(request, headers) {
  const method = request.headers.get('Access-Control-Request-Method');
  const requested = request.headers.get('Access-Control-Request-Headers');
  const allowed =
    !requested ||
    requested
      .toLowerCase()
      .split(',')
      .every((s) => REQUEST_HEADERS.includes(s.trim()));
  if (!request.headers.has('Origin') || !['GET', 'HEAD'].includes(method) || !allowed) {
    return new Response(null, { status: 403, headers });
  }
  headers.append('Vary', 'Access-Control-Request-Method, Access-Control-Request-Headers');
  headers.set('Access-Control-Allow-Methods', METHODS);
  headers.set('Access-Control-Allow-Headers', REQUEST_HEADERS.join(', '));
  headers.set('Access-Control-Max-Age', '600');
  return new Response(null, { status: 204, headers });
}

function copy(from, to, names) {
  for (const name of names) {
    const value = from.get(name);
    if (value !== null) to.set(name, value);
  }
}

// Public, credential-free files: let a CORS download reuse a no-cors <img> in
// the same browser cache. Shared caches must not bypass the caller check.
function browserCache(source, headers, status) {
  headers.set('Access-Control-Allow-Origin', '*');
  headers.set('Access-Control-Expose-Headers', EXPOSE);
  headers.set('Vary', 'Accept-Encoding');
  copy(source, headers, ['Age', 'Expires', 'Date']);
  const policy = source.get('Cache-Control');
  if (!policy && status === 304) {
    headers.delete('Cache-Control'); // Keep the cached response's directives.
    return;
  }
  const directives = (policy || (source.has('Expires') ? '' : 'max-age=3600'))
    .split(',')
    .map((rule) => rule.trim())
    .filter((rule) => rule && !/^(?:private|public|no-transform|s-maxage=\d+)$/i.test(rule));
  headers.set('Cache-Control', ['private', ...directives, 'no-transform'].join(', '));
}

function mediaResponse(upstream, request, types, headers) {
  const { status, headers: source } = upstream;
  const empty = (code) => {
    void upstream.body?.cancel().catch(() => {});
    return new Response(null, { status: code, headers });
  };

  if (status === 416) {
    copy(source, headers, ['Content-Range', 'Accept-Ranges']);
    return empty(status);
  }
  if (status >= 400 && status <= 599) {
    copy(source, headers, ['Retry-After']);
    return empty(status);
  }
  if (status !== 200 && status !== 206 && status !== 304) return empty(502);

  const type = source.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
  if (status !== 304 && !types.includes(type)) return empty(502);
  if (status === 206) {
    const range = source.get('Content-Range');
    if (!request.headers.has('Range') || !/^bytes \d+-\d+\/(?:\d+|\*)$/i.test(range)) return empty(502);
    headers.set('Content-Range', range);
  } else {
    browserCache(source, headers, status);
  }
  copy(source, headers, VALIDATORS);
  if (status === 304) return empty(status);
  headers.set('Content-Type', type);
  copy(source, headers, ['Content-Length', 'Content-Encoding']);
  if (request.method === 'HEAD') return empty(status);
  return new Response(upstream.body, { status, headers });
}

const worker = {
  async fetch(request) {
    const headers = new Headers({
      'Cache-Control': 'private, no-store, no-transform',
      'Content-Security-Policy': "sandbox; default-src 'none'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex, nofollow',
      'Referrer-Policy': 'no-referrer',
      Vary: 'Origin, Referer, Sec-Fetch-Dest, Sec-Fetch-Mode, Accept-Encoding',
    });
    const { method } = request;
    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
      headers.set('Allow', METHODS);
      return new Response(null, { status: 405, headers });
    }
    const url = new URL(request.url);
    const types = mediaTypes(url);
    if (!types || request.url !== EDGE + url.pathname + url.search) return new Response(null, { status: 404, headers });
    if (!allowedCaller(request.headers)) return new Response(null, { status: 403, headers });

    const origin = request.headers.get('Origin');
    if (origin) {
      headers.set('Access-Control-Allow-Origin', origin);
      headers.set('Access-Control-Expose-Headers', EXPOSE);
    }
    if (method === 'OPTIONS') return preflight(request, headers);

    const range = request.headers.get('Range');
    if (range !== null && !/^bytes=(?:\d{1,20}-\d{0,20}|-\d{1,20})$/i.test(range)) {
      return new Response(null, { status: 416, headers });
    }
    const upstreamHeaders = new Headers({ 'Accept-Encoding': 'identity' });
    copy(request.headers, upstreamHeaders, REQUEST_HEADERS);
    try {
      const upstream = await fetch(CDN + url.pathname + url.search, {
        method,
        headers: upstreamHeaders,
        redirect: 'manual',
        signal: request.signal,
      });
      return mediaResponse(upstream, request, types, headers);
    } catch {
      return new Response(null, { status: 502, headers });
    }
  },
};

export default worker;

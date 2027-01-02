/**
 * Standalone Cloudflare module Worker for derpicdn.muyni.dpdns.org. No bindings,
 * server relay or fallback. Keep the public path grammar in sync with PicPony.
 */
const EDGE = 'https://derpicdn.muyni.dpdns.org';
const CDN = 'https://derpicdn.net';
const METHODS = 'GET, HEAD, OPTIONS';
const REQUEST_HEADERS = ['range', 'if-range', 'if-match', 'if-none-match', 'if-modified-since', 'if-unmodified-since'];
const VALIDATORS = ['ETag', 'Last-Modified', 'Accept-Ranges'];
const EXPOSE = 'Accept-Ranges, Content-Length, Content-Range, ETag, Last-Modified, Retry-After, Age, Date';
const PROTOCOLS = new Map([
  ['HTTP/1.1', 'http/1.1'],
  ['HTTP/2', 'h2'],
  ['HTTP/3', 'h3'],
]);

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

function trustedOrigin(value, originOnly) {
  try {
    const url = new URL(value);
    if (url.username || url.password || (originOnly && url.origin !== value)) return null;
    if (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
      return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : null;
    }
    return url.protocol === 'https:' && !url.port && SITE_HOST.test(url.hostname) ? url.origin : null;
  } catch {
    return null;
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
  if (origin === null && referer === null) return media && (mode === null || mode === 'no-cors') ? {} : null;
  if (!media && dest !== null && dest !== 'empty') return null;
  if (origin !== null && !trustedOrigin(origin, true)) return null;
  if (referer !== null && !trustedOrigin(referer, false)) return null;
  return { origin };
}

// Parse only a bare IP literal. URL validates IPv6 without a Node compatibility flag;
// IPv4 must also survive serialization unchanged (no shorthand, octal or hex).
function addressFamily(ip) {
  if (!ip || ip.length > 45 || !/^[0-9a-f:.]+$/i.test(ip)) return;
  const ipv6 = ip.includes(':');
  if (!ipv6 && !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)) return;
  try {
    const url = new URL(`http://${ipv6 ? `[${ip}]` : ip}/`);
    if (ipv6) return 'IPv6';
    if (url.hostname === ip) return 'IPv4';
  } catch {
    return;
  }
}

function exposeConnection(request, headers) {
  // Only CORS reads (including the manual speed test) need coarse diagnostics.
  if (!request.headers.has('Origin') || ['image', 'video'].includes(request.headers.get('Sec-Fetch-Dest'))) return;
  const expose = (name, value) => {
    if (!value) return;
    headers.set(name, value);
    headers.append('Access-Control-Expose-Headers', name);
  };
  expose('X-Media-Protocol', PROTOCOLS.get(request.cf?.httpProtocol));
  expose('X-Media-Family', addressFamily(request.headers.get('CF-Connecting-IP')));
  const colo = request.cf?.colo;
  if (typeof colo === 'string' && /^[A-Z]{3}$/.test(colo)) expose('X-Media-Colo', colo);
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
function browserCache(source, headers, status, identityOriginal) {
  headers.set('Access-Control-Allow-Origin', '*');
  headers.set('Access-Control-Expose-Headers', EXPOSE);
  // Range fetches use identity even when the preceding <img> advertised compression.
  if (identityOriginal) headers.delete('Vary');
  else headers.set('Vary', 'Accept-Encoding');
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

// The Worker is deployed as one file. Keep the single-range contract in sync with the relay.
function requestedRange(header) {
  const match = /^bytes=([0-9]{0,16})-([0-9]{0,16})$/i.exec(header);
  if (!match) return null;
  const first = Number(match[1]);
  const last = Number(match[2]);
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last)) return null;
  if (!match[1]) return last ? { first: -last, last: Infinity } : null;
  if (!match[2]) return { first, last: Infinity };
  return first <= last ? { first, last } : null;
}

function matchesRange(range, source) {
  const match = /^bytes ([0-9]+)-([0-9]+)[/]([0-9]+)$/i.exec(source.get('Content-Range') ?? '');
  if (!range || !match) return false;
  const total = Number(match[3]);
  if (!Number.isSafeInteger(total)) return false;
  const first = range.first < 0 ? Math.max(0, total + range.first) : range.first;
  const last = Math.min(range.last, total - 1);
  const length = source.get('Content-Length');
  return (
    first <= last &&
    first === Number(match[1]) &&
    last === Number(match[2]) &&
    (length === null || length === String(last - first + 1))
  );
}

function mediaResponse(upstream, request, types, headers, range) {
  const { status, headers: source } = upstream;
  const empty = (code) => {
    void upstream.body?.cancel().catch(() => {});
    return new Response(null, { status: code, headers });
  };

  if (status === 416) {
    const size = /^bytes [*][/]([0-9]+)$/i.exec(source.get('Content-Range') ?? '');
    if (!range || !size || !Number.isSafeInteger(+size[1]) || (+size[1] > 0 && range.first < +size[1]))
      return empty(502);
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
  if (status === 200 && range && !request.headers.has('If-Range')) return empty(502);
  if (status !== 206 && source.has('Content-Range')) return empty(502);
  const { pathname } = new URL(request.url);
  const original = (pathname.startsWith('/img/view/') || pathname.includes('/full.')) && types[0].startsWith('image/');
  const identity = (source.get('Content-Encoding') ?? 'identity').toLowerCase() === 'identity';
  if (status === 206) {
    if (!matchesRange(range, source) || !identity) return empty(502);
    headers.set('Content-Range', source.get('Content-Range'));
  }
  if (status !== 206 || (original && !source.has('Set-Cookie') && source.has('Cache-Control'))) {
    browserCache(source, headers, status, original && identity);
  }
  if (status === 200 && request.method === 'GET') exposeConnection(request, headers);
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
    const caller = allowedCaller(request.headers);
    if (!caller) return new Response(null, { status: 403, headers });

    if (caller.origin) {
      headers.set('Access-Control-Allow-Origin', caller.origin);
      headers.set('Access-Control-Expose-Headers', EXPOSE);
    }
    if (method === 'OPTIONS') return preflight(request, headers);

    const raw = request.headers.get('Range');
    const range = raw === null ? null : requestedRange(raw);
    if (raw !== null && !range) return new Response(null, { status: 416, headers });
    const upstreamHeaders = new Headers({ 'Accept-Encoding': 'identity' });
    copy(request.headers, upstreamHeaders, REQUEST_HEADERS);
    try {
      const upstream = await fetch(CDN + url.pathname + url.search, {
        method,
        headers: upstreamHeaders,
        redirect: 'manual',
        signal: request.signal,
      });
      return mediaResponse(upstream, request, types, headers, range);
    } catch {
      return new Response(null, { status: 502, headers });
    }
  },
};

export default worker;

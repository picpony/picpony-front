import { SITE_HOSTS } from '@/lib/constants';
import { mediaMonthEnd, reserveMediaBytes } from '@/lib/mediaQuota.server';
import { isPublicOriginalImage, isRelayMediaPath, originalMaxAge } from '@/lib/mediaRoute';
import { connectionTokens, isPublicCacheControl } from '@/lib/proxyHeaders';
import { clientAddress, createRateLimiter } from '@/lib/rateLimit.server';
import { SANDBOX_HEADERS } from '@/lib/routeResponse.server';

const CDN = 'https://derpicdn.net';
const PREFIX = '/api/media';
const takeMedia = createRateLimiter({ limit: 300, windowMs: 60_000 });
const HEADERS = {
  ...SANDBOX_HEADERS,
  'Cache-Control': 'private, no-store, no-transform',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
  'X-Accel-Buffering': 'no',
};
const CONDITIONS = ['If-Range', 'If-Match', 'If-None-Match', 'If-Modified-Since', 'If-Unmodified-Since'];
const TYPES: Record<string, string[]> = {
  jpg: ['image/jpeg'],
  jpeg: ['image/jpeg'],
  png: ['image/png', 'image/apng'],
  apng: ['image/png', 'image/apng'],
  gif: ['image/gif'],
  webp: ['image/webp'],
  avif: ['image/avif'],
  webm: ['video/webm'],
  mp4: ['video/mp4'],
};

function empty(status: number, extra?: Record<string, string>) {
  return new Response(null, { status, headers: { ...HEADERS, ...extra } });
}

// TLS can terminate before Next. Without reliable public forwarding headers,
// trust only an exact, preconfigured HTTPS site + same-origin browser metadata.
function allowedCaller(headers: Headers, url: URL): boolean {
  const site = headers.get('Sec-Fetch-Site');
  const dest = headers.get('Sec-Fetch-Dest');
  if (site !== null && site !== 'same-origin') return false;
  if (dest !== null && !['empty', 'image', 'video'].includes(dest)) return false;
  const origin = headers.get('Origin');
  const referer = headers.get('Referer');
  if (origin === null && referer === null) return site === 'same-origin';

  const protocol = headers.get('X-Forwarded-Proto') ?? url.protocol.slice(0, -1);
  if (protocol !== 'http' && protocol !== 'https') return false;
  const expected = `${protocol}://${headers.get('Host') ?? url.host}`;
  try {
    const ref = new URL(referer ?? origin!);
    if (ref.username || ref.password || (origin !== null && origin !== ref.origin)) return false;
    if (ref.origin === expected) return true;
    return site === 'same-origin' && ref.protocol === 'https:' && !ref.port && SITE_HOSTS.has(ref.hostname);
  } catch {
    return false;
  }
}

function copyValidators(source: Headers, target: Headers, names: string[]) {
  const hop = connectionTokens(source);
  for (const name of names) {
    const value = source.get(name);
    if (value && value.length <= 512 && !hop.has(name.toLowerCase())) target.set(name, value);
  }
}

// A negative first offset is a suffix, resolved only against the verified full size.
type ByteRange = { first: number; last: number };

function parseRange(value: string): ByteRange | null {
  const match = /^bytes=(\d{0,16})-(\d{0,16})$/i.exec(value);
  if (!match) return null;
  const first = +match[1];
  const last = +match[2];
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last)) return null;
  if (!match[1]) return last > 0 ? { first: -last, last: Infinity } : null;
  if (!match[2]) return { first, last: Infinity };
  return last >= first ? { first, last } : null;
}

function mediaHeaders(upstream: Response, path: string, range: ByteRange | null): Headers | null {
  const { status, headers: source } = upstream;
  const headers = new Headers(HEADERS);
  copyValidators(source, headers, ['ETag', 'Last-Modified', 'Accept-Ranges']);
  if (status === 304) return headers;
  // Never turn a small seek into an unrequested full download, or vice versa.
  if (status !== (range ? 206 : 200)) return null;
  const type = source.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
  if (!type || !TYPES[path.slice(path.lastIndexOf('.') + 1)]?.includes(type)) return null;
  if ((source.get('Content-Encoding') ?? 'identity').toLowerCase() !== 'identity') return null;
  headers.set('Content-Type', type);

  const size = source.get('Content-Length');
  if (size !== null && (!/^\d+$/.test(size) || !Number.isSafeInteger(+size) || +size <= 0)) return null;
  if (size !== null) headers.set('Content-Length', size);
  const interval = source.get('Content-Range');
  if (!range) return interval === null ? headers : null;
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(interval ?? '');
  if (!match) return null;
  const total = +match[3];
  if (!Number.isSafeInteger(total)) return null;
  const first = range.first < 0 ? Math.max(0, total + range.first) : range.first;
  const last = Math.min(range.last, total - 1);
  if (last < first || first !== +match[1] || last !== +match[2]) return null;
  if (size !== null && +size !== last - first + 1) return null;
  headers.set('Content-Length', String(last - first + 1));
  headers.set('Content-Range', match[0]);
  return headers;
}

// Account both directions before reading. The first grant also covers the control
// exchange and some read-ahead. No refund on cancellation, but never hold a file-sized grant.
const CONTROL_BYTES = 32 * 1024;
const READ_BYTES = 64 * 1024;
const GRANT_BYTES = 256 * 1024;
type Reserve = (bytes: number) => boolean | Promise<boolean>;

function openReader(body: ReadableStream<Uint8Array>) {
  try {
    const reader = body.getReader({ mode: 'byob' });
    return {
      floor: 1,
      closed: reader.closed,
      read: (limit: number) => reader.read(new Uint8Array(limit)),
      cancel: () => reader.cancel(),
    };
  } catch {
    // A framework wrapper can expose a default stream instead of a byte stream.
    // Leave room for a whole Node chunk and never forward an oversized one.
    const reader = body.getReader();
    return { floor: READ_BYTES, closed: reader.closed, read: () => reader.read(), cancel: () => reader.cancel() };
  }
}

function meteredStream(
  body: ReadableStream<Uint8Array>,
  headers: Headers,
  signal: AbortSignal,
  abort: AbortController,
  monthEnd: number,
  reserve: Reserve,
) {
  const length = Number(headers.get('Content-Length')) || Infinity;
  const range = headers.get('Content-Range');
  const fromStart = !range || /^bytes 0+-/i.test(range);
  const reader = openReader(body);
  let paid = READ_BYTES;
  let sent = 0;
  // For lengthless responses the last chunk can exhaust a grant and close the
  // stream. Reading EOF must not require another reservation.
  let ended = false;
  void reader.closed.then(
    () => {
      ended = true;
    },
    () => {
      /* pull propagates stream errors */
    },
  );
  const stop = () => abort.abort();
  // A busy event loop can deliver a read before its already-due timeout callback.
  const expired = () => signal.aborted || Date.now() >= monthEnd;
  const idle = setTimeout(stop, 30_000).unref();
  let onAbort: () => void;
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        onAbort = () => {
          clearTimeout(idle);
          void reader.cancel().catch(() => {});
          controller.error(new Error('Media transfer interrupted'));
        };
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      },
      async pull(controller) {
        try {
          if (expired()) return stop();
          if (!ended && paid < length && paid - sent < reader.floor) {
            const grant = Math.min(GRANT_BYTES, length - paid);
            if (!(await reserve(2 * grant)) || expired()) return stop();
            paid += grant;
          }
          // At the declared end only check EOF; no further grant for a complete file.
          const { value, done } = await reader.read(Math.max(1, Math.min(READ_BYTES, paid - sent)));
          if (expired()) return stop();
          if (done) {
            if (!sent || (length !== Infinity && sent !== length)) return stop();
            clearTimeout(idle);
            signal.removeEventListener('abort', onAbort);
            controller.close();
            return;
          }
          // Reject even a mislabelled challenge page without delaying the first chunk.
          // Arbitrary seek offsets are binary slices, not file signatures.
          if (!sent && fromStart && /^\s*</.test(new TextDecoder().decode(value.subarray(0, 64)))) return stop();
          sent += value.byteLength;
          if (!value.byteLength || sent > paid || sent > length) return stop();
          idle.refresh();
          controller.enqueue(value);
        } catch {
          // Headers have gone out: fail the stream rather than ending a truncated file successfully.
          stop();
        }
      },
      cancel: stop,
    },
    { highWaterMark: 0 },
  );
}

/** One uncached, anonymous hop to a fixed public object; never a caller-supplied URL. */
export async function relayMedia(request: Request): Promise<Response> {
  const { method, headers } = request;
  if (method !== 'GET' && method !== 'HEAD') return empty(405, { Allow: 'GET, HEAD' });
  const url = new URL(request.url);
  const path = url.pathname.slice(PREFIX.length);
  if (request.url !== url.origin + PREFIX + path || !isRelayMediaPath(path)) return empty(404);
  if (!allowedCaller(headers, url)) return empty(403);
  return streamMedia(request, path, reserveMediaBytes);
}

/** Caller provenance is transport-specific. Both relays use the same origin, byte
 * validation and pre-debits, including grants issued after the response starts. */
export async function streamMedia(request: Request, path: string, reserve: Reserve): Promise<Response> {
  const { method, headers } = request;
  if (method !== 'GET' && method !== 'HEAD') return empty(405, { Allow: 'GET, HEAD' });
  if (!isRelayMediaPath(path)) return empty(404);
  const raw = headers.get('Range');
  const range = raw === null ? null : parseRange(raw);
  if (raw !== null && !range) return empty(416);
  const wait = takeMedia(clientAddress(headers));
  if (wait) return empty(429, { 'Retry-After': String(wait) });
  if (request.signal.aborted) return empty(499);

  // Do not carry an unused grant through Shanghai midnight into a fresh month.
  const monthEnd = mediaMonthEnd(Date.now());
  try {
    const cost = CONTROL_BYTES + (method === 'HEAD' ? 0 : 2 * READ_BYTES);
    if (!(await reserve(cost))) return empty(429, { 'X-Media-Quota': 'exhausted' });
  } catch {
    return empty(503);
  }
  if (request.signal.aborted) return empty(499);
  const outgoing = new Headers({ 'Accept-Encoding': 'identity' });
  if (raw !== null) outgoing.set('Range', raw);
  copyValidators(headers, outgoing, CONDITIONS);
  const abort = new AbortController();
  const lifetime = Math.min(15 * 60_000, monthEnd - Date.now());
  if (lifetime <= 0) return empty(503);
  const signal = AbortSignal.any([request.signal, abort.signal, AbortSignal.timeout(lifetime)]);
  const deadline = setTimeout(() => abort.abort(), 20_000);
  let upstream: Response;
  try {
    upstream = await fetch(CDN + path, {
      method,
      signal,
      headers: outgoing,
      credentials: 'omit',
      redirect: 'manual',
      cache: 'no-store',
    });
  } catch {
    return empty(request.signal.aborted ? 499 : signal.aborted ? 504 : 502);
  } finally {
    clearTimeout(deadline);
  }

  const { status, body } = upstream;
  const discard = (response: Response) => {
    void body?.cancel().catch(() => {});
    return response;
  };
  if (signal.aborted) return discard(empty(request.signal.aborted ? 499 : 504));
  if (upstream.redirected) return discard(empty(502));
  if (status === 304 && !outgoing.has('If-None-Match') && !outgoing.has('If-Modified-Since'))
    return discard(empty(502));
  if (status === 416) {
    const match = /^bytes \*\/(\d+)$/i.exec(upstream.headers.get('Content-Range') ?? '');
    if (!range || !match || !Number.isSafeInteger(+match[1]) || (+match[1] > 0 && range.first < +match[1]))
      return discard(empty(502));
    const error = empty(416, { 'Content-Range': match[0] });
    copyValidators(upstream.headers, error.headers, ['Accept-Ranges']);
    return discard(error);
  }
  if (status >= 400) {
    const retry = upstream.headers.get('Retry-After');
    return discard(empty(status, retry && /^\d{1,6}$/.test(retry) ? { 'Retry-After': retry } : undefined));
  }
  const responseHeaders = mediaHeaders(upstream, path, range);
  if (!responseHeaders) return discard(empty(502));
  // The hop itself stays uncached. Only a public original with explicit freshness
  // may be reused by the requesting browser, never by a shared proxy.
  if (
    method === 'GET' &&
    (status === 200 || status === 206) &&
    !upstream.headers.has('Set-Cookie') &&
    isPublicOriginalImage(CDN + path)
  ) {
    const policy = upstream.headers.get('Cache-Control') ?? '';
    const age = originalMaxAge(policy);
    if (age && isPublicCacheControl(policy) && !connectionTokens(upstream.headers).has('cache-control')) {
      responseHeaders.set('Cache-Control', `private, max-age=${age}, no-transform`);
      copyValidators(upstream.headers, responseHeaders, ['Age', 'Date']);
    }
  }
  const init = { status, headers: responseHeaders };
  if (method === 'HEAD' || status === 304) return discard(new Response(null, init));
  if (!body || body.locked) return discard(empty(502));
  return new Response(meteredStream(body, responseHeaders, signal, abort, monthEnd, reserve), init);
}

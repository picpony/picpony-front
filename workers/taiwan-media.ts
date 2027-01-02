import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import { Writable } from 'node:stream';
import { SITE_HOSTS } from '@/lib/constants';
import { validTrafficPatch } from '@/lib/mediaControl';
import type { createMediaQuota } from '@/lib/mediaQuota.server';
import { streamMedia } from '@/lib/mediaRelay.server';
import { isRelayMediaPath } from '@/lib/mediaRoute';
import { SANDBOX_HEADERS } from '@/lib/routeResponse.server';
import { TRAFFIC_PATH } from '@/lib/taiwanMedia.server';

type Quota = ReturnType<typeof createMediaQuota>;
const ALLOWED = ['range', 'if-range', 'if-match', 'if-none-match', 'if-modified-since', 'if-unmodified-since'];
const METHODS = 'GET, HEAD, OPTIONS';

function trustedSite(value: string, originOnly: boolean) {
  try {
    const url = new URL(value);
    if (url.username || url.password || (originOnly && url.origin !== value)) return false;
    if (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
      return url.protocol === 'http:' || url.protocol === 'https:';
    return url.protocol === 'https:' && !url.port && SITE_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

/** Like the Worker, allow a referrer-less native media load, never a bad Origin. */
function allowedCaller(headers: IncomingMessage['headers']) {
  const { origin, referer } = headers;
  const dest = headers['sec-fetch-dest'];
  const media = dest === 'image' || dest === 'video';
  if (origin === undefined && referer === undefined)
    return media && (!headers['sec-fetch-mode'] || headers['sec-fetch-mode'] === 'no-cors');
  if (!media && dest !== undefined && dest !== 'empty') return false;
  if (origin !== undefined && !trustedSite(origin, true)) return false;
  if (referer !== undefined && !trustedSite(referer, false)) return false;
  return !origin || !referer || new URL(referer).origin === origin;
}

function empty(status: number) {
  return new Response(null, { status, headers: SANDBOX_HEADERS });
}

async function control(req: IncomingMessage, quota: Quota, expected: Buffer) {
  const auth = Buffer.from(req.headers.authorization ?? '');
  if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) return empty(403);
  if (req.method !== 'GET' && req.method !== 'PUT') return empty(405);
  let row;
  if (req.method === 'PUT') {
    const size = Number(req.headers['content-length']);
    if (req.headers['content-type'] !== 'application/json' || !(size > 0 && size <= 1024)) return empty(400);
    let body = '';
    req.setEncoding('utf8');
    for await (const chunk of req) body += chunk;
    try {
      const patch = JSON.parse(body);
      if (!validTrafficPatch(patch)) return empty(400);
      row = quota.update({ ...patch, method: null });
      if (!row) return empty(409);
    } catch (error) {
      if (error instanceof SyntaxError || error instanceof RangeError) return empty(400);
      throw error;
    }
  } else {
    row = quota.snapshot();
  }
  const { usedBytes, limitBytes, version, untilMs } = row;
  return Response.json({ usedBytes, limitBytes, version, untilMs }, { headers: SANDBOX_HEADERS });
}

async function media(req: IncomingMessage, quota: Quota, signal: AbortSignal) {
  const { url, method, headers } = req;
  if (!url || !isRelayMediaPath(url)) return empty(404);
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') return empty(405);
  if (!allowedCaller(headers)) return empty(403);
  let response;
  if (method === 'OPTIONS') {
    const requested = headers['access-control-request-method'];
    const names = String(headers['access-control-request-headers'] ?? '').toLowerCase();
    if (
      !headers.origin ||
      (requested !== 'GET' && requested !== 'HEAD') ||
      (names && !names.split(',').every((name) => ALLOWED.includes(name.trim())))
    )
      return empty(403);
    response = empty(204);
    response.headers.set('Access-Control-Allow-Methods', METHODS);
    response.headers.set('Access-Control-Allow-Headers', ALLOWED.join(', '));
    response.headers.set('Access-Control-Max-Age', '600');
  } else {
    // Only trust the client address replaced by the local TLS terminator.
    const peer = req.socket.remoteAddress;
    const ip = peer === '127.0.0.1' || peer === '::1' ? (req.headers['x-real-ip'] ?? peer) : peer;
    const incoming = new Headers();
    if (ip) incoming.set('X-Real-IP', String(ip));
    for (const name of ALLOWED) {
      const value = headers[name];
      if (typeof value === 'string') incoming.set(name, value);
    }
    const request = new Request('http://localhost' + url, { method, headers: incoming, signal });
    response = await streamMedia(request, url, quota.reserve);
  }
  response.headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
  // A public, browser-cacheable original can serve both the image and a CORS Save.
  const reusable = response.headers.get('Cache-Control')?.startsWith('private, max-age=');
  if (!reusable) response.headers.set('Vary', 'Origin, Referer, Sec-Fetch-Dest, Sec-Fetch-Mode');
  const origin = reusable ? '*' : headers.origin;
  if (origin) {
    response.headers.set('Access-Control-Allow-Origin', origin);
    response.headers.set(
      'Access-Control-Expose-Headers',
      'Accept-Ranges, Content-Range, ETag, Retry-After, X-Media-Quota, Age, Date',
    );
  }
  return response;
}

/** One private HTTP listener behind the HTTPS ingress. No media buffering on disk. */
export function createRemoteMediaRelay(quota: Quota, token: string) {
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid traffic control token');
  const expected = Buffer.from(`Bearer ${token}`);
  const server = createServer({ headersTimeout: 10_000, requestTimeout: 15_000 }, async (req, res) => {
    const abort = new AbortController();
    res.once('close', () => abort.abort());
    try {
      const response =
        req.url === TRAFFIC_PATH ? await control(req, quota, expected) : await media(req, quota, abort.signal);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body) await response.body.pipeTo(Writable.toWeb(res));
      else res.end();
    } catch {
      if (res.headersSent) res.destroy();
      else res.writeHead(503, SANDBOX_HEADERS).end();
    }
  });
  server.maxConnections = 32;
  server.setTimeout(35_000);
  return server;
}

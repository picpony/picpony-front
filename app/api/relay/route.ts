import { beforeGallery, relayFailure } from '@/lib/galleryGate.server';
import type { NextRequest } from 'next/server';
import { PICPONY_RELAY_UPSTREAM, SITE_ORIGIN } from '@/lib/constants';
import { forwardableResponseHeaders } from '@/lib/proxyHeaders';
import { clientAddress, createRateLimiter, rateLimited } from '@/lib/rateLimit.server';
import { isNullBodyStatus, SANDBOX_HEADERS, sandboxJsonError } from '@/lib/routeResponse.server';

/**
 * Server-side hop for the `picpony_api` request line (`/api/relay`).
 *
 * The relay at `cdn.picpony.top/relay` enforces an `Origin` allowlist of `picpony.top`
 * and `www.picpony.top` and answers everything else 403, so the browser cannot use that
 * line from this app's origin at all — and a line the administrator can force site-wide
 * has to be reachable. This handler is that reachability: it forwards from the server,
 * where the `Origin` is ours to set.
 *
 * It is **not** a general proxy, and the difference is the whole security argument.
 * The relay takes a `url` parameter, so passing one through unchecked would publish an
 * open URL forwarder on this origin: anything on the server's network, any third party,
 * any credential-bearing internal address. `ALLOWED_HOSTS` and `ALLOWED_PATH` are what
 * keep it to the one job it exists for. No user authentication is required — the relay
 * wants none, and the data behind it is Derpibooru's public API — but the target is not
 * negotiable.
 *
 * `GET` and `HEAD` only: the relay is a read path (writes never travel a line at all —
 * `applyApiLineToWrite` in `lib/route.ts`).
 */

/** The two names Derpibooru answers on, and nothing else. */
const ALLOWED_HOSTS = new Set(['derpibooru.org', 'trixiebooru.org']);
/** And only its API. */
const ALLOWED_PATH = '/api/';
/* Long enough for a slow upstream on a bad link, short enough that a wedged one cannot
   hold a Node connection indefinitely. Matches the /api/v1 proxy. */
const RELAY_TIMEOUT_MS = 30_000;
/** `xp_user` is the relay's per-user accounting label. Bounded, because it is unauthenticated. */
const XP_USER_MAX = 64;
const XP_USER_OK = /^[\w.-]+$/;

/* What this hop refuses beyond the shared hop-by-hop set (`lib/proxyHeaders.ts`): our server's
   Origin echoed back by the relay — re-emitting it would describe a cross-origin exchange the
   browser is not making. */
const EXTRA_SKIPPED_HEADERS: ReadonlySet<string> = new Set([
  'access-control-allow-origin',
  'access-control-allow-credentials',
  'vary',
  'x-picpony-relay',
  'x-picpony-gallery-stop',
  'x-picpony-transport',
]);

/**
 * Review P1-F11: an anonymous forwarder from this server's address needs a ceiling. Generous — a
 * gallery page is dozens of reads, and a NAT puts many visitors behind one address — so it only
 * stops volume. 429 is a rate limit to `proxyFetch`, never a retry trigger.
 */
const takeRelay = createRateLimiter({ limit: 600, windowMs: 60_000 });

function badRequest(message: string): Response {
  return sandboxJsonError(400, 'BAD_REQUEST', message);
}

async function relay(request: NextRequest): Promise<Response> {
  const raw = request.nextUrl.searchParams.get('url');
  if (!raw) return badRequest('缺少 url 参数');

  let target: URL;
  try {
    target = new URL(raw);
  } catch {
    return badRequest('url 参数不是合法地址');
  }
  /* Host, protocol, port, credentials **and path** all have to be right. The host check
     alone is not enough: nothing else restricts the path and upstream headers — including
     `content-type` — are copied through, so a bare `?url=https://derpibooru.org/` would
     serve third-party HTML *from this origin*, on an unauthenticated GET, in the origin
     that holds the session token. Credentials are rejected rather than stripped,
     matching `validThirdPartyOrigin` in `lib/route.ts`. */
  if (
    target.protocol !== 'https:' ||
    !ALLOWED_HOSTS.has(target.hostname) ||
    target.port !== '' ||
    target.username !== '' ||
    target.password !== '' ||
    !target.pathname.startsWith(ALLOWED_PATH)
  ) {
    return badRequest('url 参数不在允许的范围内');
  }

  const wait = takeRelay(clientAddress(request.headers));
  if (wait) return rateLimited(wait);

  const paused = await beforeGallery(request.headers);
  if (paused) return paused;
  const upstream = new URL(PICPONY_RELAY_UPSTREAM);
  upstream.searchParams.set('url', target.toString());
  const xpUser = request.nextUrl.searchParams.get('xp_user');
  if (xpUser && xpUser.length <= XP_USER_MAX && XP_USER_OK.test(xpUser)) {
    upstream.searchParams.set('xp_user', xpUser);
  }

  let response: Response;
  try {
    response = await fetch(upstream, {
      /* Bounded — and this route needs it more than the /api/v1 proxy: `picpony_api`
         is the *default* line and `proxyFetch` retries it three times in place, so a
         wedged upstream holds three Node connections per client request for the
         platform's socket lifetime. */
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(RELAY_TIMEOUT_MS)]),
      method: request.method,
      headers: {
        /* The allowlist the relay checks. Also the reason this handler exists. */
        Origin: SITE_ORIGIN,
        Referer: `${SITE_ORIGIN}/`,
        Accept: 'application/json',
        'User-Agent': request.headers.get('user-agent') ?? 'PicPony/1.0',
      },
      redirect: 'manual',
      cache: 'no-store',
    });
  } catch {
    /* A dead line, reported as one. `proxyFetch` treats 502 as a retryable transient
       failure, matching what it would have concluded from a network throw. */
    return sandboxJsonError(502, 'RELAY_UNAVAILABLE', 'PicPony API 线路不可用', {
      'X-PicPony-Transport': 'unavailable',
    });
  }

  /* A redirect is not passed on: the browser's own fetch would follow it straight to
     `cdn.picpony.top`, whose `Origin` check is the entire reason this handler exists —
     a 403 with no CORS headers, the line reading as dead for an obscure reason.
     Reported as a bad upstream instead, which `proxyFetch` treats as a retryable
     transient failure. */
  const blocked = await relayFailure(response);
  if (blocked) return blocked;
  if (response.status >= 300 && response.status < 400) {
    void response.body?.cancel().catch(() => {});
    return sandboxJsonError(502, 'RELAY_REDIRECT', 'PicPony API 线路返回了重定向');
  }

  /* Even /api/ can answer an HTML error or challenge page. Serving that document from our
     origin would grant upstream scripts access to localStorage. Only JSON is a relay answer;
     the body-less HEAD/204/205 cases do not carry executable content. */
  const mediaType = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  if (
    request.method !== 'HEAD' &&
    !isNullBodyStatus(response.status) &&
    mediaType !== 'application/json' &&
    !/^application\/[\w.+-]+\+json$/.test(mediaType ?? '')
  ) {
    void response.body?.cancel().catch(() => {});
    /* A client error is an answer, not a dead line. Derpibooru answers a deleted picture or a
       missing account with a plain-text 404, and as a 502 it reached the screen as a failing
       line offering 重试, never as 不存在. Its status passes through; its body never does. */
    if (response.status >= 400 && response.status < 500) {
      return sandboxJsonError(response.status, 'UPSTREAM_ERROR', `Derpibooru 返回 ${response.status}`);
    }
    return sandboxJsonError(502, 'INVALID_UPSTREAM_RESPONSE', 'PicPony API 线路返回了非 JSON 内容');
  }

  const headers = forwardableResponseHeaders(response.headers, EXTRA_SKIPPED_HEADERS);
  for (const [key, value] of Object.entries(SANDBOX_HEADERS)) {
    headers.set(key, value);
  }

  const nullBody = request.method === 'HEAD' || isNullBodyStatus(response.status);
  if (nullBody && response.body) {
    void response.body.cancel().catch(() => {});
  }

  return new Response(nullBody ? null : response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export const dynamic = 'force-dynamic';

export const GET = relay;
export const HEAD = relay;

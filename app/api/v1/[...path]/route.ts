import type { NextRequest } from 'next/server';
import { revalidateTag } from 'next/cache';
import {
  BLOCK_FILTERS_CACHE_TAG,
  PUBLIC_BLACKLIST_CACHE_TAG,
  clearBlockFiltersMemo,
  clearPublicBlacklistMemo,
} from '@/lib/blockFilters.server';
import { COOKIE_KEYS, SITE_STATUS_CACHE_TAG } from '@/lib/constants';
import { ADMIN_ROUTES, mediaPolicyResponse, splitMediaControl } from '@/lib/mediaControl.server';
import type { MediaControlPatch } from '@/lib/mediaControl';
import { MODEL_PROXY_TIMEOUT_MS } from '@/lib/modelTimeout';
import {
  clientAddressHeaders,
  forwardableResponseHeaders,
  mergeVary,
  resolveProxyCacheControl,
} from '@/lib/proxyHeaders';
import { isNullBodyStatus, SANDBOX_CSP, SANDBOX_HEADERS, sandboxJsonError } from '@/lib/routeResponse.server';
import { invalidateTeamRoster } from '@/lib/team.server';
import { upstreamOrigin } from '@/lib/upstream.server';

/**
 * Reverse proxy for the PicPony Rust backend (`/api/v1`, api.picpony.top).
 *
 * Same-origin on purpose: the backend binds a session to an `HttpOnly` `auth_bind` cookie it sets
 * on login, and sends no CORS headers, so the browser must reach it as this origin.
 *
 * The backend sets `auth_bind=...; HttpOnly; SameSite=Lax; Secure` (on an https public base), and
 * a browser silently discards a `Secure` cookie when the page origin is not a secure context —
 * over plain HTTP (a LAN address from a phone) every write would then fail its session binding.
 * So: when the request did not reach us over HTTPS, drop `Secure` on the way back out. Over
 * HTTPS every header passes through untouched.
 */

// The same server-controlled staging/fixture origin used by the server readers. Never a
// request parameter: the public proxy still has one fixed backend and one fixed API path.
const UPSTREAM_ORIGIN = upstreamOrigin();
const UPSTREAM_PATH = '/api/v1';

/**
 * Upstream timeout. Generous by design, unlike `lib/bootstrap.server.ts`'s 1500ms: that one
 * bounds a *document* every visitor pays for; this bounds a request the client is
 * explicitly waiting on, where the guarded failure is a connection that never closes.
 * The backend's observed latency is ~9s under load, so anything much under 20s would
 * turn a slow answer into an upstream timeout.
 */
const UPSTREAM_TIMEOUT_MS = 30_000;
const MODEL_BENCHMARK_PATH = /^\/admin\/assistant\/models\/[^/]+\/benchmarks$/;
/** The server allows 90s for Derpibooru to fetch and process the staged image. */
const PUBLISH_TIMEOUT_MS = 105_000;
const DICTIONARY_DOWNLOAD = /^\/editor\/dictionary\/exports\/(?:translated|[^/]+\/download)$/;
const EXPORT_IDLE_MS = 60_000;

/** Allow the backend to report its own timeouts without extending unrelated requests. */
function responseTimeout(method: string, path: string) {
  if (method !== 'POST') return UPSTREAM_TIMEOUT_MS;
  if (path === '/semantic-searches' || path === '/me/auto-tags' || MODEL_BENCHMARK_PATH.test(path))
    return MODEL_PROXY_TIMEOUT_MS;
  if (path === '/translations') return 40_000;
  if (path === '/admin/translation/test') return 75_000;
  if (path === '/me/derpi/images') return PUBLISH_TIMEOUT_MS;
  return UPSTREAM_TIMEOUT_MS;
}

/**
 * A request **body** is not bounded by `UPSTREAM_TIMEOUT_MS` (review P1-F1). The backend answers only
 * after the whole multipart has arrived, so a single 30s budget for body + answer meant a 50MB
 * upload (`POST /me/uploads/works`) needed ≥ 13.3 Mbit/s of upstream bandwidth, and every slower phone saw a
 * 502 that read as an outage. Instead:
 *
 * - while the body is streaming, it must make progress: no chunk for `BODY_IDLE_MS` aborts;
 * - once it has been sent, the answer gets the usual `UPSTREAM_TIMEOUT_MS`;
 * - and the whole exchange is capped at `BODY_TOTAL_MS`, so a trickle cannot hold a connection
 *   forever (Node's own `server.requestTimeout`, 300s by default, may end it sooner).
 */
const BODY_IDLE_MS = 30_000;
const BODY_TOTAL_MS = 15 * 60_000;
/** The abort reason a stalled body carries, so the answer can tell it from a dead upstream. */
const BODY_STALLED = 'request body stalled';

/**
 * Bodies up to this size (every JSON write) are read whole and forwarded with a `Content-Length`.
 * A streamed body goes upstream as `Transfer-Encoding: chunked`, which the WAF in front of the
 * backend (宝塔「拦截分块请求」) blocks outright — and then bans the visitor's address it reads
 * from `X-Forwarded-For`. Multipart uploads and anything declared larger keep streaming (see
 * `BODY_IDLE_MS`) and carry the client's declared `Content-Length` upstream instead.
 */
const BUFFERED_BODY_MAX = 1024 * 1024;
/** Assistant multimodal turns carry up to 4 compressed base64 images (backend limit 6 MiB);
 *  buffer it whole with an explicit Content-Length so WAFs never block it as chunked JSON. */
const ASSISTANT_CHAT_BODY_MAX = 6 * 1024 * 1024;
const ASSISTANT_CHAT_PATH = /^\/me\/assistant\/conversations\/[^/]+\/turns$/;
const BODY_TOO_LARGE = 'request body too large';

/** Accepted mutations affecting the public bootstrap or semantic search settings. */
const STATUS_RESOURCES = new Set([
  '/admin/routing-policy',
  '/admin/route-scheduler',
  '/admin/api-route-policy',
  '/admin/maintenance',
  '/admin/translation',
  '/admin/semantic-search',
  '/admin/assistant/semantic-search-config',
]);
/** Only model/provider records, never their catalog discovery or benchmark actions. */
const MODEL_RESOURCE = /^\/admin\/assistant\/(?:models|providers)(?:\/[^/]+)?$/;

/** Hop-by-hop headers, plus ones `fetch` must recompute for the new request. */
const SKIP_REQUEST_HEADERS = new Set([
  'host',
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'content-length',
  // fetch negotiates and transparently decodes its own encoding.
  'accept-encoding',
]);

/** Preference cookies stay in Next. PonyGuard state only travels on the POSTs that use it,
 * so a logged-out browser does not turn every anonymous media read into a private request. */
const APP_COOKIES = new Set<string>(Object.values(COOKIE_KEYS));

function backendCookies(header: string, method: string, suffix: string): string {
  const auth = method === 'POST' && suffix.startsWith('/auth/');
  const device =
    auth && (suffix === '/auth/session' || suffix === '/auth/challenges' || suffix.startsWith('/auth/challenges/'));
  const challenge = auth || (method === 'POST' && suffix === '/search/feedback');
  return header
    .split(';')
    .map((part) => part.trim())
    .filter((part) => {
      const name = part.split('=', 1)[0].trim();
      if (name === 'picpony_device') return device;
      if (name === 'picpony_challenge') return challenge;
      return name && !APP_COOKIES.has(name);
    })
    .join('; ');
}

/** True when the *browser* spoke HTTPS, honouring a proxy in front of us. */
function isSecureRequest(request: NextRequest): boolean {
  const forwarded = request.headers.get('x-forwarded-proto');
  if (forwarded) {
    return forwarded.split(',')[0].trim().toLowerCase() === 'https';
  }
  return request.nextUrl.protocol === 'https:';
}

function downgradeCookie(cookie: string): string {
  return (
    cookie
      .replace(/;\s*Secure\b/gi, '')
      // `SameSite=None` is only honoured on Secure cookies, so leaving it would lose
      // the cookie to a different rule; Lax is the safe equivalent for this
      // same-origin flow.
      .replace(/;\s*SameSite\s*=\s*None\b/gi, '; SameSite=Lax')
  );
}

/**
 * The incoming body, re-streamed so its pace can be watched: aborts `controller` when no chunk
 * arrives for `BODY_IDLE_MS`, and once the last chunk is through, gives the upstream
 * `answerMs` to answer. `done()` clears whichever timer is pending.
 */
function pacedBody(body: ReadableStream<Uint8Array>, controller: AbortController, answerMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = (ms: number, reason: string) => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(new DOMException(reason, 'TimeoutError')), ms);
  };
  arm(BODY_IDLE_MS, BODY_STALLED);
  const stream = body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, sink) {
        arm(BODY_IDLE_MS, BODY_STALLED);
        sink.enqueue(chunk);
      },
      flush() {
        arm(answerMs, 'upstream did not answer');
      },
    }),
  );
  return { stream, done: () => clearTimeout(timer) };
}

/** A large export can take minutes. Respect backpressure and fail a stalled stream
 * rather than letting a partial file look complete. */
function pacedExport(body: ReadableStream<Uint8Array>, signal: AbortSignal, upstream: AbortController) {
  const reader = body.getReader();
  // Errors can arrive between pulls while the client is still draining the last chunk.
  void reader.closed.catch((error) => upstream.abort(error));
  const timer = setTimeout(
    () => upstream.abort(new DOMException('export stalled', 'TimeoutError')),
    EXPORT_IDLE_MS,
  ).unref();
  let onAbort: () => void;
  const finish = () => {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
    reader.releaseLock();
  };
  return new ReadableStream<Uint8Array>(
    {
      start(sink) {
        onAbort = () => {
          sink.error(signal.reason);
          void reader.cancel(signal.reason).catch(() => {});
          finish();
        };
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      },
      async pull(sink) {
        const { done, value } = await reader.read();
        if (signal.aborted) return;
        if (done) {
          finish();
          sink.close();
        } else {
          if (value.byteLength) timer.refresh();
          sink.enqueue(value);
        }
      },
      cancel: (reason) => upstream.abort(reason),
    },
    { highWaterMark: 0 },
  );
}

/**
 * How the body goes upstream (see `BUFFERED_BODY_MAX`):
 * - `buffer`: a declared small length — read whole, sent with a `Content-Length`;
 * - `probe`: no declared length on a JSON, form or text body. A browser always declares one for a JSON
 *   write, but a hop in front of this server (a LAN reverse proxy, a tunnel, HTTP/2 without
 *   `content-length`) can deliver it chunked, and forwarding that as-is is exactly the request the
 *   WAF blocks and bans the visitor for (`POST /images/comment-counts`, 2026-10-24). So it is read
 *   up to the cap: whole if it fits, otherwise streamed on from where the read stopped;
 * - `stream`: multipart, a declared length over the cap (streamed with that length), or an
 *   undeclared body of any other type.
 */
function bodyMode(request: NextRequest, maxBytes: number): 'buffer' | 'probe' | 'stream' {
  const type = request.headers.get('content-type')?.toLowerCase() ?? '';
  const declared = request.headers.get('content-length');
  if (type.startsWith('multipart/')) return 'stream';
  if (declared !== null && /^\d+$/.test(declared)) {
    return Number(declared) <= maxBytes ? 'buffer' : 'stream';
  }
  /* Undeclared: probe the API's own small bodies only. Anything else (a raw upload) keeps
     streaming under the pace rule, as before. */
  return /^(application\/(json|x-www-form-urlencoded)|text\/)/.test(type) ? 'probe' : 'stream';
}

/** What a probing read found: the whole body, or the start of one too large to hold. */
type ProbedBody = { kind: 'whole'; body: ArrayBuffer } | { kind: 'overflow'; body: ReadableStream<Uint8Array> };

/**
 * Reads a small body whole, under the same pace rule as `pacedBody`: no chunk for `BODY_IDLE_MS`
 * aborts with `BODY_STALLED`. Past `maxBytes` it throws `BODY_TOO_LARGE`.
 */
async function readBounded(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  maxBytes: number,
): Promise<ArrayBuffer> {
  const read = await readUpTo(body, signal, false, maxBytes);
  if (read.kind !== 'whole') throw new DOMException(BODY_TOO_LARGE, 'QuotaExceededError');
  return read.body;
}

/**
 * `readBounded`, except that with `overflow` a body past the cap is not an error: the chunks read
 * so far and the rest of the stream are handed back as one stream, to be forwarded as is.
 */
async function readUpTo(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  overflow: boolean,
  maxBytes: number,
): Promise<ProbedBody> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onAbort = () => void reader.cancel(signal.reason).catch(() => {});
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    for (;;) {
      const stalled = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new DOMException(BODY_STALLED, 'TimeoutError')), BODY_IDLE_MS);
      });
      const { done, value } = await Promise.race([reader.read(), stalled]).finally(() => clearTimeout(timer));
      if (done) break;
      total += value.byteLength;
      chunks.push(value);
      if (total > maxBytes) {
        if (!overflow) throw new DOMException(BODY_TOO_LARGE, 'QuotaExceededError');
        signal.removeEventListener('abort', onAbort);
        clearTimeout(timer);
        const head = chunks.splice(0);
        return {
          kind: 'overflow',
          body: new ReadableStream<Uint8Array>({
            pull: async (controller) => {
              const next = head.shift();
              if (next) {
                controller.enqueue(next);
                return;
              }
              const { done: finished, value: chunk } = await reader.read();
              if (finished) controller.close();
              else controller.enqueue(chunk);
            },
            cancel: (reason) => reader.cancel(reason),
          }),
        };
      }
    }
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { kind: 'whole', body: out.buffer as ArrayBuffer };
}

async function proxy(request: NextRequest, context: { params: Promise<{ path: string[] }> }): Promise<Response> {
  const { path } = await context.params;
  /* A decoded catch-all segment must stay a segment. URL normalisation removes dots and
     upstream servers may decode escaped separators again, escaping the /api/v1 namespace. */
  if (path?.some((part) => part === '.' || part === '..' || /[/\\%\u0000-\u001f\u007f]/.test(part))) {
    return sandboxJsonError(400, 'INVALID_PATH', '接口路径无效');
  }
  const suffix = path?.length ? `/${path.map(encodeURIComponent).join('/')}` : '';
  const target = new URL(`${UPSTREAM_PATH}${suffix}`, UPSTREAM_ORIGIN);
  target.search = request.nextUrl.search;

  const headers = new Headers();
  const connectionHeaders = new Set(
    request.headers
      .get('connection')
      ?.toLowerCase()
      .split(',')
      .map((value) => value.trim()) ?? [],
  );
  let hasBackendCookie = false;
  request.headers.forEach((value, key) => {
    if (SKIP_REQUEST_HEADERS.has(key) || connectionHeaders.has(key)) return;
    if (key === 'cookie') {
      const forwarded = backendCookies(value, request.method, suffix);
      if (forwarded) {
        hasBackendCookie = true;
        headers.set(key, forwarded);
      }
      return;
    }
    headers.set(key, value);
  });
  /* The visitor's address, for the backend's per-address limits and logs (`clientAddressHeaders`):
     validated and appended rather than passed through as the client wrote it. The Rust backend
     trusts these headers from peers listed in `PICPONY_TRUSTED_PROXIES`. */
  const address = clientAddressHeaders(request.headers);
  headers.delete('x-forwarded-for');
  headers.delete('x-real-ip');
  if (address.forwardedFor) headers.set('x-forwarded-for', address.forwardedFor);
  if (address.realIp) headers.set('x-real-ip', address.realIp);

  const hasBody = request.method !== 'GET' && request.method !== 'HEAD' && request.body !== null;
  /* A live reply is a stream the client reads as it arrives: the ordinary total timeout would
     cut it at 30s, and a buffered or compressed response would defeat it entirely. Requesting
     `identity` stops upstream proxies from gzip-buffering SSE frames before flushing. */
  const eventStream = request.headers.get('accept')?.toLowerCase().includes('text/event-stream') ?? false;
  if (eventStream) {
    headers.set('accept-encoding', 'identity');
  }

  /* A small body is read whole so it goes upstream with a Content-Length, never chunked
     (see `BUFFERED_BODY_MAX` / `ASSISTANT_CHAT_BODY_MAX`). */
  let buffered: ArrayBuffer | null = null;
  /** A probed body too large to hold: its start plus the rest, streamed on (chunked, unavoidably). */
  let overflowBody: ReadableStream<Uint8Array> | null = null;
  const bufferMax = ASSISTANT_CHAT_PATH.test(suffix) ? ASSISTANT_CHAT_BODY_MAX : BUFFERED_BODY_MAX;
  const mode = hasBody ? bodyMode(request, bufferMax) : 'stream';
  if (hasBody && mode !== 'stream') {
    try {
      if (mode === 'buffer') {
        buffered = await readBounded(request.body!, request.signal, bufferMax);
      } else {
        const probed = await readUpTo(request.body!, request.signal, true, bufferMax);
        if (probed.kind === 'whole') buffered = probed.body;
        else overflowBody = probed.body;
      }
    } catch (error) {
      const message = error instanceof DOMException ? error.message : '';
      if (message === BODY_TOO_LARGE) {
        return sandboxJsonError(413, 'BODY_TOO_LARGE', '请求内容过大');
      }
      if (message === BODY_STALLED) {
        return sandboxJsonError(408, 'BODY_STALLED', '请求中断，请检查网络后重试');
      }
      /* The client went away mid-body; nobody is left to read an answer. */
      return new Response(null, { status: 499, headers: SANDBOX_HEADERS });
    }
  }

  let mediaPatch: MediaControlPatch | undefined;
  if (suffix === ADMIN_ROUTES && request.method === 'PUT' && buffered) {
    const edit = splitMediaControl(buffered);
    if (edit instanceof Response) return edit;
    if (edit) {
      mediaPatch = edit.patch;
      buffered = edit.body;
    }
  }

  /* A streamed upload gets an idle timeout and a separate answer budget. */
  const streamed = hasBody && buffered === null;
  const paceController = streamed ? new AbortController() : null;
  const answerMs = responseTimeout(request.method, suffix);
  const paced = streamed && paceController ? pacedBody(overflowBody ?? request.body!, paceController, answerMs) : null;
  /* A streamed body with a declared length (every browser upload, XHR or fetch with FormData)
     keeps that length upstream, so it is not sent chunked either. Without one it has to be. */
  const declaredLength = request.headers.get('content-length');
  if (streamed && declaredLength !== null && /^\d+$/.test(declaredLength)) {
    headers.set('content-length', declaredLength);
  }
  /* SSE and dictionary downloads share a response-header deadline, not a total deadline. */
  const download = request.method === 'GET' && DICTIONARY_DOWNLOAD.test(suffix);
  const streamController = (eventStream || download) && !paceController ? new AbortController() : null;
  const connectTimer = streamController
    ? setTimeout(
        () => streamController.abort(new DOMException('upstream did not answer', 'TimeoutError')),
        UPSTREAM_TIMEOUT_MS,
      )
    : null;
  const signal = paceController
    ? AbortSignal.any([request.signal, paceController.signal, AbortSignal.timeout(BODY_TOTAL_MS)])
    : streamController
      ? AbortSignal.any([request.signal, streamController.signal])
      : AbortSignal.any([request.signal, AbortSignal.timeout(answerMs)]);
  let upstream: Response;
  try {
    const init: RequestInit & { duplex: 'half' } = {
      method: request.method,
      headers,
      /* Small bodies go whole (fetch sets Content-Length). Uploads stream with backpressure
         instead of buffering an unauthenticated request of unbounded size in Node. */
      body: buffered ?? (paced ? paced.stream : undefined),
      duplex: 'half',
      redirect: 'manual',
      cache: 'no-store',
      signal,
    };
    upstream = await fetch(target, init);
  } catch {
    /* The client's own body stopped arriving while its connection stayed open (review P4-O2): that
       is the visitor's network, not ours, and a 502 read as 「服务暂时不可用」. A 408 is the honest
       status — the request never finished — and `stageUpload` words it as an interrupted upload.
       Nothing reached the backend as a complete request, so nothing happened there. */
    const reason: unknown = paceController?.signal.reason;
    if (reason instanceof DOMException && reason.message === BODY_STALLED) {
      return sandboxJsonError(408, 'BODY_STALLED', '上传中断，请检查网络后重试');
    }
    /* Same shape `app/api/relay/route.ts` returns for the same condition: 502 marks
       an unreachable upstream, matching the network failure this response stands in
       for. A timeout and a refused connection are one answer here — the backend is
       not answering. */
    return sandboxJsonError(502, 'UPSTREAM_UNAVAILABLE', 'PicPony 接口暂时不可用');
  } finally {
    if (connectTimer) clearTimeout(connectTimer);
    paced?.done();
  }

  /* Only a write the backend has actually accepted may invalidate the public search definitions,
     the roster, the public image blacklist or the site status. Expire immediately: showing old rules after a
     successful edit can expose a picture the newly saved rules exclude. */
  if (request.method !== 'GET' && request.method !== 'HEAD' && upstream.ok) {
    const resource = suffix;
    if (
      (request.method === 'POST' && resource === '/admin/team-members') ||
      ((request.method === 'PUT' || request.method === 'DELETE') && /^\/admin\/team-members\/\d+$/.test(resource))
    ) {
      invalidateTeamRoster();
    } else if (resource.startsWith('/admin/filters/block-tags')) {
      revalidateTag(BLOCK_FILTERS_CACHE_TAG, { expire: 0 });
      clearBlockFiltersMemo();
    } else if (resource.startsWith('/admin/image-blocklist/')) {
      revalidateTag(PUBLIC_BLACKLIST_CACHE_TAG, { expire: 0 });
      clearPublicBlacklistMemo();
    } else if (
      STATUS_RESOURCES.has(resource) ||
      MODEL_RESOURCE.test(resource) ||
      resource.startsWith('/admin/seasonal-themes')
    ) {
      revalidateTag(SITE_STATUS_CACHE_TAG, { expire: 0 });
    }
  }

  const secure = isSecureRequest(request);
  /* The shared hop-by-hop rules (`lib/proxyHeaders.ts`); Set-Cookie can repeat, so it is copied
     separately via getSetCookie(). */
  const responseHeaders = forwardableResponseHeaders(upstream.headers);
  const setCookies = upstream.headers.getSetCookie();
  for (const cookie of setCookies) {
    responseHeaders.append('set-cookie', secure ? cookie : downgradeCookie(cookie));
  }
  /* Only reviewed public resources (GET/HEAD, no Authorization, no Set-Cookie, explicit upstream
     `public` Cache-Control without `private`/`no-store`, 200 or 304) may opt into caching:
     anonymous requests keep `public`, while cookie-only browser reads (such as signed-in `<img>`
     tags carrying `auth_bind`) downgrade `public` to `private` so browsers still cache public
     media while shared proxies cannot store credentialed responses. Every other answer stays
     `private, no-store`. */
  const cacheControl = resolveProxyCacheControl({
    method: request.method,
    hasAuthorization: request.headers.has('authorization'),
    hasBackendCookie,
    hasSetCookie: setCookies.length > 0,
    upstreamStatus: upstream.status,
    upstreamCacheControl: upstream.headers.get('cache-control'),
  });
  if (cacheControl) {
    responseHeaders.set('Cache-Control', cacheControl);
    responseHeaders.set('Vary', mergeVary(responseHeaders.get('vary'), 'Authorization', 'Cookie'));
  } else {
    responseHeaders.set('Cache-Control', 'private, no-store');
  }
  responseHeaders.set('X-Content-Type-Options', 'nosniff');
  responseHeaders.set('Content-Security-Policy', SANDBOX_CSP);
  responseHeaders.set('X-Robots-Tag', 'noindex, nofollow');
  if (upstream.headers.get('content-type')?.toLowerCase().includes('text/event-stream')) {
    /* The body is already streamed through; keep proxies from collecting it first. */
    responseHeaders.set('Cache-Control', 'no-cache, no-store, no-transform');
    responseHeaders.set('X-Accel-Buffering', 'no');
    responseHeaders.delete('content-length');
    responseHeaders.delete('content-encoding');
  }

  const nullBody = request.method === 'HEAD' || isNullBodyStatus(upstream.status);
  if (upstream.status === 200 && !upstream.redirected) {
    const policyRead = request.method === 'GET' && suffix === '/routing-policy';
    const adminRead = request.method === 'GET' && suffix === ADMIN_ROUTES && headers.has('authorization');
    if (policyRead || adminRead || mediaPatch) {
      return mediaPolicyResponse(upstream, responseHeaders, !policyRead, mediaPatch);
    }
  }
  if (nullBody && upstream.body) {
    void upstream.body.cancel().catch(() => {});
  }

  const body = nullBody ? null : upstream.body;
  return new Response(download && streamController && body ? pacedExport(body, signal, streamController) : body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
}

export const dynamic = 'force-dynamic';

export const GET = proxy;
export const HEAD = proxy;
export const POST = proxy;
export const PUT = proxy;
export const PATCH = proxy;
export const DELETE = proxy;
export const OPTIONS = proxy;

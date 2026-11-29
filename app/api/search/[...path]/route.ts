import type { NextRequest } from 'next/server';
import { clientAddressHeaders, forwardableResponseHeaders } from '@/lib/proxyHeaders';
import { clientAddress, createRateLimiter, rateLimited } from '@/lib/rateLimit.server';
import { isNullBodyStatus, SANDBOX_HEADERS, sandboxJsonError } from '@/lib/routeResponse.server';
import { upstreamOrigin } from '@/lib/upstream.server';

/**
 * Same-origin BFF proxy for the reverse image search service (`/api/search/*`).
 *
 * Replaces the former `next.config.ts` `/search-api/:path*` rewrite so this hop enforces the same
 * security boundary as every other `/api/*` handler:
 * - Only the two exact `POST` endpoints (`api/upload-search` multipart image upload and
 *   `api/reverse-search` JSON) are exposed; everything else answers `404`.
 * - Request credentials (`Cookie`, `Authorization`, `X-CSRF-Token`) are never forwarded upstream.
 * - Small JSON requests (`api/reverse-search`) are buffered whole and sent with `Content-Length`
 *   so upstream WAFs («拦截分块请求») never reject them; multipart uploads (`api/upload-search`)
 *   stream with `BODY_IDLE_MS` chunk pacing and a 20 MiB ceiling.
 * - Responses strip upstream `Server` / `X-Powered-By` / `Set-Cookie` / CORS headers and carry
 *   `SANDBOX_HEADERS` (`nosniff`, `SANDBOX_CSP`, `X-Robots-Tag: noindex, nofollow`, `private, no-store`).
 */

const UPLOAD_SEARCH_PATH = 'api/upload-search';
const REVERSE_SEARCH_PATH = 'api/reverse-search';

const UPSTREAM_TIMEOUT_MS = 30_000;
const BODY_IDLE_MS = 30_000;
const BODY_TOTAL_MS = 5 * 60_000;
const BODY_STALLED = 'request body stalled';
const BODY_TOO_LARGE = 'request body too large';

/** Reverse-search JSON carries only `{ targetImageUrl, distance }`. */
const MAX_JSON_BYTES = 64 * 1024;
/** Generous ceiling for a single image uploaded to 以图搜图. */
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

const EXTRA_SKIPPED_HEADERS: ReadonlySet<string> = new Set([
  'set-cookie',
  'access-control-allow-origin',
  'access-control-allow-credentials',
  'vary',
]);

/** Per-IP rate ceiling for anonymous reverse-image searches. */
const takeSearch = createRateLimiter({ limit: 60, windowMs: 60_000 });

type AllowedSearchEndpoint = typeof UPLOAD_SEARCH_PATH | typeof REVERSE_SEARCH_PATH;

function resolveEndpoint(path: readonly string[] | undefined): AllowedSearchEndpoint | null {
  if (!path || path.length !== 2 || path[0] !== 'api') return null;
  if (path[1] === 'upload-search') return UPLOAD_SEARCH_PATH;
  if (path[1] === 'reverse-search') return REVERSE_SEARCH_PATH;
  return null;
}

/**
 * Buffers a small JSON body whole with `BODY_IDLE_MS` chunk pacing and `request.signal` abort
 * wiring, so it always leaves this server with an explicit `Content-Length`.
 */
async function readBoundedBuffer(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  maxBytes: number,
): Promise<ArrayBuffer> {
  if (signal.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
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
      if (signal.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) throw new DOMException(BODY_TOO_LARGE, 'QuotaExceededError');
      chunks.push(value);
    }
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out.buffer as ArrayBuffer;
}

/**
 * Streams a multipart upload while enforcing `BODY_IDLE_MS` chunk pacing and `maxBytes`, then
 * arms `UPSTREAM_TIMEOUT_MS` once the final byte has been sent upstream.
 */
function pacedBoundedBody(body: ReadableStream<Uint8Array>, controller: AbortController, maxBytes: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let total = 0;
  const arm = (ms: number, reason: string) => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(new DOMException(reason, 'TimeoutError')), ms);
  };
  arm(BODY_IDLE_MS, BODY_STALLED);
  const stream = body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, sink) {
        total += chunk.byteLength;
        if (total > maxBytes) {
          clearTimeout(timer);
          const error = new DOMException(BODY_TOO_LARGE, 'QuotaExceededError');
          controller.abort(error);
          sink.error(error);
          return;
        }
        arm(BODY_IDLE_MS, BODY_STALLED);
        sink.enqueue(chunk);
      },
      flush() {
        arm(UPSTREAM_TIMEOUT_MS, 'upstream did not answer');
      },
    }),
  );
  return { stream, done: () => clearTimeout(timer) };
}

export async function POST(request: NextRequest, context: { params: Promise<{ path: string[] }> }): Promise<Response> {
  const { path } = await context.params;
  const endpoint = resolveEndpoint(path);
  if (!endpoint) {
    return sandboxJsonError(404, 'NOT_FOUND', '接口不存在');
  }

  const wait = takeSearch(clientAddress(request.headers));
  if (wait) return rateLimited(wait);

  const contentType = request.headers.get('content-type') ?? '';
  const lowerType = contentType.toLowerCase();
  const isMultipart = endpoint === UPLOAD_SEARCH_PATH;
  if (isMultipart) {
    if (!lowerType.startsWith('multipart/form-data')) {
      return sandboxJsonError(415, 'UNSUPPORTED_MEDIA_TYPE', '请求格式无效');
    }
  } else if (!lowerType.includes('application/json')) {
    return sandboxJsonError(415, 'UNSUPPORTED_MEDIA_TYPE', '请求格式无效');
  }

  const maxBytes = isMultipart ? MAX_UPLOAD_BYTES : MAX_JSON_BYTES;
  const declared = request.headers.get('content-length');
  if (declared !== null) {
    const parsedLength = Number(declared);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      return sandboxJsonError(413, 'BODY_TOO_LARGE', '请求内容过大');
    }
  }

  if (!request.body) {
    return sandboxJsonError(400, 'BAD_REQUEST', '请求无效');
  }

  /* Strict header allowlist: never forward Cookie, Authorization or X-CSRF-Token to the stateless
     image-search service. */
  const headers = new Headers();
  headers.set('content-type', contentType);
  headers.set('accept', 'application/json');
  headers.set('user-agent', request.headers.get('user-agent') ?? 'PicPony/1.0');
  const address = clientAddressHeaders(request.headers);
  if (address.forwardedFor) headers.set('x-forwarded-for', address.forwardedFor);
  if (address.realIp) headers.set('x-real-ip', address.realIp);

  let buffered: ArrayBuffer | null = null;
  let paceController: AbortController | null = null;
  let paced: ReturnType<typeof pacedBoundedBody> | null = null;

  if (!isMultipart) {
    try {
      buffered = await readBoundedBuffer(request.body, request.signal, MAX_JSON_BYTES);
    } catch (error) {
      const message = error instanceof DOMException ? error.message : '';
      if (message === BODY_TOO_LARGE) {
        return sandboxJsonError(413, 'BODY_TOO_LARGE', '请求内容过大');
      }
      if (message === BODY_STALLED) {
        return sandboxJsonError(408, 'BODY_STALLED', '请求中断，请检查网络后重试');
      }
      if (request.signal.aborted) {
        return new Response(null, { status: 499, headers: SANDBOX_HEADERS });
      }
      return sandboxJsonError(400, 'BAD_REQUEST', '请求无效');
    }
  } else {
    paceController = new AbortController();
    paced = pacedBoundedBody(request.body, paceController, MAX_UPLOAD_BYTES);
    if (declared !== null && /^\d+$/.test(declared)) {
      headers.set('content-length', declared);
    }
  }

  const target = new URL(`/search-api/${endpoint}`, upstreamOrigin());
  let upstream: Response;
  try {
    const init: RequestInit & { duplex: 'half' } = {
      method: 'POST',
      headers,
      body: buffered ?? paced?.stream,
      duplex: 'half',
      redirect: 'manual',
      cache: 'no-store',
      signal: paceController
        ? AbortSignal.any([request.signal, paceController.signal, AbortSignal.timeout(BODY_TOTAL_MS)])
        : AbortSignal.any([request.signal, AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)]),
    };
    upstream = await fetch(target, init);
  } catch {
    paced?.done();
    const reason: unknown = paceController?.signal.reason;
    if (reason instanceof DOMException && reason.message === BODY_TOO_LARGE) {
      return sandboxJsonError(413, 'BODY_TOO_LARGE', '请求内容过大');
    }
    if (reason instanceof DOMException && reason.message === BODY_STALLED) {
      return sandboxJsonError(408, 'BODY_STALLED', '上传中断，请检查网络后重试');
    }
    return sandboxJsonError(502, 'SEARCH_UNAVAILABLE', '以图搜图服务暂时不可用');
  }

  paced?.done();

  if (upstream.status >= 300 && upstream.status < 400) {
    void upstream.body?.cancel().catch(() => {});
    return sandboxJsonError(502, 'SEARCH_REDIRECT', '以图搜图服务返回了重定向');
  }

  const mediaType = upstream.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  if (
    !isNullBodyStatus(upstream.status) &&
    mediaType !== 'application/json' &&
    !/^application\/[\w.+-]+\+json$/.test(mediaType ?? '')
  ) {
    void upstream.body?.cancel().catch(() => {});
    if (upstream.status >= 400 && upstream.status < 500) {
      return sandboxJsonError(upstream.status, 'UPSTREAM_ERROR', `以图搜图服务返回 ${upstream.status}`);
    }
    return sandboxJsonError(502, 'INVALID_UPSTREAM_RESPONSE', '以图搜图服务返回了无效响应');
  }

  const responseHeaders = forwardableResponseHeaders(upstream.headers, EXTRA_SKIPPED_HEADERS);
  for (const [key, value] of Object.entries(SANDBOX_HEADERS)) {
    responseHeaders.set(key, value);
  }

  const nullBody = isNullBodyStatus(upstream.status);
  if (nullBody && upstream.body) {
    void upstream.body.cancel().catch(() => {});
  }

  return new Response(nullBody ? null : upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
}

export const dynamic = 'force-dynamic';

/**
 * Shared security headers and JSON error response helpers for route handlers
 * (`/api/v1/*`, `/api/relay`, `/api/upload/submit`, `/api/search/*`, `/s/*`).
 *
 * Every handler listed in `next.config.ts`'s `headers()` exclusion owns its own headers, because
 * config-level CSP replaces rather than merges with a handler's. Centralising the sandbox header
 * set and JSON error builder here keeps error, 429, and redirect responses from silently dropping
 * `nosniff`, `X-Robots-Tag`, `Cache-Control`, or `Content-Security-Policy`.
 *
 * Pure Web Fetch API only — no Next import, so Node unit tests can load it directly.
 */

/** Sandbox CSP for API and redirect handlers: never executable as a document, never frameable. */
export const SANDBOX_CSP = "sandbox; default-src 'none'; frame-ancestors 'none'";

/** Baseline headers every non-document route handler sets on its responses. */
export const SANDBOX_HEADERS: Record<string, string> = {
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': SANDBOX_CSP,
  'X-Robots-Tag': 'noindex, nofollow',
};

/** HTTP statuses that must never carry a body (RFC 9110; Fetch rejects a non-null body on these). */
export function isNullBodyStatus(status: number): boolean {
  return status === 204 || status === 205 || status === 304;
}

/**
 * JSON error response in the backend's `{ error: { code, message } }` shape, carrying the full
 * `SANDBOX_HEADERS` set merged with any caller-supplied `extraHeaders` (such as `Retry-After`).
 */
export function sandboxJsonError(status: number, code: string, message: string, extraHeaders?: HeadersInit): Response {
  const headers = new Headers(SANDBOX_HEADERS);
  if (extraHeaders) {
    new Headers(extraHeaders).forEach((value, key) => {
      headers.set(key, value);
    });
  }
  return Response.json({ error: { code, message } }, { status, headers });
}

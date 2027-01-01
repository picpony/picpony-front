import { API_V1, apiRequest, supportsFetchKeepalive } from './http';

/**
 * `POST /api/v1/site-visits {visitor_id}` → 204. Never send a page URL or a session.
 * The backend counts hashed visitor ids per Shanghai day and rate-limits by visitor and peer.
 */

/** A count is statistics, never worth holding a page for: bounded, and allowed to outlive it. */
const TRACK_TIMEOUT_MS = 5000;

/** Fire and forget: resolves once the request settled, and never rejects. */
export async function trackVisitor(visitorId: string): Promise<void> {
  const payload = { visitor_id: visitorId };
  /* Firefox 115–132 ignore `fetch(..., { keepalive: true })` on unload; `sendBeacon` delivers
     the same unauthenticated same-origin JSON `POST` reliably across page teardown. */
  if (!supportsFetchKeepalive() && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
    try {
      const body = new Blob([JSON.stringify(payload)], { type: 'application/json' });
      if (navigator.sendBeacon(`${API_V1}/site-visits`, body)) return;
    } catch {
      /* Fall back to fetch below if sendBeacon is unavailable or refuses the payload. */
    }
  }
  try {
    const response = await apiRequest('POST', '/site-visits', {
      json: payload,
      keepalive: true,
      cache: 'no-store',
      timeoutMs: TRACK_TIMEOUT_MS,
    });
    /* Nothing to read (204, or a refusal nobody is shown); drained so the connection is freed. */
    await response.body?.cancel().catch(() => {});
  } catch {
    /* A dead line or a timeout: this count is simply lost. */
  }
}

import { upstreamOrigin } from '@/lib/upstream.server';
import { sandboxJsonError } from '@/lib/routeResponse.server';
import { clientAddressHeaders } from '@/lib/proxyHeaders';
import { untilTime } from '@/lib/routePlan';

// Check the trusted API, not the gallery. Neither headers nor a URL supplied by the caller select the host.
export async function beforeGallery(headers?: Headers): Promise<Response | null> {
  const forwarded = new Headers();
  if (headers) {
    const { realIp, forwardedFor } = clientAddressHeaders(headers);
    if (realIp) forwarded.set('x-real-ip', realIp);
    if (forwardedFor) forwarded.set('x-forwarded-for', forwardedFor);
  }
  try {
    const res = await fetch(upstreamOrigin() + '/api/v1/routing-state', {
      cache: 'no-store',
      redirect: 'error',
      headers: forwarded,
      signal: AbortSignal.timeout(2000),
    });
    if (res.ok) {
      const s = await res.json();
      if (Number.isFinite(s.until) && Number.isFinite(s.now) && Number.isFinite(s.shared_until ?? 0)) {
        // An address/global hold blocks all lines. A longer egress hold must not
        // extend it for direct or third-party reads.
        const shared = s.until <= s.now;
        const until = shared ? (s.shared_until ?? 0) : s.until;
        if (until <= s.now) return null;
        return sandboxJsonError(429, 'GALLERY_PAUSED', '图库服务暂时受限', {
          'Retry-After': String(Math.ceil((until - s.now) / 1000)),
          'X-PicPony-Gallery-Stop': shared ? 'shared' : 'existing',
        });
      }
    } else {
      void res.body?.cancel().catch(() => {});
    }
  } catch {
    /* Do not send a request while protection cannot be established. */
  }
  return sandboxJsonError(503, 'GALLERY_STATE_UNAVAILABLE', '无法确认图库线路状态', {
    'Retry-After': '5',
    'X-PicPony-Gallery-Stop': 'existing',
  });
}
// Normalize the owned relay here, never interpret third-party response text in a browser.
// The deployed adapter may send a string instead of a structured error code.
async function readFault(res: Response): Promise<Record<string, unknown>> {
  const reader = res.body?.getReader();
  if (!reader) return {};
  const buffer = new Uint8Array(4096);
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
    void reader.cancel().catch(() => {});
  }, 1000);
  try {
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > buffer.length) return {};
      buffer.set(value, size);
      size += value.length;
    }
    if (expired) return {};
    const data = JSON.parse(new TextDecoder().decode(buffer.subarray(0, size)));
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  } finally {
    clearTimeout(timer);
    void reader.cancel().catch(() => {});
  }
}

function waitSeconds(value: unknown) {
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) value = Number(value);
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.min(86400, Math.ceil(value)) : 0;
}

export async function relayFailure(res: Response) {
  const status = res.status;
  if (![429, 500, 501, 503, 504].includes(status)) return null;
  const data = await readFault(res);
  const error = data.error;
  const detail = error && typeof error === 'object' ? (error as Record<string, unknown>) : {};
  const code = detail.code ?? data.code;
  const header = res.headers.get('retry-after');
  const wait = Math.max(
    waitSeconds(data.retry_after),
    waitSeconds(detail.retry_after),
    waitSeconds(header),
    header && !/^\d+$/.test(header) ? waitSeconds((Date.parse(header) - Date.now()) / 1000) : 0,
  );
  function reply(reason: string, message: string, seconds: number, existing = false) {
    return sandboxJsonError(status, reason, message, {
      'X-PicPony-Relay': reason,
      'Retry-After': String(Math.max(wait, seconds)),
      ...(existing ? { 'X-PicPony-Gallery-Stop': 'existing' } : {}),
    });
  }
  if (status === 503) {
    if (code === 'ORIGIN_501') return reply('ORIGIN_501', '原站要求人机验证', 60);
    if (code === 'ORIGIN_BLOCKED' || error === 'Origin temporarily blocked, cooling down 15 minutes')
      return reply('ORIGIN_BLOCKED', '原站暂时限制了中转请求', 1200);
    if (code === 'ORIGIN_COOLDOWN' || error === 'Origin cooling down, retry later')
      return reply('ORIGIN_COOLDOWN', '中转正在等待原站恢复', wait || 1200, true);
    if (code === 'ORIGIN_501_PAUSE' || error === 'Origin 501 recovery pause')
      return reply('ORIGIN_501_PAUSE', '中转正在等待验证恢复', wait || 60, true);
    if (code === 'CLIENT_COOLDOWN' || error === 'Client cooldown after challenge/rate-limit, retry later')
      return reply('CLIENT_COOLDOWN', '当前来源触发验证或频控', 60);
    if (code === 'RELAY_BUSY' || (code == null && error === 'Relay busy, retry later'))
      return reply('RELAY_BUSY', '中转队列已满', 3);
    // An unclassified pause must not authorize a second request. Preserve the existing
    // bad-gateway contract for an HTML upstream document.
    if (!wait && res.headers.get('content-type')?.includes('text/html'))
      return sandboxJsonError(502, 'INVALID_UPSTREAM_RESPONSE', '中转返回了无法识别的内容', {
        'X-PicPony-Relay': 'RELAY_PAUSED',
        'Retry-After': '60',
      });
    return reply('RELAY_PAUSED', '中转暂时无法确认原站状态', 60);
  }
  if (status === 504) return reply('RELAY_TIMEOUT', '中转等待上游超时', 3);
  return relayRestriction(res, wait);
}
export function relayRestriction(res: Response, minimum = 0) {
  const code = res.status;
  const retry = res.headers.get('retry-after');
  if (code !== 500 && code !== 501 && code !== 429 && !(code === 503 && retry)) return null;
  void res.body?.cancel().catch(() => {});
  const now = Date.now();
  return sandboxJsonError(code, 'GALLERY_LIMIT', '图库服务暂时受限', {
    'Retry-After': String(Math.ceil((untilTime(now, code, minimum, retry) - now - 5000) / 1000)),
  });
}

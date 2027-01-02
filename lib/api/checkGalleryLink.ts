import { DERPIBOORU_API_BASE } from '@/lib/constants';
import { outcomeLabel, publicOrigin } from '@/lib/routeDashboard';
import { relayDefaults, retryAt, untilTime, validPayload, validThirdPartyOrigin } from '@/lib/routePlan';
import { anonymousRelayUrl, guardGallery, guardRelay, relayOutcome } from './galleryScheduler';
import { deadlineSignal } from './http';

export type LinkResult = { ok: boolean; message: string };

// Draft origins must not create production incidents or scheduler samples.
let pausedUntil = 0;

let relayPausedUntil = 0;
const search = '/search/images?q=pony&per_page=1';

function relayError(response: Response) {
  const reason = relayOutcome(response);
  const now = Date.now();
  const retry = response.headers.get('retry-after');
  const stop = response.headers.get('x-picpony-gallery-stop');
  let until = retryAt(now, retry);
  if (reason === 'relay_busy' || reason === 'relay_timeout') {
    until = Math.max(until, now + relayDefaults[reason] * 1000);
  } else if (reason && !stop && reason !== 'relay_wait' && reason !== 'relay_pause') {
    until = untilTime(now, reason === 'relay_500' ? 500 : response.status, 0, retry);
  }
  relayPausedUntil = Math.max(relayPausedUntil, until);
  return (reason ? ' · ' + outcomeLabel(reason) : '') + (until > now ? ' · 已暂停测试' : '');
}

// Only the built-in choice can reach the guarded same-origin gateway.
export async function checkGalleryLink(
  target: { relay: true } | { origin: string },
  signal: AbortSignal,
): Promise<LinkResult> {
  const relay = 'relay' in target;
  const fail = (message: string) => ({ ok: false, message });
  if (!relay && (!publicOrigin(target.origin) || validThirdPartyOrigin(target.origin) !== target.origin))
    return fail('请填写有效的 HTTPS 公共站点根地址');
  try {
    await guardGallery(relay);
    if (relay) guardRelay();
  } catch {
    return fail('图库访问暂停或状态不可用，请稍后再试');
  }
  if (Math.max(pausedUntil, relay ? relayPausedUntil : 0) > Date.now()) return fail('测试冷却中，请稍后再试');
  const deadline = deadlineSignal(signal, 10_000);
  const start = performance.now();
  try {
    const url = relay ? anonymousRelayUrl(DERPIBOORU_API_BASE + search) : target.origin + '/api/v1/json' + search;
    const response = await fetch(url, {
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      headers: { Accept: 'application/json' },
      signal: deadline.signal,
    });
    const status = response.status;
    const timing = () => 'HTTP ' + status + ' · ' + Math.round(performance.now() - start) + ' ms';
    if (!response.ok || !response.headers.get('content-type')?.toLowerCase().includes('json')) {
      void response.body?.cancel().catch(() => {});
      if (relay && !response.ok) return fail(timing() + relayError(response));
      const retry = response.headers.get('retry-after');
      if ([429, 500, 501].includes(status) || (status === 503 && retry)) {
        pausedUntil = Math.max(pausedUntil, untilTime(Date.now(), status, 0, retry));
        return fail(timing() + ' · 已暂停测试');
      }
      return fail(timing() + (response.ok ? ' · 响应不是 JSON' : ''));
    }
    const data = await response.json();
    if (!validPayload('search', data) || !Number.isSafeInteger(data.total) || data.total < data.images.length)
      return fail(timing() + ' · JSON 格式不符合图片搜索接口');
    return { ok: true, message: '健康 · ' + timing() };
  } catch (error) {
    if (deadline.timedOut()) return fail('请求超时');
    return fail(error instanceof SyntaxError ? 'JSON 解析失败' : '连接、TLS 或 CORS 失败');
  } finally {
    deadline.dispose();
  }
}

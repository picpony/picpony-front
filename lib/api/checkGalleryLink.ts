import { publicOrigin } from '@/lib/routeDashboard';
import { untilTime, validPayload, validThirdPartyOrigin } from '@/lib/routePlan';
import { guardGallery } from './galleryScheduler';
import { deadlineSignal } from './http';

export type LinkResult = { ok: boolean; message: string };

// Draft origins must not create production incidents or scheduler samples.
let pausedUntil = 0;

export async function checkGalleryLink(origin: string, signal: AbortSignal): Promise<LinkResult> {
  const fail = (message: string) => ({ ok: false, message });
  if (!publicOrigin(origin) || validThirdPartyOrigin(origin) !== origin)
    return fail('请填写有效的 HTTPS 公共站点根地址');
  try {
    await guardGallery();
  } catch {
    return fail('图库访问暂停或状态不可用，请稍后再试');
  }
  if (pausedUntil > Date.now()) return fail('测试冷却中，请稍后再试');
  const deadline = deadlineSignal(signal, 10_000);
  const start = performance.now();
  try {
    const response = await fetch(origin + '/api/v1/json/search/images?q=pony&per_page=1', {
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

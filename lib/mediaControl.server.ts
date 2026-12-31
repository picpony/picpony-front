import { validMediaControlPatch, type MediaControlPatch } from '@/lib/mediaControl';
import { REMOTE_RELAY_ORIGIN } from '@/lib/mediaRoute';
import { sandboxJsonError } from '@/lib/routeResponse.server';
import { hasRemoteRelayToken, remoteRelayTraffic } from '@/lib/taiwanMedia.server';

export const ADMIN_ROUTES = '/admin/api-route-policy';

/** This member belongs to the website, not the Rust policy DTO. No local write before an accepted PUT. */
export function splitMediaControl(buffer: ArrayBuffer) {
  let request;
  try {
    request = JSON.parse(new TextDecoder().decode(buffer));
  } catch {
    return null; // Rust still owns errors for an invalid policy body.
  }
  if (request?.media_control === undefined) return null;
  const { media_control, ...policy } = request;
  if (
    typeof policy.force_media_acceleration !== 'boolean' ||
    !validMediaControlPatch(media_control) ||
    (!policy.force_media_acceleration && media_control.method !== null) ||
    !Object.keys(media_control).every((k) =>
      ['version', 'untilMs', 'method', 'limitBytes', 'usage', 'taiwan'].includes(k),
    )
  )
    return sandboxJsonError(400, 'INVALID_MEDIA_CONTROL', '请检查中转流量和加速线路');
  if (media_control.taiwan && !hasRemoteRelayToken())
    return sandboxJsonError(503, 'MEDIA_UNAVAILABLE', '台湾中转流量管理尚未配置');
  return { patch: media_control, body: new TextEncoder().encode(JSON.stringify(policy)).buffer };
}

/** Only these two small JSON answers are enriched. Ordinary requests keep streaming unchanged. */
export async function mediaPolicyResponse(
  upstream: Response,
  headers: Headers,
  admin: boolean,
  patch?: MediaControlPatch,
) {
  let data;
  try {
    data = await upstream.json();
  } catch {
    return sandboxJsonError(502, 'INVALID_POLICY', '线路设置读取失败');
  }
  headers.delete('ETag');
  headers.delete('Last-Modified');
  headers.set('Cache-Control', 'private, no-store');
  if (!admin && data?.policy?.force_media_acceleration !== true) return Response.json(data, { headers });
  const ledger = await import('@/lib/mediaQuota.server');
  if (!admin) {
    data.policy.forced_media_method = ledger.readForcedMediaMethod();
    return Response.json(data, { headers });
  }
  if (typeof data?.global_api_route_policy !== 'string')
    return sandboxJsonError(502, 'INVALID_POLICY', '线路设置读取失败');
  if (patch) {
    // Both the session/CSRF checks and the deduplicated administrator receipt are Rust-owned.
    // A replay must never perform a second correction or apply a different local payload.
    if (
      data?.success !== true ||
      data.already_applied !== false ||
      !Number.isSafeInteger(data.revision) ||
      typeof data.global_force_media_acceleration !== 'boolean' ||
      (patch.method !== null && !data.global_force_media_acceleration)
    )
      return sandboxJsonError(409, 'MEDIA_UNCONFIRMED', '请刷新核对线路与中转设置，勿重复提交');
    try {
      const control = ledger.updateMediaControl(patch);
      if (!control) return sandboxJsonError(409, 'MEDIA_CONFLICT', '全站线路已保存，中转设置已变化。请刷新后核对');
      data.media_control = control;
    } catch (error) {
      if (error instanceof RangeError)
        return sandboxJsonError(409, 'MEDIA_CONFLICT', '全站线路已保存，流量读数已变化。请刷新后核对');
      return sandboxJsonError(409, 'MEDIA_UNAVAILABLE', '全站线路已保存，中转设置未确认。请刷新后核对');
    }
  } else {
    try {
      data.media_control = ledger.readMediaControl();
    } catch {
      data.media_control = null; // An unavailable ledger is not a zero balance.
    }
  }
  // Never send visitor credentials, call the node for public reads or retry an
  // uncertain PUT. Only a fresh Rust receipt and successful local CAS reach here.
  // A successful save invalidates the admin query, so do not block unrelated
  // local or policy-only saves on a redundant remote GET.
  if (REMOTE_RELAY_ORIGIN && data.media_control && (!patch || patch.taiwan)) {
    data.media_control.taiwan = await remoteRelayTraffic(patch?.taiwan);
    if (patch?.taiwan && !data.media_control.taiwan)
      return sandboxJsonError(409, 'MEDIA_UNCONFIRMED', '全站线路已保存，台湾中转流量未确认。请刷新后核对，勿重复提交');
  }
  data.global_forced_media_method =
    data.global_force_media_acceleration === true ? (data.media_control?.method ?? null) : null;
  return Response.json(data, { headers });
}

import { validMediaBytes, type MediaTraffic, type MediaTrafficPatch } from '@/lib/mediaControl';
import { DEFAULT_REMOTE_RELAY_ORIGIN, REMOTE_RELAY_ORIGIN } from '@/lib/mediaRoute';

export const TRAFFIC_PATH = '/_picpony/traffic';

// Only the production origin may receive the credential provisioned on the web host.
// Alternative origins require their own explicitly supplied runtime secret.
function managementToken() {
  if (!REMOTE_RELAY_ORIGIN) return null;
  let value = process.env.PICPONY_MEDIA_RELAY_TOKEN;
  if (!value && REMOTE_RELAY_ORIGIN === DEFAULT_REMOTE_RELAY_ORIGIN) {
    try {
      const fs = process.getBuiltinModule('node:fs');
      value = fs?.readFileSync('/etc/picpony-front/taiwan-media.token', 'utf8').trim();
    } catch {
      return null;
    }
  }
  return value && /^[a-f0-9]{64}$/.test(value) ? value : null;
}

export function hasRemoteRelayToken() {
  return managementToken() !== null;
}

/** Admin-only, bounded hop to the same fixed HTTPS endpoint as the media. */
export async function remoteRelayTraffic(patch?: MediaTrafficPatch): Promise<MediaTraffic | null> {
  const token = managementToken();
  if (!token) return null;
  try {
    const response = await fetch(REMOTE_RELAY_ORIGIN + TRAFFIC_PATH, {
      method: patch ? 'PUT' : 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        ...(patch && { 'Content-Type': 'application/json' }),
      },
      body: patch && JSON.stringify(patch),
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok || !response.headers.get('content-type')?.startsWith('application/json')) {
      await response.body?.cancel();
      return null;
    }
    const { usedBytes, limitBytes, version, untilMs } = await response.json();
    if (
      !validMediaBytes(usedBytes) ||
      !validMediaBytes(limitBytes) ||
      !Number.isSafeInteger(version) ||
      version < 0 ||
      !Number.isSafeInteger(untilMs) ||
      untilMs <= 0
    )
      return null;
    // A stale snapshot is not a receipt for an adjustment. Never replay the PUT.
    if (
      patch &&
      (version !== patch.version + 1 ||
        untilMs !== patch.untilMs ||
        (patch.limitBytes !== undefined && limitBytes !== patch.limitBytes))
    )
      return null;
    return { usedBytes, limitBytes, version, untilMs };
  } catch {
    return null;
  }
}

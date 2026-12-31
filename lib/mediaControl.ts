import { isMediaMethod, REMOTE_RELAY_METHOD, type MediaMethod } from '@/lib/mediaRoute';

export const MEDIA_METHOD_LABELS = {
  worker: 'Cloudflare',
  relay: '香港中转',
  [REMOTE_RELAY_METHOD]: '台湾中转',
} as const satisfies Record<MediaMethod, string>;
export const MEDIA_METHODS = Object.keys(MEDIA_METHOD_LABELS).filter(isMediaMethod);
export const MAX_MEDIA_BYTES = 1_000_000_000_000;

/** The server ledger, visible only to administrators. Counts are decimal bytes. */
export interface MediaTraffic {
  usedBytes: number;
  limitBytes: number;
  untilMs: number;
  version: number;
}

/** The site owns the pin and local ledger. `taiwan` is the remote ledger field on the wire. */
export interface MediaControl extends MediaTraffic {
  method: MediaMethod | null;
  taiwan?: MediaTraffic | null;
}

/** Omit unchanged amounts. A correction preserves transfers since the displayed reading. */
export type MediaTrafficPatch = Pick<MediaTraffic, 'version' | 'untilMs'> & {
  limitBytes?: number;
  usage?: { from: number; to: number };
};

export interface MediaControlPatch extends MediaTrafficPatch {
  method: MediaMethod | null;
  taiwan?: MediaTrafficPatch;
}

export function validMediaBytes(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= MAX_MEDIA_BYTES;
}

function validTraffic(input: unknown): input is MediaTrafficPatch {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const { untilMs, version, limitBytes, usage } = input as MediaTrafficPatch;
  return (
    Number.isSafeInteger(version) &&
    version >= 0 &&
    Number.isSafeInteger(untilMs) &&
    untilMs > 0 &&
    (limitBytes === undefined || validMediaBytes(limitBytes)) &&
    (usage === undefined ||
      (usage !== null &&
        validMediaBytes(usage.from) &&
        validMediaBytes(usage.to) &&
        Object.keys(usage).every((key) => key === 'from' || key === 'to')))
  );
}

export function validTrafficPatch(input: unknown): input is MediaTrafficPatch {
  return (
    validTraffic(input) && Object.keys(input).every((k) => ['version', 'untilMs', 'limitBytes', 'usage'].includes(k))
  );
}

/** Same numeric and route constraints at the BFF and the transactional writer. */
export function validMediaControlPatch(input: unknown): input is MediaControlPatch {
  if (!validTraffic(input)) return false;
  const { method, taiwan: remote } = input as MediaControlPatch;
  return (method === null || isMediaMethod(method)) && (remote === undefined || validTrafficPatch(remote));
}

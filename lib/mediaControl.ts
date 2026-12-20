import type { MediaMethod } from '@/lib/mediaRoute';

export const MEDIA_METHOD_LABELS = { worker: 'Cloudflare', relay: '香港中转' } as const;
export const MAX_MEDIA_BYTES = 1_000_000_000_000;

/** The server ledger, visible only to administrators. Counts are decimal bytes. */
export interface MediaControl {
  method: MediaMethod | null;
  usedBytes: number;
  limitBytes: number;
  untilMs: number;
  version: number;
}

/** Omit unchanged amounts. A correction preserves transfers since the displayed reading. */
export type MediaControlPatch = Pick<MediaControl, 'method' | 'version' | 'untilMs'> & {
  limitBytes?: number;
  usage?: { from: number; to: number };
};

export function validMediaBytes(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= MAX_MEDIA_BYTES;
}

/** Same numeric and route constraints at the BFF and the transactional writer. */
export function validMediaControlPatch(input: unknown): input is MediaControlPatch {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const { method, untilMs, version, limitBytes, usage } = input as MediaControlPatch;
  return (
    Number.isSafeInteger(version) &&
    version >= 0 &&
    Number.isSafeInteger(untilMs) &&
    untilMs > 0 &&
    (method === null || method === 'worker' || method === 'relay') &&
    (limitBytes === undefined || validMediaBytes(limitBytes)) &&
    (usage === undefined || (usage !== null && validMediaBytes(usage.from) && validMediaBytes(usage.to)))
  );
}

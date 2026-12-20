import { ApiError, apiErrorMessage, toApiError } from '@/lib/api/errors';
import { deadlineSignal } from '@/lib/api/http';
import { mediaOrigin } from '@/lib/mediaRoute';

// Same public original as the 5 MB probe in scripts/probes/probeDerpiEdge.mjs. Alternate
// the first line each round. Never use a delivery fallback in a comparison.
const SAMPLE = '/img/view/2014/8/18/702641.png';
const BYTES = 5_375_507;
const ORDER = ['direct', 'accelerated', 'accelerated', 'direct', 'direct', 'accelerated'] as const;
const DEADLINE_MS = 60_000;

export const MEDIA_TEST_ROUNDS = ORDER.length / 2;
export const MEDIA_TEST_MB = ((BYTES * ORDER.length) / 1e6).toFixed(1);
type Line = (typeof ORDER)[number];
export type MediaSpeedProgress = { line: Line; round: number; percent: number };
export type MediaSpeedResult = Record<Line, { ms: number; bytesPerSecond: number } | { error: string }>;

async function measure(line: Line, signal: AbortSignal, onBytes: (bytes: number) => void) {
  const url = mediaOrigin(line === 'accelerated') + SAMPLE;
  const start = performance.now();
  const res = await fetch(url, { credentials: 'omit', cache: 'no-store', redirect: 'error', signal });
  if (res.status !== 200 || !res.body || !/^image\/png(?:;|$)/i.test(res.headers.get('content-type') ?? '')) {
    void res.body?.cancel().catch(() => {});
    throw new ApiError(res.ok ? 'invalid' : 'http', { status: res.status });
  }

  // Count the body, not Content-Length or time to headers. Discard each chunk as it arrives.
  const reader = res.body.getReader();
  let bytes = 0;
  let lastUpdate = start;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > BYTES) {
      void reader.cancel().catch(() => {});
      throw new ApiError('invalid');
    }
    const now = performance.now();
    if (now - lastUpdate >= 150) {
      onBytes(bytes);
      lastUpdate = now;
    }
  }
  if (bytes !== BYTES) throw new ApiError('invalid');
  return Math.max(1, performance.now() - start);
}

function reading(total: number | string) {
  if (typeof total === 'string') return { error: total };
  const ms = total / MEDIA_TEST_ROUNDS;
  return { ms, bytesPerSecond: (BYTES * 1000) / ms };
}

export async function testMediaSpeed(
  signal: AbortSignal,
  onProgress: (progress: MediaSpeedProgress) => void,
): Promise<MediaSpeedResult | null> {
  const totals: Record<Line, number | string> = { direct: 0, accelerated: 0 };
  for (const [index, line] of ORDER.entries()) {
    if (signal.aborted) return null;
    const previous = totals[line];
    if (typeof previous === 'string') continue; // Do not retry a failed line or rank partial samples.
    const report = (bytes: number) => {
      if (signal.aborted) return;
      const percent = ((index + bytes / BYTES) / ORDER.length) * 100;
      onProgress({ line, round: Math.floor(index / 2) + 1, percent });
    };
    report(0);
    const deadline = deadlineSignal(signal, DEADLINE_MS);
    try {
      totals[line] = previous + (await measure(line, deadline.signal, report));
    } catch (error) {
      if (signal.aborted) return null;
      totals[line] = apiErrorMessage(toApiError(error, deadline.timedOut()));
    } finally {
      deadline.dispose();
    }
  }
  return { direct: reading(totals.direct), accelerated: reading(totals.accelerated) };
}

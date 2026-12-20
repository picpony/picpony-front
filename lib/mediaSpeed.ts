import { ApiError, apiErrorMessage, toApiError } from '@/lib/api/errors';
import { deadlineSignal } from '@/lib/api/http';
import { mediaOrigin } from '@/lib/mediaRoute';

// Same public original as the 5 MB probe in scripts/probes/probeDerpiEdge.mjs.
const SAMPLE = '/img/view/2014/8/18/702641.png';
const BYTES = 5_375_507;
const DEADLINE_MS = 60_000;

export const MEDIA_TEST_LINES = ['direct', 'accelerated', 'alternate'] as const;
type Line = (typeof MEDIA_TEST_LINES)[number];
// B is a probe target only. Never pass it to the viewer, preconnects or download fallback.
const ORIGINS = {
  direct: mediaOrigin(false),
  accelerated: mediaOrigin(true),
  alternate: 'https://derpicdn.lumiuwu.dpdns.org',
} satisfies Record<Line, string>;

// Rotate each line through each position once, without racing transfers.
const ORDER = MEDIA_TEST_LINES.flatMap((_, i) => [...MEDIA_TEST_LINES.slice(i), ...MEDIA_TEST_LINES.slice(0, i)]);
export const MEDIA_TEST_ROUNDS = ORDER.length / MEDIA_TEST_LINES.length;
export const MEDIA_TEST_MB = ((BYTES * ORDER.length) / 1e6).toFixed(1);
export type MediaSpeedProgress = { line: Line; round: number; percent: number };
export type MediaSpeedResult = Record<Line, { ms: number; bytesPerSecond: number } | { error: string }>;

/** Compare completed lines only. Report the time saved over the runner-up, not the slowest line. */
export function compareMediaSpeed(result: MediaSpeedResult) {
  const ranked = MEDIA_TEST_LINES.flatMap((line) => {
    const value = result[line];
    return 'error' in value ? [] : [{ line, ms: value.ms }];
  }).sort((a, b) => a.ms - b.ms);
  const [best, next] = ranked;
  if (!next) return null;
  const saved = (ms: number) => Math.floor(((ms - best.ms) * 100) / ms);
  const close = ranked.filter(({ ms }) => saved(ms) < 5).map(({ line }) => line);
  return { best: best.line, saved: saved(next.ms), close };
}

async function measure(line: Line, signal: AbortSignal, onBytes: (bytes: number) => void) {
  const url = ORIGINS[line] + SAMPLE;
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
    if (bytes === BYTES || now - lastUpdate >= 150) {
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
  const totals: Record<Line, number | string> = { direct: 0, accelerated: 0, alternate: 0 };
  for (const [index, line] of ORDER.entries()) {
    if (signal.aborted) return null;
    const previous = totals[line];
    if (typeof previous === 'string') continue; // Do not retry a failed line or rank partial samples.
    const report = (bytes: number) => {
      if (signal.aborted) return;
      const percent = ((index + bytes / BYTES) / ORDER.length) * 100;
      onProgress({ line, round: Math.floor(index / MEDIA_TEST_LINES.length) + 1, percent });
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
  if (signal.aborted) return null;
  return {
    direct: reading(totals.direct),
    accelerated: reading(totals.accelerated),
    alternate: reading(totals.alternate),
  };
}

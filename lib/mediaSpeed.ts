import { ApiError, apiErrorMessage, toApiError } from '@/lib/api/errors';
import { deadlineSignal } from '@/lib/api/http';
import { MEDIA_METHODS } from '@/lib/mediaControl';
import { mediaOrigin, REMOTE_RELAY_METHOD } from '@/lib/mediaRoute';

// Same public original as the 5 MB probe in scripts/probes/probeDerpiEdge.mjs.
const SAMPLE = '/img/view/2014/8/18/702641.png';
const BYTES = 5_375_507;
const DEADLINE_MS = 60_000;
const PROTOCOLS = new Map([
  ['h2', 'HTTP/2'],
  ['h3', 'HTTP/3'],
  ['http/1.1', 'HTTP/1.1'],
]);

export const MEDIA_TEST_LINES = ['direct', ...MEDIA_METHODS] as const;
type Line = (typeof MEDIA_TEST_LINES)[number];

export const MEDIA_TEST_ROUNDS = 3;
const PROBE_COUNT = MEDIA_TEST_LINES.length * MEDIA_TEST_ROUNDS;
export const MEDIA_TEST_MB = ((BYTES * PROBE_COUNT) / 1e6).toFixed(1);

// Shuffle a copy on each start, then rotate so no line gets the same slot twice.
// Keep the result rows in their familiar order, independent of the measurement order.
function probeOrder() {
  const lines = [...MEDIA_TEST_LINES];
  for (let i = lines.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [lines[i], lines[j]] = [lines[j], lines[i]];
  }
  return Array.from({ length: MEDIA_TEST_ROUNDS }, (_, round) => [
    ...lines.slice(round),
    ...lines.slice(0, round),
  ]).flat();
}

type Sample = { ms: number; protocol?: string; family?: string; colo?: string };
export type MediaSpeedProgress = { line: Line; round: number; percent: number };
type Reading = { ms: number; bytesPerSecond: number; connections?: string[] } | { error: string };
export type MediaSpeedResult = Partial<Record<Line, Reading>>;

/** Compare completed lines only. Report the time saved over the runner-up, not the slowest line. */
export function compareMediaSpeed(result: MediaSpeedResult) {
  const ranked = MEDIA_TEST_LINES.flatMap((line) => {
    const value = result[line];
    return !value || 'error' in value ? [] : [{ line, ms: value.ms }];
  }).sort((a, b) => a.ms - b.ms);
  const [best, next] = ranked;
  if (!next) return null;
  const saved = (ms: number) => Math.floor(((ms - best.ms) * 100) / ms);
  const close = ranked.filter(({ ms }) => saved(ms) < 5).map(({ line }) => line);
  return { best: best.line, saved: saved(next.ms), close };
}

async function measure(line: Line, signal: AbortSignal, onBytes: (bytes: number) => void): Promise<Sample> {
  // Probe fixed destinations even if the user changes their preference mid-run.
  const url = (line === 'direct' ? mediaOrigin(false) : mediaOrigin(true, line)) + SAMPLE;
  const start = performance.now();
  const res = await fetch(url, { credentials: 'omit', cache: 'no-store', redirect: 'error', signal });
  if (res.status !== 200 || !res.body || !/^image\/png(?:;|$)/i.test(res.headers.get('content-type') ?? '')) {
    void res.body?.cancel().catch(() => {});
    if (
      (line === 'relay' || line === REMOTE_RELAY_METHOD) &&
      res.status === 429 &&
      res.headers.get('X-Media-Quota') === 'exhausted'
    ) {
      throw new ApiError('http', {
        status: res.status,
        message: '本月中转流量已用完',
        retryable: false,
      });
    }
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
  const ms = Math.max(1, performance.now() - start);
  if (line !== 'worker') return { ms };

  const family = res.headers.get('X-Media-Family');
  const colo = res.headers.get('X-Media-Colo');
  return {
    ms,
    protocol: PROTOCOLS.get(res.headers.get('X-Media-Protocol') ?? ''),
    family: family === 'IPv4' || family === 'IPv6' ? family : undefined,
    colo: colo && /^[A-Z]{3}$/.test(colo) ? colo : undefined,
  };
}

function reading(samples: Sample[] | string) {
  if (typeof samples === 'string') return { error: samples };
  const ms = samples.reduce((sum, sample) => sum + sample.ms, 0) / MEDIA_TEST_ROUNDS;
  // Count complete observations, not three independent totals. Otherwise H3 and IPv4
  // seen in different rounds could be mistaken for an IPv4/H3 connection.
  const counts = new Map<string, number>();
  for (const { protocol, family, colo } of samples) {
    const description = [protocol, family, colo].filter(Boolean).join(' · ');
    counts.set(description, (counts.get(description) ?? 0) + 1);
  }
  const speed = { ms, bytesPerSecond: (BYTES * 1000) / ms };
  if (counts.get('') === samples.length) return speed;
  const connections = Array.from(counts, ([label, count]) => `${label || '未知'} ×${count}`);
  return { ...speed, connections };
}

export async function testMediaSpeed(
  signal: AbortSignal,
  onProgress: (progress: MediaSpeedProgress) => void,
): Promise<MediaSpeedResult | null> {
  const byLine: Record<Line, Sample[] | string> = { direct: [], worker: [], relay: [], [REMOTE_RELAY_METHOD]: [] };
  for (const [index, line] of probeOrder().entries()) {
    if (signal.aborted) return null;
    const samples = byLine[line];
    if (typeof samples === 'string') continue; // Do not retry a failed line or rank partial samples.
    const report = (bytes: number) => {
      if (signal.aborted) return;
      const percent = ((index + bytes / BYTES) / PROBE_COUNT) * 100;
      onProgress({ line, round: Math.floor(index / MEDIA_TEST_LINES.length) + 1, percent });
    };
    report(0);
    const deadline = deadlineSignal(signal, DEADLINE_MS);
    try {
      samples.push(await measure(line, deadline.signal, report));
    } catch (error) {
      if (signal.aborted) return null;
      byLine[line] = apiErrorMessage(toApiError(error, deadline.timedOut()));
    } finally {
      deadline.dispose();
    }
  }
  if (signal.aborted) return null;
  return Object.fromEntries(MEDIA_TEST_LINES.map((line) => [line, reading(byLine[line])]));
}

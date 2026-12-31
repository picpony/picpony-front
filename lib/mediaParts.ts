import { ApiError } from '@/lib/api/errors';
import { saveDataRequested } from '@/lib/imageLoader';
import { directMediaUrl, isPublicOriginalImage } from '@/lib/mediaRoute';
import { speculationAllowed } from '@/lib/resource';

/** Only the full image has both of these values in a Philomena record. */
export interface OriginalProof {
  size?: number;
  sha512_hash?: string;
}

const MiB = 1024 * 1024;
export const MEDIA_STALL_MS = 20_000;
const FIRST_BLOCK = MiB / 2;
const MAX_BLOCK = 4 * MiB;
const MIN_FINISH_MS = 100;
const MAX_IDLE_TAIL_MS = 1000;

type Span = { start: number; end: number }; // Unread interval, end exclusive.
type ReadResult = 'complete' | 'unsupported' | 'failed';
type Lane = { url: string; block: number; retired: boolean };
type Active = {
  lane: Lane;
  span: Span;
  from: number;
  started: number;
  request: AbortController;
  done: Promise<ReadResult>;
};
type Prefix = (bytes: Uint8Array<ArrayBuffer>) => void;

export function canSplitOriginal(src: string, proof?: OriginalProof): proof is Required<OriginalProof> {
  if (!proof || !Number.isSafeInteger(proof.size) || !proof.size || proof.size < MiB || proof.size > 64 * MiB)
    return false;
  if (typeof proof.sha512_hash !== 'string' || !/^[a-f0-9]{128}$/i.test(proof.sha512_hash)) return false;
  if (!globalThis.crypto?.subtle || (typeof navigator !== 'undefined' && navigator.onLine === false)) return false;
  return isPublicOriginalImage(src) && speculationAllowed() && !saveDataRequested();
}

export function originalImageType(src: string) {
  const ext = src.slice(src.lastIndexOf('.') + 1);
  return 'image/' + (ext === 'jpg' ? 'jpeg' : ext);
}

async function matchesOriginal(bytes: Uint8Array<ArrayBuffer>, sha: string) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-512', bytes));
  return Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('') === sha.toLowerCase();
}

/** A 200 always describes the whole file. Direct CORS can hide Content-Range on 206. */
function validHeaders(response: Response, span: Span, size: number) {
  const { headers, status } = response;
  const type = headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  const range = headers.get('content-range');
  const length = headers.get('content-length');
  const expected = status === 200 ? size : span.end - span.start;
  if (!type || !/^image[/](?:png|jpeg|gif|webp|avif|apng)$/.test(type)) return false;
  if ((headers.get('content-encoding') ?? 'identity').toLowerCase() !== 'identity') return false;
  if (length !== null && (!/^\d+$/.test(length) || Number(length) !== expected)) return false;
  if (status === 200) return range === null;
  return status === 206 && (range === null || range === `bytes ${span.start}-${span.end - 1}/${size}`);
}

/** Only write validated, in-bounds bytes. A failed read leaves start at the first missing byte.
 * A range request may adopt an ignored Range on its first byte. A clean retry only accepts a 200. */
async function readSpan(
  url: string,
  span: Span,
  out: Uint8Array,
  request: AbortController,
  progress: (n: number) => void,
  range?: { acceptWhole: () => boolean },
): Promise<ReadResult> {
  const { signal } = request;
  const stalled = () => request.abort(new DOMException('No image bytes', 'TimeoutError'));
  let timer = setTimeout(stalled, MEDIA_STALL_MS);
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  try {
    const response = await fetch(url, {
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      signal,
      headers: range ? { Range: `bytes=${span.start}-${span.end - 1}` } : undefined,
    });
    const whole = response.status === 200;
    if (signal.aborted || !response.body || !validHeaders(response, span, out.length) || (!range && !whole)) {
      void response.body?.cancel().catch(() => {});
      return response.status === 416 ? 'unsupported' : 'failed';
    }
    const reader = response.body.getReader();
    const cancel = () => void reader.cancel().catch(() => {});
    signal.addEventListener('abort', cancel, { once: true });
    let adopt = whole ? range?.acceptWhole : undefined;
    for (;;) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) return 'failed';
      if (!value.length) continue;
      if (adopt && !adopt()) {
        cancel();
        return 'unsupported';
      }
      if (value.length > span.end - span.start) {
        cancel();
        return 'failed';
      }
      adopt = undefined;
      out.set(value, span.start);
      span.start += value.length;
      progress(value.length);
      signal.throwIfAborted();
      // A chunked response can delay EOF long after the last requested byte.
      // Stop at the exact boundary; the full digest still gates use of the file.
      if (span.start === span.end) {
        cancel();
        return 'complete';
      }
      clearTimeout(timer);
      timer = setTimeout(stalled, MEDIA_STALL_MS);
    }
  } catch {
    return 'failed';
  } finally {
    clearTimeout(timer);
  }
}

/** Compare a straggler's ETA with the cost of a fresh read at the idle lane's rate.
 * Include a round for setup. Compare elapsed times, not which request started a tick earlier. */
function handoffDelay(finished: Active, other: Active) {
  const now = Date.now();
  const duration = Math.max(1, now - finished.started);
  const age = Math.max(1, now - other.started);
  const rate = (finished.span.end - finished.from) / duration;
  const remaining = other.span.end - other.span.start;
  const received = other.span.start - other.from;
  const cost = duration + remaining / rate;
  const eta = received ? (remaining * age) / received : Infinity;
  // An earlier interval has been overtaken. A later one may have started in this same turn.
  const behind = other.from < finished.from || age >= Math.max(MIN_FINISH_MS, duration / 2);
  if (behind && eta > 2 * cost) return 0;
  return Math.min(MEDIA_STALL_MS, Math.max(MIN_FINISH_MS, cost));
}

/** Monotonic allocation: at most two owners and one hole left by a retired lane.
 * The surviving lane fills that hole, then takes the rest in one request. */
async function assemble(
  selected: string,
  out: Uint8Array<ArrayBuffer>,
  signal?: AbortSignal,
  onBytes?: (bytes: number) => void,
  onPrefix?: Prefix,
): Promise<ReadResult> {
  const lanes = [directMediaUrl(selected), selected].map((url) => ({ url, block: FIRST_BLOCK, retired: false }));
  const active = new Map<Lane, Active>();
  let cursor = 0;
  let gap: Span | undefined;
  let unsupported = 0;
  let received = 0;
  let prefix = 0;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    for (const job of active.values()) job.request.abort();
  };
  // Allow steady progress within the measured finish budget, but not a silent tail.
  const guardTail = (job: Active, budget: number) => {
    const { start } = job.span;
    const wait = Math.min(MAX_IDLE_TAIL_MS, budget);
    deadline = setTimeout(() => {
      if (job.span.start === start || wait === budget) job.request.abort();
      else guardTail(job, budget - wait);
    }, wait);
  };
  const progress = (n: number) => {
    received += n;
    onBytes?.(received);
    if (!onPrefix) return;
    let ready = gap?.start ?? cursor;
    for (const { span } of active.values()) {
      if (span.start < span.end) ready = Math.min(ready, span.start);
    }
    if (ready > prefix) {
      prefix = ready;
      onPrefix(out.subarray(0, ready));
    }
  };
  const retire = (job: Active) => {
    active.delete(job.lane);
    job.lane.retired = true;
    job.request.abort();
    // A hole contiguous with unassigned bytes can be filled by the same request.
    if (job.span.end === cursor) cursor = job.span.start;
    else gap = job.span;
  };
  const claim = (lane: Lane) => {
    if (lane.retired || active.has(lane)) return;
    let span = gap;
    gap = undefined;
    if (!span) {
      if (cursor === out.length) return;
      const single = lanes.some((l) => l.retired);
      const end = single || out.length - cursor < lane.block + MiB / 8 ? out.length : cursor + lane.block;
      span = { start: cursor, end };
      cursor = end;
    }
    const request = new AbortController();
    // If Range is ignored, only the selected line may become a whole-file read,
    // and only before any other bytes arrived. Don't issue another identical GET.
    const acceptWhole = () => {
      if (lane.url !== selected || received) return false;
      for (const peer of active.values()) if (peer.lane !== lane) retire(peer);
      span.start = 0;
      span.end = cursor = out.length;
      gap = undefined;
      return true;
    };
    const started = Date.now();
    const done = new Promise<ReadResult>((resolve) => {
      // Even a fetch which settles late after abort cannot keep the lane occupied.
      request.signal.addEventListener('abort', () => resolve('failed'), { once: true });
      void readSpan(lane.url, span, out, request, progress, { acceptWhole }).then(resolve);
    });
    active.set(lane, { lane, span, from: span.start, started, request, done });
  };
  signal?.addEventListener('abort', stop, { once: true });
  try {
    for (;;) {
      signal?.throwIfAborted();
      if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new ApiError('network');
      for (const lane of lanes) claim(lane);
      if (!active.size) {
        if (received === out.length) return 'complete';
        return !received && unsupported === lanes.length ? 'unsupported' : 'failed';
      }
      const { job, result } = await Promise.race(
        [...active.values()].map((job) => job.done.then((result) => ({ job, result }))),
      );
      clearTimeout(deadline);
      if (job.lane.retired) continue;
      if (result !== 'complete') {
        if (result === 'unsupported') unsupported++;
        retire(job);
        continue;
      }
      active.delete(job.lane);
      if (Date.now() - job.started < 1200) job.lane.block = Math.min(MAX_BLOCK, job.lane.block * 2);
      const [other] = active.values();
      if (!other || other.span.start === other.span.end) continue;
      // A blocked prefix holds up painting even if more ranges are still available.
      const last = cursor === out.length;
      if (!last && other.from > job.from) continue;
      const delay = handoffDelay(job, other);
      if (!delay) retire(other);
      else if (last) guardTail(other, delay);
    }
  } finally {
    clearTimeout(deadline);
    stop();
    signal?.removeEventListener('abort', stop);
  }
}

/** One verified result for the viewer, Save or ZIP. At most one whole-file attempt,
 * reusing the allocation but never the old preview prefix. */
export async function readImageParts(
  selected: string,
  proof: Required<OriginalProof>,
  signal?: AbortSignal,
  onBytes?: (bytes: number) => void,
  onPrefix?: Prefix,
) {
  signal?.throwIfAborted();
  const out = new Uint8Array(proof.size);
  const result = await assemble(selected, out, signal, onBytes, onPrefix);
  signal?.throwIfAborted();
  if (result !== 'complete' || !(await matchesOriginal(out, proof.sha512_hash))) {
    signal?.throwIfAborted();
    if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new ApiError('network');
    const request = new AbortController();
    const stop = () => request.abort();
    const span = { start: 0, end: out.length };
    const progress = () => {
      onBytes?.(span.start);
      onPrefix?.(out.subarray(0, span.start));
    };
    signal?.addEventListener('abort', stop, { once: true });
    try {
      onPrefix?.(out.subarray(0, 0));
      // Explicit lack of Range support is not a failure of the selected line.
      const url = result === 'unsupported' ? selected : directMediaUrl(selected);
      const retry = await readSpan(url, span, out, request, progress);
      signal?.throwIfAborted();
      if (retry !== 'complete' || !(await matchesOriginal(out, proof.sha512_hash))) throw new ApiError('invalid');
    } finally {
      signal?.removeEventListener('abort', stop);
    }
  }
  signal?.throwIfAborted();
  return { chunks: [out], length: out.length, type: originalImageType(selected) };
}

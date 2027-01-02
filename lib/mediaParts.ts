import { ApiError } from '@/lib/api/errors';
import { saveDataRequested } from '@/lib/imageLoader';
import { completePng } from '@/lib/mediaPng';
import { directMediaUrl, isPublicOriginalImage } from '@/lib/mediaRoute';
import { speculationAllowed } from '@/lib/resource';

/** The published size and digest describe only the full image. */
export type SplitProof = { size: number; sha512_hash: string; width?: number; height?: number };
export type OriginalProof = Partial<SplitProof>;

const MiB = 1024 * 1024;
export const MEDIA_STALL_MS = 20_000;
const FIRST_BLOCK = MiB / 2;
const TWO_RANGE_LIMIT = 4 * MiB;
const MIN_PEER_PROGRESS = FIRST_BLOCK / 4;
const MIN_FINISH_MS = 100;
const MAX_IDLE_TAIL_MS = 1000;

type Span = { start: number; end: number }; // Unread interval, end exclusive.
type FileLength = { size: number; exact: boolean };
type ReadResult = 'complete' | 'unsupported' | 'failed';
type SpanResult = ReadResult | FileLength; // A length alone requires a clean read.
type ReadMode =
  { acceptWhole: (length: FileLength) => boolean; acceptEnd: (end: FileLength) => boolean } | { retry: FileLength };
type Lane = { url: string; retired: boolean; firstByte?: number };
type Active = {
  lane: Lane;
  span: Span;
  from: number;
  started: number;
  request: AbortController;
  done: Promise<SpanResult>;
};
type Prefix = (bytes: Uint8Array<ArrayBuffer>, total: number) => void;
type ObserveResponse = (headers: Headers, receivedAt: number, whole: boolean) => void;

export function hasOriginalProof(src: string, proof?: OriginalProof): proof is SplitProof {
  if (!proof || !Number.isSafeInteger(proof.size) || !proof.size || proof.size < MiB || proof.size > 64 * MiB)
    return false;
  if (typeof proof.sha512_hash !== 'string' || !/^[a-f0-9]{128}$/i.test(proof.sha512_hash)) return false;
  return !!globalThis.crypto?.subtle && isPublicOriginalImage(src);
}

export function canSplitOriginal(src: string, proof?: OriginalProof): proof is SplitProof {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  return hasOriginalProof(src, proof) && speculationAllowed() && !saveDataRequested();
}

export function originalImageType(src: string) {
  const ext = src.slice(src.lastIndexOf('.') + 1);
  return 'image/' + (ext === 'jpg' ? 'jpeg' : ext);
}

export async function matchesOriginal(bytes: Uint8Array<ArrayBuffer>, proof: SplitProof, type: string) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-512', bytes));
  if (Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('') === proof.sha512_hash.toLowerCase())
    return true;
  // Only direct responses can shorten the file. A repacked PNG can have a stale digest too.
  if (bytes.length >= proof.size || type !== 'image/png' || !proof.width || !proof.height) return false;
  return completePng(bytes, proof.width, proof.height);
}

/** DerpiCDN can hide Content-Range from the browser. A clipped 206 gives a new
 * length; a 416 without that header only gives an upper bound. */
function responseLength(
  response: Response,
  span: Span,
  size: number,
  url: string,
  mode: ReadMode,
): FileLength | undefined {
  const { headers, status } = response;
  const range = headers.get('content-range');
  if (status === 416 && span.start > 0) {
    if (range === null) return { size: span.start, exact: false };
    const total = Number(/^bytes \*\/(\d+)$/i.exec(range)?.[1]);
    if (total > 0 && total <= span.start) return { size: total, exact: true };
  }
  if (status !== 200 && status !== 206) return;
  const type = headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (!type || !/^image[/](?:png|jpeg|gif|webp|avif|apng)$/.test(type)) return;
  if ((headers.get('content-encoding') ?? 'identity').toLowerCase() !== 'identity') return;
  const raw = headers.get('content-length');
  if (raw !== null && !/^\d+$/.test(raw)) return;
  const length = raw === null ? null : Number(raw);
  if (status === 200) {
    if (range !== null) return;
    if (length === null || length === size) return { size, exact: true };
    if (length <= 0 || length > size || type !== originalImageType(url)) return;
    if ('retry' in mode) {
      const expected = mode.retry;
      if (expected.exact ? length !== expected.size : length > expected.size) return;
    }
    return { size: length, exact: true };
  }
  if ('retry' in mode) return;
  let total = size;
  if (range !== null) total = Number(/\/(\d+)$/.exec(range)?.[1]);
  else if (length !== null && length < span.end - span.start) total = span.start + length;
  if (!Number.isSafeInteger(total) || total <= span.start || total > size) return;
  const end = Math.min(span.end, total);
  if (length !== null && length !== end - span.start) return;
  if (range !== null && range !== `bytes ${span.start}-${end - 1}/${total}`) return;
  return { size: total, exact: true };
}

/** Only write validated, in-bounds bytes. A failed read leaves start at the first missing byte.
 * A range request may adopt an ignored Range on its first byte. A clean retry only accepts a 200. */
async function readSpan(
  url: string,
  span: Span,
  out: Uint8Array,
  request: AbortController,
  progress: (n: number) => void,
  mode: ReadMode,
  observe?: ObserveResponse,
): Promise<SpanResult> {
  const range = 'acceptWhole' in mode;
  const { signal } = request;
  const stalled = () => request.abort(new DOMException('No image bytes', 'TimeoutError'));
  let timer = setTimeout(stalled, MEDIA_STALL_MS);
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  try {
    const response = await fetch(url, {
      credentials: 'omit',
      redirect: 'error',
      // A native <img> may already have the whole file. A clean retry must bypass it.
      cache: range && observe ? 'default' : 'no-store',
      signal,
      headers: range ? { Range: `bytes=${span.start}-${span.end - 1}` } : undefined,
    });
    const receivedAt = Date.now();
    const discard = (result: SpanResult) => {
      void response.body?.cancel().catch(() => {});
      return result;
    };
    if (signal.aborted) return discard('failed');
    let length = responseLength(response, span, out.length, url, mode);
    if (range && length && length.size < out.length) {
      if (url !== directMediaUrl(url) || !isPublicOriginalImage(url)) length = undefined;
      else if (response.status !== 200 && !mode.acceptEnd(length)) return discard(length);
    }
    if (response.status === 416) return discard('unsupported');
    if (!response.body || !length) return discard('failed');
    if (!range) span.end = length.size;
    const requireEOF = response.status === 200 && length.size < out.length;
    const reader = response.body.getReader();
    const cancel = () => void reader.cancel().catch(() => {});
    signal.addEventListener('abort', cancel, { once: true });
    let adopt = response.status === 200 && range ? mode.acceptWhole : undefined;
    for (;;) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) return span.start === span.end ? 'complete' : 'failed';
      if (!value.length) continue;
      if (adopt && !adopt(length)) {
        cancel();
        return 'unsupported';
      }
      if (value.length > span.end - span.start) {
        cancel();
        return 'failed';
      }
      // Only responses that actually supplied bytes contribute to the file’s freshness.
      observe?.(response.headers, receivedAt, response.status === 200);
      observe = undefined;
      adopt = undefined;
      out.set(value, span.start);
      span.start += value.length;
      progress(value.length);
      signal.throwIfAborted();
      // A changed whole file needs an exact EOF. Ranges need not wait for delayed EOF.
      if (span.start === span.end && !requireEOF) {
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

// A shared connection can overlap the next request’s setup with the longer second
// read. At equal rates the four spans are 1:2:2:1, so only a sixth waits at EOF.
function openingRanges(size: number, stagger: boolean) {
  if (size <= TWO_RANGE_LIMIT) return { first: Math.ceil(size / 2), end: size };
  if (stagger && size >= 8 * MiB) return { first: Math.ceil(size / 6), end: Math.ceil(size / 2) };
  return { first: FIRST_BLOCK, end: 2 * FIRST_BLOCK };
}

function nextBoundary(cursor: number, size: number, opening: ReturnType<typeof openingRanges>, peer?: Active) {
  if (!cursor) return opening.first;
  if (cursor === opening.first) return Math.min(opening.end, size);
  if (cursor !== opening.end || !peer) return size;

  // Split by bytes delivered over the same interval, excluding both opening ranges.
  const peerSize = peer.span.end - peer.from;
  const finished = opening.end - peerSize;
  const received = peer.span.start - peer.from;
  const share = Math.ceil((size * finished) / (finished + received));
  const end = peerSize + share;
  return size - end < FIRST_BLOCK ? size : end;
}

/** Include a setup allowance, not the full time to transfer the previous block. */
function handoffDelay(finished: Active, other: Active, last: boolean) {
  const now = Date.now();
  const duration = Math.max(1, now - finished.started);
  const age = Math.max(1, now - other.started);
  const rate = (finished.span.end - finished.from) / duration;
  const remaining = other.span.end - other.span.start;
  const received = other.span.start - other.from;
  // The winner may have been buffered and arrived only a task ahead of its peer.
  // Allow a short grace period only when setup dominated the entire final read.
  const streaming = now - (finished.lane.firstByte ?? now);
  if (last && !received && age < MAX_IDLE_TAIL_MS && streaming < duration / 4) return MIN_FINISH_MS;
  const cost = Math.max(MIN_FINISH_MS, duration / 4 + remaining / rate);
  const eta = received ? (remaining * age) / received : Infinity;
  // An earlier interval has been overtaken. A later one may have started in this same turn.
  const behind = other.from < finished.from || age >= Math.max(MIN_FINISH_MS, duration / 2);
  if (behind && eta > 1.5 * cost) return 0;
  return Math.min(MEDIA_STALL_MS, cost);
}

/** Monotonic allocation: at most two owners and one hole left by a retired lane.
 * The surviving lane fills that hole, then takes the rest in one request. */
async function assemble(
  selected: string,
  out: Uint8Array<ArrayBuffer>,
  signal?: AbortSignal,
  onBytes?: (bytes: number) => void,
  onPrefix?: Prefix,
  observe?: ObserveResponse,
): Promise<{ status: ReadResult; limit: FileLength }> {
  const direct = directMediaUrl(selected);
  const lanes = [direct, selected].map((url) => ({ url, retired: false }));
  const opening = openingRanges(out.length, selected === direct && !!onPrefix);
  let limit = { size: out.length, exact: true };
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
  // Only a measured handoff has a finish budget. A grace period waits for the
  // first byte, not the entire file; ordinary progress renews the idle check.
  const guardTail = (job: Active, budget = Infinity) => {
    const { start } = job.span;
    const wait = Math.min(MAX_IDLE_TAIL_MS, budget);
    deadline = setTimeout(() => {
      if (job.span.start === start) job.request.abort();
      else if (start === job.from) guardTail(job);
      else if (wait === budget) job.request.abort();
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
      onPrefix(out.subarray(0, ready), limit.size);
    }
  };
  const release = (job: Active) => {
    active.delete(job.lane);
    job.request.abort();
    // A hole contiguous with unassigned bytes can be filled by the same request.
    if (job.span.end === cursor) cursor = job.span.start;
    else gap = job.span;
  };
  const retire = (job: Active) => {
    job.lane.retired = true;
    release(job);
  };
  const claim = (lane: Lane) => {
    if (lane.retired || active.has(lane)) return;
    let span = gap;
    gap = undefined;
    if (!span) {
      const { size } = limit;
      if (cursor === size) return;
      const [peer] = active.values();
      const end = lanes.some((l) => l.retired) ? size : nextBoundary(cursor, size, opening, peer);
      span = { start: cursor, end };
      cursor = end;
    }
    const request = new AbortController();
    const acceptEnd = (next: FileLength) => {
      // Never mix two origins under a changed length or discard already accepted bytes.
      const end = next.size;
      if (selected !== direct || end > limit.size || received > end) return false;
      if (end < cursor) {
        const peer = [...active.values()].find((job) => job.lane !== lane);
        if (span.end !== cursor && (peer?.from !== span.end || peer.span.end !== cursor)) return false;
        if (peer && peer.span.end > end) {
          if (peer.span.start !== peer.from) return false;
          if (peer.from >= end) retire(peer);
          else peer.span.end = end;
        }
        // A 416 can arrive before the earlier range that contains EOF. Its own
        // interval is empty; retiring it must not move the cursor past EOF.
        span.start = Math.min(span.start, end);
        span.end = Math.min(span.end, end);
        cursor = end;
      }
      limit = next;
      return true;
    };
    // If Range is ignored, only the selected line may become a whole-file read,
    // and only before any other bytes arrived. Don't issue another identical GET.
    const acceptWhole = (length: FileLength) => {
      if (lane.url !== selected || received) return false;
      for (const peer of active.values()) if (peer.lane !== lane) retire(peer);
      limit = length;
      span.start = 0;
      span.end = cursor = length.size;
      gap = undefined;
      return true;
    };
    const started = Date.now();
    lane.firstByte = undefined;
    const report = (n: number) => {
      lane.firstByte ??= Date.now();
      progress(n);
    };
    const done = new Promise<SpanResult>((resolve) => {
      // Even a fetch which settles late after abort cannot keep the lane occupied.
      request.signal.addEventListener('abort', () => resolve('failed'), { once: true });
      void readSpan(lane.url, span, out, request, report, { acceptWhole, acceptEnd }, observe).then(resolve);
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
        if (!received && unsupported === lanes.length) return { status: 'unsupported', limit };
        return { status: received === limit.size ? 'complete' : 'failed', limit };
      }
      const { job, result } = await Promise.race(
        [...active.values()].map((job) => job.done.then((result) => ({ job, result }))),
      );
      clearTimeout(deadline);
      if (job.lane.retired) continue;
      if (typeof result === 'object') return { status: 'failed', limit: result };
      if (result !== 'complete') {
        // A whole response can fail at EOF after filling its span. There is no suffix to repair.
        if (result === 'failed' && job.span.start === job.span.end) return { status: 'failed', limit };
        if (result === 'unsupported') unsupported++;
        retire(job);
        // Repair a broken prefix before waiting on a potentially file-sized tail.
        // Before the first byte the selected request can still adopt a whole 200.
        const [tail] = active.values();
        if (gap && received && tail && tail.span.end === cursor && tail.span.end - tail.span.start > FIRST_BLOCK) {
          release(tail);
        }
        continue;
      }
      active.delete(job.lane);
      const [other] = active.values();
      if (!other || other.span.start === other.span.end) continue;
      const last = cursor === limit.size;
      // Give a productive opening lane its weighted share. Compare finish times
      // only within a wave, never against a fresh tail or the same final URL.
      const newTail = job.from < opening.end && other.from >= opening.end;
      if (newTail && !last) continue;
      const productive = !last && other.span.start - other.from >= MIN_PEER_PROGRESS;
      if (productive || newTail || (last && selected === direct)) {
        guardTail(other);
        continue;
      }
      const delay = handoffDelay(job, other, last);
      if (!delay) retire(other);
      else guardTail(other, last ? delay : undefined);
    }
  } finally {
    clearTimeout(deadline);
    stop();
    signal?.removeEventListener('abort', stop);
  }
}

/** One result for the viewer, Save or ZIP. At most one whole-file attempt,
 * reusing the allocation but never the old preview prefix. */
export async function readImageParts(
  selected: string,
  proof: SplitProof,
  signal?: AbortSignal,
  onBytes?: (bytes: number) => void,
  onPrefix?: Prefix,
  observe?: ObserveResponse,
) {
  signal?.throwIfAborted();
  const out = new Uint8Array(proof.size);
  const type = originalImageType(selected);
  const { status, limit } = await assemble(selected, out, signal, onBytes, onPrefix, observe);
  signal?.throwIfAborted();
  let file = out.subarray(0, limit.size);
  if (status !== 'complete' || !(await matchesOriginal(file, proof, type))) {
    signal?.throwIfAborted();
    if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new ApiError('network');
    const request = new AbortController();
    const stop = () => request.abort();
    const span = { start: 0, end: out.length };
    const progress = () => {
      onBytes?.(span.start);
      onPrefix?.(out.subarray(0, span.start), span.end);
    };
    signal?.addEventListener('abort', stop, { once: true });
    try {
      onPrefix?.(out.subarray(0, 0), out.length);
      // Explicit lack of Range support is not a failure of the selected line.
      const url = status === 'unsupported' ? selected : directMediaUrl(selected);
      const retry = await readSpan(url, span, out, request, progress, { retry: limit }, observe);
      signal?.throwIfAborted();
      if (retry !== 'complete') throw new ApiError('invalid');
      file = out.subarray(0, span.end);
      if (!(await matchesOriginal(file, proof, type))) throw new ApiError('invalid');
    } finally {
      signal?.removeEventListener('abort', stop);
    }
  }
  signal?.throwIfAborted();
  return { chunks: [file], length: file.length, type };
}

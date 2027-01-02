import { ApiError } from '@/lib/api/errors';
import { saveDataRequested } from '@/lib/imageLoader';
import { completePng } from '@/lib/mediaPng';
import { directMediaUrl, isPublicOriginalMedia } from '@/lib/mediaRoute';

/** The published size and digest describe the original file, never a codec twin. */
export type SplitProof = {
  size: number;
  sha512_hash: string;
  width?: number;
  height?: number;
  format?: string | null;
  animated?: boolean;
};
export type OriginalProof = Partial<SplitProof>;

const MiB = 1024 * 1024;
export const MEDIA_STALL_MS = 20_000;
const FIRST_BLOCK = MiB / 2;
const TWO_RANGE_LIMIT = 4 * MiB;
const THREE_LANE_MIN = 8 * MiB;
const MIN_PEER_PROGRESS = FIRST_BLOCK / 4;
const MIN_FINISH_MS = 100;
const MAX_IDLE_TAIL_MS = 1000;

type Span = { start: number; end: number }; // Unread interval, end exclusive.
type FileLength = { size: number; exact: boolean };
type ReadResult = 'complete' | 'unsupported' | 'failed';
type SpanResult = ReadResult | FileLength; // A length alone requires a clean read.
type ReadMode =
  { acceptWhole: (length: FileLength) => boolean; acceptEnd: (end: FileLength) => boolean } | { retry: FileLength };
type Lane = { url: string; retired: boolean; last?: Active };
type Active = {
  lane: Lane;
  span: Span;
  from: number;
  started: number;
  firstByte?: number;
  finished: number;
  timer?: ReturnType<typeof setTimeout>;
  request: AbortController;
  done: Promise<SpanResult>;
};
type Prefix = (bytes: Uint8Array<ArrayBuffer>, total: number) => void;
type ObserveResponse = (headers: Headers, receivedAt: number, whole: boolean) => void;

export function hasOriginalProof(src: string, proof?: OriginalProof): proof is SplitProof {
  if (!proof || !Number.isSafeInteger(proof.size) || !proof.size || proof.size < MiB || proof.size > 64 * MiB)
    return false;
  if (typeof proof.sha512_hash !== 'string' || !/^[a-f0-9]{128}$/i.test(proof.sha512_hash)) return false;
  if (!globalThis.crypto?.subtle || !isPublicOriginalMedia(src)) return false;
  return (
    !proof.format || (typeof proof.format === 'string' && matchingType(src, mediaType(proof.format.toLowerCase())))
  );
}

export function canSplitOriginal(src: string, proof?: OriginalProof): proof is SplitProof {
  if (typeof navigator === 'undefined' || navigator.onLine === false || saveDataRequested()) return false;
  return hasOriginalProof(src, proof);
}

function mediaType(ext: string) {
  if (ext === 'webm' || ext === 'mp4') return 'video/' + ext;
  return 'image/' + (ext === 'jpg' ? 'jpeg' : ext);
}

export function originalMediaType(src: string) {
  return mediaType(src.slice(src.lastIndexOf('.') + 1));
}

function matchingType(url: string, type?: string) {
  const expected = originalMediaType(url);
  return (
    type === expected ||
    (type === 'image/apng' && expected === 'image/png') ||
    (type === 'image/png' && expected === 'image/apng')
  );
}

export async function matchesOriginal(bytes: Uint8Array<ArrayBuffer>, proof: SplitProof, type: string) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-512', bytes));
  if (Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('') === proof.sha512_hash.toLowerCase())
    return true;
  // Only direct responses can shorten the file. A repacked PNG can have a stale digest too.
  if (bytes.length >= proof.size || type !== 'image/png' || !proof.width || !proof.height) return false;
  if (proof.animated || proof.format?.toLowerCase() === 'apng') return false;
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
  if (!matchingType(url, type)) return;
  if ((headers.get('content-encoding') ?? 'identity').toLowerCase() !== 'identity') return;
  const raw = headers.get('content-length');
  if (raw !== null && !/^\d+$/.test(raw)) return;
  const length = raw === null ? null : Number(raw);
  if (status === 200) {
    if (range !== null) return;
    if (length === null || length === size) return { size, exact: true };
    if (length <= 0 || length > size || type !== originalMediaType(url)) return;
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

// A late fetch cannot keep a revoked range or a cancelled recovery alive.
function waitForRead(request: AbortController, read: Promise<SpanResult>) {
  return new Promise<SpanResult>((resolve) => {
    if (request.signal.aborted) return resolve('failed');
    request.signal.addEventListener('abort', () => resolve('failed'), { once: true });
    void read.then(resolve);
  });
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
  const stalled = () => request.abort(new DOMException('No media bytes', 'TimeoutError'));
  let timer = setTimeout(stalled, MEDIA_STALL_MS);
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  try {
    const response = await fetch(url, {
      credentials: 'omit',
      redirect: 'error',
      // A native <img> may already have the whole file. A clean retry must bypass it.
      cache: range ? 'default' : 'no-store',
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
      if (url !== directMediaUrl(url) || !isPublicOriginalMedia(url)) length = undefined;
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

// Keep two adjacent openings on the critical path. The third direct slot only
// joins after a useful sample; starting it earlier competes with the prefix.
function openingRanges(size: number, shared: boolean) {
  if (size <= TWO_RANGE_LIMIT) return [Math.ceil(size / 2), size];
  if (shared) return [Math.ceil(size / 6), Math.ceil(size / 2)];
  return [FIRST_BLOCK, 2 * FIRST_BLOCK];
}

// Deduct both opening ranges from the shares measured over the same interval.
// An extra reader draws from the direct budget, not a second vote for that route.
function divideTail(tail: Span, fast: Active, peer: Active, direct: string) {
  const done = fast.span.end - fast.from;
  const other = peer.span.start - peer.from;
  // A cold connection has no throughput sample yet. Leave work it can claim
  // after startup without stopping the reader that is already delivering data.
  const split =
    !other && tail.end >= 16 * MiB
      ? tail.start + Math.ceil(((tail.end - tail.start) * 2) / 3)
      : tail.start + Math.ceil((tail.end * done) / (done + other)) - done;
  if (Math.min(split - tail.start, tail.end - split) < FIRST_BLOCK) return { spans: [tail] };
  const first = { start: tail.start, end: split };
  const last = { start: split, end: tail.end };
  const spans = [first, last];
  // Avoid competing with a fast prefix or spinning up another slow direct read.
  if (tail.end < THREE_LANE_MIN || other < done * 0.8) return { spans };
  if (fast.lane.url === peer.lane.url) {
    // Stagger both tail setups under the longer opening without an extra GET.
    const mid = first.start + Math.ceil((tail.end - tail.start) * 0.4);
    return { spans: [{ start: tail.start, end: mid }], extra: { start: mid, end: tail.end } };
  }
  const lead = fast.lane.url === direct;
  const part = lead ? first : last;
  const directBytes = part.end - part.start;
  const front = Math.ceil(directBytes / 4);
  if (front < FIRST_BLOCK) return { spans };
  // Keep the leading range short so the relay can contribute to a contiguous preview.
  const extra = { start: tail.end - directBytes + front, end: tail.end };
  const head = { start: part.start, end: part.start + front };
  return { spans: lead ? [head, { start: head.end, end: extra.start }] : [first, head], extra };
}

// Give a buffered peer one turn to start. A productive transfer keeps its bytes
// until the free reader can beat its estimated finish including request setup.
function handoffDelay(fast: Active, peer: Active, received: number, elapsed: number) {
  const duration = Math.max(1, fast.finished - fast.started);
  const setup = (fast.firstByte ?? fast.finished) - fast.started;
  const left = peer.span.end - peer.span.start;
  const rate = (fast.span.end - fast.from) / duration;
  const cost = Math.max(MIN_FINISH_MS, Math.min(setup, duration / 4) + left / rate);
  const buffered = setup >= duration * 0.75 || duration < 25;
  if (!received && elapsed < MAX_IDLE_TAIL_MS && buffered) {
    return Math.min(MAX_IDLE_TAIL_MS, Math.max(MIN_FINISH_MS, setup));
  }
  const eta = received ? (left * Math.max(1, elapsed)) / received : Infinity;
  const behind = peer.from < fast.from || Date.now() - peer.started >= Math.max(MIN_FINISH_MS, duration / 2);
  return behind && eta > 1.5 * cost ? 0 : Math.min(MAX_IDLE_TAIL_MS, cost);
}

function ensureOnline(signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new ApiError('network');
}

/** Every missing byte is either in the ordered queue or owned by exactly one request.
 * Revoking a request puts only its unread suffix back, even with multiple holes. */
async function assemble(
  selected: string,
  out: Uint8Array<ArrayBuffer>,
  signal?: AbortSignal,
  onBytes?: (bytes: number) => void,
  onPrefix?: Prefix,
  observe?: ObserveResponse,
): Promise<{ status: ReadResult; limit: FileLength }> {
  const direct = directMediaUrl(selected);
  const lanes: Lane[] = [direct, selected].map((url) => ({ url, retired: false }));
  const active = new Map<Lane, Active>();
  const [first, openingEnd] = openingRanges(out.length, selected === direct);
  const pending: Span[] = [
    { start: 0, end: first },
    { start: first, end: openingEnd },
  ];
  if (openingEnd < out.length) pending.push({ start: openingEnd, end: out.length });
  let limit = { size: out.length, exact: true };
  let unsupported = 0;
  let received = 0;
  let prefix = 0;
  let highWater = 0;

  function progress(job: Active, n: number) {
    job.firstByte ??= Date.now();
    highWater = Math.max(highWater, job.span.start);
    received += n;
    onBytes?.(received);
    if (!onPrefix) return;
    let ready = pending[0]?.start ?? limit.size;
    for (const { span } of active.values()) {
      if (span.start < span.end) ready = Math.min(ready, span.start);
    }
    if (ready > prefix) {
      prefix = ready;
      onPrefix(out.subarray(0, ready), limit.size);
    }
  }

  function release(job: Active, retire = true) {
    const { lane, request, span } = job;
    active.delete(lane);
    clearTimeout(job.timer);
    lane.retired = retire;
    request.abort();
    if (span.start >= span.end) return;
    pending.push(span);
    pending.sort((a, b) => a.start - b.start);
    for (let i = pending.length - 1; i > 0; i--) {
      if (pending[i - 1].end !== pending[i].start) continue;
      pending[i - 1].end = pending[i].end;
      pending.splice(i, 1);
    }
  }

  function acceptEnd(next: FileLength) {
    // A direct-only length correction must not invalidate a single accepted byte.
    const end = next.size;
    if (selected !== direct || end > limit.size || end < highWater) return false;
    limit = next;
    for (const span of pending) span.end = Math.min(span.end, end);
    while (pending.length && pending[pending.length - 1].start >= end) pending.pop();
    for (const job of active.values()) {
      job.span.end = Math.min(job.span.end, end);
      if (job.span.start >= end) release(job);
    }
    return true;
  }

  function claim(lane: Lane, extra?: Span) {
    if (lane.retired || active.has(lane)) return;
    const span = extra ?? pending.shift();
    if (!span) return;
    ensureOnline(signal);
    const acceptWhole = (length: FileLength) => {
      if (lane.url !== selected || received) return false;
      for (const peer of active.values()) if (peer.lane !== lane) release(peer);
      limit = length;
      span.start = 0;
      span.end = length.size;
      pending.length = 0;
      return true;
    };
    const request = new AbortController();
    const started = Date.now();
    const job: Active = {
      lane,
      span,
      from: span.start,
      started,
      finished: 0,
      request,
      done: waitForRead(
        request,
        readSpan(lane.url, span, out, request, (n) => progress(job, n), { acceptWhole, acceptEnd }, observe),
      ),
    };
    active.set(lane, job);
    // A repair can itself stall while another successful reader is already idle.
    if (!pending.length) {
      const idle = lanes.find((slot) => !slot.retired && !active.has(slot))?.last;
      if (idle) guard(idle, job);
    }
  }

  // Only a peer that has finished useful work can force a handoff. Look at
  // recent progress too, so a fast opening cannot mask a trickling tail.
  function guard(fast: Active, peer: Active, from = peer.from, since = peer.started) {
    clearTimeout(peer.timer);
    const { start, end } = peer.span;
    if (start >= end || fast.lane.retired) return;
    const now = Date.now();
    const busy = pending.length > 0 || active.has(fast.lane);
    // Opening samples cannot set a start deadline for the next wave when no reader is free.
    const newTail = fast.from < openingEnd && peer.from >= openingEnd;
    if (newTail && busy) return;
    const fresh = start === peer.from && (newTail || peer.started >= fast.finished);
    const blocked = start === 0 && busy && fast.from > 0;
    const opening = busy && start - from >= MIN_PEER_PROGRESS;
    const delay = fresh || opening ? MAX_IDLE_TAIL_MS : handoffDelay(fast, peer, start - from, now - since);
    if (!delay || blocked) {
      release(peer);
      return;
    }
    peer.timer = setTimeout(
      () => {
        if (fast.lane.retired) return;
        if (peer.span.start === start) peer.request.abort();
        else guard(fast, peer, start, now);
      },
      busy ? MAX_IDLE_TAIL_MS : delay,
    );
  }

  const stop = () => {
    for (const job of active.values()) {
      clearTimeout(job.timer);
      job.request.abort();
    }
  };
  signal?.addEventListener('abort', stop, { once: true });
  try {
    for (;;) {
      ensureOnline(signal);
      // Repair the prefix first, whether a read broke, went silent or kept trickling.
      if (received && pending.length && lanes.every((lane) => lane.retired || active.has(lane))) {
        const tail = [...active.values()].find(
          ({ from, span }) => from > pending[0].start && span.end - span.start > FIRST_BLOCK,
        );
        if (tail) release(tail, false);
      }
      for (const lane of lanes) claim(lane);
      if (!active.size) {
        if (!received && unsupported === lanes.length) return { status: 'unsupported', limit };
        return { status: received === limit.size ? 'complete' : 'failed', limit };
      }
      const { job, result } = await Promise.race(
        [...active.values()].map((job) => job.done.then((result) => ({ job, result }))),
      );
      if (active.get(job.lane) !== job) continue;
      clearTimeout(job.timer);
      if (typeof result === 'object') return { status: 'failed', limit: result };
      if (result !== 'complete') {
        if (result === 'failed' && job.span.start === job.span.end) return { status: 'failed', limit };
        if (result === 'unsupported') unsupported++;
        release(job);
        continue;
      }
      active.delete(job.lane);
      job.finished = Date.now();
      job.lane.last = job;
      const [other] = active.values();
      if (other && lanes.length === 2 && pending[0]?.start === openingEnd && job.from < openingEnd) {
        const { spans, extra } = divideTail(pending[0], job, other, direct);
        pending.splice(0, 1, ...spans);
        if (extra) {
          const spare = { url: direct, retired: false };
          lanes.push(spare);
          claim(spare, extra);
        }
      }
      for (const peer of active.values()) guard(job, peer);
    }
  } finally {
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
  const type = originalMediaType(selected);
  const { status, limit } = await assemble(selected, out, signal, onBytes, onPrefix, observe);
  signal?.throwIfAborted();
  let file = out.subarray(0, limit.size);
  if (status !== 'complete' || !(await matchesOriginal(file, proof, type))) {
    ensureOnline(signal);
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
      ensureOnline(signal);
      const retry = await waitForRead(request, readSpan(url, span, out, request, progress, { retry: limit }, observe));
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

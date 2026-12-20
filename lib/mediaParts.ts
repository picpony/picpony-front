import { acceleratedMediaUrl, directMediaUrl } from '@/lib/mediaRoute';

/** Only the full image has both of these values in a Philomena record. */
export interface OriginalProof {
  size?: number;
  sha512_hash?: string;
}

const MiB = 1024 * 1024;
const STALL_MS = 20_000;
type Span = { start: number; end: number }; // end exclusive; start advances only after a validated read.
type Lane = { url: string; tail: boolean; block: number; retired: boolean };
type Active = { lane: Lane; span: Span; started: number; request: AbortController; finished: Promise<boolean> };

export function canSplitOriginal(src: string, proof?: OriginalProof): proof is Required<OriginalProof> {
  if (!proof || !Number.isSafeInteger(proof.size) || !proof.size || proof.size < MiB || proof.size > 64 * MiB)
    return false;
  if (typeof proof.sha512_hash !== 'string' || !/^[a-f0-9]{128}$/i.test(proof.sha512_hash)) return false;
  if (!globalThis.crypto?.subtle || (typeof navigator !== 'undefined' && navigator.onLine === false)) return false;
  const direct = directMediaUrl(src);
  return (
    acceleratedMediaUrl(direct) !== direct &&
    /^https:[/][/]derpicdn[.]net[/]img[/](?:view[/][^?#]+|[^?#]+[/]full)[.](?:png|jpe?g|webp|avif|gif|apng)$/i.test(
      direct,
    )
  );
}

export async function matchesOriginal(bytes: Uint8Array<ArrayBuffer>, sha: string) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-512', bytes));
  return Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('') === sha.toLowerCase();
}

/** Direct CDN CORS hides Content-Range. Require exact lengths, validate exposed
 * boundaries, then verify the entire file against the upstream record before use. */
async function readSpan(
  url: string,
  span: Span,
  out: Uint8Array,
  controller: AbortController,
  progress: (n: number) => void,
) {
  const { signal } = controller;
  const stalled = () => controller.abort(new DOMException('No image bytes', 'TimeoutError'));
  let timer = setTimeout(stalled, STALL_MS);
  try {
    const response = await fetch(url, {
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      signal,
      headers: { Range: `bytes=${span.start}-${span.end - 1}` },
    });
    const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    const range = response.headers.get('content-range');
    const length = response.headers.get('content-length');
    if (
      response.status !== 206 ||
      !response.body ||
      !type ||
      !/^image[/](?:png|jpeg|gif|webp|avif|apng)$/.test(type) ||
      (length !== null && Number(length) !== span.end - span.start) ||
      (range !== null && range !== `bytes ${span.start}-${span.end - 1}/${out.length}`)
    ) {
      void response.body?.cancel().catch(() => {});
      return false;
    }
    const reader = response.body.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) return span.start === span.end;
      if (!value.length) continue;
      if (value.length > span.end - span.start) {
        controller.abort();
        return false;
      }
      out.set(value, span.start);
      span.start += value.length;
      progress(value.length);
      clearTimeout(timer);
      timer = setTimeout(stalled, STALL_MS);
    }
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Fetch from opposite ends, not two fixed halves. The faster lane claims more
 * work. If the last lane lags, stop it before claiming its unreceived suffix.
 * No HEAD or speculative full-file request. At most two Range reads in flight. */
export async function readImageParts(
  selected: string,
  proof: Required<OriginalProof>,
  signal?: AbortSignal,
  budget?: (bytes: number) => number,
) {
  signal?.throwIfAborted();
  const direct = directMediaUrl(selected);
  const lanes: Lane[] = [direct, selected].map((url, i) => ({ url, tail: i === 1, block: MiB / 2, retired: false }));
  const out = new Uint8Array(proof.size);
  let left = 0,
    right = out.length,
    received = 0;
  const active = new Set<Active>();
  const gaps: Span[] = [];
  const stop = () => {
    for (const job of active) job.request.abort();
  };
  signal?.addEventListener('abort', stop, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expired = false;
  const started = Date.now();
  const progress = (n: number) => {
    received += n;
    if (!budget) return;
    clearTimeout(timer);
    timer = setTimeout(
      () => {
        expired = true;
        stop();
      },
      Math.max(0, started + budget(received) - Date.now()),
    );
  };
  const claim = (lane: Lane) => {
    if (lane.retired || Array.from(active).some((j) => j.lane === lane)) return;
    let span = gaps.shift();
    if (!span) {
      const remaining = right - left;
      if (!remaining) return;
      const n = remaining > lane.block && remaining - lane.block >= MiB / 8 ? lane.block : remaining;
      if (lane.tail) {
        span = { start: right - n, end: right };
        right -= n;
      } else {
        span = { start: left, end: left + n };
        left += n;
      }
    }
    const request = new AbortController();
    const finished = readSpan(lane.url, span, out, request, progress);
    active.add({ lane, span, request, finished, started: Date.now() });
  };
  try {
    progress(0);
    for (;;) {
      signal?.throwIfAborted();
      if (expired || (typeof navigator !== 'undefined' && navigator.onLine === false)) return null;
      for (const lane of lanes) claim(lane);
      if (!active.size) break;
      const pending = [...active];
      const last =
        pending.length === 1 && left === right && !gaps.length && lanes.every((l) => !l.retired)
          ? pending[0]
          : undefined;
      // Avoid a second request on normal finishes. Only move remaining bytes after
      // the other lane has sat unused for an entire grace period.
      const grace = last ? setTimeout(() => last.request.abort(), 1500) : undefined;
      const { job, ok } = await Promise.race(pending.map((job) => job.finished.then((ok) => ({ job, ok }))));
      clearTimeout(grace);
      active.delete(job);
      if (!ok) {
        job.lane.retired = true;
        if (job.span.start < job.span.end) gaps.push(job.span);
      } else if (Date.now() - job.started < 1200) {
        job.lane.block = Math.min(job.lane.block * 2, 2 * MiB);
      }
    }
    if (received !== out.length || gaps.length || left !== right) return null;
    if (!(await matchesOriginal(out, proof.sha512_hash))) return null;
    signal?.throwIfAborted();
    const extension = direct.slice(direct.lastIndexOf('.') + 1).toLowerCase();
    return { chunks: [out], length: out.length, type: 'image/' + (extension === 'jpg' ? 'jpeg' : extension) };
  } finally {
    stop();
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}

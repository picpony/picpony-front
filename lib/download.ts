/**
 * Saving a picture's original file — the one path, shared by the detail's 下载原图 and the
 * lightbox's own download control, which used to disagree about the file's name and about what
 * counted as a success.
 *
 * - Use the same media line as the viewer, keeping the canonical URL for the file name.
 * - **Only a picture is saved.** A response that is not OK, or whose type is not an image or a
 *   video, is a failure — an error page saved as `123.png` was the old outcome.
 * - **A clean file name**: `<id>.<format>`.
 * - **A stalled transfer fails** rather than spinning for ever: no bytes for `MEDIA_STALL_MS` aborts it.
 *
 * The blob round trip is what lets `download` name a cross-origin file (the attribute is ignored
 * for another origin's URL). A failure throws `ApiError`; the caller reports it and offers the
 * file in a new tab, from the tap on the toast (a fresh gesture, which a popup blocker allows).
 */

import { ApiError, isAborted, toApiError } from '@/lib/api/errors';
import {
  canSplitOriginal,
  hasOriginalProof,
  matchesOriginal,
  MEDIA_STALL_MS,
  originalMediaType,
  readImageParts,
  type OriginalProof,
} from '@/lib/mediaParts';
import { directMediaUrl } from '@/lib/mediaRoute';
import { currentMediaUrl, readParallelMedia } from '@/lib/mediaSizeStore';
import { originalCache } from '@/lib/originalCache';

export interface DownloadSource extends OriginalProof {
  id: number;
  /** The original's URL — the record's `full` or `view_url`. */
  url: string;
}

const KNOWN_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'avif', 'webm', 'mp4', 'apng']);

/** `3901120.png` — the file name a download is given. */
export function downloadName({ id, url, format }: DownloadSource): string {
  const fromFormat = (format ?? '').toLowerCase().replace(/^\./, '');
  const fromUrl = url.split(/[?#]/, 1)[0].split('.').pop()?.toLowerCase() ?? '';
  const extension = KNOWN_EXTENSIONS.has(fromFormat) ? fromFormat : KNOWN_EXTENSIONS.has(fromUrl) ? fromUrl : '';
  return extension ? `${id}.${extension}` : String(id);
}

type TransferBudget = (bytes: number) => number;
type Progress = (bytes: number) => void;

/** One attempt owns its timer and chunks. A fallback must never append to a partial file. */
async function readMedia(url: string, signal?: AbortSignal, onBytes?: Progress) {
  signal?.throwIfAborted();
  const controller = new AbortController();
  const forward = () => controller.abort(signal?.reason);
  signal?.addEventListener('abort', forward, { once: true });
  const stall = () => controller.abort(new DOMException('stalled', 'TimeoutError'));
  let timer = setTimeout(stall, MEDIA_STALL_MS);
  try {
    const response = await fetch(url, { signal: controller.signal, credentials: 'omit', redirect: 'error' });
    const type = (response.headers.get('content-type') ?? '').split(';', 1)[0].trim().toLowerCase();
    const media = type.startsWith('image/') || type.startsWith('video/') || type === 'application/octet-stream';
    if (response.status !== 200 || !media || !response.body) {
      void response.body?.cancel().catch(() => {});
      throw new ApiError(response.ok ? 'invalid' : 'http', { status: response.status });
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let length = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value.length) continue;
      length += value.length;
      chunks.push(value as Uint8Array<ArrayBuffer>);
      onBytes?.(length);
      clearTimeout(timer);
      timer = setTimeout(stall, MEDIA_STALL_MS);
    }
    controller.signal.throwIfAborted();
    if (!length) throw new ApiError('invalid', { status: response.status });
    return { chunks, length, type };
  } catch (error) {
    signal?.throwIfAborted();
    // A stalled body may surface as AbortError even though our own timer expired.
    throw toApiError(error, controller.signal.aborted);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forward);
  }
}

/** Avoid allocating another file-sized buffer when the transfer is already contiguous. */
export function fileBytes({ chunks, length }: Awaited<ReturnType<typeof readMedia>>) {
  if (chunks.length === 1) return chunks[0];
  const bytes = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return bytes;
}

/** Freeze the route before the optional cache read. A verified hit is useful even
 * when the current device would no longer start a parallel transfer. */
function originalPlan(raw: string, proof?: OriginalProof, signal?: AbortSignal, allowSplit = true) {
  const url = currentMediaUrl(raw);
  const parallel = allowSplit && readParallelMedia() && canSplitOriginal(raw, proof);
  if (!parallel && !hasOriginalProof(raw, proof)) return { url };
  const cache = originalCache(raw, proof);
  const lookup = cache.read(
    signal,
    (bytes, type) => type === originalMediaType(raw) && matchesOriginal(bytes, proof, type),
  );
  return { url, lookup, split: parallel ? { proof, cache } : undefined };
}

async function readSelected(raw: string, proof?: OriginalProof, signal?: AbortSignal, onBytes?: Progress) {
  const { url, lookup, split } = originalPlan(raw, proof, signal);
  if (lookup) {
    const cached = await lookup;
    signal?.throwIfAborted();
    if (cached) {
      // The browser can revoke the backing store even for an in-memory Blob.
      const bytes =
        cached.bytes ??
        (await cached.blob.arrayBuffer().then(
          (buffer) => new Uint8Array(buffer),
          () => undefined,
        ));
      signal?.throwIfAborted();
      if (bytes) return { chunks: [bytes], length: bytes.length, type: cached.blob.type };
    }
  }
  // Feed the ZIP writer directly. Do not create a second file-sized Blob for every entry.
  return split ? readImageParts(url, split.proof, signal, onBytes) : readSingle(url, signal, onBytes);
}

/** A resolved native image keeps its original route and browser cache eligibility. */
async function readSingle(url: string, signal?: AbortSignal, onBytes?: Progress) {
  try {
    return await readMedia(url, signal, onBytes);
  } catch (error) {
    signal?.throwIfAborted();
    if (isAborted(error) || (typeof navigator !== 'undefined' && navigator.onLine === false)) throw error;
    const direct = directMediaUrl(url);
    if (direct === url) throw error;
    return readMedia(direct, signal, onBytes);
  }
}

/** One deadline per ZIP entry, including retries. Credit each byte at most once. */
export async function readDownload(raw: string, signal?: AbortSignal, budget?: TransferBudget, proof?: OriginalProof) {
  signal?.throwIfAborted();
  if (!budget) return readSelected(raw, proof, signal);
  const controller = new AbortController();
  const forward = () => controller.abort(signal?.reason);
  signal?.addEventListener('abort', forward, { once: true });
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let credited = -1;
  const expire = () => controller.abort(new ApiError('timeout'));
  const progress = (bytes: number) => {
    if (bytes <= credited) return;
    credited = bytes;
    clearTimeout(timer);
    const remaining = started + budget(bytes) - Date.now();
    if (remaining <= 0) expire();
    else timer = setTimeout(expire, remaining);
  };
  try {
    progress(0);
    const file = await readSelected(raw, proof, controller.signal, progress);
    controller.signal.throwIfAborted();
    return file;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forward);
  }
}

/** Both the viewer and standalone Save check the same file before choosing a transport. */
function resolveOriginal(
  raw: string,
  proof: OriginalProof,
  signal: AbortSignal | undefined,
  allowSplit: boolean,
  onPrefix?: (bytes: Uint8Array<ArrayBuffer>, total: number) => void,
) {
  const { url, lookup, split } = originalPlan(raw, proof, signal, allowSplit);
  if (!split && !lookup) return url;

  const load = async () => {
    if (lookup) {
      const cached = await lookup;
      signal?.throwIfAborted();
      if (cached) return cached.blob;
    }
    if (!split) return url;
    const file = await readImageParts(url, split.proof, signal, undefined, onPrefix, split.cache.observe);
    const blob = new Blob(file.chunks, { type: file.type });
    if (!signal?.aborted) split.cache.write(blob);
    return blob;
  };
  return load();
}

/** A cache hit still gets an independent release handle. A native miss keeps its URL. */
export function startParallelOriginal(raw: string, proof: OriginalProof, allowSplit = true) {
  const controller = new AbortController();
  let prefix: Uint8Array<ArrayBuffer> | undefined;
  let preview: ((bytes: Uint8Array<ArrayBuffer>) => void) | undefined;
  const pending = resolveOriginal(raw, proof, controller.signal, allowSplit, (bytes, total) => {
    prefix = bytes.length < total ? bytes : undefined;
    if (prefix) preview?.(prefix);
  });
  if (typeof pending === 'string') return null;
  const result = pending
    .catch(() => null)
    .finally(() => {
      prefix = undefined;
      preview = undefined;
    });
  let saving = false;
  return {
    raw,
    result,
    watchPrefix(listener: (bytes: Uint8Array<ArrayBuffer>) => void) {
      preview = listener;
      if (prefix) listener(prefix);
      return () => {
        if (preview === listener) preview = undefined;
      };
    },
    forSave() {
      saving = true;
      return result;
    },
    release() {
      if (!saving) controller.abort();
    },
  };
}

export type ParallelOriginal = NonNullable<ReturnType<typeof startParallelOriginal>>;
export type OriginalRequest = ParallelOriginal | { raw: string; nativeUrl: string };

/** Hand a blob to the browser's own download. */
export function saveBlob(blob: Blob, name: string, lifetime = 10_000) {
  const anchor = document.createElement('a');
  const href = URL.createObjectURL(blob);
  try {
    anchor.href = href;
    anchor.download = name;
    anchor.rel = 'noopener';
    document.body.appendChild(anchor);
    anchor.click();
  } finally {
    anchor.remove();
    // Revoking in the same task cancels the download in some engines.
    setTimeout(() => URL.revokeObjectURL(href), lifetime);
  }
}

/**
 * Download the original. Resolves once the browser has the file; throws `ApiError` on failure,
 * or the caller's `AbortError` when it cancelled.
 */
export async function downloadOriginal(
  source: DownloadSource,
  signal?: AbortSignal,
  viewer?: OriginalRequest | null,
): Promise<void> {
  if (!source.url) throw new ApiError('network');
  signal?.throwIfAborted();
  try {
    const request = viewer?.raw === source.url ? viewer : null;
    let result =
      request && 'forSave' in request
        ? await request.forSave()
        : (request?.nativeUrl ?? (await resolveOriginal(source.url, source, signal, true)));
    signal?.throwIfAborted();
    if (!result) throw new ApiError('invalid');
    if (typeof result === 'string') {
      const file = await readSingle(result, signal);
      signal?.throwIfAborted();
      result = new Blob(file.chunks, { type: file.type });
    }
    saveBlob(result, downloadName(source));
  } catch (error) {
    throw toApiError(error);
  }
}

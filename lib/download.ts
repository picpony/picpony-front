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
import { canSplitOriginal, MEDIA_STALL_MS, readImageParts, type OriginalProof } from '@/lib/mediaParts';
import { directMediaUrl } from '@/lib/mediaRoute';
import { currentMediaUrl, readParallelMedia } from '@/lib/mediaSizeStore';

export interface DownloadSource extends OriginalProof {
  id: number;
  /** The original's URL — the record's `full` or `view_url`. */
  url: string;
  /** The record's `format`; otherwise read from the URL. */
  format?: string | null;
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

async function readSelected(raw: string, proof?: OriginalProof, signal?: AbortSignal, onBytes?: Progress) {
  const url = currentMediaUrl(raw);
  if (readParallelMedia() && canSplitOriginal(url, proof)) return readImageParts(url, proof, signal, onBytes);
  return readSingle(url, signal, onBytes);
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

/** A confirmed zoom and a save from its toolbar share one verified transfer.
 * Do not hold a completed file after the viewer closes, or abort a requested save. */
export function startParallelOriginal(raw: string, proof: OriginalProof) {
  if (!readParallelMedia() || !canSplitOriginal(raw, proof)) return null;
  const controller = new AbortController();
  // Retain only a view into the assembly while the lazy viewer mounts. Saves never start a decoder.
  let prefix: Uint8Array<ArrayBuffer> | undefined;
  let preview: ((bytes: Uint8Array<ArrayBuffer>) => void) | undefined;
  const result = readImageParts(currentMediaUrl(raw), proof, controller.signal, undefined, (bytes, total) => {
    // The native zoom image will decode the complete file after verification.
    prefix = bytes.length < total ? bytes : undefined;
    if (prefix) preview?.(prefix);
  })
    .then((file) => new Blob(file.chunks, { type: file.type }))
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
    let blob: Blob;
    const request = viewer?.raw === source.url ? viewer : null;
    if (request && 'forSave' in request) {
      const shared = await request.forSave();
      if (!shared) throw new ApiError('invalid');
      blob = shared;
    } else {
      const file = request
        ? await readSingle(request.nativeUrl, signal)
        : await readDownload(source.url, signal, undefined, source);
      blob = new Blob(file.chunks, { type: file.type });
    }
    signal?.throwIfAborted();
    saveBlob(blob, downloadName(source));
  } catch (error) {
    throw toApiError(error);
  }
}

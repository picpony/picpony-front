/**
 * Saving a picture's original file — the one path, shared by the detail's 下载原图 and the
 * lightbox's own download control, which used to disagree about the file's name and about what
 * counted as a success.
 *
 * - Use the same media line as the viewer, keeping the canonical URL for the file name.
 * - **Only a picture is saved.** A response that is not OK, or whose type is not an image or a
 *   video, is a failure — an error page saved as `123.png` was the old outcome.
 * - **A clean file name**: `<id>.<format>`.
 * - **A stalled transfer fails** rather than spinning for ever: no bytes for `STALL_MS` aborts it.
 *
 * The blob round trip is what lets `download` name a cross-origin file (the attribute is ignored
 * for another origin's URL). A failure throws `ApiError`; the caller reports it and offers the
 * file in a new tab, from the tap on the toast (a fresh gesture, which a popup blocker allows).
 */

import { ApiError, isAborted, toApiError } from '@/lib/api/errors';
import { canSplitOriginal, matchesOriginal, readImageParts, type OriginalProof } from '@/lib/mediaParts';
import { directMediaUrl } from '@/lib/mediaRoute';
import { currentMediaUrl, readParallelMedia } from '@/lib/mediaSizeStore';

/** No bytes for this long ends a transfer. Large originals are slow, but never silent. */
const STALL_MS = 20_000;

export interface DownloadSource extends OriginalProof {
  id: number;
  /** The original's URL — the record's `full` or `view_url`. */
  url: string;
  /** The record's `format`; otherwise read from the URL. */
  format?: string | null;
}

const KNOWN_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'webm', 'mp4', 'apng']);

/** `3901120.png` — the file name a download is given. */
export function downloadName({ id, url, format }: DownloadSource): string {
  const fromFormat = (format ?? '').toLowerCase().replace(/^\./, '');
  const fromUrl = url.split(/[?#]/, 1)[0].split('.').pop()?.toLowerCase() ?? '';
  const extension = KNOWN_EXTENSIONS.has(fromFormat) ? fromFormat : KNOWN_EXTENSIONS.has(fromUrl) ? fromUrl : '';
  return extension ? `${id}.${extension}` : String(id);
}

type TransferBudget = (bytes: number) => number;

/** One attempt owns its timer and chunks. A fallback must never append to a partial file. */
async function readMedia(url: string, signal?: AbortSignal, budget?: TransferBudget) {
  signal?.throwIfAborted();
  const controller = new AbortController();
  const forward = () => controller.abort(signal?.reason);
  signal?.addEventListener('abort', forward, { once: true });
  const started = Date.now();
  const arm = (bytes: number) => {
    const remaining = budget ? started + budget(bytes) - Date.now() : STALL_MS;
    return setTimeout(
      () => controller.abort(new DOMException('stalled', 'TimeoutError')),
      Math.min(STALL_MS, remaining),
    );
  };
  let timer = arm(0);
  try {
    const response = await fetch(url, { signal: controller.signal, credentials: 'omit' });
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
      chunks.push(value as Uint8Array<ArrayBuffer>);
      length += value.length;
      clearTimeout(timer);
      timer = arm(length);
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

/** Two lanes only when the published original is verifiable. A failed assembly
 * gets one clean, verified direct read; never concatenate unverified pieces. */
export async function readDownload(raw: string, signal?: AbortSignal, budget?: TransferBudget, proof?: OriginalProof) {
  const url = currentMediaUrl(raw);
  if (readParallelMedia() && canSplitOriginal(url, proof)) {
    const joined = await readImageParts(url, proof, signal, budget);
    if (joined) return joined;
    signal?.throwIfAborted();
    if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new ApiError('network');
    const single = await readMedia(directMediaUrl(url), signal, budget);
    if (single.length !== proof.size) throw new ApiError('invalid');
    const bytes = new Uint8Array(single.length);
    let offset = 0;
    for (const chunk of single.chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    if (!(await matchesOriginal(bytes, proof.sha512_hash))) throw new ApiError('invalid');
    signal?.throwIfAborted();
    return { chunks: [bytes], length: single.length, type: single.type };
  }
  try {
    return await readMedia(url, signal, budget);
  } catch (error) {
    signal?.throwIfAborted();
    if (isAborted(error) || (typeof navigator !== 'undefined' && navigator.onLine === false)) throw error;
    const direct = directMediaUrl(url);
    if (direct === url) throw error;
    return readMedia(direct, signal, budget);
  }
}

/** A confirmed zoom and a save from its toolbar share one verified transfer.
 * Do not hold a completed file after the viewer closes, or abort a requested save. */
export function startParallelOriginal(raw: string, proof: OriginalProof) {
  if (!readParallelMedia() || !canSplitOriginal(raw, proof)) return null;
  const controller = new AbortController();
  const result = readImageParts(currentMediaUrl(raw), proof, controller.signal)
    .then((file) => (file ? new Blob(file.chunks, { type: file.type }) : null))
    .catch(() => null);
  let saving = false;
  return {
    raw,
    result,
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

/** Hand a blob to the browser's own download. */
function save(blob: Blob, name: string) {
  const href = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = href;
  anchor.download = name;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  /* Revoked a beat later: revoking in the same task cancels the download in some engines. */
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

/**
 * Download the original. Resolves once the browser has the file; throws `ApiError` on failure,
 * or the caller's `AbortError` when it cancelled.
 */
export async function downloadOriginal(
  source: DownloadSource,
  signal?: AbortSignal,
  viewer?: ParallelOriginal | null,
): Promise<void> {
  if (!source.url) throw new ApiError('network');
  const shared = viewer?.raw === source.url ? await viewer.forSave() : null;
  const file = shared ? null : await readDownload(source.url, signal, undefined, source);
  signal?.throwIfAborted();
  try {
    save(shared ?? new Blob(file!.chunks, { type: file!.type }), downloadName(source));
  } catch (error) {
    throw toApiError(error);
  }
}

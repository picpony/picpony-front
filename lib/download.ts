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

import { ApiError, toApiError } from '@/lib/api/errors';
import { currentMediaUrl } from '@/lib/mediaSizeStore';

/** No bytes for this long ends a transfer. Large originals are slow, but never silent. */
const STALL_MS = 20_000;

export interface DownloadSource {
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

function isMedia(response: Response): boolean {
  const type = (response.headers.get('content-type') ?? '').toLowerCase();
  return type.startsWith('image/') || type.startsWith('video/') || type === 'application/octet-stream';
}

/** Read the body, failing if it stalls; the caller's abort is kept. */
async function readBlob(response: Response, controller: AbortController): Promise<Blob> {
  const reader = response.body?.getReader();
  if (!reader) return response.blob();
  const parts: BlobPart[] = [];
  let timer = setTimeout(() => controller.abort(new DOMException('stalled', 'TimeoutError')), STALL_MS);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      clearTimeout(timer);
      if (done) break;
      parts.push(value as Uint8Array<ArrayBuffer>);
      timer = setTimeout(() => controller.abort(new DOMException('stalled', 'TimeoutError')), STALL_MS);
    }
  } finally {
    clearTimeout(timer);
  }
  return new Blob(parts, { type: response.headers.get('content-type') ?? '' });
}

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
export async function downloadOriginal(source: DownloadSource, signal?: AbortSignal): Promise<void> {
  if (!source.url) throw new ApiError('network');
  signal?.throwIfAborted();
  const controller = new AbortController();
  const forward = () => controller.abort(signal?.reason);
  signal?.addEventListener('abort', forward, { once: true });
  const headersTimer = setTimeout(() => controller.abort(new DOMException('stalled', 'TimeoutError')), STALL_MS);
  try {
    const response = await fetch(currentMediaUrl(source.url), { signal: controller.signal, credentials: 'omit' });
    clearTimeout(headersTimer);
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new ApiError('http', { status: response.status });
    }
    if (!isMedia(response)) {
      void response.body?.cancel().catch(() => {});
      throw new ApiError('invalid', { status: response.status });
    }
    save(await readBlob(response, controller), downloadName(source));
  } catch (error) {
    if (signal?.aborted) throw error;
    if (error instanceof ApiError) throw error;
    const timedOut = error instanceof DOMException && error.name === 'TimeoutError';
    throw timedOut ? new ApiError('timeout', { cause: error }) : toApiError(error);
  } finally {
    clearTimeout(headersTimer);
    signal?.removeEventListener('abort', forward);
  }
}

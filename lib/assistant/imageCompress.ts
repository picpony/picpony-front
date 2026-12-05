import { randomId } from '@/lib/utils';
import {
  ALLOWED_CHAT_IMAGE_MIMES,
  MAX_CHAT_IMAGE_BYTES,
  MAX_CHAT_IMAGES,
  type AssistantImageInput,
  type AssistantImageMime,
} from './protocol';

/** Maximum raw file size accepted from disk/clipboard before attempting canvas decode. */
export const MAX_SOURCE_IMAGE_BYTES = 20 * 1024 * 1024;
/** Target compressed byte size per image (keeps 4-image turns snappy and sharp). */
export const TARGET_IMAGE_BYTES = 220 * 1024;
/** Small lossless PNGs under this size keep PNG encoding instead of lossy re-compression. */
export const TINY_PNG_BYTES = 120 * 1024;
/** Maximum total decoded image payload across one turn (comfortably below backend's 3 MiB cap). */
export const MAX_TOTAL_CHAT_IMAGE_BYTES = 2 * 1024 * 1024;

export const INITIAL_MAX_EDGE = 1280;
export const EDGE_STEPS = [INITIAL_MAX_EDGE, 960, 768] as const;
export const QUALITY_STEPS = [0.82, 0.72, 0.62, 0.5] as const;

const ACCEPTED_INPUT_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const ACCEPTED_EXTENSION_TO_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
};

export interface CompressedAssistantImage {
  id: string;
  /** Wire payload ready for `POST /me/assistant/conversations/{id}/turns` (`data` is pure base64 without data: prefix). */
  payload: AssistantImageInput;
  /** Ephemeral `blob:` URL for thumbnail & lightbox preview in this page session (never persisted). */
  previewUrl: string;
  /** Compressed raw byte count. */
  bytes: number;
  /** Original filename (used for accessible labels). */
  name: string;
}

export interface EncodedImageCandidate {
  mimeType: AssistantImageMime;
  bytes: number;
  width: number;
  height: number;
  /** Raw blob when produced in a browser; omitted in pure unit tests. */
  blob?: Blob;
  /** Pure base64 when produced by a pure encoder; derived lazily from `blob` in browsers. */
  base64?: string;
}

export type ImageEncoder = (
  width: number,
  height: number,
  mime: AssistantImageMime,
  quality?: number,
) => Promise<{ mimeType: string; bytes: number; blob?: Blob; base64?: string }>;

/** Resolve a file's input MIME from `file.type` or its filename extension when the OS omits MIME. */
export function resolveInputImageMime(type: string, filename = ''): string | null {
  const normalized = type.trim().toLowerCase();
  if (normalized) {
    if (normalized === 'image/jpg') return 'image/jpeg';
    return ACCEPTED_INPUT_MIMES.has(normalized) ? normalized : null;
  }
  const dot = filename.lastIndexOf('.');
  if (dot < 0) return null;
  const ext = filename.slice(dot + 1).toLowerCase();
  return ACCEPTED_EXTENSION_TO_MIME[ext] ?? null;
}

/**
 * Compute target dimensions fitting within `maxEdge` on the long edge while preserving aspect ratio.
 * Never upscales images that are already within `maxEdge`.
 */
export function computeScaledDimensions(
  width: number,
  height: number,
  maxEdge: number,
): { width: number; height: number } {
  const safeW = Math.max(1, Math.round(width));
  const safeH = Math.max(1, Math.round(height));
  const longest = Math.max(safeW, safeH);
  if (longest <= maxEdge) return { width: safeW, height: safeH };
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(safeW * scale)),
    height: Math.max(1, Math.round(safeH * scale)),
  };
}

/** Exact decoded byte size of a pure base64 string (without `data:` prefix). */
export function estimateBase64Bytes(base64: string): number {
  const trimmed = base64.trim();
  if (!trimmed) return 0;
  let padding = 0;
  if (trimmed.endsWith('==')) padding = 2;
  else if (trimmed.endsWith('=')) padding = 1;
  return Math.max(0, Math.floor((trimmed.length * 3) / 4) - padding);
}

/** Encode raw bytes into pure base64 without risking call-stack overflow on large buffers. */
export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize);
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(''));
}

/** Strip a `data:<mime>;base64,<payload>` prefix if present and return the MIME and pure base64. */
export function stripDataUrlPrefix(value: string): { mimeType: string; base64: string } | null {
  const match = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(value.trim());
  if (!match) return null;
  return { mimeType: match[1].toLowerCase(), base64: match[2].replace(/\s+/g, '') };
}

export function isAllowedChatImageMime(value: string): value is AssistantImageMime {
  return (ALLOWED_CHAT_IMAGE_MIMES as readonly string[]).includes(value);
}

/**
 * Validate outbound `images` against the shared wire contract before submitting a turn.
 * Throws a readable Chinese `Error` on count, MIME, dimension, prefix, or byte-size violations.
 */
export function validateChatImages(images: readonly AssistantImageInput[]): void {
  if (images.length > MAX_CHAT_IMAGES) {
    throw new Error(`单次最多发送 ${MAX_CHAT_IMAGES} 张图片`);
  }
  let totalBytes = 0;
  for (const image of images) {
    if (!isAllowedChatImageMime(image.mime_type)) {
      throw new Error('仅支持 JPG、PNG 或 WebP 格式的图片');
    }
    if (
      !Number.isSafeInteger(image.width) ||
      !Number.isSafeInteger(image.height) ||
      image.width < 1 ||
      image.height < 1
    ) {
      throw new Error('图片尺寸无效，请重新选择');
    }
    if (!image.data || image.data.startsWith('data:')) {
      throw new Error('图片编码格式无效，请重新选择');
    }
    const decoded = estimateBase64Bytes(image.data);
    if (decoded < 1 || decoded > MAX_CHAT_IMAGE_BYTES) {
      throw new Error('图片过大，压缩后仍超过限制，请更换图片');
    }
    totalBytes += decoded;
  }
  if (totalBytes > MAX_TOTAL_CHAT_IMAGE_BYTES) {
    throw new Error('所选图片总大小超出限制，请减少数量或更换图片');
  }
}

/**
 * Pure iterative compression planner used by `compressAssistantImage` and unit-tested directly.
 *
 * Strategy:
 * 1. Keep tiny lossless PNGs (`<= 120 KiB` and fitting within `1280px`) as PNG when canvas encoding stays tiny.
 * 2. Otherwise encode as `image/webp` (falling back automatically to `image/jpeg` when the engine cannot emit WebP)
 *    stepping quality `0.82 -> 0.72 -> 0.62 -> 0.50` across edges `1280 -> 960 -> 768` until `<= 220 KiB`.
 * 3. Accept the smallest candidate `<= 512 KiB`, or reject with a clear Chinese message.
 */
export async function compressWithEncoder({
  sourceWidth,
  sourceHeight,
  sourceMime,
  sourceBytes,
  encode,
}: {
  sourceWidth: number;
  sourceHeight: number;
  sourceMime: string;
  sourceBytes: number;
  encode: ImageEncoder;
}): Promise<EncodedImageCandidate> {
  if (sourceWidth < 1 || sourceHeight < 1) {
    throw new Error('无法读取图片尺寸，请更换图片');
  }

  let best: EncodedImageCandidate | null = null;
  const consider = (candidate: EncodedImageCandidate) => {
    if (!best || candidate.bytes < best.bytes) best = candidate;
  };

  /* Keep tiny screenshots / crisp icons lossless when PNG output stays small. */
  if (sourceMime === 'image/png' && sourceBytes <= TINY_PNG_BYTES) {
    const dims = computeScaledDimensions(sourceWidth, sourceHeight, INITIAL_MAX_EDGE);
    const png = await encode(dims.width, dims.height, 'image/png');
    if (png.mimeType === 'image/png' && png.bytes > 0 && png.bytes <= TINY_PNG_BYTES) {
      return {
        mimeType: 'image/png',
        bytes: png.bytes,
        width: dims.width,
        height: dims.height,
        blob: png.blob,
        base64: png.base64,
      };
    }
    if (isAllowedChatImageMime(png.mimeType) && png.bytes > 0) {
      consider({
        mimeType: png.mimeType,
        bytes: png.bytes,
        width: dims.width,
        height: dims.height,
        blob: png.blob,
        base64: png.base64,
      });
    }
  }

  let preferredMime: 'image/webp' | 'image/jpeg' = 'image/webp';
  const visitedEdges = new Set<number>();

  for (const edge of EDGE_STEPS) {
    const dims = computeScaledDimensions(sourceWidth, sourceHeight, edge);
    const edgeKey = dims.width * 100_000 + dims.height;
    if (visitedEdges.has(edgeKey)) continue;
    visitedEdges.add(edgeKey);

    for (const quality of QUALITY_STEPS) {
      let encoded = await encode(dims.width, dims.height, preferredMime, quality);
      /* Engines without WebP canvas encoding silently answer `image/png`; switch to JPEG once. */
      if (preferredMime === 'image/webp' && encoded.mimeType !== 'image/webp') {
        preferredMime = 'image/jpeg';
        encoded = await encode(dims.width, dims.height, 'image/jpeg', quality);
      }
      if (!isAllowedChatImageMime(encoded.mimeType) || encoded.bytes <= 0) continue;
      const candidate: EncodedImageCandidate = {
        mimeType: encoded.mimeType,
        bytes: encoded.bytes,
        width: dims.width,
        height: dims.height,
        blob: encoded.blob,
        base64: encoded.base64,
      };
      consider(candidate);
      if (candidate.bytes <= TARGET_IMAGE_BYTES) return candidate;
    }
  }

  if (best && (best as EncodedImageCandidate).bytes <= MAX_CHAT_IMAGE_BYTES) {
    return best;
  }
  throw new Error('图片过大，压缩后仍超过限制，请更换图片');
}

interface DecodedImage {
  width: number;
  height: number;
  draw: (ctx: CanvasRenderingContext2D, width: number, height: number) => void;
  close: () => void;
}

async function decodeImageFile(file: File): Promise<DecodedImage> {
  if (typeof createImageBitmap === 'function') {
    try {
      /* EXIF orientation is honored by default in Chrome 109 and newer; avoid Chrome 112+'s `from-image`. */
      const bitmap = await createImageBitmap(file);
      return {
        width: bitmap.width,
        height: bitmap.height,
        draw: (ctx, w, h) => ctx.drawImage(bitmap, 0, 0, w, h),
        close: () => bitmap.close(),
      };
    } catch {
      /* Fall back to HTMLImageElement below for codec or decode edge cases. */
    }
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.decoding = 'async';
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('图片解码失败，请确认文件未损坏'));
      el.src = objectUrl;
    });
    return {
      width: img.naturalWidth,
      height: img.naturalHeight,
      draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
      close: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (error) {
    URL.revokeObjectURL(objectUrl);
    throw error;
  }
}

function canvasToBlob(canvas: HTMLCanvasElement, mime: AssistantImageMime, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('图片压缩失败，请稍后重试'));
      },
      mime,
      quality,
    );
  });
}

/**
 * Decode, orient, resize, and compress a user-supplied image file in the browser for 彩彩 AI.
 * Always produces a clean `image/webp`, `image/jpeg`, or `image/png` payload ready for the wire.
 */
export async function compressAssistantImage(file: File): Promise<CompressedAssistantImage> {
  const sourceMime = resolveInputImageMime(file.type, file.name);
  if (!sourceMime) {
    throw new Error('仅支持 JPG、PNG、WebP 或 GIF 图片');
  }
  if (file.size <= 0) {
    throw new Error('图片文件为空，请重新选择');
  }
  if (file.size > MAX_SOURCE_IMAGE_BYTES) {
    throw new Error('单张图片不能超过 20 MB');
  }

  const decoded = await decodeImageFile(file);
  const canvas = document.createElement('canvas');
  let renderedKey = '';

  try {
    const result = await compressWithEncoder({
      sourceWidth: decoded.width,
      sourceHeight: decoded.height,
      sourceMime,
      sourceBytes: file.size,
      encode: async (width, height, mime, quality) => {
        const key = `${width}x${height}:${mime === 'image/jpeg' ? 'opaque' : 'alpha'}`;
        if (renderedKey !== key) {
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) throw new Error('浏览器不支持图片压缩，请更换浏览器重试');
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          if (mime === 'image/jpeg') {
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, width, height);
          } else {
            ctx.clearRect(0, 0, width, height);
          }
          decoded.draw(ctx, width, height);
          renderedKey = key;
        }
        const blob = await canvasToBlob(canvas, mime, quality);
        return { mimeType: blob.type || mime, bytes: blob.size, blob };
      },
    });

    if (!result.blob) throw new Error('图片压缩失败，请稍后重试');
    const buffer = await result.blob.arrayBuffer();
    const data = bytesToBase64(new Uint8Array(buffer));
    const payload: AssistantImageInput = {
      mime_type: result.mimeType,
      data,
      width: result.width,
      height: result.height,
    };
    validateChatImages([payload]);
    return {
      id: randomId(),
      payload,
      previewUrl: URL.createObjectURL(result.blob),
      bytes: result.bytes,
      name: file.name || '图片',
    };
  } finally {
    decoded.close();
    canvas.width = 0;
    canvas.height = 0;
  }
}

import { crc32 } from '@/lib/zip';

const IHDR = 0x49484452;
const IDAT = 0x49444154;
const IEND = 0x49454e44;

/** A direct CDN PNG may have been repacked after publication. Check its complete
 * chunk stream, not just the signature or a decodable (possibly truncated) frame. */
export function completePng(bytes: Uint8Array, width: number, height: number): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 33 || view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a) return false;
  let hasPixels = false;
  for (let at = 8; at + 12 <= bytes.length;) {
    const length = view.getUint32(at);
    const type = view.getUint32(at + 4);
    const end = at + 8 + length;
    if (end + 4 > bytes.length || crc32(bytes.subarray(at + 4, end)) !== view.getUint32(end)) return false;
    if (type === IHDR) {
      if (at !== 8 || length !== 13 || view.getUint32(at + 8) !== width || view.getUint32(at + 12) !== height)
        return false;
    } else if (at === 8) return false;
    if (type === IDAT && length > 0) hasPixels = true;
    if (type === IEND) return hasPixels && length === 0 && end + 4 === bytes.length;
    at = end + 4;
  }
  return false;
}

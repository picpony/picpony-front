/** Minimal PNG encoder and IHDR reader built on Node's built-in `zlib`. */
import { readFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0, 0);
  return Buffer.concat([length, body, crc]);
}

/**
 * Encodes raw 8-bit RGB (3 channels) or RGBA (4 channels) pixel bytes into a PNG buffer.
 * Defaults to auto-detecting 3 vs 4 channels from `pixels.length`.
 */
export function encodePng(width, height, pixels, { channels, level = 6 } = {}) {
  const buf = Buffer.isBuffer(pixels) ? pixels : Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength);
  const detected = channels ?? (buf.length === width * height * 3 ? 3 : 4);
  if (detected !== 3 && detected !== 4) {
    throw new Error(`encodePng: unsupported channel count ${detected} (expected 3 or 4)`);
  }
  const stride = width * detected;
  if (buf.length !== height * stride) {
    throw new Error(
      `encodePng: expected ${height * stride} bytes for ${width}x${height}x${detected}, got ${buf.length}`,
    );
  }
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    buf.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = detected === 3 ? 2 : 6;
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Reads `{ width, height }` from a PNG file path or Buffer's IHDR chunk. */
export function readPngDimensions(fileOrBuffer) {
  const bytes = Buffer.isBuffer(fileOrBuffer) ? fileOrBuffer : readFileSync(fileOrBuffer);
  if (bytes.length < 24 || bytes.toString('latin1', 1, 4) !== 'PNG' || bytes.toString('latin1', 12, 16) !== 'IHDR') {
    const label = Buffer.isBuffer(fileOrBuffer) ? 'Buffer' : String(fileOrBuffer);
    throw new Error(`${label} is not a valid PNG`);
  }
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

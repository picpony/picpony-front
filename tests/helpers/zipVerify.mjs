/**
 * Pure-Node PKWARE ZIP / ZIP64 archive reader and CRC-32 verifier.
 *
 * Replaces external `python -c "import zipfile ..."` subprocesses in unit tests while checking
 * EOCD, ZIP64 EOCD/locator, Central Directory, Local File Headers, UTF-8 names, and IEEE CRC-32.
 */
import { crc32 as zlibCrc32, inflateRawSync } from 'node:zlib';

const LOCAL_SIG = 0x04034b50;
const CENTRAL_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const ZIP64_EXTRA_ID = 0x0001;
const UTF8_FLAG = 0x0800;
const MAX_16 = 0xffff;
const MAX_32 = 0xffffffff;

const utf8 = new TextDecoder('utf-8', { fatal: true });

function parseZip64Extra(view, start, length, needUncomp, needComp, needOffset) {
  const end = start + length;
  let pos = start;
  while (pos + 4 <= end) {
    const id = view.getUint16(pos, true);
    const size = view.getUint16(pos + 2, true);
    pos += 4;
    if (pos + size > end) throw new Error('Truncated ZIP extra field');
    if (id === ZIP64_EXTRA_ID) {
      let at = pos;
      let uncompressedSize;
      let compressedSize;
      let localOffset;
      if (needUncomp) {
        uncompressedSize = Number(view.getBigUint64(at, true));
        at += 8;
      }
      if (needComp) {
        compressedSize = Number(view.getBigUint64(at, true));
        at += 8;
      }
      if (needOffset) {
        localOffset = Number(view.getBigUint64(at, true));
        at += 8;
      }
      return { uncompressedSize, compressedSize, localOffset };
    }
    pos += size;
  }
  throw new Error('Missing ZIP64 extra field for 0xffffffff placeholder');
}

function findEocdOffset(view, byteLength) {
  const minPos = Math.max(0, byteLength - 22 - 0xffff);
  for (let pos = byteLength - 22; pos >= minPos; pos -= 1) {
    if (view.getUint32(pos, true) !== EOCD_SIG) continue;
    const commentLen = view.getUint16(pos + 20, true);
    if (pos + 22 + commentLen === byteLength) return pos;
  }
  throw new Error('ZIP End of Central Directory record not found');
}

/** Synchronously parses and validates a ZIP / ZIP64 buffer. */
export function parseZip(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocdPos = findEocdOffset(view, bytes.byteLength);

  let entryCount = view.getUint16(eocdPos + 10, true);
  let cdSize = view.getUint32(eocdPos + 12, true);
  let cdOffset = view.getUint32(eocdPos + 16, true);
  let isZip64 = false;

  if (entryCount === MAX_16 || cdSize === MAX_32 || cdOffset === MAX_32) {
    const locatorPos = eocdPos - 20;
    if (locatorPos < 0 || view.getUint32(locatorPos, true) !== ZIP64_LOCATOR_SIG) {
      throw new Error('Missing ZIP64 End of Central Directory locator');
    }
    const zip64EocdPos = Number(view.getBigUint64(locatorPos + 8, true));
    if (zip64EocdPos < 0 || zip64EocdPos + 56 > locatorPos) {
      throw new Error('Invalid ZIP64 EOCD offset');
    }
    if (view.getUint32(zip64EocdPos, true) !== ZIP64_EOCD_SIG) {
      throw new Error('Invalid ZIP64 EOCD signature');
    }
    entryCount = Number(view.getBigUint64(zip64EocdPos + 32, true));
    cdSize = Number(view.getBigUint64(zip64EocdPos + 40, true));
    cdOffset = Number(view.getBigUint64(zip64EocdPos + 48, true));
    isZip64 = true;
  }

  if (cdOffset + cdSize > eocdPos) {
    throw new Error('Central Directory extends past EOCD');
  }

  const entries = new Map();
  const namelist = [];
  let pos = cdOffset;

  for (let i = 0; i < entryCount; i += 1) {
    if (pos + 46 > cdOffset + cdSize || view.getUint32(pos, true) !== CENTRAL_SIG) {
      throw new Error(`Invalid Central Directory header at entry ${i}`);
    }
    const flags = view.getUint16(pos + 8, true);
    const method = view.getUint16(pos + 10, true);
    const expectedCrc = view.getUint32(pos + 16, true);
    let compSize = view.getUint32(pos + 20, true);
    let uncompSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    let localOffset = view.getUint32(pos + 42, true);

    const nameStart = pos + 46;
    const extraStart = nameStart + nameLen;
    const nameBytes = bytes.subarray(nameStart, extraStart);
    const name = flags & UTF8_FLAG ? utf8.decode(nameBytes) : Buffer.from(nameBytes).toString('latin1');

    if (uncompSize === MAX_32 || compSize === MAX_32 || localOffset === MAX_32) {
      const z64 = parseZip64Extra(
        view,
        extraStart,
        extraLen,
        uncompSize === MAX_32,
        compSize === MAX_32,
        localOffset === MAX_32,
      );
      if (z64.uncompressedSize !== undefined) uncompSize = z64.uncompressedSize;
      if (z64.compressedSize !== undefined) compSize = z64.compressedSize;
      if (z64.localOffset !== undefined) localOffset = z64.localOffset;
      isZip64 = true;
    }

    pos = extraStart + extraLen + commentLen;

    // Verify Local File Header matches Central Directory metadata.
    if (localOffset + 30 > cdOffset || view.getUint32(localOffset, true) !== LOCAL_SIG) {
      throw new Error(`Invalid Local File Header for ${name}`);
    }
    const localFlags = view.getUint16(localOffset + 6, true);
    const localMethod = view.getUint16(localOffset + 8, true);
    const localCrc = view.getUint32(localOffset + 14, true);
    let localCompSize = view.getUint32(localOffset + 18, true);
    let localUncompSize = view.getUint32(localOffset + 22, true);
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);

    if (localMethod !== method) throw new Error(`Compression method mismatch for ${name}`);
    if (localFlags !== flags) throw new Error(`Flags mismatch for ${name}`);
    if (localCrc !== expectedCrc) throw new Error(`Header CRC mismatch for ${name}`);

    const localNameStart = localOffset + 30;
    const localExtraStart = localNameStart + localNameLen;
    const localName =
      localFlags & UTF8_FLAG
        ? utf8.decode(bytes.subarray(localNameStart, localExtraStart))
        : Buffer.from(bytes.subarray(localNameStart, localExtraStart)).toString('latin1');
    if (localName !== name) throw new Error(`Local name mismatch: ${localName} !== ${name}`);

    if (localUncompSize === MAX_32 || localCompSize === MAX_32) {
      const z64 = parseZip64Extra(
        view,
        localExtraStart,
        localExtraLen,
        localUncompSize === MAX_32,
        localCompSize === MAX_32,
        false,
      );
      if (z64.uncompressedSize !== undefined) localUncompSize = z64.uncompressedSize;
      if (z64.compressedSize !== undefined) localCompSize = z64.compressedSize;
    }
    if (localCompSize !== compSize || localUncompSize !== uncompSize) {
      throw new Error(`Size mismatch between local and central headers for ${name}`);
    }

    const dataStart = localExtraStart + localExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > cdOffset) throw new Error(`Entry data extends into Central Directory for ${name}`);

    const raw = bytes.subarray(dataStart, dataEnd);
    let data;
    if (method === 0) {
      data = raw.slice();
    } else if (method === 8) {
      data = new Uint8Array(inflateRawSync(raw));
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for ${name}`);
    }

    if (data.byteLength !== uncompSize) {
      throw new Error(`Uncompressed length mismatch for ${name}: got ${data.byteLength}, expected ${uncompSize}`);
    }
    const actualCrc = zlibCrc32(data) >>> 0;
    if (actualCrc !== expectedCrc) {
      throw new Error(
        `CRC-32 mismatch for ${name}: got ${actualCrc.toString(16)}, expected ${expectedCrc.toString(16)}`,
      );
    }

    namelist.push(name);
    entries.set(name, data);
  }

  if (pos !== cdOffset + cdSize) {
    throw new Error(`Central Directory size mismatch: consumed ${pos - cdOffset} of ${cdSize} bytes`);
  }

  return {
    entries,
    namelist,
    isZip64,
    read(name) {
      if (!entries.has(name)) throw new Error(`Entry not found in ZIP: ${name}`);
      return entries.get(name);
    },
  };
}

/** Reads and verifies a ZIP / ZIP64 `Blob`. */
export async function readZipBlob(blob) {
  return parseZip(new Uint8Array(await blob.arrayBuffer()));
}

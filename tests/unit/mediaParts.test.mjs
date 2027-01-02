import assert from 'node:assert/strict';
import { after, afterEach, beforeEach, test } from 'node:test';
import { createHash } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { deferred, flush, installBrowserEnv } from '../helpers/env.mjs';
import { readZipBlob } from '../helpers/zipVerify.mjs';

requireTypeStripping('mediaParts.test');
process.env.NEXT_PUBLIC_PICPONY_MEDIA_RELAY_ORIGIN = 'https://media-relay.invalid';
const env = installBrowserEnv();
env.defineGlobal('navigator', { onLine: true });
afterEach(() => window.dispatchEvent(new Event('pagehide')));
after(() => env.restore());
const { canSplitOriginal, readImageParts } = await import('@/lib/mediaParts');
const { clearOriginalCache } = await import('@/lib/originalCache');
const { downloadOriginal, readDownload, startParallelOriginal } = await import('@/lib/download');
const { packFavourites } = await import('@/lib/favoritesDownload');
const { LS_KEYS } = await import('@/lib/constants');
const { acceleratedMediaUrl, relayMediaUrl, mediaUrlFor } = await import('@/lib/mediaRoute');
const source = 'https://derpicdn.net/img/view/2019/3/1/1974132.png';
const remoteUrl = mediaUrlFor(true, 'taiwan')(source);
const edge = acceleratedMediaUrl(source),
  relay = relayMediaUrl(source);
const block = 512 * 1024;
// Keep the common fixture above the two-range limit so recovery tests also exercise the tail.
const bytes = Uint8Array.from({ length: 11 * block + 37 }, (_, i) => (i * 23) % 251);
const proof = proofFor(bytes);
let reads = [];
beforeEach(() => {
  env.reset();
  navigator.onLine = true;
  reads = [];
});

function proofFor(data, size = data.length) {
  return { size, sha512_hash: createHash('sha512').update(data).digest('hex') };
}

function listen(reply) {
  env.setFetch(async (url, init) => {
    assert.equal(init.credentials, 'omit');
    const range = new Headers(init.headers).get('range');
    const record = { url, range, signal: init.signal, cache: init.cache };
    reads.push(record);
    if (range) {
      assert.equal(init.redirect, 'error');
      const [start, end] = range.slice(6).split('-').map(Number);
      Object.assign(record, { start, end: end + 1 });
    }
    return reply(record);
  });
}

function part({ url, start, end }, changes = {}) {
  const headers = { 'content-type': 'image/png', 'content-length': String(end - start) };
  if (url !== source) headers['content-range'] = `bytes ${start}-${end - 1}/${bytes.length}`;
  return new Response(bytes.slice(start, end), { status: 206, headers: { ...headers, ...changes } });
}
const whole = (body = bytes) => new Response(body, { headers: { 'content-type': 'image/png' } });
function joined(result) {
  assert.ok(result);
  assert.equal(result.length, proof.size);
  assert.equal(result.chunks.length, 1);
  assert.deepEqual(result.chunks[0], bytes);
}

test('only canonical originals with a credible size and published digest are eligible', () => {
  for (const url of [source, edge, relay, remoteUrl]) assert.equal(canSplitOriginal(url, proof), true, url);
  for (const url of [
    '',
    source + '?private=1',
    source + '#x',
    source.replace('.net', '.net.invalid'),
    source.replace('.png', '.svg'),
    source.replace('/view/2019/3/1/1974132.png', '/2019/3/1/1974132/large.png'),
  ])
    assert.equal(canSplitOriginal(url, proof), false, url);
  for (const p of [
    null,
    {},
    { ...proof, sha512_hash: 'invalid' },
    { ...proof, size: 1000 },
    { ...proof, size: 1024 ** 3 },
  ])
    assert.equal(canSplitOriginal(source, p), false);
  navigator.onLine = false;
  assert.equal(canSplitOriginal(source, proof), false);
});

test('parallel off uses a single ordinary GET on the selected line, even for a verified large file', async () => {
  for (const [enabled, method, target] of [
    [false, 'relay', source],
    [true, 'worker', edge],
    [true, 'relay', relay],
    [true, 'taiwan', remoteUrl],
  ]) {
    env.reset();
    reads = [];
    env.values.set(LS_KEYS.mediaMethod, method);
    env.values.set(LS_KEYS.parallelMedia, 'false');
    if (enabled) env.values.set(LS_KEYS.mediaAcceleration, 'true');
    listen(() => whole());
    const image = await readDownload(source, undefined, undefined, proof);
    assert.equal(image.length, bytes.length);
    assert.deepEqual(
      reads.map((r) => [r.url, r.range]),
      [[target, null]],
    );
  }
});

test('2G estimates do not disable parallel reads of requested originals', async () => {
  env.values.set(LS_KEYS.mediaAcceleration, 'true');
  listen((r) => (r.range ? part(r) : whole()));
  try {
    for (const effectiveType of ['2g', 'slow-2g']) {
      navigator.connection = { effectiveType };
      reads = [];
      joined(await readDownload(source, undefined, undefined, proof));
      assert.ok(reads.every((r) => r.range));
      assert.deepEqual(
        reads.slice(0, 2).map((r) => r.url),
        [source, edge],
      );
    }
  } finally {
    delete navigator.connection;
  }
});

test('ineligible originals and explicit data saving use only the selected ordinary GET', async () => {
  env.values.set(LS_KEYS.mediaAcceleration, 'true');
  env.values.set(LS_KEYS.mediaMethod, 'relay');
  listen(() => whole());
  try {
    for (const [connection, record] of [
      [undefined, { size: 1500, sha512_hash: proof.sha512_hash }],
      [undefined, { size: bytes.length }],
      [{ saveData: true }, proof],
      [{ effectiveType: 'slow-2g', saveData: true }, proof],
    ]) {
      navigator.connection = connection;
      assert.equal(startParallelOriginal(source, record), null);
      await readDownload(source, undefined, undefined, record);
      assert.deepEqual(
        reads.map(({ url, range }) => [url, range]),
        [[relay, null]],
      );
      reads = [];
    }
  } finally {
    delete navigator.connection;
  }
});

test('an explicit reduced-data preference also keeps the ordinary media route', async (t) => {
  t.mock.method(window, 'matchMedia', () => ({ matches: true }));
  listen(() => whole());
  assert.equal(startParallelOriginal(source, proof), null);
  await readDownload(source, undefined, undefined, proof);
  assert.deepEqual(
    reads.map((r) => r.range),
    [null],
  );
});

test('a silent first lane cannot delay the prefix, even when its fetch ignores abort', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const late = deferred();
  listen((r) => (r.url === source ? late.promise : part(r)));
  const run = readImageParts(edge, proof);
  await flush();
  assert.equal(reads[0].signal.aborted, true);
  assert.deepEqual(
    reads.map(({ url, start, end }) => [url, start, end]),
    [
      [source, 0, block],
      [edge, block, 2 * block],
      [edge, 0, block],
      [edge, 2 * block, bytes.length],
    ],
  );
  // The old response must not be able to overwrite the new owner's bytes.
  late.resolve(new Response(new Uint8Array(block), { status: 206, headers: { 'content-type': 'image/png' } }));
  joined(await run);
});

test('exact validated bytes finish without waiting for a delayed chunked EOF', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const cancelled = [];
  listen((r) => {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.slice(r.start, r.end));
      },
      cancel() {
        cancelled.push(r.range);
      },
    });
    return new Response(body, { status: 206, headers: { 'content-type': 'image/png' } });
  });
  const run = readImageParts(edge, proof);
  await flush();
  assert.ok(reads.length > 2, 'a missing EOF must not pin both lanes');
  joined(await run);
  assert.ok(reads.every((r) => r.range && cancelled.includes(r.range)));
  assert.equal(
    reads.reduce((total, r) => total + r.end - r.start, 0),
    proof.size,
  );
});

test('only a contiguous prefix can paint; a broken range keeps its received bytes', async () => {
  let first, second;
  const progress = [];
  const prefixes = [];
  listen((r) => {
    if (reads.length > 2) return part(r);
    const body = new ReadableStream({
      start(c) {
        if (r.start === 0) first = c;
        else second = c;
      },
    });
    return new Response(body, { status: 206, headers: { 'content-type': 'image/png' } });
  });
  const run = readImageParts(
    relay,
    proof,
    undefined,
    (n) => progress.push(n),
    (chunk) => prefixes.push(chunk.slice()),
  );
  second.enqueue(bytes.slice(block, block + 37));
  await flush();
  assert.equal(prefixes.length, 0);
  first.enqueue(bytes.slice(0, block / 2));
  await flush();
  assert.deepEqual(
    prefixes.map((p) => p.length),
    [block / 2],
  );
  second.error(new Error('mid-body reset'));
  await flush();
  first.enqueue(bytes.slice(block / 2, block));
  first.close();
  joined(await run);
  assert.deepEqual(
    prefixes.map((p) => p.length),
    [block / 2, block + 37, bytes.length],
  );
  for (const prefix of prefixes) assert.deepEqual(prefix, bytes.slice(0, prefix.length));
  assert.equal(reads.length, 3);
  assert.equal(reads[2].start, block + 37);
  assert.equal(reads[2].url, source);
  assert.deepEqual(progress, [37, block / 2 + 37, block + 37, bytes.length]);
});

test('a small start-time skew cannot leave the last range on a silent lane', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const data = bytes.subarray(0, block * 2);
  const record = proofFor(data);
  const first = deferred();
  listen(async (r) => {
    t.mock.timers.tick(1);
    if (r.url === edge) return new Promise(() => {});
    if (!r.start) await first.promise;
    return part(r);
  });
  const pending = readImageParts(edge, record);
  t.mock.timers.tick(4000);
  first.resolve();
  await flush();
  assert.equal(reads[1].signal.aborted, true);
  assert.deepEqual(
    reads.map((r) => [r.url, r.start]),
    [
      [source, 0],
      [edge, block],
      [source, block],
    ],
  );
  assert.deepEqual((await pending).chunks[0], data);
});

test('an almost complete peer can finish without an overlapping request', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let tail;
  listen((r) => {
    if (r.url === source) return part(r);
    const body = new ReadableStream({
      start(c) {
        tail = c;
        c.enqueue(bytes.slice(r.start, r.end - 1));
      },
    });
    return new Response(body, { status: 206, headers: { 'content-type': 'image/png' } });
  });
  const pending = readImageParts(edge, proof);
  await flush();
  assert.equal(reads[1].signal.aborted, false);
  t.mock.timers.tick(20);
  tail.enqueue(bytes.slice(2 * block - 1, 2 * block));
  tail.close();
  joined(await pending);
  assert.equal(reads[1].signal.aborted, false);
  assert.equal(reads.filter((r) => r.start === 2 * block - 1).length, 0);
});

test('a nearly finished but silent tail yields just its last byte within one second', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const data = bytes.subarray(0, block * 2);
  const record = proofFor(data);
  const first = deferred();
  listen(async (r) => {
    if (r.url === edge) {
      const body = new ReadableStream({
        start(c) {
          c.enqueue(data.slice(block, -1));
        },
      });
      return new Response(body, { status: 206, headers: { 'content-type': 'image/png' } });
    }
    if (r.start === 0) await first.promise;
    return part(r);
  });
  const pending = readImageParts(edge, record);
  await flush();
  t.mock.timers.tick(4000);
  first.resolve();
  await flush();
  assert.equal(reads.length, 2);
  t.mock.timers.tick(1000);
  assert.deepEqual((await pending).chunks[0], data);
  assert.equal(reads.length, 3);
  assert.equal(reads[2].range, `bytes=${data.length - 1}-${data.length - 1}`);
});

test('going offline between claims never creates a recovery request', async () => {
  listen((r) => {
    navigator.onLine = false;
    return part(r);
  });
  await assert.rejects(readImageParts(edge, proof), { kind: 'network' });
  assert.ok(reads.length <= 2 && reads.every((r) => r.range));
});

test('adjacent ranges use direct first and the selected line second, even with CORS-hidden metadata', async () => {
  for (const [mode, selected] of [
    [false, source],
    [true, edge],
    ['relay', relay],
    ['taiwan', remoteUrl],
  ]) {
    env.reset();
    reads = [];
    if (mode) env.values.set(LS_KEYS.mediaAcceleration, 'true');
    if (typeof mode === 'string') env.values.set(LS_KEYS.mediaMethod, mode);
    let inFlight = 0,
      peak = 0;
    listen(async (req) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await Promise.resolve();
      inFlight--;
      return part(req);
    });
    joined(await readDownload(source, undefined, undefined, proof));
    assert.equal(peak, 2);
    assert.ok(
      reads.every((r) => r.cache === 'default'),
      'allow reuse of a fresh native HTTP response',
    );
    assert.equal(reads[0].url, source);
    assert.equal(reads[0].start, 0);
    assert.equal(reads[1].url, selected);
    assert.equal(reads[1].start, reads[0].end);
    assert.equal(reads[1].end, mode ? 2 * block : Math.ceil(proof.size / 2));
    let cursor = 0;
    for (const { start, end } of reads.sort((a, b) => a.start - b.start)) {
      assert.equal(start, cursor);
      assert.ok(end > start);
      cursor = end;
    }
    assert.equal(cursor, bytes.length);
  }
});

test('a quota refusal, missing range or invalid Content-Range retires only that route without a second entire download', async () => {
  for (const fail of [
    () => new Response(null, { status: 429 }),
    () => whole(),
    (r) => part(r, { 'content-range': 'bytes 0-5/6' }),
    () => new Response(null, { status: 503 }),
  ]) {
    reads = [];
    listen((r) => (r.url === relay ? fail(r) : part(r)));
    joined(await readImageParts(relay, proof));
    assert.equal(reads.filter((r) => r.url === relay).length, 1);
    assert.ok(reads.every((r) => r.range));
  }
});

test('only explicit Range refusal on both lanes retries the selected line as a single GET', async () => {
  for (const [status, target] of [
    [416, relay],
    [429, source],
    [503, source],
  ]) {
    reads = [];
    listen((r) => (r.range ? new Response(null, { status: r.url === relay ? status : 416 }) : whole()));
    joined(await readImageParts(relay, proof));
    assert.deepEqual(
      reads.map((r) => [r.url, Boolean(r.range)]),
      [
        [source, true],
        [relay, true],
        [target, false],
      ],
    );
  }
});

// #3268565: the CDN PNG has the recorded dimensions but not the size or SHA of the upload.
const stale = { ...proof, width: 3644, height: 2731, size: 1_901_082 };
function pngFixture(size = 1_212_866) {
  function chunk(name, body) {
    const data = Buffer.alloc(12 + body.length);
    data.writeUInt32BE(body.length);
    data.write(name, 4);
    data.set(body, 8);
    data.writeUInt32BE(crc32(data.subarray(4, -4)), data.length - 4);
    return data;
  }
  const signature = Buffer.from('89504e470d0a1a0a', 'hex');
  const header = Buffer.alloc(13);
  header.writeUInt32BE(stale.width);
  header.writeUInt32BE(stale.height, 4);
  header[8] = 8;
  const pixels = chunk('IDAT', deflateSync(Buffer.alloc((stale.width + 1) * stale.height)));
  const text = Buffer.alloc(size - 33 - pixels.length - 12 - 12, 65);
  text[1] = 0;
  return new Uint8Array(
    Buffer.concat([signature, chunk('IHDR', header), chunk('tEXt', text), pixels, chunk('IEND', [])]),
  );
}
const png = pngFixture();
function pngRange({ start, end }, data = png, expose = false) {
  if (start >= data.length) return new Response(null, { status: 416 });
  const stop = Math.min(end, data.length);
  const headers = { 'content-type': 'image/png', 'content-length': String(stop - start) };
  if (expose) headers['content-range'] = `bytes ${start}-${stop - 1}/${data.length}`;
  return new Response(data.slice(start, stop), { status: 206, headers });
}

test('a medium odd-sized original needs exactly two balanced requests on every line', async () => {
  const data = bytes.subarray(0, 2_233_183);
  const record = proofFor(data);
  for (const line of [source, edge, relay, remoteUrl]) {
    reads = [];
    listen((r) => pngRange(r, data, true));
    assert.deepEqual((await readImageParts(line, record)).chunks, [data]);
    assert.deepEqual(
      reads.map((r) => [r.url, r.range]),
      [
        [source, 'bytes=0-1116591'],
        [line, 'bytes=1116592-2233182'],
      ],
    );
  }
});

test('adjacent buffered halves do not cancel each other when headers arrive a few tasks apart', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const data = bytes.subarray(0, 2_233_183);
  const record = proofFor(data);
  for (const first of [source, relay]) {
    reads = [];
    listen((r) => new Promise((resolve) => setTimeout(() => resolve(pngRange(r, data)), r.url === first ? 500 : 550)));
    const file = readImageParts(relay, record);
    t.mock.timers.tick(500);
    await flush();
    assert.ok(reads.every((r) => !r.signal.aborted));
    t.mock.timers.tick(50);
    assert.deepEqual((await file).chunks, [data]);
    assert.equal(reads.length, 2);
  }
});

test('a smaller direct PNG opens and saves in two ranges in either order without a second transfer', async () => {
  for (const expose of [false, true]) {
    reads = [];
    const held = deferred();
    listen(async (r) => {
      if (!r.range) return wholeWithLength(png);
      if ((r.start === 0) !== expose) await held.promise;
      return pngRange(r, png, expose);
    });
    const viewer = startParallelOriginal(source, stale);
    const saving = viewer.forSave();
    const prefixes = [];
    viewer.watchPrefix((chunk) => prefixes.push(chunk.length));
    await flush();
    const partial = expose ? [stale.size / 2] : [];
    assert.deepEqual(prefixes, partial);
    held.resolve();
    const blob = await viewer.result;
    assert.ok(blob);
    assert.equal(await saving, blob);
    assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), png);
    assert.deepEqual(prefixes, partial, 'do not decode the complete file as a preview');
    assert.deepEqual(
      reads.map((r) => [r.url, r.range]),
      [
        [source, 'bytes=0-950540'],
        [source, 'bytes=950541-1901081'],
      ],
    );
  }
});

test('a direct 200 containing the shorter PNG replaces both ranges without a new GET', async () => {
  listen((r) => (r.start === 0 ? new Promise(() => {}) : wholeWithLength(png)));
  assert.deepEqual((await readImageParts(source, stale)).chunks, [png]);
  assert.equal(reads.length, 2);
  assert.equal(reads[0].signal.aborted, true);
});

test('a whole PNG that exceeds its declared length fails even when the first chunk fills the span', async () => {
  listen(() => {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(png);
        controller.enqueue(Uint8Array.of(1));
        controller.close();
      },
    });
    return wholeWithLength(body, png.length);
  });
  await assert.rejects(readImageParts(source, stale), { kind: 'invalid' });
  assert.equal(reads.filter((r) => !r.range).length, 1);
});

test('a 416 ahead of a still pending first range keeps the bytes that cover the entire file', async () => {
  const data = pngFixture(block - 23);
  const held = deferred();
  listen(async (r) => {
    if (!r.range) return wholeWithLength(data);
    if (r.start) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${data.length}` } });
    await held.promise;
    return pngRange(r, data, true);
  });
  const pending = readImageParts(source, stale);
  await flush();
  held.resolve();
  assert.deepEqual((await pending).chunks, [data]);
  assert.equal(reads.length, 2);
  assert.equal(reads[0].signal.aborted, false);
});

test('two direct 416 refusals never replay the first range before the only whole request', async () => {
  listen((r) => (r.range ? new Response(null, { status: 416 }) : whole()));
  joined(await readImageParts(source, proof));
  assert.equal(reads.length, 3);
  assert.equal(reads[0].start, 0);
  assert.equal(reads[1].start, reads[0].end);
  assert.equal(reads[2].range, null);
});

test('a direct 416 exactly at the end reuses the complete PNG prefix', async () => {
  const data = pngFixture(2 * block);
  listen((r) => (r.range ? pngRange(r, data) : wholeWithLength(data)));
  const result = await readImageParts(source, { ...stale, size: 2 * data.length });
  assert.deepEqual(result.chunks, [data]);
  assert.ok(reads.every((r) => r.range));
  assert.equal(reads.filter((r) => r.start === data.length).length, 1);
});

test('a short assembly must match PNG dimensions, chunk checksums and exact IEND, and only use direct bytes', async () => {
  const corrupt = png.slice();
  corrupt[block] ^= 1;
  for (const [selected, data, record] of [
    [source, corrupt, stale],
    [source, png.slice(0, -12), stale],
    [source, Buffer.concat([png, Buffer.of(1)]), stale],
    [source, png, { ...stale, width: 1 }],
    [source, png, { ...stale, animated: true }],
    [source, png, { ...stale, format: 'apng' }],
    [source, png, { ...stale, size: png.length }],
    [edge, png, stale],
  ]) {
    reads = [];
    listen((r) => (r.range ? pngRange(r, data) : wholeWithLength(data)));
    if (selected === source) await assert.rejects(readImageParts(selected, record), { kind: 'invalid' });
    else assert.deepEqual((await readImageParts(selected, record)).chunks, [png]);
    assert.equal(reads.filter((r) => !r.range).length, 1);
    assert.equal(reads.at(-1).url, source);
  }
});

function wholeWithLength(data, length = data.length, type = 'image/png') {
  return new Response(data, { headers: { 'content-type': type, 'content-length': String(length) } });
}

test('a 416 after progress can correct size alone when the original digest still matches', async () => {
  const data = bytes.slice(0, Math.ceil(proof.size / 2));
  const record = proofFor(data, proof.size);
  for (const headers of [{}, { 'content-range': `bytes */${data.length}` }]) {
    reads = [];
    listen((r) => {
      if (!r.range) return wholeWithLength(data);
      if (r.start < data.length) return part(r);
      return new Response(null, { status: 416, headers });
    });
    const file = await readImageParts(source, record);
    assert.equal(file.length, data.length);
    assert.deepEqual(file.chunks, [data]);
    assert.ok(reads.every((r) => r.range));
    assert.equal(reads.filter((r) => r.start === data.length).length, 1);
  }
});

test('a clipped range cannot authorize a truncated, inconsistent or wrong-type whole response', async () => {
  const data = new Uint8Array(block + 17); // Unlike the ranges, the clean bytes match the digest.
  const record = proofFor(data, proof.size);
  for (const retry of [
    () => wholeWithLength(data.slice(1), data.length),
    () => wholeWithLength(new Uint8Array(data.length + 1), data.length),
    () => wholeWithLength(data.slice(1)),
    () => wholeWithLength(data, data.length, 'image/jpeg'),
    () => wholeWithLength(new Uint8Array(bytes.length)),
    () => whole(data),
  ]) {
    reads = [];
    listen((r) => {
      if (!r.range) return retry();
      const end = Math.min(r.end, data.length);
      return part({ ...r, end }, { 'content-range': `bytes ${r.start}-${end - 1}/${data.length}` });
    });
    await assert.rejects(readImageParts(source, record), { kind: 'invalid' });
    assert.equal(reads.length, 3);
    assert.equal(reads.at(-1).range, null);
  }
});

test('a direct third lane overlaps the long opening without blocking a contiguous preview', async () => {
  const data = new Uint8Array(12 * 1024 ** 2);
  const feeds = [];
  listen(({ start, end }) => {
    const body = new ReadableStream({
      start(c) {
        feeds.push((to = end) => {
          c.enqueue(data.subarray(start, to));
          start = to;
          if (start === end) c.close();
        });
      },
    });
    return new Response(body, { status: 206, headers: { 'content-type': 'image/png' } });
  });
  const prefixes = [];
  const file = readImageParts(source, proofFor(data), undefined, undefined, (prefix) => prefixes.push(prefix.length));
  await flush();
  assert.equal(reads.length, 2);
  const step = data.length / 6;
  feeds[1](2 * step);
  feeds[0]();
  await flush();
  assert.equal(reads.length, 4);
  assert.ok(reads.every((r) => !r.signal.aborted && r.url === source));
  const tail = reads.slice(2).sort((a, b) => a.start - b.start);
  assert.equal(tail[0].start, 3 * step);
  assert.equal(tail[0].end, tail[1].start);
  assert.equal(tail[1].end, data.length);
  feeds[reads.indexOf(tail[1])]();
  await flush();
  assert.deepEqual(prefixes, [2 * step]);
  feeds[1]();
  await flush();
  assert.deepEqual(prefixes, [2 * step, 3 * step]);
  feeds[reads.indexOf(tail[0])]();
  assert.equal((await file).length, data.length);
  assert.deepEqual(prefixes, [2 * step, 3 * step, data.length]);
  assert.equal(reads.length, 4);
});

test('worker and relays use at most two direct lanes and one selected lane without counting direct twice', async () => {
  const data = new Uint8Array(15 * 1024 ** 2);
  const record = proofFor(data);
  for (const selected of [edge, relay, remoteUrl]) {
    reads = [];
    const hold = deferred();
    listen(async (r) => {
      if (r.start >= 2 * block) await hold.promise;
      return pngRange(r, data, true);
    });
    const file = readImageParts(selected, record);
    await flush();
    const active = reads.slice(2);
    assert.deepEqual(active.map((r) => r.url).sort(), [source, source, selected].sort());
    hold.resolve();
    assert.equal((await file).length, data.length);
    assert.equal(reads.length, 5);
    let cursor = 0,
      directBytes = 0;
    for (const r of reads.sort((a, b) => a.start - b.start)) {
      assert.equal(r.start, cursor);
      assert.ok(r.end > r.start && !r.signal.aborted);
      cursor = r.end;
      if (r.url === source) directBytes += r.end - r.start;
    }
    assert.equal(cursor, data.length);
    assert.equal(directBytes, data.length / 2);
  }
});

test('two simultaneous broken ranges keep both received fragments and repair only the holes', async () => {
  const data = new Uint8Array(9 * 1024 ** 2);
  data.set(bytes);
  const broken = [];
  const hold = deferred();
  const progress = [];
  const prefixes = [];
  listen(async (r) => {
    if (r.start < 2 * block || reads.length > 5) return pngRange(r, data, true);
    if (r.url === relay) {
      await hold.promise;
      return pngRange(r, data, true);
    }
    const body = new ReadableStream({
      start(c) {
        broken.push([r, c]);
        c.enqueue(data.subarray(r.start, r.start + 37));
      },
    });
    return new Response(body, { status: 206, headers: { 'content-type': 'image/png' } });
  });
  const file = readImageParts(
    relay,
    proofFor(data),
    undefined,
    (n) => progress.push(n),
    (p) => prefixes.push(p.length),
  );
  await flush();
  assert.equal(broken.length, 2);
  for (const [, c] of broken) c.error(new Error('reset'));
  await flush();
  hold.resolve();
  assert.deepEqual((await file).chunks, [data]);
  assert.equal(progress.at(-1), data.length);
  assert.ok(progress.every((n, i) => !i || n > progress[i - 1]));
  assert.ok(prefixes.every((n, i) => !i || n > prefixes[i - 1]));
  assert.equal(prefixes.at(-1), data.length);
  for (const [r] of broken) assert.ok(reads.some((repair) => repair.start === r.start + 37));
  assert.ok(reads.every((r) => r.range));
});

test('high setup latency does not retire fresh tails while every lane has work', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const data = new Uint8Array(8 * 1024 ** 2);
  const held = deferred();
  listen(async (r) => {
    if (r.start >= 2 * block) await held.promise;
    return pngRange(r, data, true);
  });
  const file = readImageParts(relay, proofFor(data));
  await flush();
  t.mock.timers.tick(1500);
  await flush();
  held.resolve();
  assert.deepEqual((await file).chunks, [data]);
  assert.equal(reads.length, 5);
  assert.ok(reads.every((r) => !r.signal.aborted));
});

test('an idle direct lane can rescue a stalled repair without replaying the other tails', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const data = new Uint8Array(8 * 1024 ** 2);
  const hole = [];
  listen((r) => {
    if (r.start >= 2 * block && (r.url === relay || r.start === hole[0]?.start)) {
      hole.push(r);
      if (hole.length <= 2) return new Promise(() => {});
    }
    return pngRange(r, data, true);
  });
  const file = readImageParts(relay, proofFor(data));
  await flush();
  for (let i = 0; i < 2; i++) {
    t.mock.timers.tick(1000);
    await flush();
  }
  assert.equal(hole.length, 3, 'another reader should reclaim the stalled repair within two checks');
  assert.deepEqual((await file).chunks, [data]);
  assert.deepEqual(
    hole.map((r) => r.url),
    [relay, source, source],
  );
  assert.ok(hole.every((r) => r.range === hole[0].range));
  assert.ok(hole.slice(0, 2).every((r) => r.signal.aborted));
  assert.equal(reads.length, 7);
});

test('an initially cold route can contribute later without pausing the fast lane', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const data = new Uint8Array(16 * 1024 ** 2);
  const cold = deferred(),
    tails = deferred();
  listen(async (r) => {
    if (r.start === block) await cold.promise;
    if (r.start >= 2 * block) await tails.promise;
    return pngRange(r, data, true);
  });
  const file = readImageParts(edge, proofFor(data));
  t.mock.timers.tick(70);
  await flush();
  assert.equal(reads.length, 3);
  assert.equal(reads[2].url, source);
  t.mock.timers.tick(250);
  cold.resolve();
  await flush();
  assert.equal(reads[3].start, reads[2].end);
  assert.equal(reads[3].url, edge);
  assert.equal(reads[3].end, data.length);
  assert.ok(reads.every((r) => !r.signal.aborted));
  tails.resolve();
  assert.deepEqual((await file).chunks, [data]);
});

test('cancelling the three active tails abandons every range and late settlement', async () => {
  const data = new Uint8Array(8 * 1024 ** 2);
  const late = deferred();
  listen((r) => (r.start < 2 * block ? pngRange(r, data) : late.promise));
  const c = new AbortController();
  const file = readImageParts(edge, proofFor(data), c.signal);
  await flush();
  assert.equal(reads.length, 5);
  c.abort();
  await assert.rejects(file, { name: 'AbortError' });
  assert.ok(reads.slice(2).every((r) => r.signal.aborted));
  late.resolve(whole(data));
  await flush();
  assert.equal(reads.length, 5);
});

test('a long steady read is not penalized solely for its elapsed time', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const data = bytes.subarray(0, 2 * block);
  const feeds = [];
  listen(() => {
    const body = new ReadableStream({
      start(c) {
        feeds.push(c);
      },
    });
    return new Response(body, { status: 206, headers: { 'content-type': 'image/png' } });
  });
  const file = readImageParts(source, proofFor(data));
  await flush();
  // A full minute of steady progress, with the peer just one packet behind.
  const packet = block / 64;
  for (let i = 0; i < 64; i++) {
    t.mock.timers.tick(950);
    feeds[0].enqueue(data.slice(i * packet, (i + 1) * packet));
    if (i) feeds[1].enqueue(data.slice(block + (i - 1) * packet, block + i * packet));
    await flush();
  }
  t.mock.timers.tick(100);
  feeds[1].enqueue(data.slice(-packet));
  assert.deepEqual((await file).chunks, [data]);
  assert.equal(reads.length, 2);
});

test('a slow trickle cannot hold a free reader, even on the same origin', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const data = bytes.subarray(0, 2 * block);
  const offset = block + (3 * block) / 4;
  for (const selected of [source, relay]) {
    reads = [];
    let slow, fast;
    listen((r) => {
      if (reads.length > 2) return pngRange(r, data);
      const body = new ReadableStream({
        start(c) {
          if (r.start) slow = c;
          else fast = c;
          c.enqueue(data.slice(r.start, r.start ? offset : block / 2));
        },
      });
      return new Response(body, { status: 206, headers: { 'content-type': 'image/png' } });
    });
    const file = readImageParts(selected, proofFor(data));
    await flush();
    t.mock.timers.tick(500);
    fast.enqueue(data.slice(block / 2, block));
    await flush();
    assert.equal(reads[1].signal.aborted, false);
    t.mock.timers.tick(50);
    slow.enqueue(data.slice(offset, offset + 1));
    await flush();
    t.mock.timers.tick(1000);
    await flush();
    assert.equal(reads[1].signal.aborted, true);
    assert.equal(reads.length, 3);
    assert.equal(reads[2].start, offset + 1);
    assert.deepEqual((await file).chunks, [data]);
  }
});

test('a buffered opening allows its peer to start without imposing a full-read deadline', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const data = bytes.subarray(0, 2 * block);
  for (const line of [source, relay]) {
    reads = [];
    let tail;
    listen((r) => {
      if (r.start !== block) return pngRange(r, data);
      const body = new ReadableStream({
        start(c) {
          tail = c;
        },
      });
      return new Response(body, { status: 206, headers: { 'content-type': 'image/png' } });
    });
    const file = readImageParts(line, proofFor(data));
    t.mock.timers.tick(500);
    await flush();
    t.mock.timers.tick(50);
    tail.enqueue(data.slice(block, block + block / 4));
    await flush();
    t.mock.timers.tick(50);
    await flush();
    assert.equal(reads[1].signal.aborted, false);
    tail.enqueue(data.slice(block + block / 4));
    assert.deepEqual((await file).chunks, [data]);
    assert.equal(reads.length, 2);
  }
});

test('a silent opening peer cannot block the prefix while a long tail is in flight', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const received = 64 * 1024;
  listen((r) => {
    if (r.url === relay) return new Promise(() => {});
    if (r.start !== 2 * block) return part(r);
    const body = new ReadableStream({
      start(c) {
        c.enqueue(bytes.slice(r.start, r.start + received));
      },
    });
    return new Response(body, { status: 206, headers: { 'content-type': 'image/png' } });
  });
  const file = readImageParts(relay, proof);
  t.mock.timers.tick(60);
  await flush();
  assert.equal(reads.length, 3);
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(reads[1].signal.aborted, true);
  assert.equal(reads[2].signal.aborted, true);
  assert.deepEqual(
    reads.slice(3).map((r) => [r.start, r.end]),
    [
      [block, 2 * block],
      [2 * block + received, bytes.length],
    ],
  );
  joined(await file);
});

test('a trickling opening yields its unread prefix before a long tail completes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let trickle;
  const seen = [];
  listen((r) => {
    if (r.start !== block && r.start !== 2 * block) return part(r);
    const body = new ReadableStream({
      start(c) {
        if (r.start === block) trickle = c;
        c.enqueue(bytes.slice(r.start, r.start + 1));
      },
    });
    return new Response(body, { status: 206, headers: { 'content-type': 'image/png' } });
  });
  const file = readImageParts(relay, proof, undefined, undefined, (p) => seen.push(p.length));
  t.mock.timers.tick(60);
  await flush();
  t.mock.timers.tick(450);
  trickle.enqueue(bytes.slice(block + 1, block + 2));
  await flush();
  t.mock.timers.tick(550);
  await flush();
  assert.equal(reads[2].signal.aborted, true);
  assert.deepEqual(
    reads.slice(3).map((r) => r.start),
    [block + 2, 2 * block + 1],
  );
  joined(await file);
  assert.deepEqual(seen.slice(-2), [2 * block + 1, bytes.length]);
});

test('a fresh tail does not inherit a short handoff deadline from the opening pair', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const peer = deferred();
  const tail = deferred();
  listen(async (r) => {
    if (r.start === block) await peer.promise;
    if (r.start >= 2 * block) await tail.promise;
    return part(r);
  });
  const pending = readImageParts(edge, proof);
  await flush();
  peer.resolve();
  await flush();
  t.mock.timers.tick(300);
  await flush();
  tail.resolve();
  joined(await pending);
  assert.equal(reads[2].signal.aborted, false);
  assert.equal(reads.length, 3);
});

test('both directions allocate proportional tails at 2:1 and 4:1 without a round barrier', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  for (const fast of [source, relay]) {
    for (const ratio of [2, 4]) {
      reads = [];
      let slow;
      const tail = deferred();
      listen(async (r) => {
        if (r.start >= 2 * block) {
          await tail.promise;
          return part(r);
        }
        if (r.url === fast) return part(r);
        const body = new ReadableStream({
          start(controller) {
            controller.enqueue(bytes.slice(r.start, r.start + block / ratio));
            slow = () => controller.enqueue(bytes.slice(r.start + block / ratio, r.end));
          },
        });
        return new Response(body, { status: 206, headers: { 'content-type': 'image/png' } });
      });
      const pending = readImageParts(relay, proof);
      t.mock.timers.tick(500);
      await flush();
      const split = block + Math.ceil((bytes.length * ratio) / (1 + ratio));
      assert.equal(reads.length, 3);
      assert.equal(reads[2].url, fast);
      assert.equal(reads[2].start, 2 * block);
      assert.equal(reads[2].end, split);
      slow();
      await flush();
      assert.equal(reads[3].start, split);
      assert.equal(reads[3].end, bytes.length);
      tail.resolve();
      joined(await pending);
      assert.equal(reads.length, 4);
    }
  }
});

test('a broken staggered opening repairs the prefix before finishing its large peer', async () => {
  const data = new Uint8Array(12 * 1024 ** 2);
  let first;
  listen((r) => {
    if (reads.length > 2) return pngRange(r, data);
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(data.subarray(r.start, r.start + block));
        if (r.start === 0) first = controller;
      },
    });
    return new Response(body, { status: 206, headers: { 'content-type': 'image/png' } });
  });
  const prefixes = [];
  const pending = readImageParts(source, proofFor(data), undefined, undefined, (p) => prefixes.push(p.length / block));
  await flush();
  first.error(new Error('interrupted opening'));
  await flush();
  assert.equal(reads[1].signal.aborted, true);
  assert.deepEqual(
    reads.slice(2).map((r) => [r.start / block, r.end / block]),
    [
      [1, 4],
      [5, 24],
    ],
  );
  assert.equal((await pending).length, data.length);
  assert.deepEqual(prefixes, [1, 5, 24]);
});

test('a late prefix reset interrupts a long tail and resumes only the unread suffix', async () => {
  const prefixes = [];
  let first;
  listen((r) => {
    if (r.start !== 0 && r.start !== 2 * block) return part(r);
    const body = new ReadableStream({
      start(c) {
        c.enqueue(bytes.slice(r.start, r.start + block / 2));
        if (!r.start) first = c;
      },
    });
    return new Response(body, { status: 206, headers: { 'content-type': 'image/png' } });
  });
  const run = readImageParts(relay, proof, undefined, undefined, (chunk) => prefixes.push(chunk.length));
  await flush();
  assert.equal(reads.length, 3);
  first.error(new Error('late reset'));
  await flush();
  assert.equal(reads[2].signal.aborted, true);
  assert.deepEqual(
    reads.slice(3).map((r) => [r.url, r.start, r.end]),
    [
      [relay, block / 2, block],
      [relay, 2.5 * block, bytes.length],
    ],
  );
  joined(await run);
  assert.deepEqual(prefixes, [block / 2, 2.5 * block, bytes.length]);
});

test('a stalled lane is aborted and the other lane takes over from the first missing byte', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  listen((r) => {
    if (r.url === source) return part(r);
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(bytes.slice(r.start, r.start + 100));
        r.signal.addEventListener('abort', () => c.error(r.signal.reason));
      },
    });
    return new Response(stream, { status: 206, headers: { 'content-type': 'image/png' } });
  });
  const run = readImageParts(edge, proof);
  await flush();
  assert.equal(reads[1].signal.aborted, true, 'no advance of the mock clock should be required');
  joined(await run);
  // A negligible share does not earn a fourth tail assignment. Only repair the unread hole.
  assert.deepEqual(
    reads.slice(2).map(({ url, start, end }) => [url, start, end]),
    [
      [source, 2 * block, bytes.length],
      [source, block + 100, 2 * block],
    ],
  );
});

test('an integrity mismatch gets one clean, verified full transfer, never a mixed or corrupt file', async () => {
  listen((r) =>
    r.range
      ? new Response(bytes.slice(r.start, r.end).fill(0), { status: 206, headers: { 'content-type': 'image/png' } })
      : whole(),
  );
  const prefixes = [];
  joined(await readImageParts(edge, proof, undefined, undefined, (chunk) => prefixes.push(chunk.length)));
  assert.deepEqual(prefixes.slice(-3), [proof.size, 0, proof.size], 'corrupt and clean prefixes are separate');
  assert.equal(reads.filter((r) => !r.range).length, 1);
  assert.equal(reads.at(-1).url, source);
  listen(() => whole(new Uint8Array(bytes.length)));
  await assert.rejects(readDownload(source, undefined, undefined, proof), { kind: 'invalid' });
  const result = await packFavourites([{ id: 5, view_url: source, representations: { full: source }, ...proof }]);
  assert.equal(result.archive, null);
  assert.equal(result.failed, 1);
});

test('a whole response on either direct lane is usable without waiting for the other', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  listen((r) => (r.start === 0 ? whole() : new Promise(() => {})));
  joined(await readImageParts(source, proof));
  assert.equal(reads.length, 2);
  assert.equal(reads[1].signal.aborted, true);
});

// A pagehide drops the document memo but leaves browser storage available to a new page.
function installOriginalStore(t) {
  const entries = new Map();
  const cache = {
    async put(key, response) {
      entries.set(key, response);
    },
    async keys() {
      return Array.from(entries.keys(), (key) => new Request(key));
    },
    async delete(key) {
      return entries.delete(key.url ?? key);
    },
  };
  window.caches = {
    open: async () => cache,
    match: async (key) => entries.get(key)?.clone(),
    delete: async () => entries.clear(),
  };
  t.after(() => {
    delete window.caches;
  });
  return entries;
}

function cacheableRange(r, data, policy) {
  const response = pngRange(r, data);
  response.headers.set('Cache-Control', policy);
  return response;
}

test('a fresh file survives a document change, not the earliest range expiry or a session change', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const entries = installOriginalStore(t);
  const data = bytes.subarray(0, 2 * block);
  const record = proofFor(data);
  listen((r) => {
    const response = cacheableRange(r, data, r.start ? 'private, max-age=900' : 'public, max-age=7200');
    if (r.start) response.headers.set('Age', '60');
    return response;
  });
  const blob = await startParallelOriginal(source, record).result;
  await flush();
  assert.ok(blob);
  assert.equal(entries.size, 1);
  assert.equal([...entries.values()][0].status, 200, 'only the assembled file is persisted');
  window.dispatchEvent(new Event('pagehide'));
  env.values.set(LS_KEYS.parallelMedia, 'false');
  const reopened = await startParallelOriginal(source, record).forSave();
  assert.deepEqual(new Uint8Array(await reopened.arrayBuffer()), data);
  assert.equal(reads.length, 2);
  t.mock.timers.tick(840_000);
  assert.equal(await startParallelOriginal(source, record).result, source);
  assert.equal(entries.size, 0);
  env.values.delete(LS_KEYS.parallelMedia);
  await startParallelOriginal(source, record).result;
  await flush();
  assert.equal(entries.size, 1);
  clearOriginalCache();
  assert.equal(entries.size, 0);
});

test('ZIP reuses bytes verified on disk and ignores an unreadable memory Blob', async (t) => {
  installOriginalStore(t);
  const data = bytes.subarray(0, 2 * block);
  const record = proofFor(data);
  listen((r) => cacheableRange(r, data, 'private, max-age=3600'));
  await startParallelOriginal(source, record).result;
  await flush();
  window.dispatchEvent(new Event('pagehide'));
  const unpack = t.mock.method(Blob.prototype, 'arrayBuffer');
  const disk = await readDownload(source, undefined, undefined, record);
  assert.deepEqual(disk.chunks, [data]);
  assert.equal(reads.length, 2);
  assert.equal(unpack.mock.callCount(), 1);
  unpack.mock.mockImplementation(() => Promise.reject(new DOMException('unreadable', 'NotReadableError')));
  const recovered = await readDownload(source, undefined, undefined, record);
  assert.deepEqual(recovered.chunks, [data]);
  assert.equal(reads.length, 4);
});

test('a no-store lane vetoes reuse and same-size cache corruption falls back to one verified transfer', async (t) => {
  const entries = installOriginalStore(t);
  const data = bytes.subarray(0, 2 * block);
  const record = proofFor(data);
  let policy = 'no-store';
  listen((r) => cacheableRange(r, data, r.start ? policy : 'public, max-age=7200'));
  assert.ok(await startParallelOriginal(source, record).result);
  await flush();
  assert.equal(entries.size, 0);
  policy = 'private, max-age=3600';
  assert.ok(await startParallelOriginal(source, record).result);
  await flush();
  assert.equal(reads.length, 4);
  const [[key, response]] = entries;
  entries.set(key, new Response(new Uint8Array(data.length), { headers: response.headers }));
  window.dispatchEvent(new Event('pagehide'));
  const restored = await startParallelOriginal(source, record).result;
  assert.deepEqual(new Uint8Array(await restored.arrayBuffer()), data);
  assert.equal(reads.length, 6);
});

test('old Date, expired Expires and delayed first bytes never extend freshness', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const entries = installOriginalStore(t);
  const data = bytes.subarray(0, 2 * block);
  const record = proofFor(data);
  const old = new Date(Date.now() - 120_000).toUTCString();
  for (const headers of [
    { Date: old, 'Cache-Control': 'public, max-age=60' },
    { Expires: old },
    { 'Cache-Control': 'max-age=60, max-age=120' },
    { 'Cache-Control': 'public, max-age=5' },
  ]) {
    reads = [];
    listen(
      (r) =>
        new Response(
          new ReadableStream({
            start(c) {
              setTimeout(() => c.enqueue(data.subarray(r.start, r.end)), 8000);
            },
          }),
          { status: 206, headers: { 'Content-Type': 'image/png', ...headers } },
        ),
    );
    const task = startParallelOriginal(source, record);
    await flush();
    assert.equal(reads.length, 2);
    t.mock.timers.tick(8000);
    assert.ok(await task.result);
    await flush();
    assert.equal(entries.size, 0);
  }
});

test('clean recovery uses only the replacement file’s policy', async (t) => {
  const entries = installOriginalStore(t);
  const data = bytes.subarray(0, 2 * block);
  const record = proofFor(data);
  listen((r) =>
    r.range
      ? cacheableRange(r, new Uint8Array(data.length), 'no-store')
      : new Response(data, { headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=60' } }),
  );
  assert.ok(await startParallelOriginal(source, record).result);
  await flush();
  assert.equal(entries.size, 1);
  assert.equal(reads.at(-1).cache, 'no-store');
  window.dispatchEvent(new Event('pagehide'));
  assert.ok(await startParallelOriginal(source, record).result);
  assert.equal(reads.length, 3);
});

test('a late expired lookup cannot delete the file written after its timeout', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const entries = installOriginalStore(t);
  const gate = deferred();
  window.caches.match = () => gate.promise;
  listen((r) => cacheableRange(r, bytes, 'public, max-age=60'));
  const task = startParallelOriginal(source, proof);
  t.mock.timers.tick(1000);
  assert.ok(await task.result);
  await flush();
  assert.equal(entries.size, 1);
  gate.resolve(new Response(null));
  await flush();
  assert.equal(entries.size, 1);
});

test('storage failure or cancellation during lookup does not duplicate or start a late transfer', async (t) => {
  installOriginalStore(t);
  const gate = deferred();
  window.caches.match = () => gate.promise;
  const viewer = startParallelOriginal(source, proof);
  viewer.release();
  const blob = t.mock.fn(() => new Blob([bytes]));
  gate.resolve({ status: 200, headers: new Headers({ 'X-Expires': String(Date.now() + 60_000) }), blob });
  assert.equal(await viewer.result, null);
  assert.equal(blob.mock.callCount(), 0);
  assert.equal(reads.length, 0);
  window.caches.match = async () => {
    throw new Error('storage blocked');
  };
  window.caches.open = async () => {
    throw new Error('quota');
  };
  listen((r) => cacheableRange(r, bytes, 'public, max-age=3600'));
  const finished = await startParallelOriginal(source, proof).result;
  assert.deepEqual(new Uint8Array(await finished.arrayBuffer()), bytes);
  assert.ok(reads.every((r) => r.range));
});

test('reopening a verified original or saving it reuses the Blob until expiry, not the preview', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const data = bytes.subarray(0, 2 * block);
  const record = proofFor(data);
  listen((r) => pngRange(r, data));
  const first = startParallelOriginal(source, record);
  const blob = await first.result;
  first.release();
  assert.ok(blob);
  assert.ok(
    reads.every((r) => r.cache === 'default'),
    'allow a native whole-file HTTP cache hit',
  );
  env.values.set(LS_KEYS.mediaAcceleration, 'true');
  const second = startParallelOriginal(source, record);
  second.watchPrefix(() => assert.fail('a completed original must not replay partial scans'));
  assert.equal(await second.result, blob);
  assert.equal(await second.forSave(), blob);
  assert.equal(reads.length, 2);
  t.mock.timers.tick(5 * 60_000);
  const expired = await startParallelOriginal(source, record).result;
  assert.ok(expired);
  assert.notEqual(expired, blob);
  assert.equal(reads.length, 4);
});

test('a changed proof or URL, session change or late save cannot serve an old cached original', async () => {
  const data = bytes.subarray(0, 2 * block);
  const record = proofFor(data);
  listen((r) => pngRange(r, data));
  const first = await startParallelOriginal(source, record).result;
  assert.ok(first);
  const other = source.replace('1974132', '1974133');
  assert.notEqual(await startParallelOriginal(other, record).result, first);
  const changed = { ...record, sha512_hash: '0'.repeat(128) };
  assert.equal(await startParallelOriginal(source, changed).result, null);
  clearOriginalCache();
  const saving = startParallelOriginal(source, record).forSave();
  clearOriginalCache();
  const saved = await saving;
  assert.ok(saved);
  assert.notEqual(saved, first);
  const next = await startParallelOriginal(source, record).result;
  assert.ok(next);
  assert.notEqual(next, saved);
});

test('an untouched selected response can still adopt a 200 after its peer ignored Range', async () => {
  const data = bytes.subarray(0, 4 * block);
  const pending = deferred();
  listen((r) => (r.url === source ? whole(data) : pending.promise));
  const file = readImageParts(edge, proofFor(data));
  await flush();
  assert.equal(reads[1].signal.aborted, false);
  pending.resolve(whole(data));
  assert.deepEqual((await file).chunks, [data]);
  assert.equal(reads.length, 2);
});

test('viewer and Save reuse the selected whole response when both sources ignore Range', async () => {
  env.values.set(LS_KEYS.mediaAcceleration, 'true');
  listen((r) => whole(r.url === edge ? bytes : new Uint8Array(bytes.length)));
  const viewer = startParallelOriginal(source, proof);
  const saving = viewer.forSave();
  viewer.release();
  const blob = await viewer.result;
  assert.equal(await saving, blob);
  assert.equal(blob?.size, bytes.length);
  assert.deepEqual(
    reads.map((r) => [r.url, !!r.range]),
    [
      [source, true],
      [edge, true],
    ],
  );
});

test('a failed verification is final for this open, including a Save already waiting on it', async () => {
  listen(() => whole(new Uint8Array(bytes.length)));
  const viewer = startParallelOriginal(source, proof);
  assert.equal(await viewer.result, null);
  await assert.rejects(downloadOriginal({ id: 1, url: source, ...proof }, undefined, viewer));
  assert.equal(reads.filter((r) => r.range).length, 2, 'do not replay both ranges');
  assert.equal(reads.filter((r) => !r.range).length, 1);
  assert.equal(reads.at(-1).cache, 'no-store', 'failed assembly recovery bypasses a stale HTTP cache');
});

test('an expired ZIP allowance must not buy a fresh full-file attempt', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  listen((r) =>
    r.range ? new Promise((_, reject) => r.signal.addEventListener('abort', () => reject(r.signal.reason))) : whole(),
  );
  const pending = readDownload(source, undefined, () => 500, proof);
  t.mock.timers.tick(501);
  await assert.rejects(pending, { kind: 'timeout' });
  assert.equal(reads.length, 2);
  assert.ok(reads.every((r) => r.range && r.signal.aborted));
});

test('closing an unclaimed viewer stops both lanes without replaying a download', async () => {
  listen((r) => new Promise((_, reject) => r.signal.addEventListener('abort', () => reject(r.signal.reason))));
  const viewer = startParallelOriginal(source, proof);
  viewer.release();
  assert.equal(await viewer.result, null);
  assert.equal(reads.length, 2);
  assert.ok(reads.every((r) => r.signal.aborted));
});

test('cancellation also releases a whole-file recovery whose fetch ignores abort', async () => {
  const c = new AbortController();
  const late = deferred();
  listen((r) => (r.range ? new Response(null, { status: 503 }) : late.promise));
  const file = readImageParts(edge, proof, c.signal);
  await flush();
  assert.equal(reads.at(-1).range, null);
  c.abort();
  const status = await Promise.race([file.catch((error) => error.name), flush().then(() => 'pending')]);
  late.resolve(whole());
  assert.equal(status, 'AbortError');
  assert.ok(reads.at(-1).signal.aborted);
});

test('a full-file retry has only the remaining budget of the original ZIP entry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  listen(
    (r) =>
      new Promise((resolve, reject) => {
        if (r.range) setTimeout(() => resolve(new Response(null, { status: 503 })), 400);
        r.signal.addEventListener('abort', () => reject(r.signal.reason));
      }),
  );
  const pending = readDownload(source, undefined, () => 500, proof);
  t.mock.timers.tick(400);
  await flush();
  assert.equal(reads.length, 3);
  assert.equal(reads.at(-1).range, null);
  t.mock.timers.tick(101);
  await assert.rejects(pending, { kind: 'timeout' });
  assert.equal(reads.at(-1).signal.aborted, true);
});

test('ZIP retains exact verified bytes and cancellation stops both pending requests with no fallback', async () => {
  listen(part);
  const files = [{ id: 1974132, view_url: source, representations: { full: source }, ...proof }];
  const result = await packFavourites(files);
  assert.equal(result.packed, 1);
  const zip = await readZipBlob(result.archive);
  assert.deepEqual(new Uint8Array(zip.read(zip.namelist[0])), bytes);
  reads = [];
  const c = new AbortController();
  listen((r) => new Promise((_, reject) => r.signal.addEventListener('abort', () => reject(r.signal.reason))));
  const pending = readDownload(source, c.signal, undefined, proof);
  c.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(reads.length, 2);
  assert.ok(reads.every((r) => r.signal.aborted));
});

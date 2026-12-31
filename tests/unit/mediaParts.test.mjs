import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { createHash } from 'node:crypto';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { installBrowserEnv } from '../helpers/env.mjs';
import { readZipBlob } from '../helpers/zipVerify.mjs';

requireTypeStripping('mediaParts.test');
process.env.NEXT_PUBLIC_PICPONY_MEDIA_RELAY_ORIGIN = 'https://media-relay.invalid';
const env = installBrowserEnv();
env.defineGlobal('navigator', { onLine: true });
after(() => env.restore());
const { canSplitOriginal, readImageParts } = await import('@/lib/mediaParts');
const { downloadOriginal, readDownload, startParallelOriginal } = await import('@/lib/download');
const { packFavourites } = await import('@/lib/favoritesDownload');
const { LS_KEYS } = await import('@/lib/constants');
const { acceleratedMediaUrl, relayMediaUrl, mediaUrlFor } = await import('@/lib/mediaRoute');
const source = 'https://derpicdn.net/img/view/2019/3/1/1974132.png';
const remoteUrl = mediaUrlFor(true, 'taiwan')(source);
const edge = acceleratedMediaUrl(source),
  relay = relayMediaUrl(source);
const block = 512 * 1024;
const bytes = Uint8Array.from({ length: 7 * block + 37 }, (_, i) => (i * 23) % 251);
const proof = { size: bytes.length, sha512_hash: createHash('sha512').update(bytes).digest('hex') };
let reads = [];
beforeEach(() => {
  env.reset();
  navigator.onLine = true;
  reads = [];
});

function listen(reply) {
  env.setFetch(async (url, init) => {
    assert.equal(init.credentials, 'omit');
    const range = new Headers(init.headers).get('range');
    const record = { url, range, signal: init.signal };
    reads.push(record);
    if (range) {
      assert.equal(init.redirect, 'error');
      assert.equal(init.cache, 'no-store');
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

test('only canonical full stills with a credible size and published digest are eligible', () => {
  for (const url of [source, edge, relay, remoteUrl]) assert.equal(canSplitOriginal(url, proof), true, url);
  for (const url of [
    '',
    source + '?private=1',
    source + '#x',
    source.replace('.net', '.net.invalid'),
    source.replace('.png', '.webm'),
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

test('opposite ends use direct and the selected accelerator, including CORS-hidden range metadata', async () => {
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
    assert.equal(reads[0].url, source);
    assert.equal(reads[0].start, 0);
    assert.equal(reads[1].url, selected);
    assert.equal(reads[1].end, proof.size);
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

test('a stalled lane is aborted and the other lane takes over from the first missing byte', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let release;
  const ready = new Promise((resolve) => {
    release = resolve;
  });
  listen((r) => {
    if (r.url === source) return part(r);
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(bytes.slice(r.start, r.start + 100));
        r.signal.addEventListener('abort', () => c.error(r.signal.reason));
        release();
      },
    });
    return new Response(stream, { status: 206, headers: { 'content-type': 'image/png' } });
  });
  const run = readImageParts(edge, proof);
  await ready;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(reads.filter((r) => r.url === source).length > 1, true);
  t.mock.timers.tick(1600);
  joined(await run);
  assert.equal(reads[1].signal.aborted, true);
  assert.equal(reads.at(-1).start, reads[1].start + 100);
});

test('an integrity mismatch gets one clean, verified full transfer, never a mixed or corrupt file', async () => {
  listen((r) =>
    r.range
      ? new Response(bytes.slice(r.start, r.end).fill(0), { status: 206, headers: { 'content-type': 'image/png' } })
      : whole(),
  );
  joined(await readDownload(source, undefined, undefined, proof));
  assert.equal(reads.filter((r) => !r.range).length, 1);
  assert.equal(reads.at(-1).url, source);
  listen(() => whole(new Uint8Array(bytes.length)));
  await assert.rejects(readDownload(source, undefined, undefined, proof), { kind: 'invalid' });
  const result = await packFavourites([{ id: 5, view_url: source, representations: { full: source }, ...proof }]);
  assert.equal(result.archive, null);
  assert.equal(result.failed, 1);
});

test('viewer and Save share one clean direct fallback when both sources ignore Range', async () => {
  env.values.set(LS_KEYS.mediaAcceleration, 'true');
  listen(() => whole());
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
      [source, false],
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
  await new Promise((resolve) => setImmediate(resolve));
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

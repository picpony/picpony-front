import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, afterEach, beforeEach, test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { installBrowserEnv } from '../helpers/env.mjs';
import { readZipBlob } from '../helpers/zipVerify.mjs';

requireTypeStripping('mediaFormats.test');
const saved = [];
const env = installBrowserEnv({
  document: {
    body: { appendChild() {} },
    createElement: () => ({
      click() {
        saved.push(this.download);
      },
      remove() {},
    }),
  },
});
env.defineGlobal('navigator', { onLine: true });
after(() => env.restore());
afterEach(() => window.dispatchEvent(new Event('pagehide')));
const { LS_KEYS } = await import('@/lib/constants');
const { downloadOriginal, readDownload, startParallelOriginal } = await import('@/lib/download');
const { packFavourites } = await import('@/lib/favoritesDownload');
const { canSplitOriginal, readImageParts } = await import('@/lib/mediaParts');
const { acceleratedMediaUrl } = await import('@/lib/mediaRoute');
const view = 'https://derpicdn.net/img/view/2024/2/29/123';
const full = 'https://derpicdn.net/img/2024/2/29/123/full';
const bytes = Uint8Array.from({ length: 1024 * 1024 + 17 }, (_, i) => i % 251);
const proof = { size: bytes.length, sha512_hash: createHash('sha512').update(bytes).digest('hex') };

beforeEach(() => {
  env.reset();
  env.values.set(LS_KEYS.mediaAcceleration, 'true');
  saved.length = 0;
});

function serve(type, reusable = true) {
  const reads = [];
  env.setFetch(async (url, init) => {
    const range = new Headers(init.headers).get('range');
    reads.push([url, range]);
    const headers = { 'Content-Type': type, 'Cache-Control': reusable ? 'public, max-age=600' : 'no-store' };
    if (!range) return new Response(bytes, { headers });
    const [start, end] = range.slice(6).split('-').map(Number);
    headers['Content-Range'] = `bytes ${start}-${end}/${bytes.length}`;
    return new Response(bytes.subarray(start, end + 1), { status: 206, headers });
  });
  return reads;
}

function assertRanges(reads, url) {
  assert.ok(
    reads.every(([, range]) => range),
    'no whole-file GET',
  );
  assert.deepEqual(new Set(reads.map(([line]) => line)), new Set([url, acceleratedMediaUrl(url)]));
}

for (const [path, format, type, reusable] of [
  [view, 'webm', 'video/webm', true],
  [full, 'mp4', 'video/mp4', false],
  [view, 'gif', 'image/gif', false],
  [full, 'webp', 'image/webp', true],
  [view, 'apng', 'image/apng', true],
]) {
  test(`${format}: parallel Save then ZIP ${reusable ? 'cache hit' : 'refetch for no-store'}`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const created = t.mock.method(URL, 'createObjectURL', () => 'blob:fixture');
    const url = `${path}.${format}`;
    const file = { id: 123, format, animated: true, ...proof };
    const reads = serve(type, reusable);
    await downloadOriginal({ ...file, url });
    assertRanges(reads, url);
    assert.deepEqual(saved, [`123.${format}`]);
    const [blob] = created.mock.calls[0].arguments;
    assert.equal(blob.type, type);
    assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), bytes);

    reads.length = 0;
    if (reusable) env.values.set(LS_KEYS.parallelMedia, 'false');
    const result = await packFavourites([{ ...file, view_url: url }]);
    assert.equal(result.packed, 1);
    const zip = await readZipBlob(result.archive);
    assert.deepEqual(zip.read(url.split('/').at(-1)), bytes);
    if (reusable) assert.deepEqual(reads, []);
    else assertRanges(reads, url);
  });
}

test('a proof can omit the format but cannot authorize a different codec, preview or private URL', () => {
  for (const path of [view, full]) {
    for (const format of ['webm', 'mp4']) {
      const url = `${path}.${format}`;
      assert.equal(canSplitOriginal(url, proof), true, url);
      const twin = { ...proof, format: format === 'webm' ? 'mp4' : 'webm' };
      assert.equal(canSplitOriginal(url, twin), false, url);
      assert.equal(startParallelOriginal(url, twin), null);
    }
  }
  for (const url of [full.replace('/full', '/large') + '.webm', `${view}.mp4?private=1`, `${full}.webm#t=1`])
    assert.equal(canSplitOriginal(url, proof), false, url);
});

test('disabled parallel mode keeps a video cache miss on the selected ordinary GET', async () => {
  env.values.set(LS_KEYS.parallelMedia, 'false');
  const url = `${full}.webm`;
  const reads = serve('video/webm');
  assert.equal(startParallelOriginal(url, proof), null);
  assert.equal((await readDownload(url, undefined, undefined, proof)).length, bytes.length);
  assert.deepEqual(reads, [[acceleratedMediaUrl(url), null]]);
});

test('ZIP rejects a full video with the right MIME and size but the wrong digest', async () => {
  serve('video/mp4');
  const file = { id: 123, representations: { full: `${full}.mp4` }, ...proof, sha512_hash: '0'.repeat(128) };
  const result = await packFavourites([file]);
  assert.equal(result.failed, 1);
  assert.equal(result.archive, null);
});

test('even matching bytes cannot excuse a wrong video or image MIME on ranges or whole recovery', async () => {
  for (const [url, type] of [
    [`${view}.webm`, 'video/mp4'],
    [`${full}.mp4`, 'image/png'],
    [`${view}.gif`, 'video/webm'],
  ]) {
    serve(type);
    await assert.rejects(readImageParts(url, proof), { kind: 'invalid' }, `${url} as ${type}`);
  }
});

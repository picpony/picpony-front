import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, beforeEach, test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { flush, installBrowserEnv } from '../helpers/env.mjs';
import { readZipBlob } from '../helpers/zipVerify.mjs';

requireTypeStripping('downloadFallback.test');
const urls = [];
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
const { downloadOriginal } = await import('@/lib/download');
const { packFavourites } = await import('@/lib/favoritesDownload');
const { LS_KEYS } = await import('@/lib/constants');
const direct = 'https://derpicdn.net/img/2024/2/29/123/full.png';
const edge = direct.replace('derpicdn.net', 'derpicdn.muyni.dpdns.org');
const source = { id: 123, url: direct };
const files = [{ id: 123, representations: { full: direct } }];
const png = (body = 'complete') => new Response(body, { headers: { 'content-type': 'image/png' } });

beforeEach((t) => {
  env.reset();
  env.values.set(LS_KEYS.mediaAcceleration, 'true');
  navigator.onLine = true;
  urls.length = saved.length = 0;
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  t.mock.method(URL, 'createObjectURL', () => 'blob:fixture');
});

function respond(reply) {
  env.setFetch(async (url, init) => {
    urls.push(url);
    assert.equal(init.credentials, 'omit');
    return reply(url, init.signal);
  });
}

test('single downloads fall back once for Worker network, HTTP, invalid and empty responses', async () => {
  for (const fail of [
    () => {
      throw new TypeError('unreachable');
    },
    () => new Response(null, { status: 502 }),
    () => Response.json({ error: 'not media' }),
    () => png(''),
  ]) {
    urls.length = saved.length = 0;
    respond((url) => (url === edge ? fail() : png()));
    await downloadOriginal(source);
    assert.deepEqual(urls, [edge, direct]);
    assert.deepEqual(saved, ['123.png']);
  }
});

test('an ordinary Save pins its route before the first await', async () => {
  respond(() => png());
  const saving = downloadOriginal(source);
  env.values.delete(LS_KEYS.mediaAcceleration);
  await saving;
  assert.deepEqual(urls, [edge]);
});

test('a standalone save reuses the verified original even after disabling parallel loading', async () => {
  const data = new Uint8Array(1024 * 1024);
  const file = { ...source, size: data.length, sha512_hash: createHash('sha512').update(data).digest('hex') };
  respond(
    () => new Response(data, { headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=60' } }),
  );
  await downloadOriginal(file);
  const count = urls.length;
  env.values.set(LS_KEYS.parallelMedia, 'false');
  await downloadOriginal(file);
  assert.equal(urls.length, count);
  assert.deepEqual(saved, ['123.png', '123.png']);
});

test('a stalled Worker body gets a fresh direct attempt even if the reader reports AbortError', async (t) => {
  respond((url, signal) => {
    if (url === direct) return png();
    return png(
      new ReadableStream({
        start(controller) {
          signal.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')));
        },
      }),
    );
  });
  const result = downloadOriginal(source);
  await flush();
  t.mock.timers.tick(20_000);
  await result;
  assert.deepEqual(urls, [edge, direct]);
  assert.deepEqual(saved, ['123.png']);
});

test('a broken Worker stream contributes no bytes or duplicate progress to a ZIP', async () => {
  respond((url) =>
    url === direct
      ? png()
      : png(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array([1, 2]));
            },
            pull(controller) {
              controller.error(new Error('disconnected'));
            },
          }),
        ),
  );
  const progress = [];
  const result = await packFavourites(files, { onProgress: (...args) => progress.push(args) });
  assert.deepEqual(urls, [edge, direct]);
  assert.deepEqual(progress, [[1, 0, 1]]);
  const zip = await readZipBlob(result.archive);
  assert.deepEqual(zip.namelist, ['full.png']);
  assert.equal(new TextDecoder().decode(zip.read('full.png')), 'complete');
});

test('a failed direct attempt is final, including with acceleration disabled or an unrelated host', async () => {
  respond(() => new Response(null, { status: 404 }));
  const result = await packFavourites(files);
  assert.deepEqual(urls, [edge, direct]);
  assert.equal(result.failed, 1);
  assert.equal(result.archive, null);
  urls.length = 0;
  const other = 'https://other.invalid/img/2024/2/29/123/full.png';
  await assert.rejects(downloadOriginal({ ...source, url: other }), { status: 404 });
  env.values.set(LS_KEYS.mediaAcceleration, 'false');
  await assert.rejects(downloadOriginal(source), { status: 404 });
  assert.deepEqual(urls, [other, direct]);
  assert.deepEqual(saved, []);
});

test('offline and cancelled downloads never fall back', async () => {
  navigator.onLine = false;
  respond(() => {
    throw new TypeError('offline');
  });
  await assert.rejects(downloadOriginal(source), { kind: 'network' });
  assert.deepEqual(urls, [edge]);
  navigator.onLine = true;
  urls.length = 0;
  const controller = new AbortController();
  respond(() => {
    controller.abort();
    throw new TypeError('interrupted');
  });
  const result = await packFavourites(files, { signal: controller.signal });
  assert.equal(result.cancelled, true);
  assert.equal(result.failed, 0);
  assert.deepEqual(urls, [edge]);
  assert.deepEqual(saved, []);
});

test('even a failed local click releases its anchor and object URL without another network call', async (t) => {
  let removed = false;
  const revoked = t.mock.method(URL, 'revokeObjectURL', () => {});
  t.mock.method(document, 'createElement', () => ({
    click() {
      throw new Error('blocked');
    },
    remove() {
      removed = true;
    },
  }));
  respond(() => png());
  await assert.rejects(downloadOriginal(source));
  assert.equal(removed, true);
  t.mock.timers.tick(10_000);
  assert.equal(revoked.mock.callCount(), 1);
  assert.deepEqual(urls, [edge]);
});

test('a local save failure never downloads the original twice', async (t) => {
  respond(() => png());
  t.mock.method(document, 'createElement', () => {
    throw new Error('local save failed');
  });
  await assert.rejects(downloadOriginal(source));
  assert.deepEqual(urls, [edge]);
});

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';

requireTypeStripping('mediaTaiwan.test');
const { createMediaQuota, REMOTE_RELAY_MONTHLY_BYTES } = await import('@/lib/mediaQuota.server');
const { createRemoteMediaRelay } = await import('../../workers/taiwan-media.ts');

const site = { Origin: 'https://dev.picpony.top' };
const file = '/img/view/2014/8/18/702641.png';
const path = '/_picpony/traffic';
const token = 'a'.repeat(64);
const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

async function fixture(t) {
  const root = resolve('.workbuddy');
  mkdirSync(root, { recursive: true });
  const state = mkdtempSync(join(root, 'test-remote-relay-'));
  const quota = createMediaQuota(state, Date.now, REMOTE_RELAY_MONTHLY_BYTES);
  const server = createRemoteMediaRelay(quota, token);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    quota.close();
    assert.ok(state.startsWith(join(root, 'test-remote-relay-')));
    rmSync(state, { recursive: true, force: true });
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const localFetch = globalThis.fetch;
  const request = (url, headers = site, method = 'GET', body) => localFetch(origin + url, { method, headers, body });
  const control = (patch) => request(path, auth, patch ? 'PUT' : 'GET', patch && JSON.stringify(patch));
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const req = new Request(url, init);
    calls.push(req);
    const headers = { 'Content-Type': 'image/png' };
    if (req.headers.get('Range'))
      return new Response(new Uint8Array(32), {
        status: 206,
        headers: {
          ...headers,
          'Content-Range': 'bytes 0-31/70000',
          'Cache-Control': 'public, max-age=7200',
          Age: '60',
        },
      });
    return new Response(new Uint8Array(70000), { headers: { ...headers, 'Content-Length': '70000' } });
  });
  return { request, control, quota, calls };
}

test('the remote relay validates callers and preflights before making any request or reservation', async (t) => {
  const { request, control, calls } = await fixture(t);
  assert.equal((await request(path)).status, 403);
  assert.equal((await request(path, { Authorization: 'Bearer ' + 'b'.repeat(64) })).status, 403);
  assert.equal((await request(file, {})).status, 403);
  assert.equal((await request(file, { ...site, Referer: 'https://foreign.invalid/' })).status, 403);
  assert.equal((await request(file, { Origin: 'https://picpony.top.invalid' })).status, 403);
  assert.equal((await request(file + '?key=x')).status, 404);
  assert.equal((await request(file.replace('702641', '702641-key'))).status, 404);
  assert.equal((await request(file, { ...site, Range: 'bytes=0-1,3-4' })).status, 416);
  const preflight = (name) =>
    request(
      file,
      { ...site, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': name },
      'OPTIONS',
    );
  assert.equal((await preflight('authorization')).status, 403);
  const allowed = await preflight('Range');
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get('access-control-allow-origin'), site.Origin);
  assert.equal(calls.length, 0);
  assert.equal((await (await control()).json()).usedBytes, 0);
});

test('the remote relay debits both directions, exposes valid ranges and stops at its independent 300 GB cap', async (t) => {
  const { request, control, quota, calls } = await fixture(t);
  const { usedBytes, limitBytes, version, untilMs } = await (await control()).json();
  assert.equal(usedBytes, 0);
  assert.equal(limitBytes, 300_000_000_000);
  const full = await request(file, { ...site, Cookie: 'visitor', Authorization: 'Bearer ignore' });
  assert.equal(full.status, 200);
  assert.match(full.headers.get('cache-control'), /no-store/);
  assert.equal((await full.arrayBuffer()).byteLength, 70000);
  assert.equal(calls[0].url, 'https://derpicdn.net' + file);
  assert.deepEqual(Object.fromEntries(calls[0].headers), { 'accept-encoding': 'identity' });
  const debit = 32768 + 2 * 70000;
  assert.equal(quota.snapshot().usedBytes, debit);
  const part = await request(file, { ...site, Range: 'bytes=0-31' });
  assert.equal(part.status, 206);
  assert.match(part.headers.get('access-control-expose-headers'), /Content-Range/);
  assert.match(part.headers.get('access-control-expose-headers'), /Age/);
  assert.equal(part.headers.get('cache-control'), 'private, max-age=7200, no-transform');
  assert.equal(part.headers.get('age'), '60');
  assert.equal(part.headers.get('access-control-allow-origin'), '*');
  assert.equal(part.headers.has('vary'), false);
  assert.equal(part.headers.get('content-range'), 'bytes 0-31/70000');
  assert.equal((await part.arrayBuffer()).byteLength, 32);
  const balance = debit + 32768 + 2 * 65536;
  assert.equal(quota.snapshot().usedBytes, balance);
  assert.equal(quota.reserve(limitBytes - balance), true);
  const refused = await request(file);
  assert.equal(refused.status, 429);
  assert.equal(refused.headers.get('x-media-quota'), 'exhausted');
  assert.equal(refused.headers.get('access-control-allow-origin'), site.Origin);
  assert.match(refused.headers.get('access-control-expose-headers'), /X-Media-Quota/);
  assert.equal(calls.length, 2);
  assert.equal((await control({ version, untilMs, method: 'worker' })).status, 400);
  const patch = { version, untilMs, usage: { from: limitBytes, to: 0 }, limitBytes: 0 };
  const adjusted = await control(patch);
  assert.equal(adjusted.status, 200);
  assert.equal(adjusted.headers.has('access-control-allow-origin'), false);
  assert.deepEqual(await adjusted.json(), { version: version + 1, untilMs, limitBytes: 0, usedBytes: 0 });
  assert.equal((await control(patch)).status, 409);
  assert.equal((await request(file)).status, 429);
  assert.equal(calls.length, 2);
});

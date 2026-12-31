import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadTsModule } from '../helpers/vmLoader.mjs';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
requireTypeStripping('mediaControl.test');
// The injected SQLite writer is loaded in Node, outside the per-request proxy VM.
process.env.NEXT_PUBLIC_PICPONY_MEDIA_RELAY_ORIGIN = 'https://media-relay.invalid';
const { createMediaQuota } = await import('@/lib/mediaQuota.server');

const ADMIN = '/admin/api-route-policy';
const PUBLIC = '/routing-policy';
const identity = {
  Authorization: 'Bearer fixture',
  Cookie: 'auth_bind=session',
  'X-CSRF-Token': 'fixture-csrf',
  'Idempotency-Key': 'key',
};
const policy = {
  policy: 'auto',
  third_party_urls: [],
  third_party_pass_api_key: false,
  force_media_acceleration: true,
};

function fixture(t, withRemoteRelay = false) {
  const base = resolve('.workbuddy');
  mkdirSync(base, { recursive: true });
  const state = mkdtempSync(join(base, 'test-media-control-'));
  const quota = createMediaQuota(state);
  t.after(() => {
    quota.close();
    assert.equal(resolve(state), state);
    assert.ok(state.startsWith(join(base, 'test-media-control-')));
    rmSync(state, { recursive: true, force: true });
  });
  const captures = [];
  const invalidations = [];
  const saved = {
    global_api_route_policy: 'auto',
    global_force_media_acceleration: true,
    revision: 11,
    already_applied: false,
    success: true,
  };
  const config = { saved, forced: true, unavailable: false, authStatus: 200 };
  const route = loadTsModule('app/api/v1/[...path]/route.ts', {
    jsx: false,
    overrides: {
      'next/cache': { revalidateTag: (...args) => invalidations.push(args) },
      '@/lib/blockFilters.server': {},
      '@/lib/constants': { COOKIE_KEYS: {}, SITE_STATUS_CACHE_TAG: 'site-status' },
      '@/lib/upstream.server': { upstreamOrigin: () => 'https://backend.invalid' },
      '@/lib/mediaQuota.server': {
        readMediaControl: () => {
          if (config.unavailable) throw new Error('storage');
          return quota.snapshot();
        },
        readForcedMediaMethod: () => quota.snapshot().method,
        updateMediaControl: (p) => {
          if (config.unavailable) throw new Error('storage');
          return quota.update(p);
        },
      },
    },
    globals: {
      process: {
        env: withRemoteRelay
          ? {
              NEXT_PUBLIC_PICPONY_MEDIA_RELAY_ORIGIN: 'https://media-relay.invalid',
              PICPONY_MEDIA_RELAY_TOKEN: 'a'.repeat(64),
            }
          : { NEXT_PUBLIC_PICPONY_MEDIA_RELAY_ORIGIN: 'off' },
      },
      fetch: async (url, init) => {
        const call = new Request(url, init);
        captures.push(call);
        if (call.url === 'https://media-relay.invalid/_picpony/traffic')
          return config.remote ? Response.json(config.remote) : new Response(null, { status: 503 });
        if (call.url.endsWith(PUBLIC))
          return Response.json({ policy: { api_policy: 'auto', force_media_acceleration: config.forced } });
        if (config.authStatus !== 200)
          return Response.json({ error: { code: 'DENIED' } }, { status: config.authStatus });
        return Response.json(saved, { headers: { ETag: 'upstream', 'Cache-Control': 'public, max-age=3600' } });
      },
    },
  });
  async function run(path = ADMIN, body, headers = identity) {
    const method = body ? 'PUT' : 'GET';
    const req = new Request(`https://app.invalid/api/v1${path}`, {
      method,
      headers: { ...headers, 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    Object.defineProperty(req, 'nextUrl', { value: new URL(req.url) });
    return route[method](req, { params: Promise.resolve({ path: path.slice(1).split('/') }) });
  }
  const { untilMs, version } = quota.snapshot();
  const patch = { untilMs, version, method: 'relay' };
  return {
    quota,
    captures,
    config,
    invalidations,
    patch,
    run,
    put: (p = patch) => run(ADMIN, { ...policy, media_control: p }),
  };
}

test('the admin proxy edits the actual quota after a fresh Rust receipt; public reads get only the method', async (t) => {
  const { quota, patch, run, put, config, invalidations, captures } = fixture(t);
  quota.reserve(101);
  const read = await run();
  assert.equal(read.headers.get('cache-control'), 'private, no-store');
  assert.equal(read.headers.has('etag'), false);
  assert.deepEqual((await read.json()).media_control, quota.snapshot());
  quota.reserve(30);
  const saved = await put({ ...patch, limitBytes: 150, usage: { from: 101, to: 0 } });
  assert.equal(saved.status, 200);
  const data = await saved.json();
  assert.equal(data.global_forced_media_method, 'relay');
  assert.equal(data.media_control.usedBytes, 30);
  assert.equal(data.media_control.limitBytes, 150);
  assert.equal(quota.reserve(120), true);
  assert.equal(quota.reserve(1), false);
  assert.equal(captures.length, 2);
  assert.deepEqual(await captures[1].json(), policy);
  for (const [key, value] of Object.entries(identity)) assert.equal(captures[1].headers.get(key), value);
  assert.equal(invalidations.length, 1);
  assert.deepEqual(await (await run(PUBLIC, undefined, {})).json(), {
    policy: { api_policy: 'auto', force_media_acceleration: true, forced_media_method: 'relay' },
  });
  config.forced = false;
  assert.deepEqual(await (await run(PUBLIC, undefined, {})).json(), {
    policy: { api_policy: 'auto', force_media_acceleration: false },
  });
  assert.equal((await put()).status, 409);
  assert.equal(quota.snapshot().usedBytes, 150);
});

test('denials, missing receipts and replays never mutate or disclose the ledger', async (t) => {
  const { quota, put, config, run, invalidations } = fixture(t);
  const before = quota.snapshot();
  for (const status of [401, 403, 429, 503]) {
    config.authStatus = status;
    for (const res of [await run(), await put()]) {
      assert.equal(res.status, status);
      assert.deepEqual(await res.json(), { error: { code: 'DENIED' } });
    }
  }
  assert.equal(invalidations.length, 0);
  config.authStatus = 200;
  config.saved.already_applied = true;
  assert.equal((await put()).status, 409);
  delete config.saved.already_applied;
  assert.equal((await put()).status, 409);
  config.saved.already_applied = false;
  config.unavailable = true;
  assert.equal((await (await run()).json()).media_control, null);
  assert.equal((await put()).status, 409);
  assert.deepEqual(quota.snapshot(), before);
});

test('invalid adjustments fail before forwarding the policy or touching the ledger', async (t) => {
  const { patch, put, run, captures, quota } = fixture(t);
  const before = quota.snapshot();
  for (const bad of [
    { limitBytes: -1 },
    { limitBytes: 0.1 },
    { version: -1 },
    { untilMs: 0 },
    { usage: { from: 0, to: null } },
    { method: 'other' },
    { method: 'taiwan' },
    { unexpected: true },
  ]) {
    assert.equal((await put({ ...patch, ...bad })).status, 400);
  }
  assert.equal((await run(ADMIN, { ...policy, force_media_acceleration: false, media_control: patch })).status, 400);
  assert.equal(captures.length, 0);
  assert.deepEqual(quota.snapshot(), before);
});

test('deployment file belongs only to the direct origin, never an overridden media host', async () => {
  const calls = [];
  const credential = 'd'.repeat(64);
  let reads = 0;
  const setup = (origin) =>
    loadTsModule('lib/taiwanMedia.server.ts', {
      globals: {
        process: {
          env: { NEXT_PUBLIC_PICPONY_MEDIA_RELAY_ORIGIN: origin },
          getBuiltinModule: () => ({
            readFileSync(path) {
              assert.equal(path, '/etc/picpony-front/taiwan-media.token');
              reads++;
              return credential + '\n';
            },
          }),
        },
        async fetch(url, init) {
          const request = new Request(url, init);
          calls.push(request);
          return Response.json({ version: 1, usedBytes: 42, limitBytes: 300e9, untilMs: 1234567890 });
        },
      },
    });
  assert.equal(await setup('https://test.invalid').remoteRelayTraffic(), null);
  assert.equal(await setup('off').remoteRelayTraffic(), null);
  assert.equal(reads, 0);
  assert.equal((await setup(undefined).remoteRelayTraffic()).usedBytes, 42);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.picponycdn.top:14705/_picpony/traffic');
  assert.equal(calls[0].headers.get('authorization'), `Bearer ${credential}`);
});

test('unrelated saves do not wait for a remote read; panel refresh requests it once', async (t) => {
  const { captures, put, run, config, patch } = fixture(t, true);
  config.remote = { untilMs: patch.untilMs, version: 9, usedBytes: 17, limitBytes: 300e9 };
  assert.equal((await put()).status, 200);
  assert.equal(captures.length, 1);
  assert.deepEqual((await (await run()).json()).media_control.taiwan, config.remote);
  assert.equal(captures.length, 3);
  assert.equal(captures[2].method, 'GET');
});

test('remote relay management is server-only and updates just once, after an accepted policy and ledger revision', async (t) => {
  const { patch, run, put, captures, config, quota } = fixture(t, true);
  const remote = { untilMs: patch.untilMs, version: 4, usedBytes: 17, limitBytes: 300e9 };
  config.remote = remote;
  const get = await (await run()).json();
  assert.deepEqual(get.media_control.taiwan, remote);
  assert.equal(captures.length, 2);
  assert.equal(captures[1].method, 'GET');
  const adjust = { untilMs: remote.untilMs, version: 4, limitBytes: 12, usage: { from: 17, to: 0 } };
  const edit = { ...patch, method: 'taiwan', taiwan: adjust };
  config.authStatus = 403;
  assert.equal((await put(edit)).status, 403);
  config.authStatus = 200;
  config.saved.already_applied = true;
  assert.equal((await put(edit)).status, 409);
  config.saved.already_applied = false;
  assert.equal(captures.length, 4);
  config.remote = { ...remote, limitBytes: 12, usedBytes: 0, version: 5 };
  const saved = await (await put(edit)).json();
  assert.deepEqual(saved.media_control.taiwan, config.remote);
  assert.equal(saved.global_forced_media_method, 'taiwan');
  assert.deepEqual(await captures[4].json(), policy);
  const request = captures[5];
  assert.equal(request.method, 'PUT');
  assert.equal(request.redirect, 'error');
  assert.equal(request.credentials, 'omit');
  assert.equal(request.headers.get('authorization'), `Bearer ${'a'.repeat(64)}`);
  assert.equal(request.headers.has('cookie'), false);
  assert.equal(request.headers.has('x-csrf-token'), false);
  assert.deepEqual(await request.json(), adjust);
  assert.equal(quota.snapshot().limitBytes, 100e9);
  assert.deepEqual(await (await run(PUBLIC, undefined, {})).json(), {
    policy: { api_policy: 'auto', force_media_acceleration: true, forced_media_method: 'taiwan' },
  });
  assert.equal(captures.length, 7);
  assert.equal((await put(edit)).status, 409);
  assert.equal(captures.length, 8);
});

test('a bad remote reading preserves the local meter; failed remote edits report uncertainty without retry', async (t) => {
  const { run, put, patch, config, captures } = fixture(t, true);
  const remoteMeter = { version: 3, untilMs: patch.untilMs, limitBytes: 300e9 };
  for (const bad of [
    null,
    { ...remoteMeter, limitBytes: -1 },
    { ...remoteMeter, method: 'relay' },
    { ...remoteMeter, usage: { from: 0, to: 0, extra: true } },
  ]) {
    assert.equal((await put({ ...patch, taiwan: bad })).status, 400);
  }
  assert.equal(captures.length, 0);
  config.remote = { ...remoteMeter, usedBytes: -1 };
  const { media_control } = await (await run()).json();
  assert.equal(media_control.limitBytes, 100e9);
  assert.equal(media_control.taiwan, null);
  config.remote = { ...remoteMeter, usedBytes: 10 }; // A stale snapshot is not a receipt.
  const saved = await put({ ...patch, taiwan: remoteMeter });
  assert.equal(saved.status, 409);
  assert.equal((await saved.json()).error.code, 'MEDIA_UNCONFIRMED');
  assert.equal(captures.length, 4);
});

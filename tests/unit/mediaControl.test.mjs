import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadTsModule } from '../helpers/vmLoader.mjs';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
requireTypeStripping('mediaControl.test');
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

function fixture(t) {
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
      fetch: async (url, init) => {
        const call = new Request(url, init);
        captures.push(call);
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
    { unexpected: true },
  ]) {
    assert.equal((await put({ ...patch, ...bad })).status, 400);
  }
  assert.equal((await run(ADMIN, { ...policy, force_media_acceleration: false, media_control: patch })).status, 400);
  assert.equal(captures.length, 0);
  assert.deepEqual(quota.snapshot(), before);
});

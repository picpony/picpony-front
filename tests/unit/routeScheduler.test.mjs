import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { deferred, installBrowserEnv, flush } from '../helpers/env.mjs';
import { installNextStubs } from '../helpers/nextStubs.mjs';
requireTypeStripping('routeScheduler.test');
installNextStubs();
const env = installBrowserEnv({ routePolicy: { api: 'direct' } });
const {
  newNode,
  initialPlan,
  simulate,
  settle,
  emptyPool,
  choose,
  seconds,
  routeOperation,
  validPayload,
  retryAt,
  untilTime,
} = await import('@/lib/routePlan');
const { describe, checkPlan, configureKeys, keyTargets, hasKeyRoutes, editNode } = await import('@/lib/routeDashboard');

test('trusted aliases bind exact origins and never survive a port change or explicit revocation', () => {
  const p = initialPlan();
  const origins = ['relay'];
  const url = 'https://custom.example.org:8443';
  p.nodes = configureKeys(p, true, origins);
  p.nodes.push({ ...newNode('alias', 'custom', '别名', 1, url), trusted_origin: url, key_pass: true });
  assert.equal(checkPlan(p, origins), '');
  assert.equal(keyTargets(p, p.nodes[1], origins).length, 2);
  assert.match(checkPlan(editNode(p, 'alias', { trusted_origin: url + '0' }), origins), /重新确认/);
  for (const patch of [{ url: 'https://custom.example.org' }, { trusted_origin: '' }]) {
    const revoked = editNode(p, 'alias', patch);
    assert.equal(revoked.nodes[2].key_pass, false);
    assert.equal(revoked.nodes[2].trusted_origin, '');
    assert.equal(keyTargets(revoked, p.nodes[1], [...origins, url]).length, 1);
    assert.match(checkPlan(revoked, origins), /接收线路/);
  }
});

test('editing a receiver origin revokes forwarding even if the replacement is trusted', () => {
  const p = initialPlan();
  const old = 'https://a.example.org',
    url = 'https://b.example.org';
  const origins = ['relay', old, url];
  p.nodes = configureKeys(p, true, origins);
  p.nodes.push({ ...newNode('other', 'custom', '接收', 1, old), key_pass: true });
  const changed = editNode(p, 'other', { url });
  assert.equal(changed.nodes[2].key_pass, false);
  assert.equal(p.nodes[2].key_pass, true);
  assert.match(checkPlan(changed, origins), /接收线路/);
  assert.equal(checkPlan(editNode(changed, 'other', { key_target: 'relay' }), origins), '');
  assert.deepEqual(keyTargets(p, p.nodes[1], ['relay']), [p.nodes[0]]);
});

test('account reads require a trusted, enabled one-hop receiver without changing public routing', () => {
  const p = initialPlan();
  const before = structuredClone(p);
  const origins = ['relay'];
  p.nodes = configureKeys(p, true, origins);
  assert.equal(hasKeyRoutes(p), true);
  assert.equal(checkPlan(p, origins), '');
  const [relay, direct] = p.nodes;
  assert.equal(direct.key_target, relay.id);
  assert.deepEqual(keyTargets(p, direct), [relay]);
  relay.enabled = false;
  assert.match(checkPlan(p, origins), /接收线路/);
  relay.enabled = true;
  direct.key_target = direct.id;
  assert.match(checkPlan(p, origins), /接收线路/);
  direct.key_pass = true;
  delete direct.key_target;
  assert.match(checkPlan(p, origins), /可信中转/);
  assert.equal(checkPlan(p, ['relay', 'direct']), '');
  p.nodes = configureKeys(p, false, origins);
  assert.deepEqual(p, before);
});
const { proxyFetch } = await import('@/lib/api/client');
const { acceptSchedule, galleryBlock, lastGalleryChoice, restricted } = await import('@/lib/api/galleryScheduler');
const { relayRestriction, beforeGallery, relayFailure } = await import('@/lib/galleryGate.server');
const { LS_KEYS } = await import('@/lib/constants');
const url = 'https://trixiebooru.org/api/v1/json/search/images?q=pony';
function replaceGlobal(t, key, descriptor) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { configurable: true, ...descriptor });
  t.after(() => {
    if (saved) Object.defineProperty(globalThis, key, saved);
    else delete globalThis[key];
  });
}
function plan() {
  return {
    ...initialPlan(),
    mode: 'primary',
    nodes: ['a', 'b', 'c', 'd', 'e'].map((id, i) =>
      newNode(id, 'custom', id, i === 0 ? 0 : i === 4 ? 2 : 1, 'https://' + id + '.example.org'),
    ),
  };
}
after(() => env.restore());
test('R01–R03: a new limit resets, local blocks never reset and the longest hold wins', async (t) => {
  const now = Date.UTC(2026, 11, 27, 12);
  t.mock.timers.enable({ apis: ['Date'], now });
  let calls = 0;
  env.setFetch(async () => {
    calls++;
    return new Response(null, { status: 500 });
  });
  await assert.rejects(proxyFetch(url), { status: 500 });
  assert.equal(galleryBlock().until, now + 1205000);
  t.mock.timers.tick(300000);
  restricted(new Response(null, { status: 500 }));
  assert.equal(galleryBlock().until, now + 1505000);
  t.mock.timers.tick(60000);
  await assert.rejects(proxyFetch(url), { status: 500 });
  assert.equal(calls, 1);
  restricted(new Response(null, { status: 501 }));
  assert.equal(galleryBlock().until, now + 1505000);
  t.mock.timers.tick(1145000);
  assert.equal(galleryBlock().until, 0);
  restricted(new Response(null, { status: 501 }));
  t.mock.timers.tick(40000);
  restricted(new Response(null, { status: 501 }));
  assert.equal(galleryBlock().until, Date.now() + 65000);
  t.mock.timers.tick(65000);
  assert.equal(galleryBlock().until, 0);
  assert.equal(untilTime(now, 429, 0, '100'), now + 105000);
  assert.equal(retryAt(now, ' 91 '), now + 91000);
  assert.equal(retryAt(now, new Date(now + 123000).toUTCString()), now + 123000);
  for (const bad of [null, 'invalid', '-30', '0.5']) assert.equal(retryAt(now, bad), 0);
});
test('R04 R08: preserve readable restriction metadata, never an upstream body', async () => {
  for (const [status, body] of [
    [500, ''],
    [500, 'private string'],
    [501, '<html>challenge</html>'],
    [501, '{"error":1}'],
    [429, 'slow'],
  ]) {
    const res = relayRestriction(new Response(body, { status }));
    assert.equal(res.status, status);
    assert.equal((await res.json()).error.code, 'GALLERY_LIMIT');
    assert.equal(res.headers.get('retry-after'), status === 500 ? '1200' : '60');
  }
  assert.equal(relayRestriction(new Response(null, { status: 502 })), null);
});
test('R05 R09: shared storage and global gate stop traffic; no outgoing probe', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 4000000 });
  localStorage.setItem(LS_KEYS.galleryHold, JSON.stringify({ until: 4065000, reason: 501 }));
  let calls = 0;
  env.setFetch(async () => {
    calls++;
    return Response.json({ now: 1, until: 50000 });
  });
  await assert.rejects(proxyFetch(url), { status: 501 });
  assert.equal(calls, 0);
  assert.equal((await beforeGallery()).status, 429);
  assert.equal(calls, 1);
  t.mock.timers.tick(65000);
  assert.equal(galleryBlock().until, 0);
});
test('R10–13 R21: exact weighted shares, tiers, fixed, ordered, exhaustion', () => {
  const p = plan();
  assert.deepEqual(simulate(p, 'image', []), { a: 1000 });
  assert.deepEqual(simulate(p, 'image', ['a'], 3000), { b: 1000, c: 1000, d: 1000 });
  assert.deepEqual(simulate(p, 'image', ['a', 'c']), { b: 500, d: 500 });
  assert.deepEqual(simulate(p, 'image', ['a', 'b', 'c', 'd']), { e: 1000 });
  assert.deepEqual(simulate(p, 'image', ['a', 'b', 'c', 'd', 'e']), {});
  p.mode = 'weighted';
  p.nodes[1].weight = 3;
  p.nodes[2].weight = 2;
  assert.deepEqual(simulate(p, 'tags', ['a'], 600), { b: 300, c: 200, d: 100 });
  p.mode = 'fixed';
  assert.deepEqual(simulate(p, 'image', ['a']), {});
  p.mode = 'ordered';
  assert.deepEqual(simulate(p, 'image', ['a']), { b: 1000 });
  p.mode = 'weighted';
  p.nodes.slice(0, 4).forEach((n, i) => {
    n.group = 0;
    n.weight = i === 0 ? 50 : 1;
  });
  assert.deepEqual(simulate(p, 'tags', [], 53), { a: 50, b: 1, c: 1, d: 1 });
});
test('R14–16: envelopes, inheritance and credential boundaries', () => {
  const p = plan(),
    n = p.nodes[0];
  assert.equal(validPayload('search', { images: [] }), true);
  assert.equal(validPayload('image', { image: {} }), false);
  assert.equal(validPayload('tags', { tags: [{}] }), false);
  assert.equal(validPayload('search', null), false);
  p.rules['502'] = 50;
  assert.equal(seconds(p, n, '502'), 50);
  p.groups[0]['502'] = 20;
  assert.equal(seconds(p, n, '502'), 20);
  n.rules['502'] = 10;
  assert.equal(seconds(p, n, '502'), 10);
  n.rules['501'] = 1;
  assert.ok(checkPlan(p));
  assert.equal(seconds(p, n, '501'), 60);
  for (const arg of [
    { headers: { Authorization: 'fixture' } },
    { credentials: 'include' },
    { method: 'GET', body: '' },
    { method: 'POST' },
    { method: 'DELETE' },
  ])
    assert.equal(routeOperation(url, arg), null);
  for (const arg of [
    url + '&key=fixture',
    url + '+my%3Afaves',
    url + '&expected_credential_revision=1',
    '/api/v1/me/derpi/favorites',
    'https://example.org/api/v1/json/images/1',
    'https://trixiebooru.org/api/v1/json/comments',
  ])
    assert.equal(routeOperation(arg, {}), null);
  assert.equal(routeOperation(url, { method: 'head' }), 'search');
});
test('R18: attempts do not inflate unique operations', () => {
  const row = (hits, prev, outcome, final) => ({ hits, prev, outcome, final, total_ms: hits * 250, elapsed: 250 });
  const stats = describe([
    row(80, '', 'ok', true),
    row(20, '', '502', false),
    row(18, 'a', 'ok', true),
    row(2, 'a', 'timeout', false),
    row(2, 'b', 'ok', true),
  ]);
  assert.equal(stats.first, 100);
  assert.equal(stats.attempts, 122);
  assert.equal(stats.firstHit, '80.0%');
  assert.equal(stats.final, '100.0%');
  assert.equal(stats.rescued, 20);
  assert.equal(stats.amplification, '1.22');
});
test('R20: only one half-open trial; staged return after two successes; endpoint scope', () => {
  const p = plan(),
    s = emptyPool(),
    n = p.nodes[0];
  const pick = (time, op = 'image') => choose(p, s, op, new Set(), time, () => 0).id;
  settle(p, s, n, 'image', '502', 1);
  assert.notEqual(pick(60000), 'a');
  assert.equal(pick(60001), 'a');
  settle(p, s, n, 'image', 'ok', 60002, 0, 1); // Late result from a request predating the cooldown.
  assert.notEqual(pick(60002), 'a');
  settle(p, s, n, 'image', 'ok', 60003);
  assert.equal(pick(60004), 'a');
  settle(p, s, n, 'image', 'ok', 60005);
  const total = Array.from({ length: 1000 }, () => pick(60100)).filter((x) => x === 'a').length;
  assert.ok(Math.abs(total - 50) <= 2);
  assert.equal(pick(180006), 'a');
  settle(p, s, n, 'image', 'invalid', 180007);
  assert.notEqual(pick(180008), 'a');
  assert.equal(pick(180008, 'tags'), 'a');
  settle(p, s, n, 'tags', '502', 180010);
  assert.equal(pick(240010, 'tags'), 'a');
  settle(p, s, n, 'tags', '502', 240011);
  assert.notEqual(pick(240012, 'tags'), 'a');
});
let revision = 1;
function setup(mock, config = plan()) {
  const current = { plan: config, revision: revision++ };
  acceptSchedule(current);
  env.setFetch(async (raw, options) => {
    const u = String(raw);
    if (u === '/api/v1/routing-state') return Response.json({ ...current, now: Date.now(), until: 0 });
    if (u === '/api/v1/routing-reports') throw new Error('telemetry offline');
    return mock(u, options);
  });
}
test('A fresh legacy relay snapshot delegates the first check only to the guarded relay', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 5_000_000 });
  const { applySavedRoutePolicy } = await import('@/lib/route');
  t.after(() => applySavedRoutePolicy({ global_api_route_policy: 'direct' }));
  applySavedRoutePolicy({ global_api_route_policy: 'picpony_api' });
  const snapshot = { revision: 0, plan: null };
  acceptSchedule(snapshot);
  const calls = [];
  env.setFetch(async (raw) => {
    calls.push(raw);
    if (raw === '/api/v1/routing-state') return Response.json({ ...snapshot, now: Date.now(), until: 0 });
    return Response.json({ images: [] });
  });
  await proxyFetch(url);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].startsWith('/api/relay?'));
  applySavedRoutePolicy({ global_api_route_policy: 'direct' });
  await proxyFetch(url);
  assert.equal(calls[1], '/api/v1/routing-state', 'the SSR snapshot never stands in for a source check');
  assert.equal(new URL(calls[2]).hostname, 'trixiebooru.org');
  applySavedRoutePolicy({ global_api_route_policy: 'picpony_api' });
  t.mock.timers.tick(5000);
  await proxyFetch(url);
  assert.equal(calls[3], '/api/v1/routing-state', 'a later read can discover newly enabled scheduling');
  assert.equal(calls.length, 5);
});

test('Legacy readers share a single protection check even when one caller leaves', async () => {
  const current = { revision: revision++, plan: initialPlan() };
  acceptSchedule(current);
  const incoming = deferred();
  const calls = [];
  env.setFetch(async (raw, init) => {
    if (raw === '/api/v1/routing-reports') return Response.json({ accepted: 1 });
    calls.push(raw);
    if (raw === '/api/v1/routing-state') {
      assert.equal(init.credentials, 'omit');
      assert.equal(init.cache, 'no-store');
      return incoming.promise;
    }
    return Response.json({ images: [] });
  });
  const controller = new AbortController();
  const cancelled = assert.rejects(proxyFetch(url, { signal: controller.signal }), { name: 'AbortError' });
  const remaining = proxyFetch(url);
  await flush();
  controller.abort();
  await cancelled;
  assert.deepEqual(calls, ['/api/v1/routing-state']);
  incoming.resolve(Response.json({ ...current, now: 1, until: 0 }));
  await remaining;
  await proxyFetch(url + '&page=2');
  assert.deepEqual(
    calls.slice(1).map((raw) => new URL(raw).hostname),
    ['trixiebooru.org', 'trixiebooru.org'],
  );
});
test('An active schedule overrides a forced base line, but shadow only previews it', async () => {
  const hosts = [];
  const read = async (raw) => {
    hosts.push(new URL(raw).hostname);
    return Response.json({ images: [] });
  };
  setup(read, { ...plan(), shadow: true });
  await proxyFetch(url);
  assert.equal(lastGalleryChoice(), '影子预选：a');
  setup(read);
  await Promise.all([proxyFetch(url), proxyFetch(url, { method: 'get', cache: 'default' })]);
  assert.deepEqual(hosts, ['trixiebooru.org', 'a.example.org']);
});
test('R11 R14 R23: shared anonymous request, invalid JSON then 502 then success, telemetry outage', async () => {
  const seen = [];
  setup(async (u, options) => {
    seen.push(new URL(u).hostname);
    assert.equal(options.credentials, 'omit');
    if (seen.length === 1) return new Response('{', { headers: { 'content-type': 'application/json' } });
    if (seen.length === 2) return new Response(null, { status: 502 });
    return Response.json({ images: [] });
  });
  const replies = await Promise.all([proxyFetch(url), proxyFetch(url)]);
  assert.equal(seen.length, 3);
  assert.equal(new Set(seen).size, 3);
  for (const response of replies) assert.deepEqual(await response.json(), { images: [] });
});
test('R13: timeout budget limits all attempts together', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 123456 });
  let calls = 0;
  setup(
    (_, opts) =>
      new Promise((_, reject) => {
        calls++;
        opts.signal.addEventListener('abort', () => reject(opts.signal.reason));
      }),
  );
  const result = assert.rejects(proxyFetch(url), (e) => e.kind === 'timeout');
  await flush();
  for (const ms of [5000, 5000, 2000]) {
    t.mock.timers.tick(ms);
    await flush();
  }
  await result;
  assert.equal(calls, 3);
});
test('R13: a protection refresh cannot overrun the remaining budget or revive an expired retry', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 });
  const current = { revision: revision++, plan: { ...plan(), budget: 5500 } };
  acceptSchedule(current);
  const waiting = deferred();
  const state = () => Response.json({ ...current, now: Date.now(), until: 0 });
  let checks = 0,
    attempts = 0;
  env.setFetch(async (raw, init) => {
    if (raw === '/api/v1/routing-reports') return Response.json({ accepted: 1 });
    if (raw === '/api/v1/routing-state') return ++checks === 1 ? state() : waiting.promise;
    attempts++;
    return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  });
  let failure;
  const result = proxyFetch(url).catch((error) => {
    failure = error;
  });
  await flush();
  t.mock.timers.tick(5000);
  await flush();
  assert.equal(checks, 2);
  t.mock.timers.tick(500);
  await flush();
  const atDeadline = failure;
  waiting.resolve(state());
  await result;
  assert.equal(atDeadline?.kind, 'timeout');
  assert.equal(attempts, 1);
});
test('R13: expiry cancels a queued Web Lock without sending or penalising a node', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 200000 });
  const before = localStorage.getItem(LS_KEYS.galleryPool);
  let queued;
  replaceGlobal(t, 'navigator', {
    value: {
      locks: {
        request: (_, { signal }) =>
          new Promise((_, reject) => {
            queued = signal;
            signal.addEventListener('abort', () => reject(signal.reason));
          }),
      },
    },
  });
  let calls = 0;
  setup(async () => {
    calls++;
    return Response.json({ images: [] });
  });
  const pending = assert.rejects(proxyFetch(url), { kind: 'timeout' });
  await flush();
  t.mock.timers.tick(plan().budget);
  await pending;
  assert.equal(queued.aborted, true);
  assert.equal(calls, 0);
  assert.equal(localStorage.getItem(LS_KEYS.galleryPool), before);
});
test('R20 R23: a cancelled half-open trial releases the lease without counting a failure', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 300000 });
  const p = plan();
  p.mode = 'fixed';
  p.nodes[0].rules['502'] = 1;
  let calls = 0;
  setup(async (_, { signal }) => {
    calls++;
    if (calls === 1) return new Response(null, { status: 502 });
    if (calls === 2) return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    return Response.json({ images: [] });
  }, p);
  await assert.rejects(proxyFetch(url), { status: 502 });
  t.mock.timers.tick(1000);
  const controller = new AbortController();
  const pending = assert.rejects(proxyFetch(url, { signal: controller.signal }), { name: 'AbortError' });
  await flush();
  controller.abort();
  await pending;
  await flush();
  await proxyFetch(url);
  assert.equal(calls, 3);
});
test('An unavailable or malformed routing state fails closed as a typed API error', async () => {
  acceptSchedule({ revision: revision++, plan: plan() });
  const calls = [];
  env.setFetch(async (raw) => {
    calls.push(raw);
    if (calls.length === 1) throw new TypeError('Failed to fetch');
    return new Response('{');
  });
  await assert.rejects(proxyFetch(url), { kind: 'network' });
  await assert.rejects(proxyFetch(url), { kind: 'invalid' });
  assert.deepEqual(calls, ['/api/v1/routing-state', '/api/v1/routing-state']);
});
test('R08 R23: no transport fallback on opaque failures or denied requests', async () => {
  for (const failure of ['opaque', 400, 401, 403, 404, 408]) {
    let count = 0;
    setup(async () => {
      count++;
      if (failure === 'opaque') throw new TypeError('Failed to fetch');
      return new Response(null, { status: failure });
    });
    await assert.rejects(
      proxyFetch(url),
      failure === 'opaque' ? { kind: 'network' } : { status: failure, retryable: failure === 408 },
    );
    assert.equal(count, 1);
  }
});
test('R07: a site API 500 has no gallery side effect', async () => {
  const { api } = await import('@/lib/api/http');
  env.setFetch(async () => Response.json({ error: { code: 'FIXTURE', message: '本站测试' } }, { status: 500 }));
  await assert.rejects(api('GET', '/forum/posts'), { status: 500 });
  assert.equal(galleryBlock().until, 0);
});
test('R09: shared origin pause blocks SSR and the read relay without a gallery fetch', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 35000000 });
  const { fetchDerpiSeed } = await import('@/lib/derpi.server');
  const { GET } = await import('@/app/api/relay/route');
  const calls = [];
  env.setFetch(async (dest) => {
    calls.push(String(dest));
    return Response.json({ now: 35000000, until: 35025000, reason: 501 });
  });
  const url =
    'https://site.example.org/api/relay?url=' + encodeURIComponent('https://derpibooru.org/api/v1/json/images/1');
  const request = new Request(url);
  Object.defineProperty(request, 'nextUrl', { value: new URL(url) });
  const r = await GET(request);
  assert.equal(r.status, 429);
  assert.equal(await fetchDerpiSeed('/search/images'), null);
  assert.equal(calls.length, 2);
  assert(calls.every((url) => url.endsWith('/routing-state')));
  restricted(r, { owned: true });
  assert.equal(galleryBlock().until, 35025000);
  t.mock.timers.tick(25000);
  assert.equal(galleryBlock().until, 0);
});
test('R09: a shared egress hold stops the selected relay without blocking independent direct reads', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 36000000 });
  const pause = { now: 1000, until: 0, shared_until: 18000 };
  env.setFetch(async () => Response.json(pause));
  const blocked = await beforeGallery();
  assert.equal(blocked.headers.get('x-picpony-gallery-stop'), 'shared');
  const seen = [];
  for (const known of [true, false]) {
    const current = { revision: revision++, plan: { ...initialPlan(), mode: 'primary' } };
    acceptSchedule(current);
    env.setFetch(async (raw) => {
      if (raw === '/api/v1/routing-state')
        return Response.json({ ...current, ...pause, shared_until: known ? 18000 : 0 });
      seen.push(raw);
      if (raw.startsWith('/api/relay?')) return blocked.clone();
      return Response.json({ image: { id: 1 } });
    });
    await assert.rejects(proxyFetch(url), { status: 429 });
    await assert.rejects(proxyFetch(url), { status: 429 });
    assert.equal(seen.length, known ? 0 : 1);
    assert.equal(galleryBlock().until, 0);
    await proxyFetch('https://trixiebooru.org/api/v1/json/images/featured');
    assert.equal(new URL(seen.at(-1)).hostname, 'trixiebooru.org');
    t.mock.timers.tick(17000);
    seen.length = 0;
  }
});
test('R04: actual relay preserves a non-JSON 500/501 without relaying its document', async () => {
  const { GET } = await import('@/app/api/relay/route');
  for (const [status, body] of [
    [500, ''],
    [500, 'sensitive'],
    [501, '<html>interstitial</html>'],
    [501, '{}'],
  ]) {
    env.setFetch(async (dest) =>
      String(dest).endsWith('routing-state') ? Response.json({ now: 100, until: 0 }) : new Response(body, { status }),
    );
    const req = new Request(
      'https://site.example.org/api/relay?url=' + encodeURIComponent('https://derpibooru.org/api/v1/json/images/2'),
    );
    Object.defineProperty(req, 'nextUrl', { value: new URL(req.url) });
    const response = await GET(req);
    assert.equal(response.status, status);
    assert.equal((await response.json()).error.code, 'GALLERY_LIMIT');
  }
});
test('R21 R22: all disabled returns an error without a hidden direct read; stale config ignored', async () => {
  let calls = 0;
  const p = plan();
  p.nodes.forEach((n) => (n.enabled = false));
  setup(async () => {
    calls++;
    return Response.json({ images: [] });
  }, p);
  acceptSchedule({ revision: 0, plan: null });
  await assert.rejects(proxyFetch(url), /暂无可用图库线路/);
  assert.equal(calls, 0);
});
for (const storage of ['denied', 'read-only']) {
  test(`R23: cooldowns and source protection survive ${storage} storage in memory`, async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 40000000 });
    const deny = () => {
      throw new DOMException('Storage blocked', 'SecurityError');
    };
    if (storage === 'denied') {
      replaceGlobal(t, 'localStorage', { get: deny });
      replaceGlobal(t, 'navigator', { value: { locks: { request: deny } } });
    } else {
      env.localStorage.setItem(LS_KEYS.galleryPool, JSON.stringify({ rev: revision, pool: emptyPool() }));
      replaceGlobal(t, 'localStorage', { value: { ...env.localStorage, setItem: deny } });
    }
    const hosts = [];
    setup(
      async (raw) => {
        hosts.push(new URL(raw).hostname);
        if (hosts.length === 1) return new Response(null, { status: 502 });
        if (hosts.length === 3) return new Response(null, { status: 429 });
        return Response.json({ images: [] });
      },
      { ...plan(), mode: 'ordered' },
    );
    await proxyFetch(url);
    await assert.rejects(proxyFetch(url), { status: 429 });
    await assert.rejects(proxyFetch(url), { status: 429 });
    assert.deepEqual(hosts, ['a.example.org', 'b.example.org', 'b.example.org']);
    t.mock.timers.tick(65000);
    assert.equal(galleryBlock().until, 0);
  });
}
test('R23: offline clients neither send nor penalise nodes', async (t) => {
  replaceGlobal(t, 'navigator', { value: { onLine: false } });
  let calls = 0;
  setup(async () => {
    calls++;
    return Response.json({ images: [] });
  });
  await assert.rejects(proxyFetch(url), (e) => e.kind === 'network');
  assert.equal(calls, 0);
});
test('R08: explicit business denial in a 200 envelope never changes host', async () => {
  let calls = 0;
  setup(async () => {
    calls++;
    return Response.json({ error: 'forbidden' });
  });
  await assert.rejects(proxyFetch(url));
  assert.equal(calls, 1);
});
test('R16 R18: twenty reads form one anonymous batch without query or key', async () => {
  const current = { revision: revision++, plan: plan() };
  acceptSchedule(current);
  const sent = [];
  env.setFetch(async (raw, init) => {
    if (String(raw) === '/api/v1/routing-state') return Response.json({ ...current, now: Date.now(), until: 0 });
    if (String(raw) === '/api/v1/routing-reports') {
      sent.push(JSON.parse(init.body));
      assert.equal(init.credentials, 'omit');
      return Response.json({ accepted: 20 });
    }
    return Response.json({ images: [] });
  });
  for (let i = 1; i <= 20; i++) await proxyFetch(url + '&page=' + i);
  const batches = sent.filter((b) => b.revision === current.revision);
  assert.equal(batches.length, 1);
  assert.equal(batches[0].events.length, 20);
  assert(!JSON.stringify(batches).includes('pony'));
  assert(!JSON.stringify(batches).includes('https:'));
  assert.equal(new Set(batches[0].events.map((e) => e.id)).size, 20);
});
test('Owned relay: classify legacy/structured signals, take longer wait and drop raw metadata', async () => {
  for (const [status, error, seconds, header, code, expected] of [
    [503, 'Relay busy, retry later', 3, 0, 'RELAY_BUSY', 3],
    [503, { code: 'RELAY_BUSY', retry_after: 9 }, 3, 7, 'RELAY_BUSY', 9],
    [503, 'Origin temporarily blocked, cooling down 15 minutes', 900, 0, 'ORIGIN_BLOCKED', 1200],
    [503, 'Origin cooling down, retry later', 137, 0, 'ORIGIN_COOLDOWN', 137],
    [503, 'Origin 501 recovery pause', 2, 4, 'ORIGIN_501_PAUSE', 4],
    [503, 'Client cooldown after challenge/rate-limit, retry later', 5, 0, 'CLIENT_COOLDOWN', 60],
    [503, 'unknown', 200, 0, 'RELAY_PAUSED', 200],
    [503, 'Relay busy, retry later extra', 0, 0, 'RELAY_PAUSED', 60],
    [504, 'Upstream timeout', 3, 6, 'RELAY_TIMEOUT', 6],
    [429, 'PicPony relay rate limit exceeded', 73, 1, 'GALLERY_LIMIT', 73],
  ]) {
    const res = await relayFailure(
      Response.json(
        { error, retry_after: seconds, private: 'do-not-echo' },
        { status, headers: { 'retry-after': String(header), 'x-picpony-relay': 'RELAY_BUSY' } },
      ),
    );
    assert.equal(res.status, status);
    assert.equal(res.headers.get('retry-after'), String(expected));
    const data = await res.json();
    assert.equal(data.error.code, code);
    assert(!JSON.stringify(data).includes('do-not-echo'));
  }
  const oversized = await relayFailure(
    Response.json({ error: 'Relay busy, retry later', extra: 'x'.repeat(5000) }, { status: 503 }),
  );
  assert.equal(oversized.headers.get('x-picpony-relay'), 'RELAY_PAUSED');
  const head = await relayFailure(new Response(null, { status: 503, headers: { 'retry-after': '73' } }));
  assert.equal(head.headers.get('retry-after'), '73');
  assert.equal(head.headers.get('x-picpony-relay'), 'RELAY_PAUSED');
});
test('Owned relay: the real Next hop normalizes 503 and never forwards upstream control headers', async () => {
  const { GET } = await import('@/app/api/relay/route');
  const req = new Request(
    'https://site.example.org/api/relay?url=' + encodeURIComponent('https://derpibooru.org/api/v1/json/images/1'),
  );
  Object.defineProperty(req, 'nextUrl', { value: new URL(req.url) });
  env.setFetch(async (dest) =>
    String(dest).endsWith('routing-state')
      ? Response.json({ now: 1, until: 0 })
      : Response.json(
          { error: 'Origin cooling down, retry later', retry_after: 420 },
          { status: 503, headers: { 'x-picpony-relay': 'RELAY_BUSY' } },
        ),
  );
  const res = await GET(req);
  assert.equal(res.headers.get('retry-after'), '420');
  assert.equal(res.headers.get('x-picpony-relay'), 'ORIGIN_COOLDOWN');
  assert.equal(res.headers.get('x-picpony-gallery-stop'), 'existing');
});
test('disabling fault cooldown is local to a node and does not erase saved rules', () => {
  const p = plan();
  const [a, b] = p.nodes;
  a.disable_cooldown = true;
  a.rules['502'] = 90;
  for (const result of ['502', '503', '504', 'invalid', 'network', 'timeout']) {
    const pool = emptyPool();
    for (const n of [a, b]) for (const now of [10000, 11000]) settle(p, pool, n, 'search', result, now);
    assert.equal(choose(p, pool, 'search', new Set(), 12000), a);
    assert.notEqual(choose(p, pool, 'search', new Set([a.id]), 12000), b);
  }
  a.disable_cooldown = false;
  const pool = emptyPool();
  settle(p, pool, a, 'search', '502', 10000);
  assert.notEqual(choose(p, pool, 'search', new Set(), 99999), a);
  assert.equal(choose(p, pool, 'search', new Set(), 100001), a);
});

test('no cooldown: fail over once, then retry primary on the next read, respecting relay waits', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 44000000 });
  for (const wait of [0, 4]) {
    const p = initialPlan();
    p.mode = 'primary';
    p.nodes[0].disable_cooldown = true;
    p.nodes[0].rules.relay_busy = 120;
    const seen = [];
    setup(async (u) => {
      seen.push(u.startsWith('/api/relay') ? 'relay' : 'direct');
      if (seen.length === 1)
        return new Response(null, {
          status: 503,
          headers: { 'x-picpony-relay': 'RELAY_BUSY', ...(wait ? { 'retry-after': String(wait) } : {}) },
        });
      return Response.json({ images: [] });
    }, p);
    await proxyFetch(url);
    await proxyFetch(url + '&page=2');
    assert.deepEqual(seen, ['relay', 'direct', wait ? 'direct' : 'relay']);
    t.mock.timers.tick(4001);
    await proxyFetch(url + '&page=3');
    assert.equal(seen.at(-1), 'relay');
  }
});

test('Owned relay: busy and timeout release a public read to a healthy standby, not a global stop', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 45000000 });
  for (const [status, code, rule] of [
    [503, 'RELAY_BUSY', 'relay_busy'],
    [504, 'RELAY_TIMEOUT', 'relay_timeout'],
  ]) {
    const p = initialPlan();
    p.mode = 'primary';
    p.nodes[0].rules[rule] = 7;
    const seen = [];
    setup(async (u) => {
      seen.push(u.startsWith('/api/relay') ? 'relay' : 'direct');
      if (seen.length === 1) return relayFailure(Response.json({ code, retry_after: 4 }, { status }));
      return Response.json({ images: [] });
    }, p);
    await proxyFetch(url);
    await proxyFetch(url + '&page=2');
    assert.deepEqual(seen, ['relay', 'direct', 'direct']);
    assert.equal(galleryBlock().until, 0);
    t.mock.timers.tick(7001);
    await proxyFetch(url + '&page=3');
    assert.equal(seen.at(-1), 'relay');
  }
});
test('An unscheduled public read follows the base line and honors the full relay wait across revisions', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 46500000 });
  const { applySavedRoutePolicy } = await import('@/lib/route');
  applySavedRoutePolicy({ global_api_route_policy: 'picpony_api' });
  t.after(() => applySavedRoutePolicy({ global_api_route_policy: 'direct' }));
  const seen = [];
  const handle = async (raw) => {
    seen.push(raw);
    if (seen.length === 1)
      return relayFailure(Response.json({ error: 'Relay busy, retry later', retry_after: 12 }, { status: 503 }));
    return Response.json({ images: [] });
  };
  setup(handle);
  const read = () => proxyFetch('https://trixiebooru.org/api/v1/json/images/featured');
  await assert.rejects(read(), { status: 503 });
  setup(handle);
  t.mock.timers.tick(11999);
  await assert.rejects(read(), { status: 503 });
  assert.equal(seen.length, 1);
  t.mock.timers.tick(1);
  await read();
  assert.equal(seen.length, 2);
  assert(seen.every((u) => u.startsWith('/api/relay?')));
  assert.equal(galleryBlock().until, 0);
});
test('Owned relay: origin and client protection never switch host, reset only on a fresh restriction', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 48000000 });
  for (const [code, wait, expected, reason, outcome] of [
    ['ORIGIN_BLOCKED', 900, 1205, 500, 'relay_500'],
    ['ORIGIN_COOLDOWN', 124, 124, 500, 'relay_wait'],
    ['ORIGIN_501_PAUSE', 4, 4, 501, 'relay_pause'],
    ['ORIGIN_501', 5, 65, 501, 'relay_501'],
    ['CLIENT_COOLDOWN', 5, 65, 429, 'relay_client'],
    ['UNKNOWN', 9, 65, 503, 'relay_unknown'],
  ]) {
    let count = 0;
    const sent = [];
    const current = { plan: { ...initialPlan(), mode: 'primary' }, revision: revision++ };
    acceptSchedule(current);
    env.setFetch(async (raw, init) => {
      if (raw === '/api/v1/routing-state') return Response.json({ ...current, now: Date.now(), until: 0 });
      if (raw === '/api/v1/routing-reports') {
        sent.push(JSON.parse(init.body));
        return Response.json({ accepted: 1 });
      }
      count++;
      return relayFailure(Response.json({ code, retry_after: wait }, { status: 503 }));
    });
    await assert.rejects(proxyFetch(url));
    await assert.rejects(proxyFetch(url), { status: reason });
    assert.equal(count, 1);
    assert.deepEqual(galleryBlock(), { reason, until: Date.now() + expected * 1000 });
    const report = sent.find((b) => b.revision === current.revision);
    assert.equal(report.events[0].attempts[0].result, outcome);
    t.mock.timers.tick(expected * 1000);
    assert.equal(galleryBlock().until, 0);
  }
});
test('Only owned relay can label a service pause as busy; protection is excluded from node faults', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 58000000 });
  let count = 0;
  const reports = [];
  const current = { revision: revision++, plan: plan() };
  acceptSchedule(current);
  env.setFetch(async (raw, init) => {
    if (raw === '/api/v1/routing-state') return Response.json({ ...current, now: Date.now(), until: 0 });
    if (raw === '/api/v1/routing-reports') {
      reports.push(JSON.parse(init.body));
      return Response.json({ accepted: 1 });
    }
    count++;
    return new Response(null, {
      status: 503,
      headers: { 'x-picpony-relay': 'RELAY_BUSY', 'retry-after': new Date(Date.now() + 90000).toUTCString() },
    });
  });
  await assert.rejects(proxyFetch(url));
  assert.equal(count, 1);
  const event = reports.find((r) => r.revision === current.revision).events[0];
  assert.deepEqual(event.attempts, [{ node: 'a', result: 'service_pause', ms: 0, retry_seconds: 90 }]);
  assert.equal(galleryBlock().until, Date.now() + 95000);
  t.mock.timers.tick(95000);
  assert.equal(galleryBlock().until, 0);
  assert.equal(
    describe(
      ['ok', 'service_pause', 'relay_busy', 'relay_timeout', 'relay_wait', 'relay_limit', 'relay_client'].map(
        (outcome) => ({
          hits: 1,
          prev: '',
          outcome,
          elapsed: 50,
          total_ms: 50,
        }),
      ),
    ).health,
    '33.3%',
  );
});
test('R02: 501 on the first line never reaches another destination', async () => {
  let count = 0;
  setup(async () => {
    count++;
    return new Response('verify', { status: 501 });
  });
  await assert.rejects(proxyFetch(url), { status: 501, retryable: false });
  await assert.rejects(proxyFetch(url), { status: 501, retryable: false });
  assert.equal(count, 1);
});

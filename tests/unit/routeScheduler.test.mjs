import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { installBrowserEnv, flush } from '../helpers/env.mjs';
import { installNextStubs } from '../helpers/nextStubs.mjs';
requireTypeStripping('routeScheduler.test');
installNextStubs();
const env = installBrowserEnv({ routePolicy: { api: 'direct' } });
const { newNode, initialPlan, simulate, settle, emptyPool, choose, seconds, routeOperation, validPayload, untilTime } =
  await import('@/lib/routePlan');
const { describe, checkPlan } = await import('@/lib/routeDashboard');
const { proxyFetch } = await import('@/lib/api/client');
const { acceptSchedule, galleryBlock, restricted } = await import('@/lib/api/galleryScheduler');
const { relayRestriction, beforeGallery, relayFailure } = await import('@/lib/galleryGate.server');
const { LS_KEYS } = await import('@/lib/constants');
const url = 'https://trixiebooru.org/api/v1/json/search/images?q=pony';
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
    { method: 'POST' },
    { method: 'DELETE' },
  ])
    assert.equal(routeOperation(url, arg), null);
  for (const arg of [
    url + '&key=fixture',
    url + '+my%3Afaves',
    'https://example.org/api/v1/json/images/1',
    'https://trixiebooru.org/api/v1/json/comments',
  ])
    assert.equal(routeOperation(arg, {}), null);
  assert.equal(routeOperation(url, {}, true), null);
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
test('R08 R23: no transport fallback on opaque failures or denied requests', async () => {
  for (const failure of ['opaque', 401, 403, 404]) {
    let count = 0;
    setup(async () => {
      count++;
      if (failure === 'opaque') throw new TypeError('Failed to fetch');
      return new Response(null, { status: failure });
    });
    await assert.rejects(proxyFetch(url));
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
test('R23: offline clients neither send nor penalise nodes', async (t) => {
  const desc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: false } });
  t.after(() => {
    if (desc) Object.defineProperty(globalThis, 'navigator', desc);
    else delete globalThis.navigator;
  });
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
test('A private read follows only the trusted base line and honors the full relay wait across revisions', async (t) => {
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
  const read = () => proxyFetch(url + '&key=fixture', { requiresKey: true });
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
  setup(async () => {
    count++;
    return new Response(null, { status: 503, headers: { 'x-picpony-relay': 'RELAY_BUSY', 'retry-after': '3' } });
  });
  await assert.rejects(proxyFetch(url));
  assert.equal(count, 1);
  assert.equal(galleryBlock().until, Date.now() + 65000);
  t.mock.timers.tick(65000);
  assert.equal(galleryBlock().until, 0);
  assert.equal(
    describe(
      ['ok', 'relay_busy', 'relay_timeout', 'relay_wait', 'relay_limit', 'relay_client'].map((outcome) => ({
        hits: 1,
        prev: '',
        outcome,
        elapsed: 50,
        total_ms: 50,
      })),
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
  await assert.rejects(proxyFetch(url), { status: 501 });
  await assert.rejects(proxyFetch(url), { status: 501 });
  assert.equal(count, 1);
});

/** Accepted site-status mutations: real proxy code, public snapshots and stale-read fences. */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { opOf } from '../../scripts/lib/rustRoutes.mjs';
import { installBrowserEnv, readRepoFile } from '../helpers/env.mjs';
import { installNextStubs } from '../helpers/nextStubs.mjs';

requireTypeStripping('siteStatus.test');

const invalidations = [];
installNextStubs({
  revalidateTag: (tag, profile) => invalidations.push({ tag, profile }),
});

let cookie = '';
const env = installBrowserEnv({
  document: {
    get cookie() {
      return cookie;
    },
    set cookie(value) {
      cookie = value;
    },
  },
});
after(() => env.restore());

const { PUT, POST, GET, HEAD, DELETE } = await import('@/app/api/v1/[...path]/route');
const { SITE_STATUS_CACHE_TAG } = await import('@/lib/constants');
const { BLOCK_FILTERS_CACHE_TAG, PUBLIC_BLACKLIST_CACHE_TAG, readBlockFilters, readPublicBlacklist } =
  await import('@/lib/blockFilters.server');
const { readSiteBootstrap } = await import('@/lib/bootstrap.server');
const { isPublicCacheControl, mergeVary, canForwardPublicCache, resolveProxyCacheControl } =
  await import('@/lib/proxyHeaders');
const state = await import('@/lib/siteStatus');
const route = await import('@/lib/route');

/** A request to the same-origin `/api/v1` proxy, as Next hands it to the route handler. */
function request(resource, method = 'PUT', headers = {}) {
  const req = new Request(`https://app.invalid/api/v1${resource}`, {
    method,
    headers: {
      Authorization: 'Bearer fixture-status',
      'content-type': 'application/json',
      ...headers,
    },
    ...(method !== 'GET' ? { body: JSON.stringify({ enabled: true }), duplex: 'half' } : {}),
  });
  Object.defineProperty(req, 'nextUrl', { value: new URL(req.url) });
  return req;
}
const params = (resource) => ({ params: Promise.resolve({ path: resource.slice(1).split('/') }) });

test('all accepted status writes expire the shared server tag without consuming the forwarded answer', async () => {
  const resources = [
    '/admin/routing-policy',
    '/admin/api-route-policy',
    '/admin/route-scheduler',
    '/admin/maintenance',
    '/admin/translation',
    '/admin/semantic-search',
    '/admin/assistant/semantic-search-config',
  ];
  for (const resource of resources) {
    invalidations.length = 0;
    globalThis.fetch = async (url, init) => {
      assert.equal(new URL(url).pathname, `/api/v1${resource}`);
      assert.equal(init.method, 'PUT');
      assert.equal(new Headers(init.headers).get('authorization'), 'Bearer fixture-status');
      return Response.json({ revision: 2 });
    };
    const res = await PUT(request(resource), params(resource));
    assert.deepEqual(await res.json(), { revision: 2 });
    assert.deepEqual(invalidations, [{ tag: SITE_STATUS_CACHE_TAG, profile: { expire: 0 } }], resource);
  }
});

test('model and provider record writes expire semantic settings, never probes or failed edits', async () => {
  for (const [method, resource, status, expires] of [
    ['POST', '/admin/assistant/models', 201, true],
    ['PUT', '/admin/assistant/models/m', 200, true],
    ['DELETE', '/admin/assistant/models/m', 200, true],
    ['POST', '/admin/assistant/providers', 201, true],
    ['PUT', '/admin/assistant/providers/p', 200, true],
    ['DELETE', '/admin/assistant/providers/p', 200, true],
    ['PUT', '/admin/assistant/providers/p', 409, false],
    ['PUT', '/admin/assistant/semantic-search-config', 409, false],
    ['POST', '/admin/assistant/models/m/benchmarks', 200, false],
    ['POST', '/admin/assistant/providers/p/model-discoveries', 200, false],
    ['PUT', '/admin/assistant/auto-tag-config', 200, false],
    ['PUT', '/admin/assistant/chat-routing-config', 200, false],
  ]) {
    invalidations.length = 0;
    globalThis.fetch = async () => Response.json({}, { status });
    const handler = { PUT, POST, DELETE }[method];
    await handler(request(resource, method), params(resource));
    assert.deepEqual(invalidations, expires ? [{ tag: SITE_STATUS_CACHE_TAG, profile: { expire: 0 } }] : [], resource);
  }
});

test('refusals, failed HTTP, GET and unrelated writes do not invalidate status', async () => {
  const cases = [
    ['/admin/maintenance', 'PUT', 409, JSON.stringify({ error: { code: 'REVISION_CONFLICT', message: 'x' } })],
    ['/admin/route-scheduler', 'PUT', 409, JSON.stringify({ error: { code: 'ROUTE_CONFLICT', message: 'x' } })],
    ['/admin/route-scheduler', 'GET', 200, JSON.stringify({ revision: 3, plan: null })],
    ['/admin/maintenance', 'PUT', 503, '<html>failure</html>'],
    ['/admin/maintenance', 'GET', 200, JSON.stringify({ maintenance_mode: false, maintenance_message: '' })],
    ['/me/email', 'PUT', 200, JSON.stringify({})],
  ];
  for (const [resource, method, status, body] of cases) {
    invalidations.length = 0;
    globalThis.fetch = async () => new Response(body, { status, headers: { 'content-type': 'application/json' } });
    await (method === 'GET' ? GET : PUT)(request(resource, method), params(resource));
    assert.deepEqual(invalidations, [], `${method} ${resource} ${status}`);
  }
});

test('the proxy forwards the visitor address it was handed, validated, never as the client wrote it', async () => {
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push(new Headers(init.headers));
    return new Response(null, { status: 204 });
  };
  const resource = '/site-visits';
  await POST(
    request(resource, 'POST', {
      'x-forwarded-for': 'evil, 203.0.113.9',
      'x-real-ip': '198.51.100.7',
    }),
    params(resource),
  );
  await POST(request(resource, 'POST', { 'x-forwarded-for': '2001:db8::1' }), params(resource));
  await POST(request(resource, 'POST', { 'x-forwarded-for': 'not-an-ip', 'x-real-ip': 'also bad' }), params(resource));
  assert.equal(seen[0].get('x-real-ip'), '198.51.100.7');
  assert.equal(
    seen[0].get('x-forwarded-for'),
    '203.0.113.9, 198.51.100.7',
    'a non-address entry is dropped, the client appended',
  );
  assert.equal(seen[1].get('x-real-ip'), '2001:db8::1', 'the nearest hop when no proxy named the client');
  assert.equal(seen[1].get('x-forwarded-for'), '2001:db8::1');
  assert.equal(seen[2].get('x-real-ip'), null);
  assert.equal(seen[2].get('x-forwarded-for'), null, 'nothing known: nothing forwarded');
});

test('the gallery gate forwards the validated proxy chain and distinguishes shared from source holds', async () => {
  const { beforeGallery } = await import('@/lib/galleryGate.server');
  const incoming = new Headers({
    'x-real-ip': '10.0.0.1',
    'x-forwarded-for': 'invalid, 203.0.113.40',
    authorization: 'Bearer private',
    cookie: 'auth_bind=private',
  });
  const calls = [];
  let until = 0;
  globalThis.fetch = async (url, init) => {
    calls.push([new URL(url).pathname, Object.fromEntries(new Headers(init.headers))]);
    return Response.json({ now: 1000, until, shared_until: 95_001 });
  };
  const shared = await beforeGallery(incoming);
  assert.equal(shared.status, 429);
  assert.equal(shared.headers.get('x-picpony-gallery-stop'), 'shared');
  assert.equal(shared.headers.get('retry-after'), '95');
  assert.deepEqual(calls[0], [
    '/api/v1/routing-state',
    { 'x-real-ip': '10.0.0.1', 'x-forwarded-for': '203.0.113.40, 10.0.0.1' },
  ]);
  until = 4000;
  const source = await beforeGallery(incoming);
  assert.equal(source.headers.get('x-picpony-gallery-stop'), 'existing');
  assert.equal(source.headers.get('retry-after'), '3');
  await beforeGallery();
  assert.deepEqual(calls[2][1], {}, 'anonymous SSR never forwards a visitor address');
});

test('anonymous SSR shares only the in-flight protection check and does not outlive the seed budget', async (t) => {
  const { fetchDerpiSeed, DERPI_SEED_TIMEOUT_MS } = await import('@/lib/derpi.server');
  let now = 123_000;
  t.mock.method(Date, 'now', () => now);
  let checks = 0;
  const gallery = [];
  globalThis.fetch = async (url) => {
    if (new URL(url).pathname === '/api/v1/routing-state') {
      checks++;
      if (checks === 2) now += DERPI_SEED_TIMEOUT_MS;
      return Response.json({ now, until: 0, shared_until: 0 });
    }
    gallery.push(url);
    return Response.json({});
  };
  await Promise.all([fetchDerpiSeed('/search/images'), fetchDerpiSeed('/images/featured')]);
  assert.equal(checks, 1);
  assert.equal(gallery.length, 2);
  assert.equal(await fetchDerpiSeed('/images/123'), null);
  assert.equal(checks, 2);
  assert.equal(gallery.length, 2);
});

test('the server reads the Rust bootstrap resource: route policy and maintenance, tagged', async () => {
  const calls = [];
  let origin = 'https://relay.example.test';
  globalThis.fetch = async (url, init) => {
    const { pathname } = new URL(url);
    if (pathname === '/api/v1/bootstrap') {
      calls.push(init);
      return Response.json({
        routing_policy: {
          scheduler: { revision: 12, plan: null },
          policy: {
            api_policy: 'third_party',
            third_party_url: origin,
            force_media_acceleration: true,
          },
          revision: 3,
        },
        maintenance: { maintenance_mode: true, maintenance_message: ' 暂停更新 ' },
        block_tags: {
          tags: [],
          filters: { safe: [], spoilers: [], banAnthro: [], banDiscomfort: [], onlyPony: [] },
        },
        image_blocklist: {
          revision: 1,
          blocks: [],
          page: 1,
          limit: 1000,
          total_count: 0,
          total_pages: 0,
          has_more: false,
        },
      });
    }
    return new Response('not in this fixture', { status: 503 });
  };
  const boot = await readSiteBootstrap();
  assert.equal(boot.routePolicy.api, 'third_party');
  assert.deepEqual(boot.routePolicy.scheduler, { revision: 12, plan: null });
  assert.equal(boot.routePolicy.forceMediaAcceleration, true);
  assert.equal(boot.routePolicy.thirdPartyUrl, 'https://relay.example.test');
  assert.deepEqual(boot.maintenance, { active: true, message: '暂停更新' });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].next.tags, [SITE_STATUS_CACHE_TAG, BLOCK_FILTERS_CACHE_TAG, PUBLIC_BLACKLIST_CACHE_TAG]);

  for (origin of ['https://user:private@relay.example.test', 'https://relay.example.test/?key=private']) {
    const { routePolicy } = await readSiteBootstrap();
    assert.equal(routePolicy.thirdPartyUrl, '', 'an invalid origin must not be inlined into the document');
  }
});

test('`auto` is a policy of its own, not `direct`', async () => {
  globalThis.fetch = async (url) =>
    new URL(url).pathname === '/api/v1/bootstrap'
      ? Response.json({
          routing_policy: {
            policy: {
              api_policy: 'auto',
              third_party_url: null,
            },
            revision: 1,
          },
          maintenance: { maintenance_mode: false, maintenance_message: '' },
          block_tags: {
            tags: [],
            filters: { safe: [], spoilers: [], banAnthro: [], banDiscomfort: [], onlyPony: [] },
          },
          image_blocklist: {
            revision: 1,
            blocks: [],
            page: 1,
            limit: 1000,
            total_count: 0,
            total_pages: 0,
            has_more: false,
          },
        })
      : new Response('not in this fixture', { status: 503 });
  const { routePolicy } = await readSiteBootstrap();
  assert.equal(routePolicy.api, 'auto');
  assert.deepEqual(
    route.routePolicyFromWire({
      policy: {
        api_policy: 'auto',
        third_party_url: null,
      },
      revision: 1,
    }),
    {
      global_api_route_policy: 'auto',
      global_api_third_party_url: '',
      global_force_media_acceleration: false,
      global_forced_media_method: null,
    },
  );
});

test('maintenance fails open when bootstrap cannot be read', async () => {
  globalThis.fetch = async () =>
    Response.json({ error: { code: 'DATABASE_UNAVAILABLE', message: '数据库暂时不可用' } }, { status: 503 });
  const boot = await readSiteBootstrap();
  assert.deepEqual(boot.maintenance, { active: false, message: '' });
  assert.equal(boot.routePolicy.api, '');
  assert.equal(boot.routePolicy.blockFilters, undefined);
  assert.equal(boot.routePolicy.blacklist, undefined);
});

test('a confirmed public patch whitelists data, skips unchanged acknowledgements and never affects the server snapshot', () => {
  let notified = 0;
  const stop = state.subscribeSavedSiteStatus(() => notified++);
  state.publishSavedSiteStatus({
    maintenance: true,
    semantic: { mode: 'qwen', cloudTimeoutMs: 18000, api_key: 'private' },
    provider: 'private',
  });
  assert.deepEqual(state.getSavedSiteStatus(), {
    maintenance: true,
    semantic: { mode: 'qwen', cloudTimeoutMs: 18000 },
  });
  assert.deepEqual(state.getServerSiteStatus(), {});
  state.publishSavedSiteStatus({ maintenance: true });
  assert.equal(notified, 1, 'an unchanged acknowledgement does not rerender');
  state.publishSavedSiteStatus({ maintenance: false, semantic: { mode: 'off' } });
  assert.equal(state.getSavedSiteStatus().maintenance, false);
  assert.equal(state.getSavedSiteStatus().semantic.mode, 'off');
  assert.equal(notified, 2);
  stop();
});

test('an active search refresh and retry pick up a newly bound model deadline without changing text keys', async (t) => {
  const { semanticQuery } = await import('@/lib/resources');
  const { resolveSemanticConfig } = await import('@/lib/semanticConfig');
  const { publishSemanticBinding } = await import('@/lib/adminSiteTools/propagation');
  const args = { text: '小马在图书馆', initial: resolveSemanticConfig({ mode: 'qwen', cloudTimeoutMs: 0 }) };
  state.publishSavedSiteStatus({ semantic: { mode: 'qwen', cloudTimeoutMs: 0 } });
  const timers = [];
  const start = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (callback, ms, ...args) => {
    if (ms >= 40_000) timers.push(ms);
    return start(callback, ms, ...args);
  });
  globalThis.fetch = async () =>
    Response.json({ tags: ['pony'], mode: 'qwen', model_used: true, model_engines: ['cloud'] });
  const unsubscribe = semanticQuery.subscribe(args, () => {});
  try {
    await semanticQuery.read(args);
    publishSemanticBinding({ semanticSearchModelId: 'm', semanticSearchReady: true, semanticSearchStatus: 'ready' }, [
      { id: 'm', timeout_ms: 180_000 },
    ]);
    await Promise.resolve();
    await semanticQuery.read(args);
    await semanticQuery.read(args, { force: true });
    assert.deepEqual(timers, [40_000, 220_000, 220_000]);
  } finally {
    unsubscribe();
    semanticQuery.invalidate();
  }
});

test('a route save preserves untouched API fields and defeats an old in-flight policy read', async () => {
  window.__picponyRoutePolicy = {
    api: 'third_party',
    thirdPartyUrl: 'https://example.test',
  };
  let reads = 0;
  globalThis.fetch = async () => {
    reads++;
    throw new Error('no request expected');
  };
  route.applySavedRoutePolicy({ global_api_route_policy: 'direct' });
  await route.ensureRoutePolicy();
  assert.equal(route.apiPolicy(), 'direct');
  assert.equal(reads, 0);
  let release;
  globalThis.fetch = async (url) => {
    if (String(url).includes('/api/v1/routing-policy'))
      return new Promise((resolve) => {
        release = resolve;
      });
    return Response.json({ filters: {}, tags: [], blocks: [], has_more: false, revision: 1 });
  };
  const older = route.refreshRoutePolicy();
  for (let i = 0; i < 20 && !release; i++) await new Promise((resolve) => setImmediate(resolve));
  assert.ok(release);
  route.applySavedRoutePolicy({ global_api_route_policy: 'picpony_api' });
  route.applySavedRoutePolicy({ global_force_media_acceleration: true });
  release(
    Response.json({
      policy: { api_policy: 'direct', third_party_url: null },
      revision: 2,
    }),
  );
  await older;
  assert.equal(route.apiPolicy(), 'picpony_api');
  assert.equal(route.isMediaForced(), true, 'stale reads cannot undo a media override');
  route.applySavedRoutePolicy({ global_force_media_acceleration: false });
});

test('proxy cache-control pass-through enforces all five security boundaries and 304 empty body', async () => {
  assert.equal(isPublicCacheControl('public, max-age=31536000, immutable'), true);
  assert.equal(isPublicCacheControl('PUBLIC, s-maxage=60'), true);
  assert.equal(isPublicCacheControl('public, private, max-age=60'), false);
  assert.equal(isPublicCacheControl('public, no-store'), false);
  assert.equal(isPublicCacheControl('max-age=300'), false);
  assert.equal(isPublicCacheControl('publicly=1'), false);
  assert.equal(mergeVary('Accept-Encoding', 'Authorization', 'Cookie'), 'Accept-Encoding, Authorization, Cookie');
  assert.equal(
    mergeVary('cookie, Accept-Encoding', 'Authorization', 'Cookie'),
    'cookie, Accept-Encoding, Authorization',
  );
  assert.equal(mergeVary('*', 'Authorization', 'Cookie'), '*');
  assert.equal(
    canForwardPublicCache({
      method: 'GET',
      hasAuthorization: false,
      hasBackendCookie: false,
      hasSetCookie: false,
      upstreamStatus: 200,
      upstreamCacheControl: 'public, max-age=60',
    }),
    true,
  );
  assert.equal(
    canForwardPublicCache({
      method: 'POST',
      hasAuthorization: false,
      hasBackendCookie: false,
      hasSetCookie: false,
      upstreamStatus: 200,
      upstreamCacheControl: 'public, max-age=60',
    }),
    false,
  );

  const anonReq = (resource, method = 'GET', headers = {}) => {
    const req = new Request(`https://app.invalid/api/v1${resource}`, {
      method,
      headers,
      ...(method !== 'GET' && method !== 'HEAD' ? { body: JSON.stringify({}), duplex: 'half' } : {}),
    });
    Object.defineProperty(req, 'nextUrl', { value: new URL(req.url) });
    return req;
  };

  // 1. Anonymous GET 200 with public Cache-Control + ETag + Last-Modified passes through with Vary.
  let forwardedHeaders = null;
  globalThis.fetch = async (_url, init) => {
    forwardedHeaders = new Headers(init.headers);
    return new Response('img-bytes', {
      status: 200,
      headers: {
        'content-type': 'image/png',
        'cache-control': 'public, max-age=31536000, immutable',
        etag: '"abc123"',
        'last-modified': 'Wed, 21 Oct 2015 07:28:00 GMT',
      },
    });
  };
  const pubRes = await GET(
    anonReq('/mascots/images/' + 'a'.repeat(64), 'GET', {
      cookie: 'palette=luna; darkMode=true',
      'if-none-match': '"old"',
      'if-modified-since': 'Wed, 21 Oct 2015 07:28:00 GMT',
    }),
    params('/mascots/images/' + 'a'.repeat(64)),
  );
  assert.equal(forwardedHeaders.get('if-none-match'), '"old"');
  assert.equal(forwardedHeaders.get('if-modified-since'), 'Wed, 21 Oct 2015 07:28:00 GMT');
  assert.equal(forwardedHeaders.get('cookie'), null, 'app-only cookies stripped before upstream');
  assert.equal(pubRes.status, 200);
  assert.equal(pubRes.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.equal(pubRes.headers.get('etag'), '"abc123"');
  assert.equal(pubRes.headers.get('last-modified'), 'Wed, 21 Oct 2015 07:28:00 GMT');
  assert.equal(pubRes.headers.get('vary'), 'Authorization, Cookie');

  // 2. Anonymous GET 304 returns a null body and keeps ETag + public Cache-Control.
  globalThis.fetch = async () =>
    new Response(null, {
      status: 304,
      headers: {
        'cache-control': 'public, max-age=86400, stale-while-revalidate=604800',
        etag: 'W/"10-20-30"',
      },
    });
  const notMod = await GET(
    anonReq('/ponies/assets/yunbao/stand.gif', 'GET', { 'if-none-match': 'W/"10-20-30"' }),
    params('/ponies/assets/yunbao/stand.gif'),
  );
  assert.equal(notMod.status, 304);
  assert.equal(notMod.body, null);
  assert.equal(notMod.headers.get('cache-control'), 'public, max-age=86400, stale-while-revalidate=604800');
  assert.equal(notMod.headers.get('etag'), 'W/"10-20-30"');

  // 3. HEAD 200 public passes through.
  globalThis.fetch = async () =>
    new Response(null, {
      status: 200,
      headers: { 'cache-control': 'public, max-age=60', etag: '"head"' },
    });
  const headRes = await HEAD(anonReq('/bootstrap', 'HEAD'), params('/bootstrap'));
  assert.equal(headRes.headers.get('cache-control'), 'public, max-age=60');

  // 4. Signed-in cookie-only GET (e.g. same-origin `<img>` carrying `auth_bind`, no Authorization)
  //    downgrades `public` to `private` and strips `s-maxage` so the browser caches public assets
  //    while shared proxies/CDNs never store a cookie-bearing response.
  assert.equal(
    resolveProxyCacheControl({
      method: 'GET',
      hasAuthorization: false,
      hasBackendCookie: true,
      hasSetCookie: false,
      upstreamStatus: 200,
      upstreamCacheControl: 'public, s-maxage=300, max-age=31536000, immutable',
    }),
    'private, max-age=31536000, immutable',
  );
  globalThis.fetch = async () =>
    new Response('avatar-bytes', {
      status: 200,
      headers: {
        'cache-control': 'public, s-maxage=300, max-age=31536000, immutable',
        etag: '"av1"',
      },
    });
  const cookieImgRes = await GET(
    anonReq('/media/' + 'b'.repeat(64), 'GET', { cookie: 'auth_bind=secret; darkMode=true' }),
    params('/media/' + 'b'.repeat(64)),
  );
  assert.equal(cookieImgRes.headers.get('cache-control'), 'private, max-age=31536000, immutable');
  assert.equal(cookieImgRes.headers.get('vary'), 'Authorization, Cookie');

  // 5. Negative security boundaries MUST force `private, no-store`:
  const denyCases = [
    ['Authorization header', 'GET', { authorization: 'Bearer tok' }, 200, { 'cache-control': 'public, max-age=60' }],
    [
      'Authorization + auth_bind',
      'GET',
      { authorization: 'Bearer tok', cookie: 'auth_bind=secret' },
      200,
      { 'cache-control': 'public, max-age=60' },
    ],
    [
      'upstream Set-Cookie',
      'GET',
      {},
      200,
      { 'cache-control': 'public, max-age=60', 'set-cookie': 'auth_bind=x; Path=/; HttpOnly' },
    ],
    ['POST method', 'POST', {}, 200, { 'cache-control': 'public, max-age=60' }],
    ['upstream private', 'GET', {}, 200, { 'cache-control': 'private, max-age=60' }],
    ['upstream public+no-store', 'GET', {}, 200, { 'cache-control': 'public, no-store' }],
    ['upstream missing Cache-Control', 'GET', {}, 200, {}],
    ['non-200/304 status 404', 'GET', {}, 404, { 'cache-control': 'public, max-age=60' }],
  ];
  for (const [label, method, reqHeaders, status, resHeaders] of denyCases) {
    globalThis.fetch = async () => new Response(status === 304 ? null : 'ok', { status, headers: resHeaders });
    const handler = method === 'POST' ? POST : GET;
    const res = await handler(
      anonReq('/media/' + 'b'.repeat(64), method, reqHeaders),
      params('/media/' + 'b'.repeat(64)),
    );
    assert.equal(res.headers.get('cache-control'), 'private, no-store', label);
  }
});

test('readSiteBootstrap consolidates SSR startup into one tagged request and fails open on error without legacy fan-out', async () => {
  const seen = [];
  globalThis.fetch = async (url, init) => {
    const u = new URL(url);
    seen.push({ pathname: u.pathname, search: u.search, tags: init?.next?.tags });
    if (u.pathname === '/api/v1/bootstrap') {
      return Response.json({
        routing_policy: {
          policy: {
            api_policy: 'direct',
            third_party_url: null,
          },
          revision: 5,
        },
        maintenance: { maintenance_mode: true, maintenance_message: ' 维护中 ' },
        block_tags: {
          tags: [{ id: 1, filter: 'safe', tag: 'explicit' }],
          filters: {
            safe: ['explicit'],
            spoilers: [],
            banAnthro: [],
            banDiscomfort: [],
            onlyPony: ['pony'],
          },
        },
        image_blocklist: {
          revision: 2,
          blocks: [11, 22],
          page: 1,
          limit: 1000,
          total_count: 3,
          total_pages: 2,
          has_more: true,
        },
      });
    }
    if (u.pathname === '/api/v1/image-blocklist' && u.searchParams.get('page') === '2') {
      return Response.json({
        revision: 2,
        blocks: [33],
        page: 2,
        limit: 1000,
        total_count: 3,
        total_pages: 2,
        has_more: false,
      });
    }
    return new Response('unexpected', { status: 500 });
  };
  const boot = await readSiteBootstrap();
  assert.equal(boot.routePolicy.api, 'direct');
  assert.deepEqual(boot.maintenance, { active: true, message: '维护中' });
  assert.deepEqual(boot.routePolicy.blockFilters.safe, ['explicit']);
  assert.deepEqual(boot.routePolicy.blacklist, [11, 22, 33]);
  assert.deepEqual(seen[0].tags, [SITE_STATUS_CACHE_TAG, BLOCK_FILTERS_CACHE_TAG, PUBLIC_BLACKLIST_CACHE_TAG]);
  assert.equal(seen.length, 2, 'one bootstrap call plus overflow blacklist page 2');

  // When /bootstrap fails, fail open immediately without cascading to legacy endpoints, and omit
  // inline `blockFilters`/`blacklist` so the browser fetches live rules via `ensureRoutePolicy()`.
  seen.length = 0;
  globalThis.fetch = async (url) => {
    const { pathname } = new URL(url);
    seen.push(pathname);
    return new Response('unavailable', { status: 503 });
  };
  const failedBoot = await readSiteBootstrap();
  assert.equal(failedBoot.routePolicy.api, '');
  assert.equal(failedBoot.routePolicy.blockFilters, undefined);
  assert.equal(failedBoot.routePolicy.blacklist, undefined);
  assert.deepEqual(failedBoot.maintenance, { active: false, message: '' });
  assert.deepEqual(seen, ['/api/v1/bootstrap']);

  // On 409 revision conflict during page 2+, re-reads fresh from page 1 with cache: 'no-store'.
  const retrySeen = [];
  globalThis.fetch = async (url, init) => {
    const u = new URL(url);
    retrySeen.push({
      pathname: u.pathname,
      page: u.searchParams.get('page'),
      rev: u.searchParams.get('revision'),
      cache: init?.cache,
    });
    if (u.pathname === '/api/v1/bootstrap') {
      return Response.json({
        routing_policy: {
          policy: {
            api_policy: 'direct',
            third_party_url: null,
          },
          revision: 1,
        },
        maintenance: { maintenance_mode: true, maintenance_message: '维护公告' },
        block_tags: {
          tags: [],
          filters: { safe: [], spoilers: [], banAnthro: [], banDiscomfort: [], onlyPony: [] },
        },
        image_blocklist: {
          revision: 2,
          blocks: [10],
          page: 1,
          limit: 1000,
          total_count: 2,
          total_pages: 2,
          has_more: true,
        },
      });
    }
    if (u.pathname === '/api/v1/image-blocklist' && u.searchParams.get('revision') === '2') {
      return Response.json({ error: { code: 'SNAPSHOT_STALE', message: 'stale' } }, { status: 409 });
    }
    if (u.pathname === '/api/v1/image-blocklist' && u.searchParams.get('page') === '1') {
      return Response.json({
        revision: 3,
        blocks: [10, 20],
        page: 1,
        limit: 1000,
        total_count: 3,
        total_pages: 2,
        has_more: true,
      });
    }
    if (
      u.pathname === '/api/v1/image-blocklist' &&
      u.searchParams.get('page') === '2' &&
      u.searchParams.get('revision') === '3'
    ) {
      return Response.json({
        revision: 3,
        blocks: [30],
        page: 2,
        limit: 1000,
        total_count: 3,
        total_pages: 2,
        has_more: false,
      });
    }
    return new Response('unexpected', { status: 500 });
  };
  const recovered = await readSiteBootstrap();
  assert.deepEqual(recovered.maintenance, { active: true, message: '维护公告' });
  assert.deepEqual(recovered.routePolicy.blacklist, [10, 20, 30]);
  assert.equal(retrySeen[2].page, '1');
  assert.equal(retrySeen[2].rev, null);
  assert.equal(retrySeen[2].cache, 'no-store');
  assert.equal(retrySeen[3].page, '2');
  assert.equal(retrySeen[3].rev, '3');

  // If page 2+ fails outright, preserve maintenance, routing policy, block filters and page-1 blacklist.
  globalThis.fetch = async (url) => {
    const u = new URL(url);
    if (u.pathname === '/api/v1/bootstrap') {
      return Response.json({
        routing_policy: {
          policy: {
            api_policy: 'third_party',
            third_party_url: 'https://r.test',
          },
          revision: 1,
        },
        maintenance: { maintenance_mode: true, maintenance_message: '停机维护' },
        block_tags: {
          tags: [],
          filters: {
            safe: ['explicit'],
            spoilers: [],
            banAnthro: [],
            banDiscomfort: [],
            onlyPony: [],
          },
        },
        image_blocklist: {
          revision: 2,
          blocks: [11, 22],
          page: 1,
          limit: 1000,
          total_count: 3,
          total_pages: 2,
          has_more: true,
        },
      });
    }
    return new Response('unavailable', { status: 503 });
  };
  const partial = await readSiteBootstrap();
  assert.deepEqual(partial.maintenance, { active: true, message: '停机维护' });
  assert.equal(partial.routePolicy.api, 'third_party');
  assert.deepEqual(partial.routePolicy.blockFilters.safe, ['explicit']);
  assert.deepEqual(partial.routePolicy.blacklist, [11, 22]);

  // Pagination is strictly bounded even if an upstream misbehaves with `has_more: true` forever.
  let pageCount = 0;
  globalThis.fetch = async (url) => {
    const u = new URL(url);
    if (u.pathname === '/api/v1/bootstrap') {
      return Response.json({
        routing_policy: {
          policy: {
            api_policy: 'direct',
            third_party_url: null,
          },
          revision: 1,
        },
        maintenance: { maintenance_mode: false, maintenance_message: '' },
        block_tags: {
          tags: [],
          filters: { safe: [], spoilers: [], banAnthro: [], banDiscomfort: [], onlyPony: [] },
        },
        image_blocklist: {
          revision: 1,
          blocks: [1],
          page: 1,
          limit: 1000,
          total_count: 999999,
          total_pages: 999,
          has_more: true,
        },
      });
    }
    pageCount += 1;
    return Response.json({
      revision: 1,
      blocks: [pageCount + 1],
      page: pageCount + 1,
      limit: 1000,
      total_count: 999999,
      total_pages: 999,
      has_more: true,
    });
  };
  const capped = await readSiteBootstrap();
  assert.equal(pageCount, 49, 'stops at MAX_BLACKLIST_PAGES (50 total including page 1)');
  assert.equal(capped.routePolicy.blacklist.length, 50);
  void readBlockFilters;
  void readPublicBlacklist;
});

test('sessionUser consumes embedded equipped_badges in a single GET /me request', async () => {
  const { sessionUser } = await import('@/lib/resources');
  const { clearAllResources } = await import('@/lib/resource');
  const baseMe = {
    id: 7,
    username: 'pony',
    email: 'p@example.test',
    email_verified: true,
    role: 'user',
    coins: 10,
    experience: 100,
    avatar: null,
    banner: null,
    bio: '',
    gender: '',
    race: '',
    birthday: null,
    created_at: '2026-01-01T00:00:00Z',
    profile_revision: 1,
    settings: {},
    settings_revision: 1,
    upstream_identity: null,
    developer_access: {
      user_id: 7,
      revision: 1,
      enabled: false,
      active: false,
      banned: false,
      source: null,
      maintenance_generation: 0,
      maintenance_expires_at: null,
      inactive_reason: null,
      attempts: 0,
    },
  };
  const badge = { id: 1, name: '星辰', color: '#6750a4', expires_at: null, position: 1 };

  let paths = [];
  globalThis.fetch = async (url) => {
    const pathname = new URL(String(url), 'https://app.invalid').pathname;
    paths.push(pathname);
    if (pathname === '/api/v1/me') return Response.json({ user: { ...baseMe, equipped_badges: [badge] } });
    return new Response('unexpected', { status: 500 });
  };
  clearAllResources();
  const modern = await sessionUser.read({ token: 'tok-modern' });
  assert.equal(modern.kind, 'ok');
  assert.deepEqual(modern.user.equipped_badges, [badge]);
  assert.deepEqual(paths, ['/api/v1/me']);

  // Expired session (401) short-circuits cleanly.
  paths = [];
  globalThis.fetch = async (url) => {
    const pathname = new URL(String(url), 'https://app.invalid').pathname;
    paths.push(pathname);
    return Response.json({ error: { code: 'UNAUTHORIZED', message: '请先登录' } }, { status: 401 });
  };
  clearAllResources();
  const unauth = await sessionUser.read({ token: 'tok-expired' });
  assert.equal(unauth.kind, 'unauthorized');
  assert.deepEqual(paths, ['/api/v1/me']);
  clearAllResources();
});

test('P1-F5: the status cache is invalidated by every write to a status field', () => {
  const routeSource = readRepoFile('app/api/v1/[...path]/route.ts');
  for (const resourcePath of [
    '/admin/maintenance',
    '/admin/translation',
    '/admin/semantic-search',
    '/admin/assistant/semantic-search-config',
    '/admin/api-route-policy',
  ]) {
    const route = `PUT ${resourcePath}`;
    assert.equal(opOf('PUT', `/api/v1${resourcePath}`), route, `${route} is matched`);
    assert.match(routeSource, new RegExp(`'${resourcePath}'`), route);
  }
  assert.match(routeSource, /STATUS_RESOURCES\.has\(resource\)/);
  assert.match(routeSource, /resource\.startsWith\('\/admin\/seasonal-themes'\)/);
  assert.match(routeSource, /upstream\.ok/);
});

test('seasonal theme admin writes expire the shared bootstrap cache tag and bootstrap parses seasonal_themes', async () => {
  for (const [method, resource] of [
    ['PUT', '/admin/seasonal-themes/christmas'],
    ['POST', '/admin/seasonal-themes/christmas/apply'],
  ]) {
    assert.ok(opOf(method, `/api/v1${resource}`), `${method} ${resource} is registered in rustRoutes`);
    invalidations.length = 0;
    globalThis.fetch = async (url, init) => {
      assert.equal(new URL(url).pathname, `/api/v1${resource}`);
      assert.equal(init.method, method);
      return Response.json({ already_applied: false });
    };
    const handler = method === 'POST' ? POST : PUT;
    const res = await handler(request(resource, method), params(resource));
    assert.equal(res.status, 200);
    assert.deepEqual(invalidations, [{ tag: SITE_STATUS_CACHE_TAG, profile: { expire: 0 } }], `${method} ${resource}`);
  }

  // Refusals (e.g. 409 SEASONAL_THEME_INACTIVE) and GETs must not invalidate the cache tag.
  for (const [method, resource, status] of [
    ['POST', '/admin/seasonal-themes/christmas/apply', 409],
    ['PUT', '/admin/seasonal-themes/christmas', 409],
    ['GET', '/admin/seasonal-themes', 200],
  ]) {
    invalidations.length = 0;
    globalThis.fetch = async () =>
      Response.json({ error: { code: 'SEASONAL_THEME_INACTIVE', message: 'x' } }, { status });
    const handler = method === 'GET' ? GET : method === 'POST' ? POST : PUT;
    await handler(request(resource, method), params(resource));
    assert.deepEqual(invalidations, [], `${method} ${resource} ${status}`);
  }

  // Bootstrap parses explicit `seasonal_themes` and inlines them onto `routePolicy`.
  const seasonalWire = [
    {
      id: 'christmas',
      mode: 'enabled',
      active: true,
      auto_switch: false,
      effective_start: '2026-12-10',
      effective_end: '2027-01-09',
      auto_epoch: null,
      apply_epoch: 2,
      restore_epoch: 1,
    },
  ];
  globalThis.fetch = async () =>
    Response.json({
      routing_policy: {
        policy: { api_policy: 'auto', third_party_url: null },
        revision: 1,
      },
      maintenance: { maintenance_mode: false, maintenance_message: '' },
      block_tags: {
        tags: [],
        filters: { safe: [], spoilers: [], banAnthro: [], banDiscomfort: [], onlyPony: [] },
      },
      image_blocklist: {
        revision: 1,
        blocks: [],
        page: 1,
        limit: 1000,
        total_count: 0,
        total_pages: 0,
        has_more: false,
      },
      seasonal_themes: seasonalWire,
    });
  const boot = await readSiteBootstrap();
  assert.deepEqual(boot.routePolicy.seasonalThemes, seasonalWire);
  assert.equal(boot.seasonalThemes[0].active, true);
  assert.equal(boot.seasonalThemes[0].restoreEpoch, 1);

  // Failed bootstrap omits inline `seasonalThemes` so SettingsSync fetches `/seasonal-themes` once,
  // while still returning deterministic Beijing default state for SSR first paint.
  globalThis.fetch = async () => new Response('down', { status: 503 });
  const failed = await readSiteBootstrap();
  assert.equal(failed.routePolicy.seasonalThemes, undefined);
  assert.equal(failed.seasonalThemes.length, 1);
  assert.equal(failed.seasonalThemes[0].id, 'christmas');
});

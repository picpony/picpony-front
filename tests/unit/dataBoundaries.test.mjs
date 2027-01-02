/** Data/proxy regressions with isolated upstream responses; never contacts a live service. */
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import vm from 'node:vm';
import { blockFiltersFixture, publicBlacklistPage } from '../../scripts/lib/fixtures.mjs';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { deferred, flush, installBrowserEnv, readRepoFile, tick } from '../helpers/env.mjs';
import { installNextStubs } from '../helpers/nextStubs.mjs';
import { createTsLoader, loadTsModule } from '../helpers/vmLoader.mjs';

requireTypeStripping('dataBoundaries.test');
installNextStubs();

const env = installBrowserEnv({ galleryState: true, raf: 'queue', routePolicy: { api: 'direct' } });

const query = await import('@/lib/searchQuery.ts');
const client = await import('@/lib/api/client.ts');
const route = await import('@/lib/route.ts');
const picpony = await import('@/lib/api/picpony.ts');
const derpi = await import('@/lib/api/derpi.ts');
const admin = await import('@/lib/api/admin.ts');
const catalogue = await import('@/lib/resources.ts');
const { defineResource, clearAllResources, expireAllResources } = await import('@/lib/resource.ts');
const { COOKIE_KEYS, LS_KEYS } = await import('@/lib/constants.ts');
const { ApiError } = await import('@/lib/api/errors.ts');
const relay = await import('@/app/api/relay/route.ts');
const shareRoute = await import('@/app/s/[id]/route.ts');
const v1 = await import('@/app/api/v1/[...path]/route.ts');
const searchRoute = await import('@/app/api/search/[...path]/route.ts');
const { default: robots } = await import('@/app/robots.ts');
const nextConfig = loadTsModule('next.config.ts', {
  jsx: false,
  globals: { __dirname: '.', process: { env: {} } },
}).default;
const routeResponse = await import('@/lib/routeResponse.server.ts');
const { SANDBOX_CSP, SANDBOX_HEADERS } = routeResponse;
const { readApi } = await import('@/lib/api/http.ts');
const { createServerMemo } = await import('@/lib/serverMemo.ts');
const { upstreamOrigin, parseUpstreamOrigin, DEFAULT_UPSTREAM_ORIGIN } = await import('@/lib/upstream.server.ts');
const { readHomeFeed } = await import('@/lib/feed.server.ts');
const { readUserProfile } = await import('@/lib/profile.server.ts');
const { readTeamMembers, invalidateTeamRoster } = await import('@/lib/team.server.ts');
const { inlineRoutePolicyScript } = await import('@/lib/route.server.ts');
const { readBlockFilters, clearBlockFiltersMemo, clearPublicBlacklistMemo, BLOCK_FILTERS_CACHE_TAG } =
  await import('@/lib/blockFilters.server.ts');
const blockFilters = await import('@/lib/blockFilters.ts');
const { createRateLimiter, clientAddress, rateLimited } = await import('@/lib/rateLimit.server.ts');
const { forwardableResponseHeaders } = await import('@/lib/proxyHeaders.ts');
await route.ensureRoutePolicy();

const json = (data, init) => Response.json(data, init);
function request(url, init) {
  const value = new Request(url, init);
  Object.defineProperty(value, 'nextUrl', { value: new URL(url) });
  return value;
}
const context = (path) => ({ params: Promise.resolve({ path }) });

/** The upstream Everything filter exposes one extra image in these profile fixtures. */
function derpiUploadsResponse(url) {
  const ids = url.searchParams.get('filter_id') === '56027' ? [1, 2] : [1];
  return json({
    total: ids.length,
    images: ids.map((id) => ({ id, representations: {}, view_url: '' })),
  });
}

beforeEach(() => {
  clearAllResources();
  while (env.frames.length) env.frames.shift()();
  env.reset();
  globalThis.localStorage = env.localStorage;
  blockFilters.installBlockFilters(blockFilters.DEFAULT_BLOCK_FILTERS);
  blockFilters.installPublicBlacklist([]);
  route.syncLinePrefs();
});
after(() => {
  env.restore();
});

test('invalid filters retain safe exclusions even when another filter is present', () => {
  for (const contentFilter of ['', 'unknown', undefined, null]) {
    const settings = { contentFilter, banAnthro: true, onlyPony: true, hiddenTags: ['spoiler'] };
    const built = decodeURIComponent(query.buildSearchQueryFrom(settings));
    for (const tag of ['-suggestive', '-explicit', '-questionable', '-grotesque', '-grimdark']) {
      assert.ok(built.includes(tag), `${String(contentFilter)} lost ${tag}`);
    }
  }
  assert.equal(query.parseBrowsingFingerprint('invalid|a|d|p|spoiler').contentFilter, 'safe');
  assert.equal(query.parseContentFilter('developer'), 'developer');
});

test('browsing and line settings tolerate blocked storage and reject damaged sort values', async () => {
  env.values.set(LS_KEYS.contentFilter, 'broken');
  env.values.set(LS_KEYS.homeSort, 'score&q=explicit');
  env.values.set(LS_KEYS.searchSort, 'width');
  assert.equal(client.getBrowsingSettings().contentFilter, 'safe');
  assert.equal(client.getBrowsingSettings().homeSort, 'created_at');
  assert.equal(client.getBrowsingSettings().searchSort, 'width');
  globalThis.localStorage = {
    getItem() {
      throw new DOMException('blocked', 'SecurityError');
    },
  };
  assert.equal(client.getBrowsingSettings().contentFilter, 'safe');
  assert.doesNotThrow(() => route.syncLinePrefs());
  await assert.doesNotReject(route.ensureRoutePolicy());
});

test('a shorter browsing fingerprint replaces the cookie whose value has that prefix', () => {
  const expected = catalogue.browsingFingerprint().split('|').slice(0, 5).join('|');
  env.cookies.set(COOKIE_KEYS.browsing, `${encodeURIComponent(expected)}old-hidden-tag`);
  catalogue.syncBrowsingCookie();
  assert.equal(env.cookies.get(COOKIE_KEYS.browsing), encodeURIComponent(expected));
});

test('an unreadable /api/v1 answer is an ApiError, never a value a caller could publish', async () => {
  /* A 2xx is the bare DTO, an empty body (204) is `undefined`, an HTML page served as 200 is
     `invalid`; a non-2xx is an `http` error carrying the backend's code and sentence. */
  assert.deepEqual(await readApi(json({ value: 1 })), { value: 1 });
  assert.equal(await readApi(new Response(null, { status: 204 })), undefined);
  await assert.rejects(
    readApi(new Response('<html>error</html>')),
    (error) => error instanceof ApiError && error.kind === 'invalid',
  );
  await assert.rejects(
    readApi(new Response('<html>bad gateway</html>', { status: 502 })),
    (error) => error instanceof ApiError && error.kind === 'http' && error.status === 502 && error.code === undefined,
  );
  await assert.rejects(
    readApi(json({ error: { code: 'FORBIDDEN', message: '没有权限' } }, { status: 403 })),
    (error) =>
      error instanceof ApiError && error.code === 'FORBIDDEN' && error.message === '没有权限' && !error.retryable,
  );
});

test('each comment source fails on its own terms, as an error rather than an empty thread', async () => {
  /* PicPony's thread and Derpibooru's are two reads now (the detail joins them); a bad answer from
     either is that source's ApiError, never an empty list, and neither read touches the other. */
  const isLocal = (url) => new URL(String(url), 'https://app.invalid').pathname === '/api/v1/images/123/comments';
  for (const failed of ['picpony', 'derpi']) {
    env.setFetch(async (url) => {
      const local = isLocal(url);
      if (local ? failed === 'picpony' : failed === 'derpi') {
        return new Response('<html>bad gateway</html>', { status: 200 });
      }
      return local
        ? json({
            comments: [
              {
                id: 1,
                image_id: 123,
                user_id: 1,
                content: 'kept &amp; &lt;b&gt;',
                created_at: '2026-01-01T00:00:00Z',
                author: {
                  id: 1,
                  username: 'local',
                  avatar: null,
                  role: 'user',
                  experience: 150,
                  equipped_badges: [],
                },
              },
            ],
            total: 1,
            total_pages: 1,
          })
        : json({
            total: 1,
            comments: [
              {
                id: 2,
                body: 'kept',
                created_at: 'Thu 2026-01-01 8:00 AM CST (UTC+08:00)',
                user_id: 9,
                author: 'external',
                avatar: 'data:image/svg+xml;base64,AAAA',
              },
            ],
          });
    });
    if (failed === 'picpony') {
      await assert.rejects(picpony.getSiteComments(123), (error) => error instanceof ApiError);
      const other = await derpi.getImageComments(123, 1);
      assert.equal(other.total, 1);
      assert.deepEqual(
        other.comments.map((row) => [row.id, row.username, row.source, row.avatar]),
        [[2, 'external', 'trixiebooru', null]],
      );
    } else {
      await assert.rejects(derpi.getImageComments(123, 1), (error) => error instanceof ApiError);
      const own = await picpony.getSiteComments(123);
      assert.deepEqual(
        own.map((row) => [row.id, row.username, row.source, row.experience]),
        [[1, 'local', 'picpony', 150]],
      );
      assert.equal(own[0].body, 'kept & <b>', "the sanitizer's entities are decoded once at the boundary");
    }
  }
  env.setFetch(async (url) =>
    isLocal(url) ? json({ comments: [], total: 0, total_pages: 0 }) : json({ total: 0, comments: [] }),
  );
  assert.deepEqual(await picpony.getSiteComments(123), []);
  assert.deepEqual(await derpi.getImageComments(123, 1), { comments: [], total: 0 });
});

test('Derpibooru image comments always pass the Everything filter so restricted images keep their thread', async () => {
  /* Philomena applies the active image filter to /search/comments; without filter_id=56027,
     restricted images (explicit, questionable, grimdark, grotesque) answer with zero comments. */
  const requested = [];
  env.setFetch(async (url) => {
    const target = new URL(String(url));
    requested.push(target);
    assert.ok(target.pathname.endsWith('/search/comments'));
    if (target.searchParams.get('filter_id') !== '56027') return json({ total: 0, comments: [] });
    return json({
      total: 6,
      comments: [
        {
          id: 9001,
          body: 'visible on restricted picture',
          created_at: '2026-01-01T00:00:00Z',
          user_id: 7,
          author: 'reader',
          avatar: null,
        },
      ],
    });
  });

  for (const contentFilter of ['safe', 'spoilers', 'developer']) {
    env.values.set(LS_KEYS.contentFilter, contentFilter);
    const result = await derpi.getImageComments(3943837, 2);
    assert.equal(result.total, 6, `${contentFilter} mode must still receive restricted image comments`);
    assert.equal(result.comments.length, 1);
    assert.equal(requested.at(-1).searchParams.get('q'), 'image_id:3943837');
    assert.equal(requested.at(-1).searchParams.get('page'), '2');
    assert.equal(requested.at(-1).searchParams.get('filter_id'), '56027');
  }

  /* withDerpiContentFilter also covers /search/comments in developer mode without touching other endpoints. */
  const commentSearch = 'https://trixiebooru.org/api/v1/json/search/comments?q=image_id%3A1';
  assert.equal(
    new URL(query.withDerpiContentFilter(commentSearch, 'developer')).searchParams.get('filter_id'),
    '56027',
  );
  assert.equal(new URL(query.withDerpiContentFilter(commentSearch, 'safe')).searchParams.has('filter_id'), false);
  const tagSearch = 'https://trixiebooru.org/api/v1/json/search/tags?q=name%3Apony';
  assert.equal(new URL(query.withDerpiContentFilter(tagSearch, 'developer')).searchParams.has('filter_id'), false);
});

test('user ids and explicit search sorts cannot append URL parameters, and featured reads are anonymous', async () => {
  const urls = [];
  env.setFetch(async (url) => {
    const target = new URL(String(url), 'https://app.invalid');
    urls.push(target);
    if (target.pathname.startsWith('/api/v1/users/')) {
      return json({
        user: {
          id: 583672,
          username: 'public',
          avatar: null,
          banner: null,
          role: 'user',
          bio: '',
          gender: '',
          race: '',
          experience: 0,
          level: 1,
          created_on: '2026-01-01T00:00:00Z',
          last_online: null,
          ip_location: '',
          visibility: { showUploads: true, showFaves: true, showPosts: true, showComments: true },
          badges: [],
          equipped_badges: [],
          upstream_identity: null,
        },
      });
    }
    if (target.pathname.endsWith('/images/featured')) return json({ image: null });
    return json({ images: [], total: 0 });
  });
  /* A profile id is a positive integer: anything else is not found without a request, so a
     crafted one cannot reach the query at all. */
  const crafted = '1&action=unintended';
  await assert.rejects(picpony.getUserProfile(crafted), (error) => error.notFound === true);
  assert.equal(urls.length, 0, 'a crafted profile id sends nothing');
  await picpony.getUserProfile('583672');
  assert.equal(urls.at(-1).pathname, '/api/v1/users/583672');
  assert.equal(urls.at(-1).search, '');
  await derpi.getFeatured();
  assert.equal(urls.at(-1).searchParams.has('key'), false);
  assert.equal(urls.at(-1).searchParams.has('filter_id'), false);
  await client.fetchDerpiImages('https://derpibooru.org/api/v1/json', {
    query: 'pony',
    sortField: 'score&q=explicit',
  });
  assert.equal(urls.at(-1).searchParams.get('sf'), 'created_at');
  assert.equal(urls.at(-1).searchParams.getAll('q').length, 1);
  /* Unknown sort fields fall back to `created_at`; `_score` applies to ranked queries. */
  await client.fetchDerpiImages('https://derpibooru.org/api/v1/json', {
    query: 'pony',
    sortField: 'hotness',
  });
  assert.equal(urls.at(-1).searchParams.get('sf'), 'created_at');
  await client.fetchDerpiImages('https://derpibooru.org/api/v1/json', {
    query: 'pony OR zebra',
    sortField: 'relevance',
  });
  assert.equal(urls.at(-1).searchParams.get('sf'), 'created_at');
  await client.fetchDerpiImages('https://derpibooru.org/api/v1/json', {
    query: 'pony OR zebra',
    sortField: '_score',
  });
  assert.equal(urls.at(-1).searchParams.get('sf'), '_score');
  await client.fetchDerpiImages('https://derpibooru.org/api/v1/json', {
    query: 'pony',
    sortField: 'random',
  });
  assert.match(urls.at(-1).searchParams.get('sf'), /^random:\d+$/, 'the random sort is seeded');
  assert.equal(urls.at(-1).searchParams.has('sd'), false);
  const seeded = urls.at(-1).searchParams.get('sf');
  await client.fetchDerpiImages('https://derpibooru.org/api/v1/json', {
    query: 'pony',
    sortField: 'random',
    page: 2,
  });
  assert.equal(urls.at(-1).searchParams.get('sf'), seeded, 'page two keeps the seed of page one');
});

test('request cancellation interrupts a retry delay without another fetch', async () => {
  const controller = new AbortController();
  let calls = 0;
  let released = false;
  env.setFetch(async () => {
    calls += 1;
    setImmediate(() => controller.abort());
    return new Response(
      new ReadableStream({
        cancel() {
          released = true;
        },
      }),
      { status: 503 },
    );
  });
  await assert.rejects(
    client.proxyFetch('https://derpibooru.org/api/v1/json/images/1', { signal: controller.signal }),
    { name: 'AbortError' },
  );
  assert.equal(calls, 1);
  assert.equal(released, true);
});

test('featured reads share an anonymous cache but pin the requested upstream filter', async () => {
  const urls = [];
  env.setFetch(async (url) => {
    urls.push(new URL(url));
    return json({ image: { id: 42 } });
  });
  const featured = catalogue.featuredImage;
  assert.equal(featured.keyOf({}), featured.keyOf({ contentFilter: 'safe' }));
  env.values.set(LS_KEYS.contentFilter, 'developer');
  assert.notEqual(featured.keyOf({}), featured.keyOf({ contentFilter: 'safe' }));
  await featured.read({ contentFilter: 'safe' });
  await featured.read({});
  assert.deepEqual(
    urls.map((url) => url.searchParams.get('filter_id')),
    [null, '56027'],
  );
  assert.ok(urls.every((url) => !url.searchParams.has('key')));
});

test('forum errors never become empty lists', async () => {
  /* The Rust backend's failure: a non-2xx `{"error":{code,message}}` — a typed ApiError, never rows. */
  env.setFetch(async () => json({ error: { code: 'UPSTREAM_FAILURE', message: 'upstream failure' } }, { status: 502 }));
  await assert.rejects(
    catalogue.forumPosts.read({ page: 1 }),
    (error) =>
      error instanceof ApiError &&
      error.kind === 'http' &&
      error.status === 502 &&
      error.serverMessage === 'upstream failure',
  );
  await assert.rejects(
    admin.checkTagExists('fake-token', 'pony'),
    (error) => error instanceof ApiError && error.code === 'UPSTREAM_FAILURE',
  );
  /* Derpibooru answering 200 without its list is a malformed answer, not an empty one. */
  env.setFetch(async () => json({ error: 'upstream failure' }));
  await assert.rejects(derpi.getImages(), (error) => error instanceof ApiError && error.kind === 'invalid');
});

test('Derpi profile uploads never reuse developer results after returning to safe mode', async () => {
  const urls = [];
  env.setFetch(async (url) => {
    const target = new URL(String(url));
    urls.push(target);
    assert.ok(target.pathname.endsWith('/search/images'));
    /* The uploader query sits inside the viewer's exclusions, like the feed's. */
    const q = target.searchParams.get('q');
    assert.ok(q.startsWith('(uploader_id:42)'), q);
    if (target.searchParams.get('filter_id') !== '56027') assert.match(q, /-explicit/);
    return derpiUploadsResponse(target);
  });
  const developer = { id: 42, page: 1, perPage: 24, contentFilter: 'developer' };
  const safe = { ...developer, contentFilter: 'safe' };

  env.values.set(LS_KEYS.contentFilter, 'developer');
  const developerKey = catalogue.derpiUserUploads.keyOf(developer);
  assert.deepEqual(
    (await catalogue.derpiUserUploads.read(developer)).images.map((image) => image.id),
    [1, 2],
  );

  env.values.set(LS_KEYS.contentFilter, 'safe');
  assert.deepEqual(
    (await catalogue.derpiUserUploads.read(safe)).images.map((image) => image.id),
    [1],
  );
  assert.equal(urls.length, 2, 'safe mode must make its own read while the developer answer is still cached');
  assert.equal(urls[0].searchParams.get('filter_id'), '56027');
  assert.equal(urls[1].searchParams.has('filter_id'), false);
  assert.equal(
    catalogue.derpiUserUploads.keyOf(developer),
    developerKey,
    'a resource key describes its arguments, independent of later localStorage changes',
  );
  assert.deepEqual(
    (await catalogue.derpiUserUploads.read(developer)).images.map((image) => image.id),
    [1, 2],
  );
  assert.equal(urls.length, 2, 'each content mode retains only its own cached answer');
});

test('image queries wait for the blacklist and recheck the results if a rule lands during the read', async () => {
  const incoming = deferred();
  const queries = [];
  env.setFetch(async (url) => {
    if (url === '/api/v1/routing-policy') return incoming.promise;
    queries.push(new URL(url).searchParams.get('q'));
    blockFilters.installPublicBlacklist([79, 80]);
    return json({ total: 3, images: [{ id: 79 }, { id: 80 }, { id: 81 }] });
  });
  const policy = route.refreshRoutePolicy();
  const profile = derpi.searchDerpiImages('uploader_id:42');
  const onlyBlocked = derpi.searchImagesByIds([79]);
  blockFilters.installPublicBlacklist([79]);
  incoming.resolve(json({ policy: { api_policy: 'direct' } }));
  await policy;
  assert.deepEqual((await profile).images, [{ id: 81 }]);
  assert.deepEqual(await onlyBlocked, { total: 0, images: [] });
  assert.equal(queries.length, 1);
  assert.match(queries[0], /-id:79/);
});

test('Derpi upload requests retain their filter snapshot while the shared route policy is pending', async () => {
  const policyResponse = deferred();
  const imageUrls = [];
  env.setFetch((url) => {
    const target = new URL(String(url), 'https://app.invalid');
    if (target.pathname === '/api/v1/routing-policy') return policyResponse.promise;
    assert.ok(target.pathname.endsWith('/search/images'));
    imageUrls.push(target);
    return Promise.resolve(derpiUploadsResponse(target));
  });
  const policy = route.refreshRoutePolicy();
  const safe = { id: 42, page: 1, perPage: 24, contentFilter: 'safe' };
  const developer = { ...safe, contentFilter: 'developer' };

  env.values.set(LS_KEYS.contentFilter, 'safe');
  const safeRead = catalogue.derpiUserUploads.read(safe);
  await tick(env.frames);
  const requestsBeforePolicy = imageUrls.length;
  env.values.set(LS_KEYS.contentFilter, 'developer');
  const developerRead = catalogue.derpiUserUploads.read(developer);
  policyResponse.resolve(
    json({
      policy: { api_policy: 'direct', third_party_url: null },
      revision: 1,
    }),
  );
  await policy;
  const [safeResult, developerResult] = await Promise.all([safeRead, developerRead]);

  assert.equal(requestsBeforePolicy, 0, 'both image requests must await the shared route policy');
  assert.deepEqual(
    safeResult.images.map((image) => image.id),
    [1],
    'changing localStorage during the policy wait cannot put developer content into a safe key',
  );
  assert.deepEqual(
    developerResult.images.map((image) => image.id),
    [1, 2],
  );
  assert.equal(imageUrls.length, 2);
  await tick(env.frames);
  assert.deepEqual(
    catalogue.derpiUserUploads.peek(safe).data.images.map((image) => image.id),
    [1],
  );
  assert.deepEqual(
    catalogue.derpiUserUploads.peek(developer).data.images.map((image) => image.id),
    [1, 2],
  );
});

test('only the current owner can list private uploads, without creating a public identity', async (t) => {
  t.after(() => route.applySavedRoutePolicy({ global_api_route_policy: 'direct' }));
  route.applySavedRoutePolicy({
    global_api_route_policy: 'third_party',
    global_api_third_party_url: 'https://mirror.invalid',
  });
  const owner = {
    id: 7,
    token: 'owner-token',
    upstream_credential_status: 'key_verified',
    upstream_credential_revision: 0,
  };
  env.values.set(LS_KEYS.userInfo, JSON.stringify(owner));
  env.values.set(LS_KEYS.activeHiddenTags, JSON.stringify(['blocked']));
  env.values.set(LS_KEYS.banAnthro, 'true');
  env.values.set(LS_KEYS.onlyPony, 'true');
  const profile = { id: 7, upstream_identity: null, visibility: { showUploads: true } };
  catalogue.userProfile.seed({ id: '7' }, profile, Date.now());
  catalogue.userProfile.seed({ id: '8' }, { ...profile, id: 8 }, Date.now());
  const args = { id: '7', page: 2, perPage: 12, token: owner.token, fp: catalogue.browsingFingerprint() };
  const mine = { ...args, ownerRevision: owner.upstream_credential_revision };
  const urls = [];
  env.setFetch(async (url, init) => {
    urls.push(new URL(url, 'https://app.invalid'));
    assert.equal(new Headers(init.headers).get('authorization'), `Bearer ${owner.token}`);
    assert.equal(init.cache, 'no-store');
    blockFilters.installPublicBlacklist([94]);
    return json({
      total: 23,
      images: [
        { id: 91, tags: ['safe', 'pony'], uploader_id: 20, uploader: 'Not identity evidence' },
        { id: 92, tags: ['explicit', 'pony'] },
        { id: 93, tags: ['safe', 'pony', 'Blocked'] },
        { id: 94, tags: ['safe', 'pony'] },
        { id: 95, tags: ['safe'] },
        { id: 96, tags: ['safe', 'pony', 'anthro'] },
        { id: 97, tags: ['safe', 'pony', 'nightmare fuel'] },
      ],
    });
  });
  const uploads = catalogue.userUploads;
  assert.equal((await uploads.read(args)).binding, 'unbound', 'ordinary prefetch stays public');
  assert.equal(urls.length, 0);
  const result = await uploads.read(mine);
  assert.equal(result.totalPages, 2);
  assert.deepEqual(
    result.uploads.map((row) => row.id),
    [91],
  );
  assert.equal(urls.length, 1);
  assert.equal(urls[0].origin, 'https://app.invalid');
  assert.equal(urls[0].pathname, '/api/v1/me/derpi/uploads');
  assert.deepEqual(Object.fromEntries(urls[0].searchParams), {
    expected_credential_revision: '0',
    page: '2',
    per_page: '12',
  });
  assert.equal(catalogue.userProfile.peek({ id: '7' }).data.upstream_identity, null);
  assert.equal((await uploads.read({ ...args, token: null })).binding, 'unbound');
  assert.equal((await uploads.read({ ...args, token: 'visitor' })).uploads.length, 0);
  await assert.rejects(uploads.read({ ...mine, id: '8' }), { kind: 'invalid' });
  await assert.rejects(uploads.read({ ...mine, token: 'visitor' }), { kind: 'invalid' });
  await assert.rejects(uploads.read({ ...mine, ownerRevision: 1 }), { kind: 'invalid' });
  env.values.set(LS_KEYS.userInfo, JSON.stringify({ ...owner, upstream_credential_revision: 1 }));
  await assert.rejects(uploads.read({ ...mine, page: 3 }), { kind: 'invalid' });
  assert.notEqual(uploads.keyOf(mine), uploads.keyOf({ ...mine, ownerRevision: 1 }));
  assert.equal(urls.length, 1, 'no private request for a visitor or stale credential');
});

test('every catalogue read forwards its AbortSignal through its real API adapter', async () => {
  const credential = { token: 'fake', revision: 4 };
  env.values.set(
    LS_KEYS.userInfo,
    JSON.stringify({
      id: 2,
      token: credential.token,
      upstream_credential_status: 'verified',
      upstream_credential_revision: credential.revision,
    }),
  );
  const cases = [
    [catalogue.homeFeed, { page: 2, sort: 'score', fp: 'safe|-|d|-|' }],
    [catalogue.searchFeed, { query: 'pony', page: 1, sortDir: 'desc' }],
    [catalogue.featuredImage, {}],
    [catalogue.favePictures, { ids: [1] }],
    [catalogue.derpiFaves, { ...credential, page: 1 }],
    [catalogue.derpiFilters, credential],
    [catalogue.derpiFilterTags, { ...credential, id: 1 }],
    [catalogue.forumPosts, { page: 1 }],
    [catalogue.forumThread, { id: '1', page: 1 }],
    [catalogue.userProfile, { id: '1' }],
    [catalogue.sharedFaveIds, { ownerId: 7 }],
    [catalogue.derpiUserProfile, { id: '1' }],
    [catalogue.derpiUserUploads, { id: 1, page: 1, perPage: 24, contentFilter: 'safe' }],
    [catalogue.siteComments, { imageId: 1 }],
    [catalogue.derpiComments, { imageId: 1, page: 1 }],
    [catalogue.translateSwitch, {}],
    [catalogue.userPosts, { id: '1', page: 1, token: null }],
    [catalogue.userComments, { id: '1', page: 1, token: null }],
    [catalogue.userUploads, { id: '1', page: 1, perPage: 1, token: 'fake' }],
    [catalogue.sessionUser, { token: 'fake' }],
    [catalogue.unreadCounts, { token: 'fake' }],
    [catalogue.faveIds, { token: 'fake' }],
    [catalogue.faveFolders, { token: 'fake' }],
    [catalogue.sharedPrivacyFaves, { token: 'fake', ownerId: 1 }],
    [catalogue.browsingHistory, { token: 'fake', page: 1 }],
    [catalogue.tasks, { token: 'fake' }],
    [catalogue.blockGroups, { token: 'fake' }],
    [catalogue.teamMembers, {}],
  ];
  for (const [resource, args] of cases) {
    /* The uploads grid reads the profile first; in the app that is the header's (seeded) read. */
    if (resource === catalogue.userUploads) {
      catalogue.userProfile.seed(
        { id: '1' },
        {
          id: 1,
          username: 'pony',
          upstream_identity: { id: 7, name: 'pony' },
          visibility: { showUploads: true, showFaves: true, showPosts: true, showComments: true },
        },
        Date.now(),
      );
    }
    let signal;
    env.setFetch(async (_, init) => {
      signal = init?.signal;
      return new Promise((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason), { once: true }));
    });
    const pending = resource.read(args, { priority: 'background' });
    await tick(env.frames);
    assert.ok(signal instanceof AbortSignal, `${resource.name} did not pass its signal`);
    assert.equal(resource.cancelBackground(args), true, resource.name);
    assert.equal(signal.aborted, true, resource.name);
    await assert.rejects(pending, { name: 'AbortError' });
    await tick(env.frames);
  }
});

test('reconnection retries a mounted cold failure and keeps its subscription', async () => {
  let online = false;
  let calls = 0;
  const resource = defineResource({
    name: 'offline-regression',
    key: () => 'same',
    fetch: async () => {
      calls += 1;
      if (!online) throw new Error('offline');
      return 'online result';
    },
  });
  let notices = 0;
  const unsubscribe = resource.subscribe({}, () => {
    notices += 1;
  });
  await assert.rejects(resource.read({}), /offline/);
  await tick(env.frames);
  online = true;
  expireAllResources();
  await tick(env.frames);
  assert.equal(calls, 2);
  assert.equal(resource.peek({}).data, 'online result');
  assert.ok(notices >= 2);
  unsubscribe();
});

test('a repeated SSR seed cannot cancel a refresh or remove its displayed answer', async () => {
  const incoming = deferred();
  let signal;
  const resource = defineResource({
    name: 'seed-refresh-regression',
    key: () => 'same',
    fetch: (_, current) => {
      signal = current;
      return incoming.promise;
    },
  });
  const at = Date.now() - 100;
  resource.seed({}, ['SSR'], at);
  const pending = resource.read({}, { force: true });
  resource.seed({}, ['SSR'], at);
  assert.equal(signal.aborted, false);
  assert.deepEqual(resource.peek({}).data, ['SSR']);
  incoming.resolve(['fresh']);
  assert.deepEqual(await pending, ['fresh']);
  await tick(env.frames);
  assert.deepEqual(resource.peek({}).data, ['fresh']);
});

test('an old first SSR seed cannot replace a newer unseeded client refresh', async () => {
  const incoming = deferred();
  let signal;
  const resource = defineResource({
    name: 'unseeded-refresh',
    key: () => 'same',
    fetch: (_, current) => {
      signal = current;
      return incoming.promise;
    },
  });
  resource.write({}, ['client']);
  await tick(env.frames);
  const pending = resource.read({}, { force: true });
  resource.seed({}, ['stale SSR'], Date.now() - 60_000);
  assert.equal(signal.aborted, false);
  assert.deepEqual(resource.peek({}).data, ['client']);
  incoming.resolve(['refreshed']);
  assert.deepEqual(await pending, ['refreshed']);
});

test('failed resource entries respect their LRU limit', async () => {
  const resource = defineResource({
    name: 'failed-lru',
    maxEntries: 2,
    key: ({ id }) => id,
    fetch: async () => {
      throw new Error('unavailable');
    },
  });
  for (const id of ['a', 'b', 'c']) {
    await assert.rejects(resource.read({ id }));
    await tick(env.frames);
  }
  assert.equal(resource.peek({ id: 'a' }).error, undefined);
  assert.equal(resource.peek({ id: 'c' }).error.message, 'unavailable');
});

test('relay rejects off-namespace targets, credentialed URLs and executable upstream documents', async () => {
  let calls = 0;
  env.setFetch(async () => {
    calls += 1;
    return new Response('<script>bad()</script>', {
      headers: { 'Content-Type': 'text/html' },
    });
  });
  for (const target of [
    'http://derpibooru.org/api/v1/json/images',
    'https://evil.invalid/api/',
    'https://user:pass@derpibooru.org/api/',
    'https://derpibooru.org:444/api/',
    'https://derpibooru.org/',
    'https://derpibooru.org/api/v1/json/images?key=private',
    'https://trixiebooru.org/api/v1/json/images?q=safe&%6bey=private&key=other',
    'https://derpibooru.org/api/v1/json/images?api_key=private',
  ]) {
    const response = await relay.GET(request(`https://app.invalid/api/relay?url=${encodeURIComponent(target)}`));
    assert.equal(response.status, 400, target);
    for (const [key, value] of Object.entries(SANDBOX_HEADERS)) {
      assert.equal(response.headers.get(key), value, `relay 400 ${key}`);
    }
  }
  assert.equal(calls, 0);
  const response = await relay.GET(
    request('https://app.invalid/api/relay?url=https%3A%2F%2Fderpibooru.org%2Fapi%2Fv1%2Fjson%2Fimages'),
  );
  assert.equal(response.status, 502);
  assert.match(response.headers.get('content-type'), /application\/json/);
  assert.equal((await response.text()).includes('<script>'), false);
});

test('relay passes an upstream client error through as its status, never its body', async () => {
  /* Derpibooru answers a deleted picture with a plain-text 404: an answer, not a dead line. */
  for (const [status, type, body] of [
    [404, 'text/plain', 'Not Found'],
    [404, 'text/html', '<script>bad()</script>'],
    [400, 'text/html', 'Bad'],
  ]) {
    env.setFetch(async () => new Response(body, { status, headers: { 'Content-Type': type } }));
    const response = await relay.GET(
      request('https://app.invalid/api/relay?url=https%3A%2F%2Fderpibooru.org%2Fapi%2Fv1%2Fjson%2Fimages%2F1'),
    );
    assert.equal(response.status, status, `${status} ${type}`);
    assert.match(response.headers.get('content-type'), /application\/json/);
    const text = await response.text();
    assert.equal(text.includes(body), false, 'the upstream body is not served');
  }
  /* A server error in a non-JSON body is still a bad upstream response that `proxyFetch` retries. */
  env.setFetch(
    async () => new Response('<html>down</html>', { status: 503, headers: { 'Content-Type': 'text/html' } }),
  );
  const response = await relay.GET(
    request('https://app.invalid/api/relay?url=https%3A%2F%2Fderpibooru.org%2Fapi%2Fv1%2Fjson%2Fimages'),
  );
  assert.equal(response.status, 502);
});

test('relay strips session/framing headers, prohibits caches and follows request cancellation', async () => {
  let init;
  env.setFetch(async (_, options) => {
    init = options;
    return json(
      { images: [] },
      {
        headers: {
          'Set-Cookie': 'secret=1',
          'Cache-Control': 'public, max-age=600',
          'CDN-Cache-Control': 'public',
          'Content-Encoding': 'gzip',
          Connection: 'x-private-hop',
          'x-private-hop': 'remove',
        },
      },
    );
  });
  const controller = new AbortController();
  const response = await relay.GET(
    request('https://app.invalid/api/relay?url=https%3A%2F%2Fderpibooru.org%2Fapi%2Fv1%2Fjson%2Fimages', {
      signal: controller.signal,
      headers: { Accept: 'text/html' },
    }),
  );
  assert.equal(init.headers.Accept, 'application/json');
  for (const header of ['set-cookie', 'content-encoding', 'cdn-cache-control', 'x-private-hop']) {
    assert.equal(response.headers.has(header), false, header);
  }
  for (const [key, value] of Object.entries(SANDBOX_HEADERS)) {
    assert.equal(response.headers.get(key), value, `relay 200 ${key}`);
  }
  controller.abort();
  assert.equal(init.signal.aborted, true);
});

test('relay handles 204/205/HEAD null-body responses and /api/v1 handles 204/205/304 without throwing', async () => {
  for (const [label, status, method] of [
    ['relay 204', 204, 'GET'],
    ['relay 205', 205, 'GET'],
    ['relay HEAD 200', 200, 'HEAD'],
  ]) {
    let cancelled = false;
    const fakeBody = new ReadableStream({
      start() {},
      cancel() {
        cancelled = true;
      },
    });
    env.setFetch(async () => ({
      status,
      statusText: '',
      headers: new Headers({ server: 'upstream-nginx' }),
      body: fakeBody,
    }));
    const handler = method === 'HEAD' ? relay.HEAD : relay.GET;
    const response = await handler(
      request('https://app.invalid/api/relay?url=https%3A%2F%2Fderpibooru.org%2Fapi%2Fv1%2Fjson%2Fimages', {
        method,
        headers: { 'x-real-ip': `198.51.100.${status - 190}` },
      }),
    );
    assert.equal(response.status, status, label);
    assert.equal(response.body, null, `${label} returns a null body`);
    assert.equal(response.headers.has('server'), false, label);
    for (const [key, value] of Object.entries(SANDBOX_HEADERS)) {
      assert.equal(response.headers.get(key), value, `${label} ${key}`);
    }
    await flush();
    assert.equal(cancelled, true, `${label} cancels unused upstream body`);
  }

  for (const status of [204, 205, 304]) {
    let cancelled = false;
    const fakeBody = new ReadableStream({
      start() {},
      cancel() {
        cancelled = true;
      },
    });
    env.setFetch(async () => ({
      status,
      statusText: '',
      headers: new Headers({ server: 'upstream-rust' }),
      body: fakeBody,
    }));
    const response = await v1.GET(request('https://app.invalid/api/v1/me'), context(['me']));
    assert.equal(response.status, status, `/api/v1 ${status}`);
    assert.equal(response.body, null, `/api/v1 ${status} returns a null body`);
    for (const [key, value] of Object.entries(SANDBOX_HEADERS)) {
      assert.equal(response.headers.get(key), value, `/api/v1 ${status} ${key}`);
    }
    await flush();
    assert.equal(cancelled, true, `/api/v1 ${status} cancels unused upstream body`);
  }
});

test('the /api/v1 proxy streams request bodies, keeps the session cookie over HTTP and rejects path escapes', async () => {
  let fetched;
  let calls = 0;
  env.setFetch(async (url, init) => {
    calls += 1;
    fetched = { url: String(url), init };
    return json(
      { token: 't', csrf_token: 'c', expires_in: 60 },
      {
        headers: {
          'Set-Cookie': 'auth_bind=fake; Path=/; HttpOnly; SameSite=None; Secure',
          'Cache-Control': 'public, max-age=600',
        },
      },
    );
  });
  for (const path of [['..'], ['../admin'], ['%2e%2e'], ['test\\admin']]) {
    const result = await v1.GET(request('https://app.invalid/api/v1/anything'), context(path));
    assert.equal(result.status, 400);
    assert.equal((await result.json()).error.code, 'INVALID_PATH');
  }
  assert.equal(calls, 0);
  const controller = new AbortController();
  const incoming = request('http://app.invalid/api/v1/auth/login?x=1', {
    method: 'POST',
    body: 'payload',
    signal: controller.signal,
    headers: { Connection: 'x-request-hop', 'x-request-hop': 'remove' },
  });
  incoming.arrayBuffer = () => {
    throw new Error('request must not be buffered');
  };
  const response = await v1.POST(incoming, context(['auth', 'login']));
  /* A small text body with no declared length is read through its stream under the pace rule
     (never `arrayBuffer()`, review P1-F1) and sent whole: forwarded chunked, the WAF in front of
     the backend blocks it and bans the visitor (宝塔「拦截分块请求」). */
  assert.equal(Object.prototype.toString.call(fetched.init.body), '[object ArrayBuffer]', 'sent whole, with a length');
  assert.equal(fetched.init.duplex, 'half');
  assert.equal(await new Request(fetched.url, fetched.init).text(), 'payload');
  assert.equal(fetched.init.headers.has('x-request-hop'), false);
  /* The backend origin the server reads use (`lib/upstream.server.ts`, api.picpony.top by default). */
  assert.equal(fetched.url, `${upstreamOrigin()}/api/v1/auth/login?x=1`);
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  /* Over plain HTTP the `Secure` flag would make the browser drop the session binding. */
  assert.equal(response.headers.get('Set-Cookie'), 'auth_bind=fake; Path=/; HttpOnly; SameSite=Lax');
  controller.abort();
  assert.equal(fetched.init.signal.aborted, true);
  const secure = await v1.GET(request('https://app.invalid/api/v1/me'), context(['me']));
  assert.match(secure.headers.get('Set-Cookie'), /Secure/);
});

test('the offline illustration works without a network and its absence cannot break the fallback document', async () => {
  const art = '/img/caicai/offline.svg';
  assert.ok(readRepoFile('public/offline.html').includes(art));
  const location = new URL('https://app.invalid/sw.js?v=test');
  const cached = new Map();
  const handlers = new Map();
  let missing = true;
  const cache = {
    match: async (request) => cached.get(new URL(request.url ?? request, location).pathname),
    async add(path) {
      if (missing && path === art) throw new Error('missing artwork');
      cached.set(path, new Response(readRepoFile('public' + path)));
    },
  };
  vm.runInNewContext(readRepoFile('public/sw.js'), {
    URL,
    Response,
    self: { location, addEventListener: (name, handler) => handlers.set(name, handler) },
    caches: {
      open: async () => cache,
      match: cache.match,
    },
    fetch: async () => {
      throw new Error('offline');
    },
  });
  function dispatch(name, request) {
    let response;
    const capture = (promise) => {
      response = promise;
    };
    handlers.get(name)({ request, waitUntil: capture, respondWith: capture });
    return response;
  }
  await dispatch('install');
  const navigation = { url: location.origin + '/tasks', method: 'GET', mode: 'navigate', headers: new Headers() };
  assert.match(await (await dispatch('fetch', navigation)).text(), /当前处于离线状态/);
  missing = false;
  await dispatch('install');
  const illustration = await dispatch('fetch', new Request(location.origin + art));
  assert.match(await illustration.text(), /^<svg/);
});

function staticWorker(caches, fetch) {
  const handlers = new Map();
  vm.runInNewContext(readRepoFile('public/sw.js'), {
    URL,
    Response,
    self: {
      location: new URL('https://app.invalid/sw.js?v=test'),
      addEventListener: (name, handler) => handlers.set(name, handler),
    },
    caches,
    fetch,
  });
  return async (request) => {
    let answer;
    const background = [];
    handlers.get('fetch')({
      request,
      respondWith: (promise) => {
        answer = promise;
      },
      waitUntil: (promise) => background.push(promise),
    });
    const response = await answer;
    await Promise.all(background);
    return response;
  };
}

test('blocked CacheStorage cannot break a successful static chunk request', async () => {
  let fetches = 0;
  const dispatch = staticWorker(
    {
      match: async () => {
        throw new DOMException('blocked', 'SecurityError');
      },
      open: async () => {
        throw new DOMException('blocked', 'SecurityError');
      },
    },
    async () => {
      fetches += 1;
      return new Response('chunk', { headers: { 'Content-Type': 'text/javascript' } });
    },
  );
  const response = await dispatch(new Request('https://app.invalid/_next/static/chunks/test.js'));
  assert.equal(await response.text(), 'chunk');
  assert.equal(fetches, 1);
});

test('service worker rejects wrong Next script and style MIME types on both cache reads and writes', async () => {
  for (const [extension, wrong, valid] of [
    ['js', 'text/html; charset=utf-8', 'application/javascript; charset=utf-8'],
    ['mjs', 'text/plain', 'text/javascript'],
    ['css', 'text/javascript', 'Text/CSS; charset=utf-8'],
  ]) {
    const request = new Request(`https://app.invalid/_next/static/chunks/test.${extension}?v=1`);
    const asset = (type) => new Response(type, { headers: { 'Content-Type': type } });
    let cached = asset('text/html');
    const cache = {
      match: async () => cached?.clone(),
      delete: async () => {
        cached = undefined;
      },
      put: async (_request, response) => {
        cached = response;
      },
    };
    const calls = [];
    const dispatch = staticWorker({ open: async () => cache, match: cache.match }, async (input, init) => {
      assert.equal(input.url, request.url);
      calls.push(init?.cache);
      return asset(calls.length === 1 ? wrong : valid);
    });

    await dispatch(request);
    assert.equal(cached, undefined, 'evict the bad hit without caching the bad network response');
    assert.deepEqual(calls, ['no-store']);
    assert.equal(await (await dispatch(request)).text(), valid);
    assert.equal(await (await dispatch(request)).text(), valid);
    assert.deepEqual(calls, ['no-store', 'no-store'], 'a valid hit needs no network request');
  }
});

test('server memo coalesces in-flight calls at TTL zero and retries failed results', async () => {
  let calls = 0;
  let answer = deferred();
  const memo = createServerMemo({
    ttlMs: 0,
    max: 2,
    keyOf: (id) => id,
    load: () => {
      calls += 1;
      return answer.promise;
    },
  });
  const a = memo('same');
  assert.equal(memo('same'), a);
  assert.equal(calls, 1);
  answer.resolve(null);
  assert.equal(await a, null);
  answer = deferred();
  const b = memo('same');
  assert.equal(calls, 2);
  answer.resolve({ user: 'only this key' });
  await b;
  answer = deferred();
  const c = memo('same');
  assert.equal(calls, 3, 'TTL zero disables resolved caching');
  answer.resolve(null);
  await c;
});

test('accepted roster writes expire /about immediately, including a pending pre-edit read', async () => {
  invalidateTeamRoster();
  let revision = 1;
  let reads = 0;
  const late = deferred();
  env.setFetch(async (raw, init) => {
    if (new URL(raw).pathname === '/api/v1/team-members') {
      assert.equal(init.cache, 'no-store');
      reads++;
      if (revision === 3) return late.promise;
      return json({ revision, members: [{ role: 'title ' + revision }], total_pages: 1 });
    }
    return init.method === 'PUT' && revision === 1
      ? json({ error: { code: 'TEAM_CONFLICT' } }, { status: 409 })
      : json({ applied_revision: ++revision });
  });
  const write = (method) => {
    const path = method === 'POST' ? ['admin', 'team-members'] : ['admin', 'team-members', '47'];
    return v1[method](request('https://app.invalid/api/v1/' + path.join('/'), { method }), context(path));
  };
  const first = await readTeamMembers();
  assert.equal((await write('PUT')).status, 409);
  assert.equal(await readTeamMembers(), first);
  assert.equal(reads, 1);
  assert.equal((await write('POST')).status, 200);
  assert.equal((await readTeamMembers()).data[0].role, 'title 2');
  await write('PUT');
  const pending = readTeamMembers();
  await write('DELETE');
  const newest = await readTeamMembers();
  assert.equal(newest.revision, 4);
  late.resolve(json({ revision: 3, members: [{ role: 'old' }], total_pages: 1 }));
  assert.equal(await pending, null);
  assert.equal(await readTeamMembers(), newest);
  invalidateTeamRoster();
});

test('a roster seed cannot mix pages from different revisions', async () => {
  invalidateTeamRoster();
  env.setFetch(async (raw) =>
    json({ revision: Number(new URL(raw).searchParams.get('page')), total_pages: 2, members: [] }),
  );
  assert.equal(await readTeamMembers(), null);
});

test('a confirmed roster edit rejects old prefetches in this tab and propagates to other tabs', () => {
  const stop = catalogue.bindTeamRefresh(1);
  try {
    catalogue.teamMembers.seed({}, [{ role: 'old' }], Date.now());
    catalogue.teamRosterChanged(2);
    assert.equal(catalogue.teamMembers.peek({}).data, undefined);
    assert.equal(catalogue.acceptsTeamSeed(1), false);
    assert.equal(catalogue.acceptsTeamSeed(2), true);
    assert.equal(localStorage.getItem(LS_KEYS.teamRevision), '2');
    window.dispatchEvent({ type: 'storage', key: LS_KEYS.teamRevision, newValue: '3' });
    assert.equal(catalogue.acceptsTeamSeed(2), false);
    assert.equal(catalogue.acceptsTeamSeed(3), true);
    assert.equal(localStorage.getItem(LS_KEYS.teamRevision), '2', 'no rebroadcast');
  } finally {
    stop();
  }
});

test('SSR reads have bounded anonymous requests and keys partition public profile results', async () => {
  const observed = [];
  env.setFetch(async (url, init) => {
    const parsed = new URL(String(url));
    observed.push({ parsed, init });
    if (parsed.pathname === '/api/v1/team-members') return json({ revision: 1, members: [], total: 0, total_pages: 0 });
    const profile = /^\/api\/v1\/users\/([^/]+)$/.exec(parsed.pathname);
    if (profile) {
      return json({
        user: {
          id: Number(profile[1]),
          username: 'public',
          avatar: null,
          banner: null,
          role: 'user',
          bio: '',
          gender: '',
          race: '',
          experience: 0,
          level: 1,
          created_on: '2026-01-01T00:00:00Z',
          last_online: null,
          ip_location: '',
          visibility: { showUploads: true, showFaves: true, showPosts: true, showComments: true },
          badges: [],
          equipped_badges: [],
          upstream_identity: null,
        },
      });
    }
    return json({ total: 0, images: [] });
  });
  const [crafted, a, b, team, feed] = await Promise.all([
    readUserProfile('12&action=other'),
    readUserProfile('12'),
    readUserProfile('13'),
    readTeamMembers(),
    readHomeFeed('invalid|a|d|p|blocked', 'score&q=explicit'),
  ]);
  /* An id that cannot be a profile's is the route's not-found state, and is never sent. */
  assert.equal(crafted, 'missing');
  assert.equal(
    observed.some(({ parsed }) => parsed.pathname.includes('&') || parsed.pathname.includes('%26')),
    false,
  );
  assert.notEqual(a.key, b.key);
  assert.equal(a.data.id, 12);
  assert.equal(b.data.id, 13);
  assert.deepEqual(team.data, []);
  assert.deepEqual(feed.data.images, []);
  for (const { init } of observed) {
    assert.ok(init.signal instanceof AbortSignal);
    const headers = new Headers(init.headers);
    assert.equal(headers.has('authorization'), false);
    assert.equal(headers.has('cookie'), false);
  }
  const upstreamFeed = observed.find(({ parsed }) => parsed.pathname.endsWith('/search/images')).parsed;
  assert.equal(upstreamFeed.searchParams.get('sf'), 'created_at');
  assert.match(upstreamFeed.searchParams.get('q'), /-explicit/);
  assert.equal(upstreamFeed.searchParams.getAll('q').length, 1);
});

test('home SSR seeds bypass stale persistent responses while retaining bounded request coalescing', async (t) => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const reads = [];
  let pending = deferred();
  env.setFetch(async (url, init) => {
    const parsed = new URL(String(url));
    if (parsed.pathname === '/api/v1/filters/block-tags') return json(blockFiltersFixture());
    if (parsed.pathname === '/api/v1/image-blocklist') return json(publicBlacklistPage([]));
    reads.push({ parsed, init });
    // Next's stale-while-revalidate path returns an old payload immediately.
    // Only an uncached network read can truthfully receive a fresh seed timestamp.
    if (init.cache !== 'no-store') return json({ total: 1, images: [{ id: 1 }] });
    return pending.promise;
  });

  for (const [index, contentFilter] of ['safe', 'developer'].entries()) {
    const fp = `${contentFilter}|-|-|-|feed-freshness-regression`;
    const expectedId = 100 + index * 10;
    pending = deferred();
    const a = readHomeFeed(fp, 'created_at');
    const b = readHomeFeed(fp, 'created_at');
    await tick(env.frames);
    pending.resolve(json({ total: 1, images: [{ id: expectedId }] }));
    const first = await a;
    assert.deepEqual(
      first.data.images.map((image) => image.id),
      [expectedId],
      'an expired persistent answer must never become a newly dated SSR seed',
    );
    assert.equal(await b, first, 'concurrent renders share one network read');
    assert.equal(reads.length, index * 2 + 1);
    assert.equal(reads.at(-1).init.next?.revalidate, undefined);
    assert.equal(reads.at(-1).parsed.searchParams.get('filter_id'), contentFilter === 'developer' ? '56027' : null);

    now += 60_000;
    assert.equal(await readHomeFeed(fp, 'created_at'), first, 'prefetches reuse the bounded memo');
    assert.equal(reads.length, index * 2 + 1);
    now += 60_001;
    pending = deferred();
    const refresh = readHomeFeed(fp, 'created_at');
    await tick(env.frames);
    pending.resolve(json({ total: 1, images: [{ id: expectedId + 1 }] }));
    const next = await refresh;
    assert.deepEqual(
      next.data.images.map((image) => image.id),
      [expectedId + 1],
    );
    assert.ok(next.generatedAt > first.generatedAt);
    assert.equal(reads.length, index * 2 + 2);
  }
});

test('resource SSR seeding is isolated and inline route policy escapes script terminators', () => {
  const resource = defineResource({
    name: 'SSR-isolated',
    key: () => 'one',
    fetch: async () => 'client',
  });
  const browser = globalThis.window;
  delete globalThis.window;
  try {
    resource.seed({}, 'private SSR value', Date.now());
    assert.equal(resource.peek({}).data, undefined);
  } finally {
    globalThis.window = browser;
  }
  const policy = {
    api: 'third_party',
    thirdPartyUrl: '</script><script>window.stolen=true</script>',
  };
  const script = inlineRoutePolicyScript(policy);
  assert.equal(script.includes('</script>'), false);
  const result = { window: {} };
  vm.runInNewContext(script, result);
  assert.equal(result.window.stolen, undefined);
  assert.equal(result.window.__picponyRoutePolicy.thirdPartyUrl, policy.thirdPartyUrl);
});

test('the third-party line keeps the public query and an older policy refresh cannot win', async () => {
  env.setFetch(async (url) =>
    String(url).includes('/routing-policy')
      ? json({
          policy: {
            api_policy: 'third_party',
            third_party_url: 'https://third-party.invalid',
          },
          revision: 1,
        })
      : new Response('', { status: 503 }),
  );
  await route.refreshRoutePolicy();
  const target = new URL(
    route.buildApiLineUrl('https://derpibooru.org/api/v1/json/search/images?q=pony&page=2', 'third_party'),
  );
  assert.equal(target.href, 'https://third-party.invalid/api/v1/json/search/images?q=pony&page=2');
  const first = deferred();
  const second = deferred();
  let calls = 0;
  env.setFetch((url) =>
    !String(url).includes('/routing-policy')
      ? Promise.resolve(new Response('', { status: 503 }))
      : ++calls === 1
        ? first.promise
        : second.promise,
  );
  const old = route.refreshRoutePolicy();
  const latest = route.refreshRoutePolicy();
  second.resolve(
    json({
      policy: { api_policy: 'direct', third_party_url: null },
      revision: 3,
    }),
  );
  await latest;
  first.resolve(
    json({
      policy: { api_policy: 'picpony_api', third_party_url: null },
      revision: 2,
    }),
  );
  await old;
  assert.equal(route.apiPolicy(), 'direct');
});

test('a cancelled caller stops waiting for the shared policy without cancelling that policy', async () => {
  const incoming = deferred();
  const requests = [];
  env.setFetch((url) => {
    requests.push(url);
    return incoming.promise;
  });
  const policy = route.refreshRoutePolicy();
  const controller = new AbortController();
  const read = client.proxyFetch('https://derpibooru.org/api/v1/json/images/1', {
    signal: controller.signal,
  });
  controller.abort();
  await assert.rejects(read, { name: 'AbortError' });
  assert.deepEqual(requests, ['/api/v1/routing-policy'], 'rechecking the line does not reload search rules');
  incoming.resolve(
    json({
      policy: {
        api_policy: 'direct',
        third_party_url: null,
      },
      revision: 1,
    }),
  );
  await policy;
});

test('public block definitions read the backend’s five groups and affect every enabled filter', () => {
  const fixture = blockFiltersFixture();
  const flat = blockFilters.parseBlockFilters(fixture);
  assert.deepEqual(flat, blockFilters.DEFAULT_BLOCK_FILTERS);
  assert.deepEqual(
    blockFilters.parseBlockFilters({ ...fixture, filters: { ...fixture.filters, onlyPony: [] } }).onlyPony,
    [],
    'an empty group is an empty group',
  );
  const settings = {
    contentFilter: 'safe',
    banAnthro: true,
    banDiscomfort: true,
    onlyPony: true,
    hiddenTags: [],
  };
  const built = decodeURIComponent(query.buildSearchQueryFrom(settings, 'pony OR zebra', flat));
  assert.ok(built.startsWith('(pony OR zebra), '));
  assert.match(built, /-nightmare\\ fuel/);
  assert.match(built, /-morbidly\\ obese/);
  assert.match(built, /\(pony OR kirin OR griffon OR hippogriff OR changeling OR zebra\)/);
  const disabled = decodeURIComponent(
    query.buildSearchQueryFrom(
      {
        ...settings,
        contentFilter: 'developer',
        banAnthro: false,
        banDiscomfort: false,
        onlyPony: false,
      },
      undefined,
      flat,
    ),
  );
  assert.equal(disabled, '*');
  assert.equal(blockFilters.parseBlockFilters({ error: { code: 'DATABASE_UNAVAILABLE', message: 'x' } }), null);
  assert.equal(blockFilters.parseBlockFilters({ filters: { safe: [] } }), null, 'a group missing is not an answer');
});

test('rule installation changes resource keys and publishes settings once per semantic change', () => {
  const original = catalogue.browsingFingerprint();
  assert.equal(original, query.DEFAULT_BROWSING_FINGERPRINT);
  const changed = {
    ...blockFilters.DEFAULT_BLOCK_FILTERS,
    safe: [...blockFilters.DEFAULT_BLOCK_FILTERS.safe, 'new blocked tag'],
  };
  env.events.length = 0;
  blockFilters.installBlockFilters(changed);
  assert.notEqual(catalogue.browsingFingerprint(), original);
  assert.deepEqual(env.events, ['settings_updated']);
  blockFilters.installBlockFilters({ ...changed, safe: [...changed.safe].reverse() });
  assert.deepEqual(env.events, ['settings_updated']);
  const browser = globalThis.window;
  delete globalThis.window;
  try {
    blockFilters.installBlockFilters(changed);
    assert.equal(blockFilters.currentBlockFilters(), blockFilters.DEFAULT_BLOCK_FILTERS);
  } finally {
    globalThis.window = browser;
  }
});

test('SSR waits for public rules before querying pictures and produces the same key as the browser', async () => {
  clearBlockFiltersMemo();
  clearPublicBlacklistMemo();
  const rules = deferred();
  const fixture = blockFiltersFixture();
  fixture.tags.push({ id: 999, filter: 'safe', tag: 'freshly blocked' });
  fixture.filters.safe.push('freshly blocked');
  let ruleCalls = 0;
  let imageCalls = 0;
  env.setFetch(async (url, init) => {
    if (String(url).includes('/filters/block-tags')) {
      ruleCalls += 1;
      assert.deepEqual(init.next.tags, [BLOCK_FILTERS_CACHE_TAG]);
      return rules.promise;
    }
    if (String(url).includes('/image-blocklist')) return json(publicBlacklistPage([3898802, 193324]));
    imageCalls += 1;
    const target = new URL(String(url));
    assert.match(decodeURIComponent(target.searchParams.get('q') ?? ''), /-freshly\\ blocked/);
    /* The public blacklist is excluded in the query itself, on the server as in the browser. */
    assert.match(decodeURIComponent(target.searchParams.get('q') ?? ''), /-id:193324, -id:3898802/);
    return json({ total: 0, images: [] });
  });
  const feed = readHomeFeed('safe|-|d|-|', 'created_at');
  const sameRules = readBlockFilters();
  await tick(env.frames);
  assert.equal(ruleCalls, 1, 'layout and feed share their public definition request');
  assert.equal(imageCalls, 0);
  rules.resolve(json(fixture));
  const [seed, current] = await Promise.all([feed, sameRules]);
  assert.ok(seed, `feed seed missing; ruleCalls=${ruleCalls}, imageCalls=${imageCalls}`);
  blockFilters.installBlockFilters(current);
  blockFilters.installPublicBlacklist([193324, 3898802]);
  const fp = catalogue.browsingFingerprint();
  assert.equal(seed.fp, fp);
  assert.equal(seed.key, catalogue.homeFeed.keyOf({ page: 1, sort: 'created_at', fp }));
  assert.equal(imageCalls, 1);
});

test('failed public rules retain safe defaults and a failed policy read cannot discard valid rules', async () => {
  clearBlockFiltersMemo();
  env.setFetch(async () => new Response('<html>offline</html>', { status: 503 }));
  assert.equal(await readBlockFilters(), blockFilters.DEFAULT_BLOCK_FILTERS);
  /* The browser's read of the same definitions. */
  const { filters } = blockFiltersFixture();
  filters.safe.push('still loaded');
  env.setFetch(async (url) =>
    String(url).includes('/filters/block-tags')
      ? json({ tags: [], filters })
      : new Response('<html>broken policy</html>'),
  );
  const load = createTsLoader({ globals: { window: env.window, Event, fetch: globalThis.fetch } });
  await load('lib/route.ts').ensureRoutePolicy();
  assert.ok(load('lib/blockFilters.ts').currentBlockFilters().safe.includes('still loaded'));
});

test('only accepted block-tag mutations expire both Next tags and the process memo', async () => {
  let invalidations = 0;
  let memoClears = 0;
  let body = { tag: 'pony' };
  let status = 200;
  let blacklistInvalidations = 0;
  const dependencies = {
    'next/cache': {
      revalidateTag: (tag, profile) => {
        assert.equal(profile.expire, 0);
        if (tag === 'picpony-public-blacklist') {
          blacklistInvalidations += 1;
          return;
        }
        assert.equal(tag, BLOCK_FILTERS_CACHE_TAG);
        invalidations += 1;
      },
    },
    '@/lib/blockFilters.server': {
      BLOCK_FILTERS_CACHE_TAG,
      PUBLIC_BLACKLIST_CACHE_TAG: 'picpony-public-blacklist',
      clearBlockFiltersMemo: () => {
        memoClears += 1;
      },
      clearPublicBlacklistMemo: () => {},
    },
    '@/lib/constants': { COOKIE_KEYS, SITE_STATUS_CACHE_TAG: 'site-status' },
    '@/lib/upstream.server': { upstreamOrigin: () => 'https://picpony.top' },
    '@/lib/proxyHeaders': await import('@/lib/proxyHeaders.ts'),
    '@/lib/routeResponse.server': routeResponse,
  };
  const exports = loadTsModule('app/api/v1/[...path]/route.ts', {
    jsx: false,
    overrides: dependencies,
    globals: {
      fetch: async () => json(body, { status }),
    },
  });
  const refused = { error: { code: 'FORBIDDEN', message: 'no' } };
  for (const [method, path, answer, httpStatus, expected] of [
    ['POST', ['admin', 'filters', 'block-tags'], refused, 403, 0],
    ['POST', ['admin', 'filters', 'block-tags'], refused, 400, 0],
    ['GET', ['admin', 'filters', 'block-tags'], { tags: [] }, 200, 0],
    ['PATCH', ['admin', 'users', '5'], { user: {} }, 200, 0],
    ['POST', ['admin', 'filters', 'block-tags'], { tag: 'pony' }, 200, 1],
    ['DELETE', ['admin', 'filters', 'block-tags', '12'], null, 200, 2],
  ]) {
    body = answer;
    status = httpStatus;
    const response = await exports[method](
      request(`https://app.invalid/api/v1/${path.join('/')}`, { method }),
      context(path),
    );
    assert.deepEqual(await response.json(), answer, 'the original response body remains available');
    assert.equal(invalidations, expected);
    assert.equal(memoClears, expected);
  }
  body = null;
  status = 200;
  await exports.PUT(
    request('https://app.invalid/api/v1/admin/image-blocklist/9', { method: 'PUT' }),
    context(['admin', 'image-blocklist', '9']),
  );
  await exports.DELETE(
    request('https://app.invalid/api/v1/admin/image-blocklist/9', { method: 'DELETE' }),
    context(['admin', 'image-blocklist', '9']),
  );
  assert.equal(blacklistInvalidations, 2, 'an accepted blacklist edit expires the public blacklist');
  assert.equal(invalidations, 2, 'and leaves the filter definitions alone');
});

test('PonyGuard cookies only reach verification consumers; login keeps both private Set-Cookie headers', async () => {
  const cookie = 'picpony_challenge=challenge; picpony_device=device';
  const issued = [
    'auth_bind=binding; Path=/; HttpOnly; SameSite=Lax; Secure',
    'picpony_device=rotated; Path=/; HttpOnly; SameSite=Strict; Secure',
  ];
  let forwarded;
  env.setFetch(async (url, init) => {
    forwarded = init.headers.get('cookie');
    const response = json({}, { headers: { 'Cache-Control': 'public, max-age=60' } });
    if (String(url).endsWith('/auth/session')) for (const value of issued) response.headers.append('Set-Cookie', value);
    return response;
  });
  const post = (path) =>
    v1.POST(
      request(`https://app.invalid/api/v1/${path}`, { method: 'POST', headers: { Cookie: cookie } }),
      context(path.split('/')),
    );
  for (const path of ['auth/challenges', 'auth/challenges/token/verification', 'auth/session']) {
    const response = await post(path);
    assert.equal(forwarded, cookie);
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
    if (path === 'auth/session') assert.deepEqual(response.headers.getSetCookie(), issued);
  }
  for (const path of [
    'auth/registrations',
    'auth/password-resets',
    'auth/email-verifications/token/resends',
    'search/feedback',
  ]) {
    await post(path);
    assert.equal(forwarded, 'picpony_challenge=challenge');
  }
  const media = await v1.GET(
    request('https://app.invalid/api/v1/media/foo', { headers: { Cookie: cookie } }),
    context(['media', 'foo']),
  );
  assert.equal(forwarded, null);
  assert.equal(media.headers.get('Cache-Control'), 'public, max-age=60');
});

test('the /api/v1 proxy forwards only the cookies the backend reads', async () => {
  let forwarded;
  env.setFetch(async (_, init) => {
    forwarded = init.headers.get('cookie');
    return json({ user: {} });
  });
  const cookie = `${COOKIE_KEYS.browsing}=safe%7C-%7Cd%7C-%7Csolo; auth_bind=abc; ${COOKIE_KEYS.darkMode}=true; other=1`;
  await v1.GET(request('https://app.invalid/api/v1/me', { headers: { Cookie: cookie } }), context(['me']));
  assert.equal(forwarded, 'auth_bind=abc; other=1');
  await v1.GET(
    request('https://app.invalid/api/v1/me', {
      headers: { Cookie: `${COOKIE_KEYS.palette}=luna` },
    }),
    context(['me']),
  );
  assert.equal(forwarded, null, 'nothing is sent when only app cookies were present');
});

test('clearing server filters during an in-flight read cannot restore the old rule generation', async () => {
  clearBlockFiltersMemo();
  const old = deferred();
  const fresh = blockFiltersFixture();
  fresh.filters.safe.push('after write');
  let calls = 0;
  env.setFetch(async () => (++calls === 1 ? old.promise : json(fresh)));
  const pending = readBlockFilters();
  clearBlockFiltersMemo();
  old.resolve(json(blockFiltersFixture()));
  assert.ok((await pending).safe.includes('after write'));
  assert.equal(calls, 2);
});

test('OtherTab refreshes real statistics and saves text without changing maintenance mode', async () => {
  let state;
  let statusValue = { maintenanceMode: true, maintenanceMessage: 'old text' };
  let statusError;
  let statsError = 'statistics unavailable';
  const maintenanceWrites = [];
  let statsRefreshes = 0;
  let statusRefreshes = 0;
  const publishedStatus = [];
  let patched;
  const toasts = [];
  const element = (type, props) => ({ type, props: props ?? {} });
  const componentStub = (name) => ({ default: name });
  const dependencies = {
    react: {
      useState: () => [
        state ?? null,
        (value) => {
          state = value;
        },
      ],
    },
    'react/jsx-runtime': { jsx: element, jsxs: element, Fragment: 'Fragment' },
    '@/components/Toast': { showToast: (...args) => toasts.push(args) },
    '@/components/ToggleSwitch': componentStub('ToggleSwitch'),
    '@/components/Button': componentStub('Button'),
    '@/components/Card': componentStub('Card'),
    '@/components/SectionHeading': componentStub('SectionHeading'),
    '@/components/ErrorRetry': componentStub('ErrorRetry'),
    '@/components/Skeleton': componentStub('Skeleton'),
    '@/components/Input': { Textarea: 'Textarea' },
    '@/lib/icons': { ICON: {} },
    '@/lib/format': { formatCount: String, formatDateTime: String },
    '@/lib/siteStatus': {
      publishSavedSiteStatus: (value) => {
        publishedStatus.push(value);
      },
    },
    '@/lib/api/adminSiteTools': {
      collectSiteStats: async () => ({ images: 1, tags: 2, comments: 3 }),
    },
    'react-icons/md': {},
    '@/components/ConfirmDialog': {
      useConfirm: () => ({ confirmThen: (_a, _b, run) => run(), confirmDialog: null }),
    },
    '@/lib/api/admin': {
      /* The `/api/v1` adapters answer the backend's DTO and throw on a refusal. */
      adminToggleMaintenance: async (_token, values) => {
        maintenanceWrites.push(values);
        return {};
      },
    },
    './SectionHeader': componentStub('SectionHeader'),
    './RefreshButton': componentStub('RefreshButton'),
    './sharedQueries': {
      siteStatusQuery: {
        name: 'site-status',
        write: (_token, value) => {
          patched = typeof value === 'function' ? value(statusValue) : value;
          statusValue = patched;
        },
      },
    },
    './queries': {
      defineAdminQuery: (name) => ({ name, write: () => {} }),
      adminData: (_, value) => value,
      retryError: (title, message) => ({
        title,
        message: message && message !== title ? message : undefined,
      }),
      useAdminQuery: (resource) =>
        resource.name === 'site-status'
          ? {
              data: statusValue,
              error: statusError,
              loading: false,
              refreshing: false,
              retryable: true,
              refresh: () => {
                assert.ok(patched, 'the accepted write must be patched before refresh');
                statusRefreshes += 1;
              },
            }
          : {
              data: undefined,
              error: statsError,
              loading: false,
              refreshing: false,
              retryable: true,
              refresh: () => {
                statsRefreshes += 1;
              },
            },
    },
    './useAdminMutation': {
      useAdminMutation: () => ({
        busy: false,
        run: async (requestFn, success, _failure, options) => {
          let data;
          try {
            data = (await requestFn(() => true)) ?? {};
          } catch {
            return;
          }
          options?.onCommitted?.(data);
          success(data);
        },
      }),
    },
  };
  const exports = loadTsModule('components/admin/OtherTab.tsx', { overrides: dependencies });
  /* Every prop that can hold an element — `children`, a heading's `actions`. */
  function find(node, check) {
    if (Array.isArray(node)) return node.flatMap((child) => find(child, check));
    if (!node || typeof node !== 'object') return [];
    return [...(check(node) ? [node] : []), ...Object.values(node.props ?? {}).flatMap((value) => find(value, check))];
  }
  let tree = exports.default({ token: 'fake' });
  const switches = find(tree, (node) => node.type === 'ToggleSwitch');
  assert.equal(switches.length, 1);
  assert.ok(
    switches.every((node) => node.props.disabled === false),
    'statistics failure cannot disable loaded status controls',
  );
  assert.ok(!JSON.stringify(tree).includes('翻译队列'));
  const textarea = find(tree, (node) => node.type === 'Textarea')[0];
  textarea.props.onChange({ target: { value: 'saved independently' } });
  tree = exports.default({ token: 'fake' });
  const save = find(tree, (node) => node.type === 'Button' && node.props.children === '保存提示文字')[0];
  save.props.onClick();
  for (let i = 0; i < 6; i++) await flush();
  assert.equal(maintenanceWrites.length, 1);
  assert.equal(maintenanceWrites[0].maintenance_mode, true);
  assert.equal(maintenanceWrites[0].maintenance_message, 'saved independently');
  assert.equal(patched.maintenanceMessage, 'saved independently');
  assert.equal(publishedStatus.length, 1);
  assert.equal(publishedStatus[0].maintenance, true);
  assert.equal(statusRefreshes, 1);
  assert.equal(toasts.at(-1)[0], '已保存维护提示');
  statsError = undefined;
  tree = exports.default({ token: 'fake' });
  const refresh = find(tree, (node) => node.type === 'RefreshButton' && node.props.label === '刷新统计')[0];
  refresh.props.onClick();
  assert.equal(statsRefreshes, 1);
  statusValue = undefined;
  statusError = 'not loaded';
  tree = exports.default({ token: 'fake' });
  assert.equal(
    find(tree, (node) => node.type === 'ToggleSwitch').length,
    0,
    'an unknown site state shows no switch at all — never a default value that later flips',
  );
  assert.equal(find(tree, (node) => node.type === 'Button' && node.props.children === '保存提示文字').length, 0);
});

/* Review P1-F17: a typed tag search is literal, a long count list is batched, and an existing
   glossary entry past the fuzzy search's first page is still found. */
test('tag search escapes query syntax, tag counts batch past 50, and glossary existence uses a single indexed read', async () => {
  const seen = [];
  env.setFetch(async (input) => {
    const url = String(input instanceof Request ? input.url : input);
    seen.push(url);
    if (url.includes('/api/v1/editor/dictionary/tags/exact')) {
      const name = new URL(url, 'https://app.invalid').searchParams.get('name');
      return json({ tag: name === 'pony' ? { en: 'Pony', id: 4, revision: 0 } : null });
    }
    if (url.includes('search/tags')) {
      const inner = url.includes('url=') ? new URL(url, 'https://app.invalid').searchParams.get('url') : url;
      const q = new URL(inner).searchParams.get('q') ?? '';
      const names = [...q.matchAll(/name:(\S+)/g)].map((m) => m[1].replace(/\\(.)/g, '$1'));
      return json({ tags: names.map((name) => ({ name, images: 1 })), total: names.length });
    }
    return json({});
  });
  await derpi.searchDerpiTags('oc (pony) artist:foo');
  const search = seen.find((url) => url.includes('search/tags'));
  const inner = search.includes('url=') ? new URL(search, 'https://app.invalid').searchParams.get('url') : search;
  assert.equal(new URL(inner).searchParams.get('q'), 'name:*oc* *\\(pony\\)* *artist\\:foo*');

  seen.length = 0;
  const many = Array.from({ length: 120 }, (_, i) => `tag${i}`);
  const counts = await derpi.getDerpiTagCounts(many);
  assert.equal(seen.filter((url) => url.includes('search/tags')).length, 3, '120 names are three requests of ≤ 50');
  assert.equal(Object.keys(counts).length, 120, 'no name past the 50th is lost');

  seen.length = 0;
  assert.equal(
    await admin.checkTagExists('fixture', 'pony'),
    true,
    'the exact entry is found independently of page rank',
  );
  assert.equal(seen.filter((url) => url.includes('/api/v1/editor/dictionary/tags/exact')).length, 1);
  seen.length = 0;
  assert.equal(await admin.checkTagExists('fixture', 'absent'), false);
  assert.equal(
    seen.filter((url) => url.includes('/api/v1/editor/dictionary/tags/exact')).length,
    1,
    'one indexed read confirms absence',
  );
});

test('P2-F7: one parser for the upstream origin, failing loudly on a malformed override', () => {
  assert.equal(parseUpstreamOrigin(undefined), DEFAULT_UPSTREAM_ORIGIN);
  assert.equal(parseUpstreamOrigin('  '), DEFAULT_UPSTREAM_ORIGIN);
  assert.equal(parseUpstreamOrigin('http://127.0.0.1:4100/'), 'http://127.0.0.1:4100');
  assert.equal(parseUpstreamOrigin('https://staging.picpony.top'), 'https://staging.picpony.top');
  for (const bad of [
    'picpony.top',
    'ftp://x.test',
    'https://x.test/api/v1',
    'https://u:p@x.test',
    'https://x.test?a=1',
  ]) {
    assert.throws(() => parseUpstreamOrigin(bad), /PICPONY_UPSTREAM_ORIGIN/, bad);
  }
  /* No reader keeps a private copy of the override, or of its default. */
  const readers = [
    /* `app/s/[id]/route.ts` redirects a short link to the backend's preview page on its origin. */
    'app/api/v1/[...path]/route.ts',
    'app/api/search/[...path]/route.ts',
    'app/s/[id]/route.ts',
    'app/search/semantic.server.ts',
    'lib/blockFilters.server.ts',
    'lib/bootstrap.server.ts',
    'lib/detail.server.ts',
    'lib/forum.server.ts',
    'lib/profile.server.ts',
    'lib/stats.server.ts',
    'lib/team.server.ts',
  ];
  for (const file of readers) {
    const source = readRepoFile(file);
    assert.doesNotMatch(source, /process\.env\.PICPONY_UPSTREAM_ORIGIN/, file);
    assert.match(source, /upstreamOrigin\(\)/, file);
  }
});

test('P1-F11: a limiter per client address (last validated XFF hop) with Retry-After and SANDBOX_HEADERS', () => {
  let now = 1_000;
  const take = createRateLimiter({ limit: 3, windowMs: 10_000 }, () => now);
  assert.deepEqual([take('a'), take('a'), take('a')], [0, 0, 0]);
  assert.equal(take('a'), 10);
  assert.equal(take('b'), 0, 'another address has its own window');
  now += 9_500;
  assert.equal(take('a'), 1);
  now += 500;
  assert.equal(take('a'), 0, 'a new window');
  assert.equal(clientAddress(new Headers({ 'x-real-ip': '203.0.113.9', 'x-forwarded-for': '1.1.1.1' })), '203.0.113.9');
  /* Last validated hop wins so a client-spoofed leftmost X-Forwarded-For cannot mint fresh rate-limit buckets. */
  assert.equal(clientAddress(new Headers({ 'x-forwarded-for': '198.51.100.7, 10.0.0.1' })), '10.0.0.1');
  assert.equal(clientAddress(new Headers({ 'x-forwarded-for': 'spoofed, 198.51.100.7, not-an-ip' })), '198.51.100.7');
  assert.equal(
    clientAddress(new Headers({ 'x-real-ip': 'invalid', 'x-forwarded-for': '2001:db8::1, 203.0.113.42' })),
    '203.0.113.42',
  );
  assert.equal(clientAddress(new Headers()), 'local');
  const answer = rateLimited(7);
  assert.equal(answer.status, 429);
  assert.equal(answer.headers.get('retry-after'), '7');
  for (const [key, value] of Object.entries(SANDBOX_HEADERS)) {
    assert.equal(answer.headers.get(key), value, `rateLimited 429 ${key}`);
  }
});

test('/api/relay answers 429 with SANDBOX_HEADERS past its ceiling, before any upstream call', async () => {
  let upstreamCalls = 0;
  env.setFetch(async () => {
    upstreamCalls += 1;
    return json({ images: [] });
  });
  const relayCall = () => {
    const url =
      'https://app.invalid/api/relay?url=' +
      encodeURIComponent('https://derpibooru.org/api/v1/json/search/images?q=safe');
    return relay.GET(request(url, { headers: { 'x-real-ip': '192.0.2.50' } }));
  };
  for (let i = 0; i < 600; i += 1) assert.equal((await relayCall()).status, 200);
  const limited = await relayCall();
  assert.equal(limited.status, 429);
  assert.equal(upstreamCalls, 600);
  for (const [key, value] of Object.entries(SANDBOX_HEADERS)) {
    assert.equal(limited.headers.get(key), value, `/api/relay 429 ${key}`);
  }
});

test('proxy hops share one set of header rules', () => {
  const upstream = new Headers({
    connection: 'x-secret, keep-alive',
    'x-secret': '1',
    'content-type': 'application/json',
    server: 'nginx',
    'content-encoding': 'gzip',
    'set-cookie': 'a=b',
    vary: 'Origin',
  });
  const out = forwardableResponseHeaders(upstream, new Set(['vary']));
  assert.deepEqual([...out.keys()], ['content-type']);
  for (const file of ['app/api/v1/[...path]/route.ts', 'app/api/relay/route.ts', 'app/api/search/[...path]/route.ts']) {
    const text = readRepoFile(file);
    assert.match(text, /forwardableResponseHeaders/, file);
    assert.doesNotMatch(text, /const SKIP_RESPONSE_HEADERS/, file);
  }
});

test('short links at /s/[id] redirect valid GET/HEAD requests with full SANDBOX_HEADERS and reject invalid ids or POST', async () => {
  const shareCtx = (id) => ({ params: Promise.resolve({ id }) });
  assert.equal(shareRoute.dynamic, 'force-dynamic');

  for (const id of ['AbCdEfGhIjKlMnOpQrStUvWx', 'a'.repeat(16), 'A_b-1234'.repeat(8)]) {
    const expectedLocation = new URL(`/api/v1/share-links/${encodeURIComponent(id)}/page`, upstreamOrigin()).href;
    for (const [method, handler] of [
      ['GET', shareRoute.GET],
      ['HEAD', shareRoute.HEAD],
    ]) {
      const res = await handler(request(`https://app.invalid/s/${id}`, { method }), shareCtx(id));
      assert.equal(res.status, 302, `${method} ${id}`);
      assert.equal(res.headers.get('location'), expectedLocation, `${method} ${id}`);
      for (const [key, value] of Object.entries(SANDBOX_HEADERS)) {
        assert.equal(res.headers.get(key), value, `${method} ${id} ${key}`);
      }
      assert.equal(await res.text(), '', `${method} ${id} has no body`);
    }
  }

  for (const bad of [
    '',
    'short',
    'a'.repeat(15),
    'a'.repeat(65),
    'AbCdEfGhIjKlMnOp!',
    '../etc/passwd0000',
    'a/b/c/d/e/f/g/h/i',
  ]) {
    for (const [method, handler] of [
      ['GET', shareRoute.GET],
      ['HEAD', shareRoute.HEAD],
    ]) {
      const res = await handler(request(`https://app.invalid/s/${encodeURIComponent(bad)}`, { method }), shareCtx(bad));
      assert.equal(res.status, 404, `${method} ${JSON.stringify(bad)}`);
      assert.equal(res.headers.get('location'), null, `${method} ${JSON.stringify(bad)}`);
      for (const [key, value] of Object.entries(SANDBOX_HEADERS)) {
        assert.equal(res.headers.get(key), value, `${method} ${JSON.stringify(bad)} ${key}`);
      }
      assert.deepEqual(await res.json(), { error: { code: 'SHARE_LINK_NOT_FOUND', message: '分享链接无效' } });
    }
  }

  const validId = 'AbCdEfGhIjKlMnOpQrStUvWx';
  const postRes = await shareRoute.POST(
    request(`https://app.invalid/s/${validId}`, { method: 'POST' }),
    shareCtx(validId),
  );
  assert.equal(postRes.status, 404);
  assert.equal(postRes.headers.get('location'), null);
  for (const [key, value] of Object.entries(SANDBOX_HEADERS)) {
    assert.equal(postRes.headers.get(key), value, `POST /s/[id] ${key}`);
  }
  assert.deepEqual(await postRes.json(), { error: { code: 'SHARE_LINK_NOT_FOUND', message: '分享链接无效' } });
});

test('/api/search/* allowlists only upload-search and reverse-search, strips credentials and response banners, buffers JSON and rate-limits', async () => {
  assert.equal(searchRoute.dynamic, 'force-dynamic');
  let upstreamCalls = 0;
  const observed = [];
  env.setFetch(async (url, init) => {
    upstreamCalls += 1;
    observed.push({ url: String(url), init });
    return json(
      { images: [{ id: 1 }], total: 1 },
      {
        headers: {
          Server: 'openresty',
          'X-Powered-By': 'Express',
          'Set-Cookie': 'sid=bad',
          'Access-Control-Allow-Origin': '*',
          Vary: 'Origin',
        },
      },
    );
  });

  /* Anything outside the two exact POST endpoints answers 404 before rate limiting or upstream calls. */
  for (const disallowed of [
    [],
    ['api'],
    ['api', 'other'],
    ['api', 'upload-search', 'extra'],
    ['admin', 'status'],
    ['..', 'v1', 'me'],
  ]) {
    const res = await searchRoute.POST(
      request(`https://app.invalid/api/search/${disallowed.join('/')}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-real-ip': '192.0.2.60' },
        body: '{}',
      }),
      context(disallowed),
    );
    assert.equal(res.status, 404, disallowed.join('/'));
    assert.equal((await res.json()).error.code, 'NOT_FOUND');
    for (const [key, value] of Object.entries(SANDBOX_HEADERS)) {
      assert.equal(res.headers.get(key), value, `search 404 ${key}`);
    }
  }
  assert.equal(upstreamCalls, 0);

  /* Reverse-search: buffers JSON as ArrayBuffer, strips Cookie/Authorization/X-CSRF-Token, strips upstream banners/Set-Cookie. */
  const payload = JSON.stringify({ targetImageUrl: 'https://derpicdn.net/img/1/small.png', distance: 10 });
  const reverseRes = await searchRoute.POST(
    request('https://app.invalid/api/search/api/reverse-search', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: 'auth_bind=secret',
        authorization: 'Bearer secret-token',
        'x-csrf-token': 'csrf-secret',
        'x-real-ip': '192.0.2.61',
      },
      body: payload,
    }),
    context(['api', 'reverse-search']),
  );
  assert.equal(reverseRes.status, 200);
  assert.equal(observed[0].url, `${upstreamOrigin()}/search-api/api/reverse-search`);
  assert.equal(Object.prototype.toString.call(observed[0].init.body), '[object ArrayBuffer]');
  assert.equal(new TextDecoder().decode(observed[0].init.body), payload);
  for (const forbidden of ['cookie', 'authorization', 'x-csrf-token']) {
    assert.equal(observed[0].init.headers.has(forbidden), false, `request stripped ${forbidden}`);
  }
  assert.equal(observed[0].init.headers.get('x-real-ip'), '192.0.2.61');
  for (const stripped of ['server', 'x-powered-by', 'set-cookie', 'access-control-allow-origin', 'vary']) {
    assert.equal(reverseRes.headers.has(stripped), false, `response stripped ${stripped}`);
  }
  for (const [key, value] of Object.entries(SANDBOX_HEADERS)) {
    assert.equal(reverseRes.headers.get(key), value, `reverse-search 200 ${key}`);
  }

  /* Upload-search: accepts multipart/form-data, strips request credentials, rejects wrong media type (415) and oversize (413). */
  const wrongType = await searchRoute.POST(
    request('https://app.invalid/api/search/api/upload-search', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-real-ip': '192.0.2.62' },
      body: '{}',
    }),
    context(['api', 'upload-search']),
  );
  assert.equal(wrongType.status, 415);
  for (const [key, value] of Object.entries(SANDBOX_HEADERS)) {
    assert.equal(wrongType.headers.get(key), value, `upload-search 415 ${key}`);
  }

  const tooLarge = await searchRoute.POST(
    request('https://app.invalid/api/search/api/reverse-search', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': String(64 * 1024 + 1),
        'x-real-ip': '192.0.2.62',
      },
      body: '{}',
    }),
    context(['api', 'reverse-search']),
  );
  assert.equal(tooLarge.status, 413);
  assert.equal((await tooLarge.json()).error.code, 'BODY_TOO_LARGE');

  const formBody = '--b\r\nContent-Disposition: form-data; name="image"; filename="a.png"\r\n\r\nPNG\r\n--b--\r\n';
  const uploadRes = await searchRoute.POST(
    request('https://app.invalid/api/search/api/upload-search', {
      method: 'POST',
      headers: {
        'content-type': 'multipart/form-data; boundary=b',
        'content-length': String(formBody.length),
        cookie: 'auth_bind=secret',
        authorization: 'Bearer secret',
        'x-csrf-token': 'secret',
        'x-real-ip': '192.0.2.62',
      },
      body: formBody,
    }),
    context(['api', 'upload-search']),
  );
  assert.equal(uploadRes.status, 200);
  const uploadCall = observed.at(-1);
  assert.equal(uploadCall.url, `${upstreamOrigin()}/search-api/api/upload-search`);
  assert.equal(uploadCall.init.headers.get('content-length'), String(formBody.length));
  for (const forbidden of ['cookie', 'authorization', 'x-csrf-token']) {
    assert.equal(uploadCall.init.headers.has(forbidden), false, `upload-search stripped ${forbidden}`);
  }

  /* Upstream redirect and non-JSON responses are turned into safe sandboxed JSON errors. */
  env.setFetch(async () => new Response(null, { status: 302, headers: { Location: 'https://evil.invalid' } }));
  const redirRes = await searchRoute.POST(
    request('https://app.invalid/api/search/api/reverse-search', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-real-ip': '192.0.2.63' },
      body: payload,
    }),
    context(['api', 'reverse-search']),
  );
  assert.equal(redirRes.status, 502);
  assert.equal((await redirRes.json()).error.code, 'SEARCH_REDIRECT');
  for (const [key, value] of Object.entries(SANDBOX_HEADERS)) {
    assert.equal(redirRes.headers.get(key), value, `search redirect 502 ${key}`);
  }

  env.setFetch(async () => new Response('<html>err</html>', { status: 200, headers: { 'content-type': 'text/html' } }));
  const htmlRes = await searchRoute.POST(
    request('https://app.invalid/api/search/api/reverse-search', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-real-ip': '192.0.2.63' },
      body: payload,
    }),
    context(['api', 'reverse-search']),
  );
  assert.equal(htmlRes.status, 502);
  assert.equal((await htmlRes.json()).error.code, 'INVALID_UPSTREAM_RESPONSE');

  /* Rate limit: 60 req/60s per client address -> 61st answers 429 before any upstream call. */
  let rateCalls = 0;
  env.setFetch(async () => {
    rateCalls += 1;
    return json({ images: [], total: 0 });
  });
  const hit = () =>
    searchRoute.POST(
      request('https://app.invalid/api/search/api/reverse-search', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-real-ip': '192.0.2.64' },
        body: payload,
      }),
      context(['api', 'reverse-search']),
    );
  for (let i = 0; i < 60; i += 1) assert.equal((await hit()).status, 200);
  const limited = await hit();
  assert.equal(limited.status, 429);
  assert.equal(rateCalls, 60);
  for (const [key, value] of Object.entries(SANDBOX_HEADERS)) {
    assert.equal(limited.headers.get(key), value, `/api/search 429 ${key}`);
  }
});

test('route handlers emit full SANDBOX_HEADERS (nosniff, SANDBOX_CSP, X-Robots-Tag, private no-store)', async () => {
  env.setFetch(async () => json({ ok: true }));
  const v1Ok = await v1.GET(request('https://app.invalid/api/v1/me'), context(['me']));
  const v1Bad = await v1.GET(request('https://app.invalid/api/v1/bad'), context(['..']));
  const relayOk = await relay.GET(
    request('https://app.invalid/api/relay?url=https%3A%2F%2Fderpibooru.org%2Fapi%2Fv1%2Fjson%2Fimages', {
      headers: { 'x-real-ip': '192.0.2.70' },
    }),
  );
  const searchOk = await searchRoute.POST(
    request('https://app.invalid/api/search/api/reverse-search', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-real-ip': '192.0.2.72' },
      body: JSON.stringify({ targetImageUrl: 'https://derpicdn.net/img/1/small.png', distance: 10 }),
    }),
    context(['api', 'reverse-search']),
  );
  const shareOk = await shareRoute.GET(request('https://app.invalid/s/AbCdEfGhIjKlMnOpQrStUvWx'), {
    params: Promise.resolve({ id: 'AbCdEfGhIjKlMnOpQrStUvWx' }),
  });
  const limited = rateLimited(10);

  for (const [label, res] of [
    ['/api/v1 200', v1Ok],
    ['/api/v1 400', v1Bad],
    ['/api/relay 200', relayOk],
    ['/api/search 200', searchOk],
    ['/s/[id] 302', shareOk],
    ['rateLimited 429', limited],
  ]) {
    assert.equal(res.headers.get('cache-control'), 'private, no-store', `${label} Cache-Control`);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff', `${label} X-Content-Type-Options`);
    assert.equal(res.headers.get('content-security-policy'), SANDBOX_CSP, `${label} Content-Security-Policy`);
    assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow', `${label} X-Robots-Tag`);
  }
});

test('next.config.ts hardens /_next/image and removes the raw /search-api rewrite; robots.ts blocks internal surfaces while allowing share previews', () => {
  const images = structuredClone(nextConfig.images);
  assert.deepEqual(images.localPatterns, [{ pathname: '/api/v1/media/**', search: '' }]);
  assert.equal(images.maximumRedirects, 0);
  assert.equal(images.maximumResponseBody, 15_000_000);
  assert.deepEqual(images.qualities, [82]);
  assert.deepEqual(images.imageSizes, [64, 128, 256, 384]);
  assert.deepEqual(images.deviceSizes, [640, 960, 1280, 1920]);
  assert.ok(images.deviceSizes.every((size) => size <= 1920));
  assert.equal(nextConfig.rewrites, undefined, 'no raw /search-api rewrite remains');

  const robotRules = robots();
  assert.equal(robotRules.rules.userAgent, '*');
  assert.deepEqual(robotRules.rules.allow, ['/', '/s/', '/api/v1/share-links/']);
  assert.equal(robotRules.rules.disallow.includes('/s/'), false, '/s/ stays crawlable for share-link previews');
  assert.deepEqual(robotRules.rules.disallow, [
    '/_next/image',
    '/api/',
    '/admin',
    '/perf',
    '/settings',
    '/messages',
    '/claim-badge',
    '/favorites/privacy/',
  ]);
});

test('service worker bypasses /api/* and /s/* completely, including navigations and mixed case', () => {
  const handlers = new Map();
  vm.runInNewContext(readRepoFile('public/sw.js'), {
    URL,
    Response,
    self: {
      location: new URL('https://app.invalid/sw.js?v=test'),
      addEventListener: (name, handler) => handlers.set(name, handler),
    },
    caches: {
      match: async () => undefined,
      open: async () => ({ match: async () => undefined, put: async () => {}, keys: async () => [] }),
    },
    fetch: async () => new Response('ok'),
  });
  const onFetch = handlers.get('fetch');
  for (const path of [
    '/api',
    '/api/v1/me',
    '/API/V1/me',
    '/api/relay?url=x',
    '/api/search/api/upload-search',
    '/s',
    '/s/AbCdEfGhIjKlMnOpQrStUvWx',
    '/S/AbCdEfGhIjKlMnOpQrStUvWx',
  ]) {
    let intercepted = false;
    onFetch({
      request: {
        method: 'GET',
        mode: 'navigate',
        url: `https://app.invalid${path}`,
        headers: new Headers(),
      },
      respondWith: () => {
        intercepted = true;
      },
      waitUntil: () => {},
    });
    assert.equal(intercepted, false, `SW must bypass ${path}`);
  }
});

/**
 * Data-layer guards, with no live service: the route policy's bounded wait, API line resolution
 * and unknown-policy handling, the SSR feed’s backoff and its two unseeded feeds, the browsing
 * cookie's unmirrorable marker, a failed policy read keeping the public rules, blocked-storage
 * sign-in, Escape inside a field, canonical Derpibooru URLs, and anonymous gallery routing.
 */
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import vm from 'node:vm';
import { blockFiltersFixture, publicBlacklistPage } from '../../scripts/lib/fixtures.mjs';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { deferred, flush, installBrowserEnv } from '../helpers/env.mjs';
import { installNextStubs } from '../helpers/nextStubs.mjs';
import { createTsLoader } from '../helpers/vmLoader.mjs';

requireTypeStripping('dataLayer.test');
installNextStubs();

/* No inline policy: the first test is the document that arrived without one. */
const env = installBrowserEnv({ galleryState: true });

/* Just enough of the element hierarchy for `isEditableTarget`'s `instanceof` tests. */
class FakeElement {
  constructor(props = {}) {
    Object.assign(this, props);
  }
}
class FakeInput extends FakeElement {}
class FakeTextArea extends FakeElement {}
class FakeSelect extends FakeElement {}
env.defineGlobal('HTMLElement', FakeElement);
env.defineGlobal('HTMLInputElement', FakeInput);
env.defineGlobal('HTMLTextAreaElement', FakeTextArea);
env.defineGlobal('HTMLSelectElement', FakeSelect);

const route = await import('@/lib/route.ts');
const hooks = await import('@/lib/hooks.ts');
const catalogue = await import('@/lib/resources.ts');
const { readHomeFeed } = await import('@/lib/feed.server.ts');
const { readSiteBootstrap } = await import('@/lib/bootstrap.server.ts');
const { inlineRoutePolicyScript } = await import('@/lib/route.server.ts');
const { clearBlockFiltersMemo, clearPublicBlacklistMemo } = await import('@/lib/blockFilters.server.ts');
const { COOKIE_KEYS, LS_KEYS } = await import('@/lib/constants.ts');
const { UNMIRRORABLE_FINGERPRINT } = await import('@/lib/searchQuery.ts');

const json = (data, init) => Response.json(data, init);

beforeEach(() => {
  env.reset();
  globalThis.localStorage = env.localStorage;
  route.syncLinePrefs();
});
after(() => {
  env.restore();
});

test('a request waits at most 2s for a policy the document did not carry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const asked = [];
  env.setFetch((url) => {
    asked.push(new URL(String(url), 'https://app.invalid').pathname);
    return new Promise(() => {});
  });
  let settled = false;
  void route.ensureRoutePolicy().then(() => {
    settled = true;
  });
  await flush();
  assert.deepEqual(asked.sort(), ['/api/v1/filters/block-tags', '/api/v1/image-blocklist', '/api/v1/routing-policy']);
  t.mock.timers.tick(1_999);
  await flush();
  assert.equal(settled, false, 'the policy read is still allowed to land');
  t.mock.timers.tick(1);
  await flush();
  assert.equal(settled, true, 'past 2s the request goes out on the defaults');
  assert.equal(route.apiPolicy(), 'auto');
});

test('a slow blocklist cannot mask a forced line and a slow refresh cannot hold gallery requests', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const policy = deferred();
  let reads = 0;
  const load = createTsLoader({
    globals: {
      window: env.window,
      Event,
      fetch: (url) => {
        if (!url.endsWith('/routing-policy')) return new Promise(() => {});
        return ++reads === 1
          ? json({ policy: { api_policy: 'direct', force_media_acceleration: true, forced_media_method: 'relay' } })
          : policy.promise;
      },
    },
  });
  const lines = load('lib/route.ts');
  const cold = lines.ensureRoutePolicy();
  await flush();
  t.mock.timers.tick(2_000);
  await cold;
  assert.equal(lines.resolveApiLine(), 'direct');
  assert.equal(lines.isMediaForced(), true);
  assert.equal(lines.forcedMediaMethod(), 'relay');
  let updates = 0;
  lines.subscribeRouteState(() => updates++);
  const refresh = lines.refreshRoutePolicy();
  const normal = lines.ensureRoutePolicy();
  t.mock.timers.tick(2_000);
  await normal;
  assert.equal(lines.resolveApiLine(), 'direct');
  assert.equal(lines.forcedMediaMethod(), 'relay');
  policy.resolve(json({ policy: { api_policy: 'picpony_api' } }));
  await refresh;
  assert.equal(lines.resolveApiLine(), 'picpony_api');
  assert.equal(lines.forcedMediaMethod(), null);
  assert.equal(updates, 1);
});

test('only a valid, active media pin survives a refresh, and an older refresh cannot undo a save', async () => {
  const win = {
    ...env.window,
    __picponyRoutePolicy: { api: 'auto', forceMediaAcceleration: true, forcedMediaMethod: 'invalid' },
  };
  const requests = [];
  let response;
  const load = createTsLoader({
    globals: {
      window: win,
      fetch(url) {
        requests.push(url);
        return response;
      },
    },
  });
  const lines = load('lib/route.ts');
  assert.equal(lines.forcedMediaMethod(), null);
  await lines.ensureRoutePolicy();
  assert.equal(lines.forcedMediaMethod(), null);
  assert.deepEqual(requests, []);
  for (const [forced, method, expected] of [
    [true, 'worker', 'worker'],
    [true, 'relay', 'relay'],
    [true, 'invalid', null],
    [true, null, null],
    [false, 'worker', null],
  ]) {
    response = json({ policy: { api_policy: 'auto', force_media_acceleration: forced, forced_media_method: method } });
    await lines.refreshRoutePolicy();
    assert.equal(lines.isMediaForced(), forced);
    assert.equal(lines.forcedMediaMethod(), expected);
  }
  const older = deferred();
  response = older.promise;
  const pending = lines.refreshRoutePolicy();
  lines.applySavedRoutePolicy({ global_force_media_acceleration: true, global_forced_media_method: 'relay' });
  older.resolve(
    json({ policy: { api_policy: 'auto', force_media_acceleration: true, forced_media_method: 'worker' } }),
  );
  await pending;
  assert.equal(lines.forcedMediaMethod(), 'relay');
  assert.deepEqual(requests, Array(6).fill('/api/v1/routing-policy'));
});

test('auto follows the relay preference, and unknown policies fall back to auto', (t) => {
  t.after(() => route.applySavedRoutePolicy({ global_api_route_policy: 'auto' }));
  env.values.set(LS_KEYS.useApiRelay, 'true');
  assert.equal(route.resolveApiLine(), 'picpony_api');
  env.values.set(LS_KEYS.useApiRelay, 'false');
  assert.equal(route.resolveApiLine(), 'direct');

  route.applySavedRoutePolicy({ global_api_route_policy: 'unknown' });
  assert.equal(route.apiPolicy(), 'auto');
  assert.equal(route.resolveApiLine(), 'direct');

  /* Forced lines override the local switch. */
  route.applySavedRoutePolicy({ global_api_route_policy: 'picpony_api' });
  assert.equal(route.resolveApiLine(), 'picpony_api');
  route.applySavedRoutePolicy({
    global_api_route_policy: 'third_party',
    global_api_third_party_url: 'https://mirror.example',
  });
  assert.equal(route.resolveApiLine(), 'third_party');
});

test('the SSR feed seeds nothing it must not share and backs off the upstream after a 429', async (t) => {
  clearBlockFiltersMemo();
  clearPublicBlacklistMemo();
  let now = 5_000_000;
  t.mock.method(Date, 'now', () => now);
  const reads = [];
  let answer = () => new Response('', { status: 429, headers: { 'retry-after': '30' } });
  env.setFetch(async (url) => {
    const parsed = new URL(String(url));
    if (String(url).includes('/api/v1/filters/block-tags')) return json(blockFiltersFixture());
    if (String(url).includes('/api/v1/image-blocklist')) return json(publicBlacklistPage([]));
    reads.push(parsed);
    return answer();
  });

  assert.equal(
    await readHomeFeed(UNMIRRORABLE_FINGERPRINT, 'created_at'),
    null,
    'a fingerprint the device could not mirror must not get the default feed',
  );
  assert.equal(await readHomeFeed('safe|-|d|-|', 'random'), null, 'a shared memo cannot hold a random page');
  assert.equal(reads.length, 0, 'neither asks the upstream');

  assert.equal(await readHomeFeed('safe|-|d|-|', 'created_at'), null);
  assert.equal(reads.length, 1);
  now += 29_000;
  assert.equal(await readHomeFeed('safe|-|-|-|another', 'score'), null);
  assert.equal(reads.length, 1, 'Retry-After holds every fingerprint off the upstream — one server IP');
  now += 1_001;
  answer = () => json({ total: 1, images: [{ id: 7, representations: {}, view_url: '' }] });
  const seed = await readHomeFeed('safe|-|d|-|', 'created_at');
  assert.deepEqual(
    seed?.data.images.map((image) => image.id),
    [7],
  );
  assert.equal(reads.length, 2);
});

test('a late SSR failure cannot shorten another page’s Retry-After', async (t) => {
  const { fetchDerpiSeed } = await import('@/lib/derpi.server');
  const { readImageDetailSeed } = await import('@/lib/detail.server');
  let now = 10_000_000;
  t.mock.method(Date, 'now', () => now);
  const pending = deferred();
  let calls = 0;
  env.setFetch(async () => {
    if (++calls === 1) return pending.promise;
    return new Response(null, { status: 429, headers: { 'retry-after': '60' } });
  });
  const feed = fetchDerpiSeed('/search/images');
  await fetchDerpiSeed('/images/featured');
  pending.resolve(new Response(null, { status: 503 }));
  await feed;
  now += 16_000;
  assert.equal(await readImageDetailSeed(83), null);
  assert.equal(calls, 2);
  now += 44_000;
  await readImageDetailSeed(83);
  assert.equal(calls, 3);
});

test('SSR gallery restrictions include the safety margin even with a longer Retry-After', async (t) => {
  const { fetchDerpiSeed } = await import('@/lib/derpi.server');
  let now = 20_000_000;
  t.mock.method(Date, 'now', () => now);
  let calls = 0;
  env.setFetch(async () => {
    calls++;
    return new Response(null, { status: 500, headers: { 'retry-after': '1800' } });
  });
  assert.equal((await fetchDerpiSeed('/images/321')).status, 500);
  now += 1_804_999;
  assert.equal(await fetchDerpiSeed('/images/322'), null);
  assert.equal(calls, 1);
  now++;
  env.setFetch(async () => json({ image: { id: 322 } }));
  assert.equal((await fetchDerpiSeed('/images/322')).status, 200);
});

test('SSR gallery reads refuse credentialed URLs before any upstream fetch', async () => {
  const { fetchDerpiSeed } = await import('@/lib/derpi.server');
  const calls = [];
  env.setFetch(async (url, init) => {
    calls.push({ url, init });
    return json({ images: [] });
  });
  assert.equal(await fetchDerpiSeed('/search/images?q=pony&key=private'), null);
  assert.equal(await fetchDerpiSeed('/images/123?%6Bey=private'), null);
  assert.equal(calls.length, 0);
  assert.equal((await fetchDerpiSeed('/search/images?q=pony')).status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.credentials, 'omit');
  assert.equal(calls[0].init.redirect, 'error');
});

test('a failed SSR bootstrap omits inline filters/blacklist so the browser fetches live policy and public rules', async () => {
  clearBlockFiltersMemo();
  clearPublicBlacklistMemo();
  env.setFetch(async () => new Response('<html>down</html>', { status: 502 }));
  const failed = await readSiteBootstrap();
  assert.equal(failed.routePolicy.api, '', 'an empty API policy asks the browser to load it');
  assert.equal(failed.routePolicy.blockFilters, undefined, 'omitted so loadRoutePolicy fetches live block tags');
  assert.equal(failed.routePolicy.blacklist, undefined, 'omitted so loadRoutePolicy fetches live image blocklist');
  assert.deepEqual(failed.maintenance, { active: false, message: '' });

  const win = {
    setTimeout,
    clearTimeout,
    dispatchEvent() {},
  };
  vm.runInNewContext(inlineRoutePolicyScript(failed.routePolicy), { window: win });
  assert.equal(win.__picponyRoutePolicy.api, '');
  assert.equal(win.__picponyRoutePolicy.blockFilters, undefined);
  assert.equal(win.__picponyRoutePolicy.blacklist, undefined);

  const fetched = [];
  const loadFresh = createTsLoader({
    jsx: false,
    globals: {
      window: win,
      Event,
      localStorage: env.localStorage,
      fetch: async (url) => {
        const pathname = new URL(String(url), 'https://app.invalid').pathname;
        fetched.push(pathname);
        if (pathname === '/api/v1/routing-policy') {
          return json({
            policy: { api_policy: 'direct', third_party_url: null },
            revision: 1,
          });
        }
        if (pathname === '/api/v1/filters/block-tags') return json(blockFiltersFixture());
        if (pathname === '/api/v1/image-blocklist') return json(publicBlacklistPage([5, 3]));
        return new Response('unexpected', { status: 500 });
      },
    },
  });
  const freshRoute = loadFresh('lib/route.ts');
  const freshBlockFilters = loadFresh('lib/blockFilters.ts');
  await freshRoute.ensureRoutePolicy();
  assert.deepEqual(fetched.sort(), ['/api/v1/filters/block-tags', '/api/v1/image-blocklist', '/api/v1/routing-policy']);
  assert.equal(freshRoute.apiPolicy(), 'direct');
  assert.deepEqual(Array.from(freshBlockFilters.currentPublicBlacklist()), [3, 5]);
  assert.ok(freshBlockFilters.currentBlockFilters().safe.length > 0);
});

test('a fingerprint too long for a cookie is mirrored as the unmirrorable marker', () => {
  env.values.set(LS_KEYS.activeHiddenTags, JSON.stringify(Array.from({ length: 120 }, (_, i) => `很长的屏蔽标签${i}`)));
  catalogue.syncBrowsingCookie();
  assert.equal(env.cookies.get(COOKIE_KEYS.browsing), UNMIRRORABLE_FINGERPRINT);
  env.values.set(LS_KEYS.activeHiddenTags, JSON.stringify(['short']));
  catalogue.syncBrowsingCookie();
  const mirrored = decodeURIComponent(env.cookies.get(COOKIE_KEYS.browsing) ?? '');
  assert.notEqual(mirrored, UNMIRRORABLE_FINGERPRINT);
  assert.match(mirrored, /short/);
});

test('a sign-in the browser refuses to store says so, and a refused sign-out still signs out', () => {
  const refuse = () => {
    throw new DOMException('denied', 'SecurityError');
  };
  globalThis.localStorage = { getItem: () => null, setItem: refuse, removeItem: refuse };
  assert.throws(
    () => hooks.writeUserInfo({ token: 't', username: 'pony' }),
    (error) => error.message === hooks.SESSION_STORAGE_BLOCKED && error.cause?.name === 'SecurityError',
  );
  assert.deepEqual(env.events, [], 'nothing announces a session that was never stored');

  globalThis.localStorage = {
    getItem: (key) => (key === LS_KEYS.userInfo ? JSON.stringify({ token: 't', username: 'pony' }) : null),
    setItem: refuse,
    removeItem: refuse,
  };
  assert.equal(hooks.clearUserInfo('other'), false, 'another token cannot sign this session out');
  assert.equal(hooks.clearUserInfo('t'), true);
  assert.deepEqual(env.events, ['user_info_updated'], 'the app is told even though storage refused');
});

test('Escape belongs to a field while the user types in it or composes with an IME', () => {
  const key = (props = {}) => ({
    key: 'Escape',
    defaultPrevented: false,
    isComposing: false,
    keyCode: 27,
    target: null,
    ...props,
  });
  assert.equal(hooks.escapeMeansBack(key()), true);
  assert.equal(hooks.escapeMeansBack(key({ key: 'Enter' })), false);
  assert.equal(hooks.escapeMeansBack(key({ defaultPrevented: true })), false, 'a nearer handler had it');
  assert.equal(hooks.escapeMeansBack(key({ isComposing: true })), false, 'cancelling an IME candidate list');
  assert.equal(hooks.escapeMeansBack(key({ keyCode: 229 })), false, 'older engines report composition as 229');
  assert.equal(hooks.escapeMeansBack(key({ target: new FakeTextArea() })), false, 'a half-written message');
  assert.equal(hooks.escapeMeansBack(key({ target: new FakeInput({ type: 'search' }) })), false);
  assert.equal(
    hooks.escapeMeansBack(key({ target: new FakeElement({ isContentEditable: true }) })),
    false,
    'the forum editor',
  );
  assert.equal(
    hooks.escapeMeansBack(key({ target: new FakeInput({ type: 'checkbox' }) })),
    true,
    'a checkbox takes no text',
  );
  assert.equal(hooks.escapeMeansBack(key({ target: new FakeSelect() })), false);
  env.document.activeElement = new FakeInput({ type: 'text' });
  assert.equal(hooks.escapeMeansBack(key()), false, 'focus in a field counts even when the event is retargeted');
  env.document.activeElement = null;
});

test('P2-F3: only the host is canonicalised, never a query that mentions trixiebooru', () => {
  const searched = 'https://trixiebooru.org/api/v1/json/search/images?q=source_url%3A*trixiebooru.org*&page=2';
  assert.equal(
    route.canonicalDerpiUrl(searched),
    'https://derpibooru.org/api/v1/json/search/images?q=source_url%3A*trixiebooru.org*&page=2',
  );
  /* The query used to be rewritten and the host left as it was when the query came first. */
  const queryFirst = 'https://derpibooru.org/api/v1/json/search/images?q=trixiebooru.org';
  assert.equal(route.canonicalDerpiUrl(queryFirst), queryFirst, 'a canonical URL is left exactly as it is');
  assert.equal(
    route.canonicalDerpiUrl('https://www.trixiebooru.org/api/v1/json/images/1'),
    'https://derpibooru.org/api/v1/json/images/1',
  );
  assert.equal(route.canonicalDerpiUrl('/relative/trixiebooru.org'), '/relative/trixiebooru.org');
  const relay = route.buildApiLineUrl(searched, 'picpony_api');
  const inner = decodeURIComponent(relay.slice(relay.indexOf('?url=') + 5));
  assert.equal(new URL(inner).hostname, 'derpibooru.org');
  assert.match(
    new URL(inner).searchParams.get('q'),
    /trixiebooru\.org/,
    'the search the user typed reaches the relay intact',
  );
  assert.equal(new URL(inner).searchParams.get('page'), '2');
});

test('no base gallery line builds a URL containing credentials', (t) => {
  t.after(() => route.applySavedRoutePolicy({ global_api_route_policy: 'auto' }));
  route.applySavedRoutePolicy({
    global_api_route_policy: 'third_party',
    global_api_third_party_url: 'https://mirror.example',
  });
  for (const line of ['direct', 'picpony_api', 'third_party']) {
    for (const url of [
      'https://derpibooru.org/api/v1/json/images?key=private&key=other',
      'https://trixiebooru.org/api/v1/json/images?q=pony&%6bey=private',
      'https://derpibooru.org/api/v1/json/images?KEY=private',
      'https://user:private@derpibooru.org/api/v1/json/images',
    ]) {
      assert.throws(() => route.buildApiLineUrl(url, line), { kind: 'invalid', retryable: false });
    }
  }
});

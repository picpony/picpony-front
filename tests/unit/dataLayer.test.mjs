/**
 * Data-layer guards, with no live service: the route policy's bounded wait, the API line's
 * probe-based return and once-per-session notices, the SSR feed's backoff and its two unseeded
 * feeds, the browsing cookie's unmirrorable marker, a failed policy read keeping the public rules,
 * blocked-storage sign-in, Escape inside a field, canonical Derpibooru URLs, and key-routing rules.
 */
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import vm from 'node:vm';
import { blockFiltersFixture, publicBlacklistPage } from '../../scripts/lib/fixtures.mjs';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { flush, installBrowserEnv } from '../helpers/env.mjs';
import { installNextStubs } from '../helpers/nextStubs.mjs';
import { createTsLoader } from '../helpers/vmLoader.mjs';

requireTypeStripping('dataLayer.test');
installNextStubs();

/* No inline policy: the first test is the document that arrived without one. */
const env = installBrowserEnv();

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

test('auto leaves the backup line only once a probe proves direct works, and says each switch once', async (t) => {
  env.values.set(LS_KEYS.useHongKongRelay, 'false');
  env.values.set(LS_KEYS.useApiAccel, 'true');
  route.syncLinePrefs();
  const notices = [];
  route.setLineNotifier((message, tone) => notices.push(`${tone}:${message}`));
  t.after(() => route.setLineNotifier(() => {}));
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });

  assert.equal(route.resolveApiLine(), 'direct');
  assert.equal(route.stepApiFailover(502), true);
  assert.equal(route.resolveApiLine(), 'api_accel');

  let directWorks = false;
  const probes = [];
  env.setFetch(async (url) => {
    probes.push(String(url));
    return new Response('{}', { status: directWorks ? 200 : 503 });
  });
  t.mock.timers.tick(10_000);
  await flush();
  assert.equal(probes.length, 1, 'the first check is ten seconds in');
  assert.match(probes[0], /\/search\/tags\?/);
  assert.equal(route.resolveApiLine(), 'api_accel', 'a failed check keeps the backup line — no blind return');
  t.mock.timers.tick(19_999);
  await flush();
  assert.equal(probes.length, 1, 'each failed check doubles the wait');
  t.mock.timers.tick(1);
  await flush();
  assert.equal(probes.length, 2);
  directWorks = true;
  t.mock.timers.tick(40_000);
  await flush();
  assert.equal(probes.length, 3);
  assert.equal(route.resolveApiLine(), 'direct', 'a proven direct line is taken back');

  assert.equal(route.stepApiFailover(502), true, 'direct failing again switches again…');
  assert.equal(route.resolveApiLine(), 'api_accel');
  assert.equal(route.stepApiFailover(503), true, '…and a busy backup line sends auto home');
  assert.equal(route.resolveApiLine(), 'direct');
  assert.equal(route.stepApiFailover(502), false, 'a busy backup line stays out for ten minutes');
  t.mock.timers.tick(600_000);
  assert.equal(route.stepApiFailover(502), true);
  assert.deepEqual(
    notices,
    ['warning:直连异常，已切换至备用 API', 'success:直连已恢复', 'warning:备用 API 压力过大，已切回直连'],
    'every notice at most once per session',
  );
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
            policy: { api_policy: 'direct', third_party_url: null, third_party_pass_api_key: false },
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
  const searched = 'https://trixiebooru.org/api/v1/json/search/images?q=source_url%3A*trixiebooru.org*&key=k';
  assert.equal(
    route.canonicalDerpiUrl(searched),
    'https://derpibooru.org/api/v1/json/search/images?q=source_url%3A*trixiebooru.org*&key=k',
  );
  /* The query used to be rewritten and the host left as it was when the query came first. */
  const queryFirst = 'https://derpibooru.org/api/v1/json/search/images?q=trixiebooru.org';
  assert.equal(route.canonicalDerpiUrl(queryFirst), queryFirst, 'a canonical URL is left exactly as it is');
  assert.equal(
    route.canonicalDerpiUrl('https://www.trixiebooru.org/api/v1/json/images/1'),
    'https://derpibooru.org/api/v1/json/images/1',
  );
  assert.equal(route.canonicalDerpiUrl('/relative/trixiebooru.org'), '/relative/trixiebooru.org');
  /* Keyless: a keyed read never takes the third-party worker (review P1-F11 / P2-O1). */
  const accel = route.buildApiLineUrl(searched.replace('&key=k', ''), 'api_accel');
  const inner = decodeURIComponent(accel.slice(accel.indexOf('?url=') + 5));
  assert.equal(new URL(inner).hostname, 'derpibooru.org');
  assert.match(
    new URL(inner).searchParams.get('q'),
    /trixiebooru\.org/,
    'the search the user typed reaches the worker intact',
  );
});

test('P2-F4: a new stay on the backup line checks home after 10s, whatever the last stay reached', async (t) => {
  env.values.set(LS_KEYS.useHongKongRelay, 'false');
  env.values.set(LS_KEYS.useApiAccel, 'true');
  route.syncLinePrefs();
  route.setLineNotifier(() => {});
  t.after(() => route.setLineNotifier(() => {}));
  /* Start above any cooldown left by an earlier failover test in this process. */
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000_000 });
  const probes = [];
  env.setFetch(async (url) => {
    probes.push(String(url));
    return new Response('{}', { status: 503 });
  });
  assert.equal(route.stepApiFailover(502), true);
  /* Home stays down: the checks back off 10s, 20s, 40s, 80s. */
  for (const step of [10_000, 20_000, 40_000, 80_000]) {
    t.mock.timers.tick(step);
    await flush();
  }
  assert.equal(probes.length, 4);
  /* The backup line itself fails: auto goes home with a 30s cooldown. */
  assert.equal(route.stepApiFailover(502), true);
  assert.equal(route.resolveApiLine(), 'direct');
  t.mock.timers.tick(30_000);
  /* Home fails again: a new stay on the backup line. */
  assert.equal(route.stepApiFailover(502), true);
  assert.equal(route.resolveApiLine(), 'api_accel');
  t.mock.timers.tick(10_000);
  await flush();
  assert.equal(probes.length, 5, 'the first check of the new stay is ten seconds in, not 160');
});

test('P1-F11 / P2-O1: a user key never rides the third-party accel worker; a keyless read still does', () => {
  const keyed = 'https://derpibooru.org/api/v1/json/search/images?q=my%3Afaves&key=abcdefghij0123456789';
  const viaAccel = route.buildApiLineUrl(keyed, 'api_accel');
  assert.ok(viaAccel.startsWith('/api/relay?url='), viaAccel);
  assert.equal(
    new URL(decodeURIComponent(viaAccel.slice('/api/relay?url='.length).split('&')[0])).searchParams.get('key'),
    'abcdefghij0123456789',
  );
  const anonymous = route.buildApiLineUrl('https://derpibooru.org/api/v1/json/search/images?q=safe', 'api_accel');
  assert.doesNotMatch(anonymous, /^\/api\/relay/);
  assert.ok(route.carriesApiKey(keyed));
  assert.ok(!route.carriesApiKey('https://derpibooru.org/api/v1/json/images/1?keyword=x'));
});

test('P2-O1: a write keeps its key — to Derpibooru itself when the third party is not trusted with keys', (t) => {
  t.after(() => route.applySavedRoutePolicy({ global_api_route_policy: 'auto' }));
  const write = 'https://derpibooru.org/api/v1/json/images?key=abcdefghij0123456789';
  route.applySavedRoutePolicy({
    global_api_route_policy: 'third_party',
    global_api_third_party_url: 'https://tx.pone.quest',
    global_api_third_party_pass_api_key: false,
  });
  assert.equal(route.applyApiLineToWrite(write), write);
  route.applySavedRoutePolicy({ global_api_third_party_pass_api_key: true });
  assert.equal(route.applyApiLineToWrite(write), 'https://tx.pone.quest/api/v1/json/images?key=abcdefghij0123456789');
  route.applySavedRoutePolicy({ global_api_route_policy: 'auto' });
  assert.equal(route.applyApiLineToWrite(write), write);
});

/**
 * Visitor and share tracking, with no browser and no live service: who is counted and when
 * (`lib/visitor.ts` — production only, never automated or headless, never signed in, never twice
 * in a minute, never while hidden or in flight), what a count says (the pathname alone, a private
 * segment replaced by its route's name), the anonymous id, and the request (`trackVisitor` /
 * `POST /site-visits` in `lib/api/tracking.ts`) — its body, its headers, and that it cannot throw
 * into its caller; and that `track_share` is gone.
 */
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { installBrowserEnv } from '../helpers/env.mjs';

requireTypeStripping('tracking.test');

const env = installBrowserEnv();

const visitor = await import('@/lib/visitor.ts');
const { trackVisitor } = await import('@/lib/api/tracking.ts');
const share = await import('@/lib/api/share.ts');

let calls;
let respond;
beforeEach(() => {
  env.reset();
  calls = [];
  respond = () => new Response(null, { status: 204 });
  env.setFetch(async (url, init = {}) => {
    calls.push({ url: new URL(String(url), 'https://app.invalid'), init });
    return respond();
  });
});
after(() => {
  env.restore();
});

const EDGE =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36 Edg/154.0.0.0';
/** What the repo's CDP probes present — measured on this machine's Edge. */
const HEADLESS_EDGE =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/154.0.0.0 Safari/537.36 Edg/154.0.0.0';

// --- who is counted -----------------------------------------------------------------------

test('only a production build in an ordinary browser counts visits', () => {
  assert.equal(visitor.trackingAllowed('production', { webdriver: false, userAgent: EDGE }), true);
  assert.equal(
    visitor.trackingAllowed('development', { webdriver: false, userAgent: EDGE }),
    false,
    'the dev server proxies to the real backend: the team must not count',
  );
  assert.equal(visitor.trackingAllowed('test', { webdriver: false, userAgent: EDGE }), false);
  assert.equal(visitor.trackingAllowed(undefined, { webdriver: false, userAgent: EDGE }), false);
  assert.equal(
    visitor.trackingAllowed('production', { webdriver: true, userAgent: EDGE }),
    false,
    'the Playwright suites',
  );
  assert.equal(
    visitor.trackingAllowed('production', { webdriver: false, userAgent: HEADLESS_EDGE }),
    false,
    'the CDP probes run headless without the automation flag',
  );
  assert.equal(visitor.trackingAllowed('production', undefined), false, 'no browser at all');
  assert.equal(
    visitor.trackingAllowed('production', {}),
    true,
    'a browser that says nothing about itself is a browser',
  );
});

// --- the anonymous id -----------------------------------------------------------------------

test('a stored id is kept when it has the original front end’s shape, and replaced otherwise', () => {
  assert.equal(visitor.isVisitorId('vmfz1k2x3-a1b2c3d4e5-f6g7h8i9j0'), true, 'the original’s own ids survive');
  assert.equal(visitor.isVisitorId('A_b-' + 'x'.repeat(12)), true);
  assert.equal(visitor.isVisitorId('short'), false);
  assert.equal(visitor.isVisitorId('x'.repeat(97)), false);
  assert.equal(visitor.isVisitorId('x'.repeat(65)), false, 'the backend takes at most 64');
  assert.equal(visitor.isVisitorId('x'.repeat(64)), true);
  assert.equal(visitor.isVisitorId('has space in it here'), false);
  assert.equal(visitor.isVisitorId('含有中文的访客编号很长很长很长'), false);
  assert.equal(visitor.isVisitorId(null), false);
  assert.equal(visitor.isVisitorId(12345678901234567), false);
});

test('a fresh id is v<time>-<random>-<random>, valid by the same rule, random from the platform', () => {
  const fixed = visitor.newVisitorId(1_790_000_000_000, (bytes) => bytes.fill(7));
  assert.equal(fixed, `v${(1_790_000_000_000).toString(36)}-77777777-77777777`);
  assert.equal(visitor.isVisitorId(fixed), true);
  const a = visitor.newVisitorId();
  const b = visitor.newVisitorId();
  assert.match(a, /^v[0-9a-z]+-[0-9a-z]{8}-[0-9a-z]{8}$/);
  assert.notEqual(a, b);
  assert.equal(visitor.isVisitorId(a), true);
});

// --- what a count says ----------------------------------------------------------------------

test('a count names the pathname alone: never the query, never the hash', () => {
  assert.equal(visitor.visitorPath('/search?q=secret+words&from=alice'), '/search');
  assert.equal(visitor.visitorPath('/pic/123#comments'), '/pic/123');
  assert.equal(visitor.visitorPath('/'), '/');
  assert.equal(visitor.visitorPath(''), '/');
  assert.equal(visitor.visitorPath('?q=x'), '/');
  assert.equal(visitor.visitorPath('forum/5'), '/forum/5');
  assert.equal(visitor.visitorPath('/forum/5'), '/forum/5');
});

test('a segment that is somebody’s words or a share’s identity becomes its route’s name', () => {
  assert.equal(visitor.visitorPath('/subscriptions/oc%3Anyx'), '/subscriptions/[tag]');
  assert.equal(visitor.visitorPath('/subscriptions/rainbow%20dash/'), '/subscriptions/[tag]');
  assert.equal(visitor.visitorPath('/subscriptions'), '/subscriptions', 'the list itself is a route');
  assert.equal(visitor.visitorPath('/favorites/folder/123'), '/favorites/folder/[id]');
  assert.equal(visitor.visitorPath('/favorites/folder/123/'), '/favorites/folder/[id]');
  assert.equal(visitor.visitorPath('/favorites/shared/7/12'), '/favorites/shared/[ownerId]/[folderId]');
  assert.equal(visitor.visitorPath('/favorites/privacy/7'), '/favorites/privacy/[ownerId]');
  assert.equal(visitor.visitorPath('/user/1'), '/user/1', 'a public profile id is not private');
});

test('isTrackablePath skips internal /perf and /admin routes without minting an id', async () => {
  for (const ignored of [
    '/perf',
    '/perf/',
    '/perf/run',
    '/PERF',
    '/admin',
    '/admin/',
    '/admin/users',
    '/ADMIN/panel',
    '/perf?run=1',
    '/admin#tab',
  ]) {
    assert.equal(visitor.isTrackablePath(ignored), false, ignored);
  }
  for (const kept of ['/', '/search', '/pic/1', '/favorites/folder/123', '/performance', '/administrator']) {
    assert.equal(visitor.isTrackablePath(kept), true, kept);
  }
  for (const current of ['/perf', '/admin/users']) {
    const { state, tracker } = harness({ pathname: () => current });
    assert.equal(await tracker.visit(), false, `${current} is never counted`);
    assert.equal(state.sent.length, 0);
    assert.equal(state.stores, 0, 'no visitor id is minted on internal routes');
  }
});

test('a path is capped at the backend’s 512 bytes, never inside a character', () => {
  const ascii = `/forum/${'a'.repeat(600)}`;
  assert.equal(visitor.visitorPath(ascii).length, 512);
  const long = `/forum/${'帖'.repeat(400)}`;
  const capped = visitor.visitorPath(long);
  assert.ok(new TextEncoder().encode(capped).length <= 512, 'site::visit_path counts bytes');
  assert.equal(capped, `/forum/${'帖'.repeat(168)}`);
  const astral = visitor.visitorPath(`/${'😀'.repeat(300)}`);
  assert.ok(new TextEncoder().encode(astral).length <= 512);
  assert.ok(
    Array.from(astral)
      .slice(1)
      .every((c) => c === '😀'),
    'a surrogate pair is never split',
  );
});

// --- when -----------------------------------------------------------------------------------

function harness(overrides = {}) {
  const state = {
    now: 1_000_000,
    hidden: false,
    signedIn: false,
    stored: null,
    stores: 0,
    sent: [],
    pending: null,
  };
  const tracker = visitor.createVisitorTracker({
    now: () => state.now,
    isHidden: () => state.hidden,
    isSignedIn: () => state.signedIn,
    readId: () => state.stored,
    storeId: (id) => {
      state.stored = id;
      state.stores += 1;
    },
    pathname: () => '/search',
    send: (id, path) => {
      state.sent.push({ id, path });
      return state.pending ?? Promise.resolve();
    },
    ...overrides,
  });
  return { state, tracker };
}

test('the first visit mints and keeps an id; the next within a minute is not counted', async () => {
  const { state, tracker } = harness();
  assert.equal(await tracker.visit(), true);
  assert.equal(state.sent.length, 1);
  assert.equal(visitor.isVisitorId(state.sent[0].id), true);
  assert.equal(state.stored, state.sent[0].id, 'the id is stored for the next load');
  assert.equal(state.sent[0].path, '/search');
  state.now += visitor.VISIT_MIN_GAP_MS - 1;
  assert.equal(await tracker.visit(), false, 'a minute has not passed');
  state.now += 1;
  assert.equal(await tracker.visit(), true);
  assert.equal(state.sent[1].id, state.sent[0].id, 'the same visitor');
  assert.equal(state.stores, 1, 'minted once');
});

test('a hidden tab and a signed-in visitor are never counted, and get no id', async () => {
  const { state, tracker } = harness();
  state.hidden = true;
  assert.equal(await tracker.visit(), false);
  state.hidden = false;
  state.signedIn = true;
  assert.equal(await tracker.visit(), false, 'the original skipped whenever a session was stored');
  assert.equal(state.sent.length, 0);
  assert.equal(state.stores, 0, 'nothing was minted for a visit that was not counted');
});

test('one count in flight at a time, and the guard lifts when it settles', async () => {
  let release;
  const { state, tracker } = harness();
  state.pending = new Promise((resolve) => {
    release = resolve;
  });
  const first = tracker.visit();
  state.now += visitor.VISIT_MIN_GAP_MS;
  assert.equal(await tracker.visit(), false, 'still in flight');
  release();
  assert.equal(await first, true);
  state.pending = null;
  assert.equal(await tracker.visit(), true, 'settled, and a minute on');
});

test('an id that is not one is replaced, and a failed send still lifts the guard', async () => {
  const { state, tracker } = harness({
    send: async () => {
      throw new Error('boom');
    },
  });
  state.stored = 'bad id';
  await assert.rejects(tracker.visit());
  assert.equal(visitor.isVisitorId(state.stored), true, 'replaced');
  state.now += visitor.VISIT_MIN_GAP_MS;
  await assert.rejects(tracker.visit(), 'not stuck in flight');
});

test('the interval is the original’s ten minutes', () => {
  assert.equal(visitor.VISIT_INTERVAL_MS, 10 * 60 * 1000);
  assert.equal(visitor.VISIT_MIN_GAP_MS, 60 * 1000);
});

// --- the requests -----------------------------------------------------------------------------

test('trackVisitor: POST /api/v1/site-visits {visitor_id, path}, no token, kept alive', async () => {
  respond = () => new Response(null, { status: 204 });
  await trackVisitor('vabc-12345678-12345678', '/search');
  assert.equal(calls.length, 1);
  const [{ url, init }] = calls;
  assert.equal(url.pathname, '/api/v1/site-visits');
  assert.equal(init.method, 'POST');
  assert.deepEqual(JSON.parse(init.body), {
    visitor_id: 'vabc-12345678-12345678',
    path: '/search',
  });
  assert.equal(init.keepalive, true);
  const headers = new Headers(init.headers);
  assert.equal(headers.get('Authorization'), null, 'a signed-in request is not counted by the backend');
  assert.equal(headers.get('X-CSRF-Token'), null, 'the route takes no session');
});

test('trackVisitor never rejects — a dead line, a 500 and a refusal all resolve', async () => {
  env.setFetch(async () => {
    throw new TypeError('Failed to fetch');
  });
  assert.equal(await trackVisitor('vabc-12345678-12345678', '/'), undefined);
  env.setFetch(async () => new Response('oops', { status: 500 }));
  assert.equal(await trackVisitor('vabc-12345678-12345678', '/'), undefined);
  env.setFetch(async () =>
    Response.json({ error: { code: 'RATE_LIMITED', message: '请求过于频繁' } }, { status: 429 }),
  );
  assert.equal(await trackVisitor('vabc-12345678-12345678', '/'), undefined);
});

test('track_share is gone: the share module exports no counter; a share is one link creation, counted by the server', async () => {
  /* The backend dropped the client-reported share count (anyone could raise their own task); share
     progress comes from the real link creation (`POST /api/v1/share-links`), on the server. */
  assert.equal('trackShare' in share, false);
  const sent = [];
  env.setFetch(async (url, init = {}) => {
    sent.push({ url: String(url), method: init.method });
    return Response.json({ share_id: 'TrackingShareId000000001', preview_status: 'generic' }, { status: 201 });
  });
  const link = await share.createShareLink(
    { targetUrl: 'https://app.invalid/pic/1', title: 't', desc: 'd' },
    { token: 'tok' },
  );
  assert.equal(link.short, true);
  assert.match(link.url, /\/s\/TrackingShareId000000001$/);
  assert.deepEqual(
    sent.map((r) => `${r.method} ${r.url}`),
    ['POST /api/v1/share-links'],
  );
});

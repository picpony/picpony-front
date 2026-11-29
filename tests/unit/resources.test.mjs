/** Regression checks for mutable resource answers, subscriptions, lanes, and cancelled work. */
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { deferred, flush, installBrowserEnv, readRepoFile, tick } from '../helpers/env.mjs';

requireTypeStripping('resources.test');

const env = installBrowserEnv({ raf: 'queue' });
after(() => env.restore());

const { LS_KEYS } = await import('@/lib/constants');
const { defineResource, clearAllResources, expireAllResources } = await import('@/lib/resource');
const { settingsSyncBridge, sessionUser } = await import('@/lib/resources');

const drain = () => tick(env.frames);
const until = async (predicate) => {
  for (let i = 0; i < 50 && !predicate(); i += 1) await flush();
  assert.ok(predicate(), 'timed out waiting');
};

beforeEach(() => {
  clearAllResources();
  env.reset();
});

test('declaring, peeking, or SSR-seeding a resource never registers global lifecycle work', () => {
  const unused = defineResource({
    name: 'unused',
    key: () => 'one',
    fetch: async () => 'unexpected',
  });
  let expirations = 0;
  unused.expire = () => {
    expirations += 1;
  };
  unused.peek({});
  unused.peekKey('one');
  const browser = globalThis.window;
  try {
    delete globalThis.window;
    unused.seed({}, 'server render', Date.now());
  } finally {
    globalThis.window = browser;
  }
  expireAllResources();
  clearAllResources();
  assert.equal(expirations, 0, 'construction, pure peeks and a server seed never register a resource');
  assert.equal(unused.peek({}).data, undefined, 'SSR must not put an account into a process-wide store');
});

test('every way a dormant resource gains data participates in global expiry and logout clear', async () => {
  for (const firstUse of ['read', 'prefetch', 'seed', 'write']) {
    let fetches = 0;
    const owned = defineResource({
      name: `first-${firstUse}`,
      key: () => 'account',
      ttl: 60_000,
      fetch: async () => {
        fetches += 1;
        return 'private';
      },
    });
    if (firstUse === 'read') await owned.read({});
    else if (firstUse === 'prefetch') owned.prefetch({});
    else if (firstUse === 'seed') owned.seed({}, 'private', Date.now());
    else owned.write({}, 'private');
    await drain();
    assert.equal(owned.peek({}).data, 'private', `${firstUse} installs the answer`);
    expireAllResources();
    assert.equal(owned.peek({}).isStale, true, `${firstUse} participates in global expiry`);
    const beforeClear = fetches;
    clearAllResources();
    assert.equal(owned.peek({}).data, undefined, `${firstUse} participates in logout`);
    assert.equal(fetches, beforeClear, 'logout does not send requests for the old account');
    owned.write({}, 'next account');
    await drain();
    clearAllResources();
    assert.equal(owned.peek({}).data, undefined, 'a reused resource remains registered after logout');
  }
});

test('a subscriber arriving before any read is notified and dropped on logout', async () => {
  const watched = defineResource({
    name: 'subscribe-first',
    key: () => 'account',
    fetch: async () => 'private',
  });
  let publications = 0;
  const stop = watched.subscribe({}, () => {
    publications += 1;
  });
  clearAllResources();
  assert.equal(publications, 1, 'logout notifies a subscriber-only resource');
  watched.write({}, 'next account');
  await drain();
  assert.equal(publications, 1, 'the previous account subscription was dropped');
  stop();
});

test('writes, coalesced refreshes, stale response races, invalidation, and logout clear stay consistent', async () => {
  let calls = 0;
  let answer = ['old'];
  let pending;
  const resource = defineResource({
    name: 'regression',
    key: ({ id }) => id,
    fetch: async () => {
      calls += 1;
      return pending ? pending.promise : answer;
    },
  });
  const args = { id: 'account-a' };
  let publications = 0;
  const unsubscribe = resource.subscribe(args, () => {
    publications += 1;
  });

  // A mutation on a subscriber-only key installs an answer without starting a read.
  resource.write(args, ['created']);
  assert.equal(calls, 0);
  assert.deepEqual(await resource.read(args), ['created']);
  await drain();
  assert.deepEqual(resource.peek(args).data, ['created']);
  assert.equal(publications, 1);

  // Subscribers and imperative callers see the same answer after a coalesced refresh.
  answer = ['refreshed'];
  resource.expire(args);
  resource.expire(args);
  await drain();
  assert.equal(calls, 1, 'overlapping refreshes are coalesced');
  assert.deepEqual(await resource.read(args), ['refreshed']);
  assert.deepEqual(resource.peek(args).data, ['refreshed']);

  // An old background response that ignores AbortSignal still cannot undo a write.
  pending = deferred();
  resource.expire(args);
  resource.write(args, (previous) => [...previous, 'mutation']);
  pending.resolve(['stale response']);
  pending = undefined;
  await drain();
  assert.deepEqual(await resource.read(args), ['refreshed', 'mutation']);
  assert.deepEqual(resource.peek(args).data, ['refreshed', 'mutation']);

  // Invalidating a mounted key re-reads it without abandoning the existing subscription.
  answer = [];
  const beforeInvalidation = calls;
  const beforePublications = publications;
  resource.invalidate(args);
  await drain();
  assert.equal(calls, beforeInvalidation + 1);
  assert.ok(publications > beforePublications);
  assert.deepEqual(resource.peek(args).data, []);
  resource.write(args, ['still subscribed']);
  await drain();
  assert.deepEqual(resource.peek(args).data, ['still subscribed']);
  assert.ok(publications > beforePublications + 1);

  // Writing while the first fetch is pending settles its readers with the written value.
  pending = deferred();
  const firstRead = resource.read({ id: 'pending' });
  resource.write({ id: 'pending' }, ['accepted mutation']);
  assert.deepEqual(await firstRead, ['accepted mutation']);
  pending.resolve(['obsolete initial fetch']);
  pending = undefined;
  await drain();
  assert.deepEqual(resource.peek({ id: 'pending' }).data, ['accepted mutation']);

  // Logout is a clear, not a revalidation: no old-token request or late publication survives.
  pending = deferred();
  resource.expire(args);
  const beforeClear = calls;
  clearAllResources();
  pending.resolve(['previous account']);
  pending = undefined;
  await drain();
  assert.equal(calls, beforeClear);
  assert.equal(resource.peek(args).data, undefined);
  assert.equal(resource.peek({ id: 'pending' }).data, undefined);
  unsubscribe();
});

test('each upstream lane has isolated concurrency slots', async () => {
  const started = [];
  const hang = (name) =>
    defineResource({
      name,
      lane: name === 'forum' ? 'picpony' : 'derpi',
      key: ({ id }) => id,
      fetch: (_, signal) =>
        new Promise((_, reject) => {
          started.push(name);
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        }),
    });
  const pages = hang('pages');
  const forum = hang('forum');
  const reads = [1, 2, 3, 4, 5].map((id) => pages.read({ id: String(id) }));
  forum.read({ id: 'thread' }).catch(() => {});
  await drain();
  assert.equal(started.filter((name) => name === 'pages').length, 4, 'the Derpibooru lane caps at four');
  assert.ok(started.includes('forum'), 'the PicPony lane is not blocked by it');
  clearAllResources();
  await Promise.allSettled(reads);
});

test('releasing an unwatched pending read aborts it while a watched read stays alive', async () => {
  let aborted = 0;
  const release = defineResource({
    name: 'release',
    key: ({ id }) => id,
    fetch: (_, signal) =>
      new Promise((_, reject) =>
        signal.addEventListener(
          'abort',
          () => {
            aborted += 1;
            reject(signal.reason);
          },
          { once: true },
        ),
      ),
  });
  const pendingA = release.read({ id: 'a' });
  pendingA.catch(() => {});
  release.release('a');
  await drain();
  assert.equal(aborted, 1, 'an unanswered read with no reader is abandoned');
  const unsubscribeB = release.subscribe({ id: 'b' }, () => {});
  release.read({ id: 'b' }).catch(() => {});
  release.release('b');
  await drain();
  assert.equal(aborted, 1, 'a read somebody still watches is kept');
  unsubscribeB();
});

test('a failed background refresh leaves the answer stale so the next read tries again', async () => {
  let attempt = 0;
  let fail = false;
  const stale = defineResource({
    name: 'stale',
    key: () => 'k',
    ttl: 1,
    fetch: async () => {
      attempt += 1;
      if (fail) throw new Error('offline');
      return attempt;
    },
  });
  const unsubscribe = stale.subscribe({}, () => {});
  await stale.read({});
  await drain();
  await new Promise((resolve) => setTimeout(resolve, 5));
  fail = true;
  stale.expire({});
  await drain();
  assert.equal(stale.peek({}).data, 1, 'the shown value survives a failed refresh');
  await stale.read({});
  await drain();
  assert.equal(attempt, 3, 'so the next read refreshes again instead of waiting out a TTL');
  unsubscribe();
});

test('invalidating keeps the mounted answer and drops unmounted pages unless superseded by a write', async () => {
  let fetches = 0;
  const list = defineResource({
    name: 'list',
    key: ({ page }) => String(page),
    fetch: async () => {
      fetches += 1;
      return ['server'];
    },
  });
  const unsubscribe = list.subscribe({ page: 1 }, () => {});
  list.write({ page: 1 }, ['old']);
  list.write({ page: 2 }, ['old page two']);
  await drain();
  list.invalidate();
  assert.deepEqual(list.peek({ page: 1 }).data, ['old'], 'the mounted page keeps its rows while re-read');
  list.write({ page: 1 }, []);
  await drain();
  assert.equal(fetches, 0, 'the write replaced the pending re-read before it was sent');
  assert.deepEqual(list.peek({ page: 1 }).data, []);
  assert.equal(list.peek({ page: 2 }).data, undefined, 'unmounted pages are dropped');
  list.invalidate();
  await drain();
  assert.equal(fetches, 1, 'without a write the mounted key is re-read once');
  assert.deepEqual(list.peek({ page: 1 }).data, ['server']);
  unsubscribe();
});

test("P3-F1: the settings sync's account read settles on its own answer, whoever else reads or writes", async () => {
  const heldUsers = [];
  const meUser = (settings) => ({
    id: 7,
    username: 'pony',
    email: null,
    email_verified: false,
    role: 'user',
    coins: 0,
    experience: 0,
    avatar: null,
    banner: null,
    bio: '',
    gender: '',
    race: '',
    birthday: null,
    created_at: '2026-01-01T00:00:00Z',
    profile_revision: 1,
    settings,
    settings_revision: 1,
    upstream_identity: null,
    developer_access: { active: false },
  });
  const answerUser = (settings) =>
    heldUsers.shift()(
      new Response(JSON.stringify({ user: meUser(settings) }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

  env.setFetch(async (url) => {
    const pathname = new URL(String(url), 'https://app.invalid').pathname;
    if (pathname === '/api/v1/me/badges') {
      return Response.json({ badges: [], equipped: [] });
    }
    if (pathname !== '/api/v1/me') throw new Error(`Unexpected network request: ${url}`);
    return new Promise((resolve) => heldUsers.push(resolve));
  });

  const token = 'token-p3';
  env.values.set(LS_KEYS.userInfo, JSON.stringify({ token, id: 7, username: 'pony' }));

  /* Another forced read of the account while the sync's is out (the e-mail dialog does one). */
  let settled = null;
  const refresh = settingsSyncBridge.refreshSession(token).then(
    (value) => {
      settled = { value };
    },
    (error) => {
      settled = { error };
    },
  );
  await until(() => heldUsers.length === 1);
  const other = sessionUser.read({ token }, { force: true }).catch(() => {});
  await flush();
  assert.equal(settled, null, "another read does not cancel the sync's");
  while (heldUsers.length) answerUser({ theme: 'a' });
  await refresh;
  await other;
  assert.equal(settled.error, undefined, 'it used to reject as aborted, and the sync stopped without writing');

  /* A write to the account while the sync's read is out (a checkout's coin balance). */
  settled = null;
  const second = settingsSyncBridge.refreshSession(token).then(() => {
    settled = 'done';
  });
  await until(() => heldUsers.length === 1);
  sessionUser.write({ token }, { kind: 'ok', user: { id: 7, username: 'pony', coins: 3 } });
  await flush();
  assert.equal(settled, null, 'a write is not the read the sync is waiting for');
  answerUser({ theme: 'b' });
  await second;
  await env.flushFrames();
  assert.equal(sessionUser.peek({ token }).data.user.settings.theme, 'b', 'the answer is installed for every reader');
  assert.equal(sessionUser.peek({ token }).isStale, false, 'and counts as a fresh read');
});

test('P3-F2: a queued guess promoted to a real read keeps the value on screen', async () => {
  /* Two hanging background reads fill the lane's background share, so the next guess queues. */
  const hang = [];
  const blocker = defineResource({
    name: 'p3-blocker',
    lane: 'derpi',
    key: ({ id }) => id,
    fetch: () => new Promise((resolve) => hang.push(resolve)),
  });
  blocker.prefetch({ id: 'a' });
  blocker.prefetch({ id: 'b' });

  let fail = false;
  const reads = [];
  const resource = defineResource({
    name: 'p3-promoted',
    lane: 'derpi',
    key: () => 'page',
    fetch: () =>
      new Promise((resolve, reject) => reads.push(() => (fail ? reject(new Error('down')) : resolve(['fresh'])))),
  });
  resource.write({}, ['shown']);
  const unsubscribe = resource.subscribe({}, () => {});
  /* A refresh that fails keeps the value with an error … */
  fail = true;
  const failed = resource.read({}, { force: true }).catch(() => {});
  await until(() => reads.length === 1);
  reads.shift()();
  await failed;
  await env.flushFrames();
  assert.deepEqual(resource.peek({}).data, ['shown']);
  /* … a guess retries it behind the busy lane, then the screen asks for real. */
  fail = false;
  let guess = null;
  void resource.read({}, { priority: 'background' }).then(
    (value) => {
      guess = value;
    },
    (error) => {
      guess = error;
    },
  );
  const real = resource.read({});
  await env.flushFrames();
  assert.deepEqual(resource.peek({}).data, ['shown'], 'the promoted read used to start with no data — a skeleton');
  await until(() => reads.length === 1);
  reads.shift()();
  assert.deepEqual(await real, ['fresh']);
  await flush();
  assert.deepEqual(guess, ['fresh'], 'the guess resolves with the answer, not with a cancellation');
  await env.flushFrames();
  assert.deepEqual(resource.peek({}).data, ['fresh']);
  unsubscribe();
  for (const resolve of hang) resolve('x');
});

test('P3-O1: on-screen refreshes are kept in the resource queue ahead of evictable background reads', () => {
  const resource = readRepoFile('lib/resource.ts');
  assert.match(resource, /keep: stale\.listeners\.size > 0/);
  assert.match(resource, /findIndex\(\(queued\) => !queued\.keep\)/);
});

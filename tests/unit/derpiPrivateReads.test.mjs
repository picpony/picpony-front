/** The server keeps the API key; private pages belong to a single login and credential revision. */
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { deferred, flush, installBrowserEnv, plain } from '../helpers/env.mjs';
import { createReactHarness, findElement, loadTsModule } from '../helpers/vmLoader.mjs';

requireTypeStripping('derpiPrivateReads.test');
const env = installBrowserEnv({ routePolicy: { api: 'direct' } });
const { LS_KEYS } = await import('@/lib/constants');
const { clearAllResources, SKIP } = await import('@/lib/resource');
const { derpiFaves, derpiFilters, derpiFilterTags, isCurrentDerpiCredential } = await import('@/lib/resources');
const { readUserInfo } = await import('@/lib/hooks');
const { derpiCredential } = await import('@/lib/derpiCredential');
await (await import('@/lib/route')).ensureRoutePolicy();

function signIn(token, revision, status = 'key_verified') {
  const user = { token, id: 3, upstream_credential_status: status, upstream_credential_revision: revision };
  env.values.set(LS_KEYS.userInfo, JSON.stringify(user));
  return derpiCredential(user);
}

beforeEach(() => {
  clearAllResources();
  env.reset();
});
after(() => {
  clearAllResources();
  env.restore();
});

test('private pages and filter details never reuse another binding or login', async () => {
  const requests = [];
  env.setFetch(async (url, init) => {
    const target = new URL(url, 'https://app.invalid');
    assert.equal(target.origin, 'https://app.invalid');
    assert.equal(init.method, 'GET');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.redirect, 'error');
    const revision = target.searchParams.get('expected_credential_revision');
    assert.deepEqual(Object.fromEntries(target.searchParams), {
      expected_credential_revision: revision,
      ...(target.pathname.endsWith('/favorites') ? { page: '1', per_page: '50' } : {}),
    });
    requests.push([target.pathname, new Headers(init.headers).get('authorization'), revision]);
    return Response.json({
      images: [{ id: requests.length }],
      total: 20,
      filters: [{ id: 7, name: `filter-${requests.length}` }],
      filter: { name: `filter-${requests.length}`, hidden_tag_ids: [], hidden_tags: ['h'] },
    });
  });
  for (const [token, revision, status] of [
    ['one', 0, 'verified'],
    ['one', 1, 'key_verified'],
    ['two', 1, 'key_verified'],
  ]) {
    const credential = signIn(token, revision, status);
    const start = requests.length;
    const faves = await derpiFaves.read({ ...credential, page: 1 });
    const filters = await derpiFilters.read(credential);
    const detail = await derpiFilterTags.read({ ...credential, id: 7 });
    assert.equal(faves.images[0].id, start + 1);
    assert.equal(filters[0].name, `filter-${start + 2}`);
    assert.equal(detail.name, `filter-${start + 3}`);
    assert.deepEqual(
      requests.slice(start),
      ['favorites', 'filters', 'filters/7'].map((path) => [
        `/api/v1/me/derpi/${path}`,
        `Bearer ${token}`,
        String(revision),
      ]),
    );
  }
});

test('resolving an imported filter’s tag ids uses only the anonymous tag lookup', async () => {
  const credential = signIn('account-session', 2);
  let lookups = 0;
  env.setFetch(async (url, init) => {
    const target = new URL(url, 'https://app.invalid');
    if (target.pathname === '/api/v1/me/derpi/filters/7') {
      return Response.json({ filter: { id: 7, name: 'saved', hidden_tag_ids: [4, 6], spoilered_tags: ['A', 'C'] } });
    }
    lookups++;
    assert.ok(target.pathname.endsWith('/search/tags'));
    assert.deepEqual(Object.fromEntries(target.searchParams), { q: 'id:4 OR id:6', per_page: '50' });
    assert.equal(new Headers(init.headers).has('authorization'), false);
    return Response.json({
      tags: [
        { id: 4, name: 'A' },
        { id: 6, name: 'B' },
      ],
    });
  });
  const detail = await derpiFilterTags.read({ ...credential, id: 7 });
  assert.deepEqual(detail, { name: 'saved', hidden: ['a', 'b'], spoilered: ['c'] });
  assert.equal(lookups, 1);
});

test('credential replacement before or during a private read leaves the new session empty', async () => {
  const old = signIn('session', 12);
  const response = deferred();
  let calls = 0;
  env.setFetch(() => {
    calls++;
    return response.promise;
  });
  const pending = derpiFaves.read({ ...old, page: 2 });
  await flush();
  const current = signIn('session', 13);
  response.resolve(Response.json({ images: [{ id: 1 }], total: 1 }));
  await assert.rejects(pending, { kind: 'invalid' });
  await assert.rejects(derpiFilters.read(old), { kind: 'invalid' });
  await assert.rejects(derpiFilterTags.read({ ...old, id: 4 }), { kind: 'invalid' });
  assert.equal(derpiFaves.peek({ ...current, page: 2 }).data, undefined);
  assert.equal(calls, 1);
});

test('only a current filter choice can save a group; changing bindings drops an in-flight import', async (t) => {
  const hooks = createReactHarness();
  t.after(() => hooks.dispose());
  const imports = [];
  const details = [];
  let args;
  const { default: Dialog } = loadTsModule('app/block-groups/DerpiFilterImport.tsx', {
    fallbackProxy: true,
    overrides: {
      ...hooks.dependencies,
      '@/lib/hooks': { useSession: () => ({ user: readUserInfo() }) },
      '@/lib/derpiCredential': await import('@/lib/derpiCredential'),
      '@/lib/api/blockGroups': await import('@/lib/api/blockGroups'),
      '@/lib/api/errors': await import('@/lib/api/errors'),
      '@/lib/settle': await import('@/lib/settle'),
      '@/lib/resource': {
        SKIP,
        useResource(resource, next) {
          assert.equal(resource, derpiFilters);
          args = next;
          return next === SKIP ? {} : { data: [{ id: 5, name: 'filter' }] };
        },
      },
      '@/lib/resources': {
        derpiFilters,
        isCurrentDerpiCredential,
        derpiFilterTags: {
          read(input, options) {
            const detail = deferred();
            details.push({ input, options, detail });
            return detail.promise;
          },
        },
      },
      '@/app/settings/tabs': { settingsHref: () => '/settings?tab=account' },
    },
  });
  const render = async (isOpen = true) => {
    const draw = () =>
      Dialog({ isOpen, canCreate: true, onClose() {}, onImport: async (result) => imports.push(plain(result)) });
    hooks.render(draw);
    const tree = hooks.render(draw);
    await hooks.effects();
    return findElement(tree, (node) => node.props?.children === '导入')?.props;
  };
  signIn('one', 0, 'unbound');
  assert.equal(await render(), undefined);
  assert.equal(args, SKIP);
  const first = signIn('one', 1);
  await render(false);
  assert.equal(args, SKIP);
  (await render()).onClick();
  assert.deepEqual(args, first);
  assert.deepEqual(plain(details[0].input), { ...first, id: 5 });
  assert.equal(details[0].options.force, true);
  const next = signIn('one', 2);
  const filter = { name: 'new group', hidden: ['a'], spoilered: ['b'] };
  details[0].detail.resolve(filter);
  await flush();
  assert.deepEqual(imports, []);
  (await render()).onClick();
  assert.deepEqual(plain(details[1].input), { ...next, id: 5 });
  details[1].detail.resolve(filter);
  await flush();
  assert.deepEqual(imports, [{ ...filter, dropped: 0 }]);
});

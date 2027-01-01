/** Session storage guards, Derpibooru credential resolution, and tag translation negative cache. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createStorage, flush, plain } from '../helpers/env.mjs';
import { createReactHarness, findElement, loadTsModule } from '../helpers/vmLoader.mjs';

function loadSession(storage, dispatchEvent) {
  return loadTsModule('lib/hooks.ts', {
    jsx: false,
    overrides: {
      './hero/runtime': {
        getImageHeroRuntime: () => null,
        interruptImageHero: () => false,
        subscribeImageHeroRuntime: () => () => {},
      },
      react: {},
      './constants': {
        LS_KEYS: { userInfo: 'user_info' },
        MEDIA: {},
      },
    },
    globals: {
      window: { dispatchEvent },
      localStorage: storage,
      Event,
    },
  });
}

test('the device session allows only known fields and preserves token ownership', () => {
  const { storage, values } = createStorage();
  let announcements = 0;
  const session = loadSession(storage, () => {
    announcements += 1;
  });

  values.set('user_info', JSON.stringify({ token: 'B', username: 'account B' }));
  assert.equal(session.updateUserInfo('A', { username: 'late A' }), false);
  assert.equal(session.clearUserInfo('A'), false);
  assert.equal(session.readUserInfo().token, 'B');
  assert.equal(announcements, 0);
  const sessionData = {
    token: 'B',
    username: 'account B',
    id: '42',
    api_key: 'secret',
    arbitrary: 'secret',
    upstream_identity: { id: 9, name: 'not verified' },
  };
  values.set('user_info', JSON.stringify(sessionData));
  assert.deepEqual(plain(session.readUserInfo()), { token: 'B', username: 'account B', upstream_identity: null });
  assert.equal(session.updateUserInfo('B', { username: 'new name', untrusted: 'secret' }), true);
  assert.doesNotMatch(storage.getItem('user_info'), /secret/);
  assert.equal(session.updateUserInfo('B', { username: 'new name', untrusted: 'secret' }), true);
  assert.equal(announcements, 1, 'unchanged values do not publish again');

  session.updateUserInfo('B', { email_pending: 'name@example.test', email_pending_verification: 'challenge' });
  const merged = session.mergeSessionUser(
    { ...session.readUserInfo(), csrfToken: 'csrf-b' },
    {
      id: 7,
      username: 'updated profile',
      experience: 350,
      token: 'secret',
      csrfToken: 'secret',
      password: 'secret',
      email_pending: 'secret',
      upstream_identity: { id: 42, name: 'saved-owner', api_key: 'secret' },
      upstream_credential_status: 'verified',
      settings: { showFaves: true, publicFaveFolderIds: [5], arbitrary: 'secret' },
      equipped_badges: [{ id: 4, name: 'A', color: '#fff', extra: 'secret' }],
    },
  );
  assert.equal(merged.token, 'B');
  assert.equal(merged.csrfToken, 'csrf-b');
  assert.equal(merged.email_pending, 'name@example.test');
  assert.equal(merged.email_pending_verification, 'challenge');
  assert.equal(merged.level, 4);
  assert.deepEqual(plain(merged.upstream_identity), { id: 42, name: 'saved-owner' });
  assert.equal(merged.upstream_credential_status, 'verified');
  assert.deepEqual(plain(merged.settings), { showFaves: true, publicFaveFolderIds: [5] });
  assert.deepEqual(plain(merged.equipped_badges), [{ id: 4, name: 'A', color: '#fff' }]);
  assert.doesNotMatch(JSON.stringify(merged), /secret/);
  session.updateUserInfo('B', merged);
  session.writeUserInfo({ ...merged, apiKey: 'secret', custom: { value: 'secret' } });
  assert.deepEqual(JSON.parse(storage.getItem('user_info')), plain(merged));
  session.clearUserInfo('B');
  assert.equal(session.readToken(), null);
  assert.throws(() => session.writeUserInfo({ token: ' ' }), /登录信息无效/);

  for (const invalid of ['null', '[]', '42', '{"token":123}', '{"token":""}', 'invalid']) {
    values.set('user_info', invalid);
    assert.equal(session.readUserInfo(), null);
  }
});

test('a late account read cannot restore a superseded binding or resurrect a cleared one', () => {
  const { storage } = createStorage();
  const session = loadSession(storage, () => {});
  const stored = {
    token: 'owner',
    id: 7,
    upstream_credential_status: 'verified',
    upstream_identity: { id: 12, name: 'A' },
    upstream_binding_revision: 1,
    upstream_credential_revision: 2,
  };
  const incoming = { ...stored, upstream_credential_revision: 3, experience: 0 };
  for (const change of [
    { upstream_binding_revision: 3, upstream_identity: { id: 13, name: 'B' } },
    { upstream_credential_status: 'unbound', upstream_identity: null },
    { upstream_credential_status: 'invalid', upstream_identity: null },
  ]) {
    session.writeUserInfo(stored);
    const fresh = session.mergeSessionUser(stored, { ...incoming, ...change });
    session.updateUserInfo('owner', fresh);
    const late = session.mergeSessionUser(session.readUserInfo(), stored);
    assert.equal(late.upstream_credential_status, change.upstream_credential_status ?? 'verified');
    assert.equal(late.upstream_credential_revision, 3);
    assert.equal(late.upstream_identity?.id, change.upstream_identity?.id);
  }
});

test('verified accounts work without a local key; unknown and unverified states never impersonate a binding', () => {
  const { apiKeyPrompt, apiKeyVerified, derpiCredential } = loadTsModule('lib/derpiCredential.ts', { jsx: false });
  const prompt = (status) => apiKeyPrompt(status, '未绑定');
  assert.equal(prompt('unbound').title, '需要绑定 API Key');
  assert.equal(prompt('no_activity').title, '需要核验 API Key');
  assert.equal(prompt('invalid').title, 'API Key 已失效');
  assert.equal(prompt(undefined), null);
  const user = { token: 'A', upstream_credential_revision: 2 };
  for (const status of ['invalid', 'unbound', 'no_activity', undefined]) {
    assert.equal(apiKeyVerified(status), false);
    assert.equal(derpiCredential({ ...user, upstream_credential_status: status }), null);
  }
  for (const status of ['key_verified', 'verified']) {
    assert.equal(apiKeyVerified(status), true);
    assert.equal(prompt(status), null);
    const current = { ...user, upstream_credential_status: status };
    assert.deepEqual({ ...derpiCredential(current) }, { token: 'A', revision: 2 });
    for (const revision of [undefined, -1, 1.2, '2', NaN]) {
      assert.equal(derpiCredential({ ...current, upstream_credential_revision: revision }), null);
    }
  }
});

test('binding with no visible interactions gives one actionable instruction, not a false identity', async () => {
  const hooks = createReactHarness();
  const toasts = [];
  const saved = [];
  const copy = loadTsModule('lib/derpiCredential.ts', { jsx: false });
  const credential = { has_key: true, identity: { status: 'key_verified', id: null, name: null } };
  const { default: ApiKeyDialog } = loadTsModule('app/settings/ApiKeyDialog.tsx', {
    fallbackProxy: true,
    overrides: {
      ...hooks.dependencies,
      '@/lib/hooks': { readToken: () => 'owner' },
      '@/lib/api/picpony': {
        saveApikey: async (_token, { expected_revision }) => {
          assert.equal(expected_revision, 0);
          return credential;
        },
      },
      '@/lib/derpiCredential': copy,
      '@/lib/useFieldErrors': { useFieldErrors: () => ({ check: () => true, field: () => ({}), clear() {} }) },
      '@/components/Toast': { showToast: (...args) => toasts.push(args) },
    },
  });
  const submit = async () => {
    let revision = 0;
    const render = () =>
      hooks.render(() =>
        ApiKeyDialog({
          open: true,
          token: 'owner',
          bound: true,
          revision,
          onSaved: (...args) => saved.push(args),
          onClose() {},
        }),
      );
    const field = findElement(render(), (node) => node.props?.name === 'derpibooru-api-key');
    assert.equal(field.props.value, '');
    field.props.onChange({ target: { value: 'synthetic' } });
    revision++; // Another device changed the account between opening and saving.
    await findElement(render(), (node) => node.type === 'form').props.onSubmit({ preventDefault() {} });
  };
  await submit();
  assert.deepEqual(saved, [[credential]]);
  assert.deepEqual(toasts, [['请在 Derpibooru 点赞或收藏一张图片，再回来点「核验」', 'info']]);
  credential.identity = { status: 'verified', id: 7, name: 'Pony' };
  await submit();
  assert.deepEqual(toasts[1], ['已绑定，Derpibooru 账号为 Pony', 'success']);
  hooks.dispose();
});

test('P2-F10: clearing a session answers true once, even when storage refuses the removal', () => {
  const { storage } = createStorage();
  const events = [];
  let blockRemove = false;
  const guardedStorage = {
    getItem: (key) => storage.getItem(key),
    setItem: (key, value) => storage.setItem(key, value),
    removeItem: (key) => {
      if (blockRemove) throw new Error('SecurityError');
      storage.removeItem(key);
    },
  };
  const session = loadSession(guardedStorage, (event) => {
    events.push(event.type);
    return true;
  });

  session.writeUserInfo({ token: 'stuck', username: 'pony' });
  blockRemove = true;
  assert.equal(session.clearUserInfo('stuck'), true, 'the first 401 ends the session');
  assert.equal(session.clearUserInfo('stuck'), false, 'a second 401 for the same token is not a second ending');
  assert.equal(
    events.filter((type) => type === 'user_info_updated').length,
    2,
    'one for the sign-in, one for the ending',
  );
  /* A new sign-in with the same token (storage that never let go of it) can be ended again. */
  blockRemove = false;
  session.writeUserInfo({ token: 'stuck', username: 'pony' });
  blockRemove = true;
  assert.equal(session.clearUserInfo('stuck'), true);
});

const tagKeys = { tagTranslations: 'picpony_tag_translations_v2', tagGlossaryChanged: 'glossary-change' };
function loadTags(storage, getTagTranslations, window = {}) {
  return loadTsModule('lib/tagTranslations.ts', {
    jsx: false,
    globals: { window, localStorage: storage },
    overrides: { '@/lib/api/picpony': { getTagTranslations }, '@/lib/constants': { LS_KEYS: tagKeys } },
  });
}

test('a dictionary change in another tab invalidates memory and suppresses late glossary batches', async () => {
  const { storage } = createStorage();
  let resolve;
  const pending = new Promise((done) => {
    resolve = done;
  });
  const events = new EventTarget();
  const tags = loadTags(storage, () => pending, events);
  let refreshes = 0;
  const unbind = tags.bindTagGlossaryRefresh(() => refreshes++);
  tags.rememberTagGlossary({ translations: { cached: '旧词' }, categories: {} });
  let delivered = false;
  const read = tags.loadTagTranslations(['pony'], () => {
    delivered = true;
  });
  const editor = loadTags(storage, () => null);
  editor.clearTagGlossary();
  events.dispatchEvent(Object.assign(new Event('storage'), { key: 'glossary-change' }));
  resolve({ translations: { pony: '过期词' }, categories: {} });
  await read;
  assert.equal(tags.peekTagTranslations(['cached']).cached, undefined);
  assert.equal(tags.peekTagTranslations(['pony']).pony, undefined);
  assert.equal(storage.getItem('picpony_tag_translations_v2'), null);
  assert.equal(delivered, false);
  unbind();
  events.dispatchEvent(Object.assign(new Event('storage'), { key: 'glossary-change' }));
  assert.equal(refreshes, 1);
});

test('tag categories travel with glossary hits, untranslated rows, concurrent reads and SSR seeds', async () => {
  const { storage } = createStorage();
  let calls = 0;
  const open = () =>
    loadTags(storage, async () => {
      calls++;
      return { translations: { pony: '小马' }, categories: { pony: 'species', trixie: 'character' } };
    });
  const tags = open();
  const names = ['species:PONY', 'trixie'];
  const check = (translations, categories) => {
    assert.equal(translations.pony, '小马');
    assert.equal(translations.trixie, null);
    assert.deepEqual({ ...categories }, { pony: 'species', trixie: 'character' });
  };
  await Promise.all([tags.loadTagTranslations(names, check), tags.loadTagTranslations(names, check)]);
  tags.rememberTagGlossary({ translations: { g4: null }, categories: { g4: 'origin' } });
  const reloaded = open();
  await reloaded.loadTagTranslations(names, check);
  assert.equal(reloaded.peekTagGlossary(['g4']).categories.g4, 'origin');
  assert.equal(calls, 1);
});

test('English labels keep semantic colours without fetching names for name-only surfaces', async () => {
  const hooks = createReactHarness();
  const { storage } = createStorage();
  const reads = [];
  const tags = loadTags(storage, async (keys) => {
    reads.push([...keys]);
    return { translations: { pony: '小马' }, categories: { pony: 'species' } };
  });
  const { useTagLabels, useTagNames } = loadTsModule('components/subscriptions/useTagNames.ts', {
    globals: { window: { setTimeout, clearTimeout } },
    overrides: {
      react: hooks.react,
      '@/lib/constants': { LS_KEYS: {} },
      '@/lib/useGlossaryEpoch': { useGlossaryEpoch: () => 0 },
      '@/lib/settingsSync': { useSyncedSetting: () => false },
      '@/lib/tagTranslations': tags,
    },
  });
  const render = () =>
    hooks.render(() => {
      const name = useTagNames(['trixie']);
      return { name, ...useTagLabels(['pony']) };
    });
  render();
  await hooks.effects();
  const labels = render();
  assert.deepEqual(reads, [['pony']]);
  assert.equal(labels.name('trixie'), null);
  assert.equal(labels.nameOf('pony'), null);
  assert.equal(labels.categoryOf('pony'), 'species');
  hooks.dispose();
});

test('legacy glossary names survive failed upgrades and are replaced together with their category', async () => {
  const t = Date.now() - 1000;
  const legacy = { pony: { c: '旧名', t }, trixie: { c: '特丽克西', t } };
  const { storage } = createStorage({ [tagKeys.tagTranslations]: JSON.stringify({ stamp: null, entries: legacy }) });
  let calls = 0;
  const tags = loadTags(storage, async () => {
    if (++calls === 1) throw new TypeError('offline');
    return { translations: { trixie: '崔克西' }, categories: { trixie: 'character' } };
  });
  tags.rememberTagGlossary({ translations: { pony: '小马' }, categories: { pony: 'species' } });
  const saved = () => JSON.parse(storage.getItem(tagKeys.tagTranslations)).entries;
  assert.equal(saved().pony.c, '小马');
  assert.equal(saved().pony.category, 'species');
  assert.ok(saved().pony.t >= t);
  const names = await tags.loadTagTranslations(['trixie'], (part, categories) => {
    assert.equal(part.trixie, '特丽克西');
    assert.deepEqual({ ...categories }, {});
  });
  assert.equal(names.trixie, '特丽克西');
  assert.deepEqual(saved().trixie, legacy.trixie, 'the failed upgrade is not a cached category miss');
  await tags.loadTagTranslations(['trixie'], (part, categories) => {
    assert.equal(part.trixie, '崔克西');
    assert.equal(categories.trixie, 'character');
  });
  assert.equal(calls, 2);
});

test('FIFO eviction cannot separate a category from its cached, fetched or shared name', async () => {
  const t = Date.now();
  const full = { pony: { c: '小马', category: 'species', t }, trixie: { c: '旧名', t } };
  for (let i = 0; i < 1998; i++) full[`tag${i}`] = { c: null, category: '', t };
  let calls = 0;
  const open = () => {
    const { storage } = createStorage({ [tagKeys.tagTranslations]: JSON.stringify({ stamp: null, entries: full }) });
    return loadTags(storage, async () => {
      calls++;
      return { translations: { trixie: '崔克西' }, categories: { trixie: 'character', g4: 'origin' } };
    });
  };
  const read = async (tags, names) => {
    const parts = [];
    const result = await tags.loadTagTranslations(names, (translations, categories) => {
      parts.push([{ ...translations }, { ...categories }]);
    });
    assert.equal(parts.length, 1);
    assert.deepEqual({ ...result }, parts[0][0]);
    return parts[0];
  };

  const first = open();
  const cached = read(first, ['pony']);
  first.rememberTagGlossary({ translations: { g4: null }, categories: { g4: 'origin' } });
  assert.equal(first.peekTagTranslations(['pony']).pony, undefined, 'evicted before the cache-hit callback');
  assert.deepEqual(await cached, [{ pony: '小马' }, { pony: 'species' }]);

  const second = open();
  const owner = read(second, ['trixie', 'g4']);
  const joined = read(second, ['character:TRIXIE']);
  assert.deepEqual(await owner, [
    { trixie: '崔克西', g4: null },
    { trixie: 'character', g4: 'origin' },
  ]);
  assert.deepEqual(await joined, [{ trixie: '崔克西' }, { trixie: 'character' }]);
  assert.equal(calls, 1, 'joining a subset never repeats the request');
});

test('tag translation cache persists negative misses with TTL without poisoning on network errors', async () => {
  const { storage } = createStorage();
  let calls = 0;
  let now = Date.now();
  let fail = false;
  const makeTags = () =>
    loadTsModule('lib/tagTranslations.ts', {
      jsx: false,
      overrides: {
        '@/lib/constants': { LS_KEYS: tagKeys },
        '@/lib/api/picpony': {
          getTagTranslations: async () => {
            calls += 1;
            if (fail) throw new TypeError('offline');
            return { translations: { pony: '小马' }, categories: {} };
          },
        },
      },
      globals: { window: {}, localStorage: storage, Date: { now: () => now } },
    });

  let tags = makeTags();
  let partial;
  await tags.loadTagTranslations(['species:pony', 'unknown'], (value) => {
    partial = value;
  });
  assert.equal(partial.pony, '小马');
  assert.equal(partial.unknown, null, 'a miss is published, so the view stops asking');
  await tags.loadTagTranslations(['unknown']);
  assert.equal(calls, 1, 'in-memory negative cache');

  tags = makeTags();
  await tags.loadTagTranslations(['unknown']);
  assert.equal(calls, 1, 'persisted negative cache survives reload');

  now += 24 * 60 * 60 * 1000 + 1;
  await tags.loadTagTranslations(['unknown']);
  assert.equal(calls, 2, 'negative TTL expires within the same session');

  fail = true;
  await tags.loadTagTranslations(['offline'], (value) => {
    partial = value;
  });
  assert.equal(partial.offline, undefined);
  assert.equal(
    JSON.parse(storage.getItem(tagKeys.tagTranslations)).entries.offline,
    undefined,
    'a network failure does not poison the persistent dictionary cache',
  );

  fail = false;
  await tags.loadTagTranslations(['offline']);
  assert.equal(calls, 4, 'later visits can retry a failed request');
  assert.equal(tags.tagTranslationKey('species:PONY'), 'pony');
  assert.deepEqual(['oc:Pony', 'artist:Pony', 'Pony'].map(tags.tagTranslationKey), ['oc:pony', 'artist:pony', 'pony']);
});

test('chip removal follows committed keyboard deletes, not pointer clicks or a stale focus', async () => {
  const ui = createReactHarness();
  const document = { body: {}, activeElement: null };
  const { useChipRemovalFocus } = loadTsModule('lib/useChipRemovalFocus.ts', {
    overrides: ui.dependencies,
    globals: { document },
  });
  const button = () => ({
    isConnected: true,
    focus() {
      document.activeElement = this;
    },
  });
  const field = button();
  const row = { querySelectorAll: () => buttons };
  const buttons = [button(), button(), button()];
  const render = () => ui.render(() => useChipRemovalFocus(() => field.focus()));
  const activate = (target, detail = 0) => {
    target.focus();
    const handlers = render();
    handlers.onClickCapture({ currentTarget: row, target, detail });
    return handlers;
  };
  const remove = async (target) => {
    target.isConnected = false;
    if (document.activeElement === target) document.activeElement = document.body;
    render();
    await ui.effects();
  };
  const [first, middle, last] = buttons;
  activate(middle);
  await ui.effects();
  assert.equal(document.activeElement, middle, 'the request alone must not move focus');
  await remove(middle);
  assert.equal(document.activeElement, last);
  activate(last);
  await remove(last);
  assert.equal(document.activeElement, first);
  activate(first);
  await remove(first);
  assert.equal(document.activeElement, field);

  const pointer = button();
  const delayed = button();
  buttons.push(pointer, delayed);
  activate(pointer, 1);
  await remove(pointer);
  assert.equal(document.activeElement, document.body);
  activate(delayed).onBlurCapture();
  await remove(delayed);
  assert.equal(document.activeElement, document.body, 'leaving the row cancels a delayed handoff');
  ui.dispose();
});

test('fresh server names replace valid negative cache and old in-flight answers cannot restore it', async () => {
  const { storage } = createStorage();
  let resolve;
  const tags = loadTags(
    storage,
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  tags.rememberTagGlossary({ translations: { pony: null }, categories: { pony: 'species' } });
  tags.rememberTagGlossary({ translations: { pony: '小马' }, categories: { pony: 'species' } });
  assert.equal(tags.peekTagTranslations(['pony']).pony, '小马');
  const pending = tags.loadTagTranslations(['trixie']);
  tags.rememberTagGlossary({ translations: { trixie: '崔克西' }, categories: { trixie: 'character' } });
  resolve({ translations: { trixie: '旧名' }, categories: { trixie: 'general' } });
  assert.equal((await pending).trixie, '崔克西');
  assert.equal(tags.peekTagTranslations(['trixie']).trixie, '崔克西');
});

test('policy changes discard late replies; a zero TTL only serves the current readers', async () => {
  const { storage } = createStorage();
  let resolve;
  let count = 0;
  const tags = loadTags(storage, () => {
    count++;
    return new Promise((done) => {
      resolve = done;
    });
  });
  const old = tags.loadTagTranslations(['pony']);
  tags.adoptGlossaryPolicy({ hit_seconds: 0, miss_seconds: 0, revision: 1 });
  resolve({ translations: { pony: '旧译名' }, categories: { pony: 'species' } });
  assert.deepEqual(Object.keys(await old), []);
  assert.equal(tags.peekTagTranslations(['pony']).pony, undefined);
  const next = tags.loadTagTranslations(['pony']);
  resolve({ translations: { pony: '小马' }, categories: { pony: 'species' } });
  assert.equal((await next).pony, '小马');
  assert.equal(tags.peekTagTranslations(['pony']).pony, undefined);
  const again = tags.loadTagTranslations(['pony']);
  resolve({ translations: { pony: '小马' }, categories: { pony: 'species' } });
  await again;
  assert.equal(count, 3);
  assert.ok(!storage.getItem(tagKeys.tagTranslations)?.includes('小马'));
  const reopened = loadTags(storage, async () => {
    throw new TypeError('offline');
  });
  assert.deepEqual({ ...(await reopened.loadTagTranslations(['pony'])) }, {});
});

test('a newer policy survives reload, rejects rollback and blocks a stale tab from persisting old answers', async () => {
  const { storage } = createStorage();
  const open = () => loadTags(storage, async () => ({ translations: { pony: '新译' }, categories: {} }));
  const old = open();
  old.rememberTagGlossary({ translations: { pony: '旧译' }, categories: {} });
  const delayed = open();
  assert.equal(delayed.peekTagTranslations(['pony']).pony, '旧译');
  const current = open();
  const policy = { hit_seconds: 20, miss_seconds: 5, revision: 2 };
  current.adoptGlossaryPolicy(policy);
  await current.loadTagTranslations(['pony']);
  current.adoptGlossaryPolicy({ ...policy, revision: 1 });
  assert.throws(() => current.adoptGlossaryPolicy({ ...policy, hit_seconds: -1, revision: 3 }));
  old.rememberTagGlossary({ translations: { trixie: '旧词' }, categories: {} });
  // No storage event yet: a delayed policy response must not roll back the shared stamp.
  delayed.adoptGlossaryPolicy({ ...policy, revision: 1 });
  assert.equal(delayed.peekTagTranslations(['pony']).pony, '新译');
  const reopened = open();
  assert.equal(reopened.peekTagTranslations(['pony']).pony, '新译');
  reopened.adoptGlossaryPolicy(policy);
  assert.equal(reopened.glossaryEpoch(), 0);
  assert.equal(reopened.peekTagTranslations(['pony']).pony, '新译');
  reopened.adoptGlossaryPolicy({ ...policy, revision: 3 });
  assert.equal(reopened.peekTagTranslations(['pony']).pony, undefined);
});

test('SSR acquisition time guards newer answers and expiry; exact reads only recheck matching misses', async () => {
  const { storage } = createStorage();
  const tags = loadTags(storage, async (keys) => {
    assert.deepEqual([...keys], ['pony']);
    return { translations: { pony: '新名，别名' }, categories: { pony: 'species' } };
  });
  tags.rememberTagGlossary({ translations: { pony: null, other: null }, categories: {} });
  tags.recheckGlossaryMiss('character:other');
  assert.equal(tags.peekTagTranslations(['other']).other, null);
  tags.recheckGlossaryMiss('PONY');
  await tags.loadTagTranslations(['pony']);
  tags.recheckGlossaryMiss('pony');
  const old = { translations: { pony: '旧名' }, categories: { pony: 'general' }, fetchedAt: Date.now() - 1000 };
  tags.rememberTagGlossary(old);
  assert.equal(tags.peekTagTranslations(['pony']).pony, '新名，别名');
  tags.clearTagGlossary();
  tags.rememberTagGlossary(old);
  assert.equal(tags.peekTagTranslations(['pony']).pony, undefined);
  const reloaded = loadTags(storage, async () => null);
  reloaded.rememberTagGlossary(old);
  assert.equal(reloaded.peekTagTranslations(['pony']).pony, undefined);
});

test('expired translations stay unknown when the next request fails', async () => {
  const { storage } = createStorage();
  let now = Date.now();
  const tags = loadTsModule('lib/tagTranslations.ts', {
    globals: { window: {}, localStorage: storage, Date: { now: () => now } },
    overrides: {
      '@/lib/constants': { LS_KEYS: tagKeys },
      '@/lib/api/picpony': {
        getTagTranslations: async () => {
          throw new TypeError('offline');
        },
      },
    },
  });
  tags.adoptGlossaryPolicy({ hit_seconds: 1, miss_seconds: 1, revision: 1 });
  tags.rememberTagGlossary({ translations: { pony: '旧名', unknown: null }, categories: {} });
  now += 1000;
  assert.deepEqual({ ...(await tags.loadTagTranslations(['pony', 'unknown'])) }, {});
});

test('subscription labels deliver zero-TTL categories and leave the placeholder on lookup failure', async () => {
  const { storage } = createStorage();
  const hooks = createReactHarness();
  let online = true;
  const tags = loadTags(storage, async () => {
    if (!online) throw new TypeError('offline');
    return { translations: { pony: '小马' }, categories: { pony: 'species' } };
  });
  tags.adoptGlossaryPolicy({ hit_seconds: 0, miss_seconds: 0, revision: 1 });
  const { useTagLabels } = loadTsModule('components/subscriptions/useTagNames.ts', {
    globals: { window: { setTimeout, clearTimeout } },
    overrides: {
      react: hooks.react,
      '@/lib/constants': { LS_KEYS: tagKeys },
      '@/lib/useGlossaryEpoch': { useGlossaryEpoch: tags.glossaryEpoch },
      '@/lib/settingsSync': { useSyncedSetting: () => true },
      '@/lib/tagTranslations': tags,
    },
  });
  const render = () => hooks.render(() => useTagLabels(['pony']));
  render();
  await hooks.effects();
  assert.equal(render().nameOf('pony'), '小马');
  assert.equal(render().categoryOf('pony'), 'species');
  online = false;
  tags.clearTagGlossary();
  render();
  await hooks.effects();
  assert.equal(render().nameOf('pony'), null);
  assert.equal(render().categoryOf('pony'), undefined);
  hooks.dispose();
});

test('cold batches install their own policy, including a zero TTL, without discarding themselves', async () => {
  const { storage } = createStorage();
  let calls = 0;
  const cachePolicy = { hit_seconds: 0, miss_seconds: 3600, revision: 4 };
  const open = () =>
    loadTags(storage, async () => {
      calls++;
      return { translations: { pony: '小马' }, categories: { pony: 'species' }, cache_policy: cachePolicy };
    });
  const tags = open();
  const names = await tags.loadTagTranslations(['pony', 'new']);
  assert.deepEqual({ ...names }, { pony: '小马', new: null });
  assert.equal(calls, 1);
  assert.equal(tags.glossaryEpoch(), 0);
  assert.deepEqual({ ...open().peekTagTranslations(['pony', 'new']) }, { new: null });
  tags.rememberTagGlossary({
    translations: { new: '过期词' },
    categories: {},
    fetchedAt: Date.now(),
    cache_policy: { ...cachePolicy, revision: 3, hit_seconds: 3600 },
  });
  assert.equal(tags.peekTagTranslations(['new']).new, null);
});

test('one policy poller serves visible readers, ignores offline intervals and stops at the last release', async () => {
  const { storage } = createStorage();
  const window = new EventTarget();
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const navigator = { onLine: true };
  const timers = new Set();
  window.setInterval = (tick, ms) => {
    assert.equal(ms, 15000);
    timers.add(tick);
    return tick;
  };
  window.clearInterval = (tick) => timers.delete(tick);
  let calls = 0;
  let published = 0;
  const tags = loadTsModule('lib/tagTranslations.ts', {
    globals: { window, document, navigator, localStorage: storage },
    overrides: {
      '@/lib/constants': { LS_KEYS: tagKeys },
      '@/lib/api/picpony': {
        getGlossaryPolicy: async () => {
          calls++;
          if (calls === 1) throw new TypeError('offline');
          return { hit_seconds: 100, miss_seconds: 5, revision: 1 };
        },
      },
    },
  });
  const release = tags.subscribeGlossary(() => published++);
  const other = tags.subscribeGlossary(() => {});
  assert.equal(timers.size, 1);
  assert.equal(calls, 0, 'a cold reader can learn the policy from the batch');
  tags.rememberTagGlossary({
    translations: { pony: '小马' },
    categories: {},
    fetchedAt: Date.now(),
    cache_policy: { hit_seconds: 2592000, miss_seconds: 86400, revision: 0 },
  });
  other();
  release();
  const remount = tags.subscribeGlossary(() => published++);
  assert.equal(calls, 0, 'back navigation within the same interval reuses the batch policy');
  const [tick] = timers;
  document.visibilityState = 'hidden';
  tick();
  document.visibilityState = 'visible';
  navigator.onLine = false;
  tick();
  assert.equal(calls, 0);
  navigator.onLine = true;
  window.dispatchEvent(new Event('online'));
  window.dispatchEvent(new Event('focus'));
  await flush();
  assert.equal(calls, 1);
  assert.equal(tags.peekTagTranslations(['pony']).pony, '小马');
  tick();
  await flush();
  assert.equal(published, 1);
  assert.equal(tags.peekTagTranslations(['pony']).pony, undefined);
  remount();
  assert.equal(timers.size, 0);
  window.dispatchEvent(new Event('focus'));
  assert.equal(calls, 2);
});

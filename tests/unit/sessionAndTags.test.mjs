/** Session storage guards, Derpibooru credential resolution, and tag translation negative cache. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createStorage } from '../helpers/env.mjs';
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
        LS_KEYS: { userInfo: 'user_info', derpiApiKey: 'derpi_api_key' },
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

test('session updates enforce token ownership, preserve Derpi credentials, and reject malformed storage', () => {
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
  assert.equal(session.writeDerpiApiKey('B', 'new-key'), true);
  assert.equal(session.readUserInfo().username, 'account B');
  assert.equal(session.readDerpiApiKey(), 'new-key');
  assert.equal(storage.getItem('derpi_api_key'), 'new-key');
  assert.equal(announcements, 1);
  assert.equal(session.writeDerpiApiKey('B', 'new-key'), true);
  assert.equal(announcements, 1, 'unchanged values do not publish again');

  // Merging a fresh GET /me response preserves device-local token, csrfToken and derpiApiKey.
  const merged = session.mergeSessionUser(
    { ...session.readUserInfo(), csrfToken: 'csrf-b' },
    {
      id: 7,
      username: 'updated profile',
      experience: 350,
      upstream_identity: { id: 42, name: 'saved-owner' },
      upstream_credential_status: 'verified',
    },
  );
  assert.equal(merged.token, 'B');
  assert.equal(merged.csrfToken, 'csrf-b');
  assert.equal(merged.derpiApiKey, 'new-key');
  assert.equal(merged.level, 4);
  assert.deepEqual(merged.upstream_identity, { id: 42, name: 'saved-owner' });
  assert.equal(merged.upstream_credential_status, 'verified');
  session.updateUserInfo('B', merged);
  assert.equal(storage.getItem('derpi_api_key'), 'new-key');

  assert.equal(session.writeDerpiApiKey('B', 'verified-key'), true);
  assert.equal(session.readDerpiApiKey(), 'verified-key');
  assert.equal(storage.getItem('derpi_api_key'), 'verified-key');

  assert.equal(session.writeDerpiApiKey('B', null), true);
  assert.equal(session.readUserInfo().derpiApiKey, undefined);
  assert.equal(session.readDerpiApiKey(), null);
  assert.equal(storage.getItem('derpi_api_key'), null, 'an explicit unbind still clears the key');

  values.set('derpi_api_key', 'new-key');
  session.clearUserInfo('B');
  assert.equal(session.readToken(), null);
  assert.equal(storage.getItem('derpi_api_key'), null);

  for (const invalid of ['null', '[]', '42', '{"token":123}', '{"token":""}', 'invalid']) {
    values.set('user_info', invalid);
    assert.equal(session.readUserInfo(), null);
  }
});

test('a late account read cannot restore a superseded device key or resurrect a cleared one', () => {
  const { storage } = createStorage();
  const session = loadSession(storage, () => {});
  const stored = {
    token: 'owner',
    id: 7,
    upstream_credential_status: 'verified',
    upstream_identity: { id: 12, name: 'A' },
    upstream_binding_revision: 1,
    upstream_credential_revision: 2,
    derpiApiKey: 'old',
  };
  const incoming = { ...stored, upstream_credential_revision: 3, experience: 0 };
  delete incoming.derpiApiKey;
  assert.equal(session.mergeSessionUser(stored, incoming).derpiApiKey, 'old');
  for (const change of [
    { upstream_binding_revision: 3, upstream_identity: { id: 13, name: 'B' } },
    { upstream_credential_status: 'unbound', upstream_identity: null },
    { upstream_credential_status: 'invalid', upstream_identity: null },
  ]) {
    session.writeUserInfo(stored);
    const fresh = session.mergeSessionUser(stored, { ...incoming, ...change });
    session.updateUserInfo('owner', fresh);
    assert.equal(session.readDerpiApiKey(), null);
    const late = session.mergeSessionUser(session.readUserInfo(), stored);
    assert.equal(late.derpiApiKey, undefined);
    assert.equal(late.upstream_credential_revision, 3);
    assert.equal(late.upstream_identity?.id, change.upstream_identity?.id);
  }
});

test('Derpibooru prompts distinguish binding, verification, refusal and a missing device copy', () => {
  const { apiKeyPrompt, apiKeyVerified, deviceApiKey } = loadTsModule('lib/derpiCredential.ts', { jsx: false });
  const title = (status) => apiKeyPrompt(status, '未绑定').title;
  assert.equal(title('unbound'), '需要绑定 API Key');
  assert.equal(title('no_activity'), '需要核验 API Key');
  assert.equal(title('invalid'), 'API Key 已失效');
  assert.equal(title('verified'), '本设备未填写 API Key');
  assert.equal(title('key_verified'), '本设备未填写 API Key');
  for (const state of ['unbound', 'no_activity', 'invalid', undefined]) assert.equal(apiKeyVerified(state), false);
  for (const state of ['key_verified', 'verified']) assert.equal(apiKeyVerified(state), true);
  assert.notEqual(title(undefined), title('unbound'));
  const user = { token: 'A', derpiApiKey: ' local ' };
  for (const status of ['invalid', 'unbound']) {
    assert.equal(deviceApiKey({ ...user, upstream_credential_status: status }), null);
  }
  for (const status of ['no_activity', 'key_verified', 'verified']) {
    assert.equal(deviceApiKey({ ...user, upstream_credential_status: status }), 'local');
    assert.equal(deviceApiKey({ token: 'A', upstream_credential_status: status }), null);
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
      '@/lib/hooks': { readToken: () => 'owner', writeDerpiApiKey() {} },
      '@/lib/api/picpony': { saveApikey: async () => credential },
      '@/lib/derpiCredential': copy,
      '@/lib/useFieldErrors': { useFieldErrors: () => ({ check: () => true, field: () => ({}) }) },
      '@/components/Toast': { showToast: (...args) => toasts.push(args) },
    },
  });
  const submit = async () => {
    const view = hooks.render(() =>
      ApiKeyDialog({
        open: true,
        token: 'owner',
        current: 'synthetic',
        bound: false,
        revision: 0,
        onSaved: (value) => saved.push(value),
        onClose() {},
      }),
    );
    await findElement(view, (node) => node.type === 'form').props.onSubmit({ preventDefault() {} });
  };
  await submit();
  assert.equal(saved.length, 1);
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

function loadTags(storage, getTagTranslations) {
  return loadTsModule('lib/tagTranslations.ts', {
    jsx: false,
    globals: { window: {}, localStorage: storage },
    overrides: { '@/lib/api/picpony': { getTagTranslations } },
  });
}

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
  const { storage } = createStorage({ picpony_tag_translations_v1: JSON.stringify(legacy) });
  let calls = 0;
  const tags = loadTags(storage, async () => {
    if (++calls === 1) throw new TypeError('offline');
    return { translations: { trixie: '崔克西' }, categories: { trixie: 'character' } };
  });
  tags.rememberTagGlossary({ translations: { pony: '小马' }, categories: { pony: 'species' } });
  const saved = () => JSON.parse(storage.getItem('picpony_tag_translations_v1'));
  assert.deepEqual(saved().pony, { c: '小马', category: 'species', t }, 'seed upgrades the pair without renewing it');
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
    const { storage } = createStorage({ picpony_tag_translations_v1: JSON.stringify(full) });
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
  assert.equal(partial.offline, null);
  assert.equal(
    JSON.parse(storage.getItem('picpony_tag_translations_v1')).offline,
    undefined,
    'a network failure does not poison the persistent dictionary cache',
  );

  fail = false;
  await tags.loadTagTranslations(['offline']);
  assert.equal(calls, 4, 'later visits can retry a failed request');
  assert.equal(tags.tagTranslationKey('species:PONY'), 'pony');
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

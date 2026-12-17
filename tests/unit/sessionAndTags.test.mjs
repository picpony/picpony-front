/** Session storage guards, Derpibooru credential resolution, and tag translation negative cache. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createStorage } from '../helpers/env.mjs';
import { loadTsModule } from '../helpers/vmLoader.mjs';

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
    },
  );
  assert.equal(merged.token, 'B');
  assert.equal(merged.csrfToken, 'csrf-b');
  assert.equal(merged.derpiApiKey, 'new-key');
  assert.equal(merged.level, 4);
  assert.deepEqual(merged.upstream_identity, { id: 42, name: 'saved-owner' });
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

test('tag categories travel with glossary hits, untranslated rows, concurrent reads and SSR seeds', async () => {
  const { storage } = createStorage();
  let calls = 0;
  const open = () =>
    loadTsModule('lib/tagTranslations.ts', {
      jsx: false,
      globals: { window: {}, localStorage: storage },
      overrides: {
        '@/lib/api/picpony': {
          getTagTranslations: async () => {
            calls++;
            return { translations: { pony: '小马' }, categories: { pony: 'species', trixie: 'character' } };
          },
        },
      },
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

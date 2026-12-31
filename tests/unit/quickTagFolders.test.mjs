import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { installBrowserEnv, plain } from '../helpers/env.mjs';
import { loadTsModule } from '../helpers/vmLoader.mjs';

requireTypeStripping('quickTagFolders.test');
const env = installBrowserEnv();
beforeEach(() => env.reset());
after(() => env.restore());

const folders = await import('@/lib/quickTagFolders');
const { quickTagLayout, moveShortcuts, MAX_QUICK_FOLDERS, MAX_FOLDER_NAME } = folders;
const { LS_KEYS } = await import('@/lib/constants');
const { readToken } = await import('@/lib/hooks');
const sync = await import('@/lib/settingsSync');
const { useQuickTags } = loadTsModule('app/search/useQuickTags.ts', {
  globals: { window, localStorage, Event },
  overrides: {
    '@/lib/hooks': { readToken, useStoredValue: (key) => localStorage.getItem(key) },
    '@/lib/settingsSync': { ...sync, useSyncedSetting: sync.readSyncedSetting },
    '@/lib/quickTagFolders': folders,
    '@/lib/searchShortcuts': await import('@/lib/searchShortcuts'),
  },
});

test('folder names are bounded and unique; references follow the master list, first owner wins', () => {
  const weather = { name: '  Weather  Tags ', tags: ['Rain', 'cloud', 'absent', 'rain'] };
  const layout = quickTagLayout(
    {
      placement: 'wrong',
      folders: [
        null,
        { name: ' ' },
        { name: '全部' },
        { name: ' 未分组 ' },
        { name: 'bad\0name' },
        { name: '长'.repeat(MAX_FOLDER_NAME + 1) },
        weather,
        { name: 'weather tags', tags: ['wind'] },
        { name: '月亮', tags: ['RAIN', 'moon'] },
        { name: '空', tags: ['removed'] },
      ],
    },
    ['cloud', 'rain', 'moon', 'wind'],
  );
  assert.deepEqual(layout, {
    placement: 'below',
    folders: [
      { name: 'Weather Tags', tags: ['cloud', 'rain'] },
      { name: '月亮', tags: ['moon'] },
      { name: '空', tags: [] },
    ],
  });
  const many = Array.from({ length: MAX_QUICK_FOLDERS + 1 }, (_, i) => ({ name: String(i), tags: [] }));
  assert.deepEqual(quickTagLayout({ folders: many }).folders, many.slice(0, MAX_QUICK_FOLDERS));
});

test('batch moves assign once, allow ungrouping and never mutate the input', () => {
  const original = [
    { name: 'A', tags: ['rain', 'cloud'] },
    { name: 'B', tags: ['moon'] },
  ];
  const moved = moveShortcuts(original, ['tag:cloud', 'tag:moon', 'tag:sun', 'tag:cloud'], 'B');
  assert.deepEqual(moved, [
    { name: 'A', tags: ['rain'] },
    { name: 'B', tags: ['moon', 'cloud', 'sun'] },
  ]);
  assert.deepEqual(moveShortcuts(moved, ['tag:rain', 'tag:sun'], null), [
    { name: 'A', tags: [] },
    { name: 'B', tags: ['moon', 'cloud'] },
  ]);
  assert.deepEqual(original[0].tags, ['rain', 'cloud']);
  assert.deepEqual(moveShortcuts(moved, ['tag:cloud'], 'missing'), moved);
});

test('guest edits keep the legacy array, remove stale references and preserve tags on folder deletion', () => {
  env.values.set(LS_KEYS.guestQuickTags, '["Rain","moon","sun"]');
  env.values.set(LS_KEYS.guestQuickLayout, '{bad json');
  assert.deepEqual(plain(useQuickTags(null, false)), {
    tags: [],
    folders: [],
    placement: 'below',
    pinned: [],
    order: [],
  });
  assert.equal(useQuickTags(null, false).save({ tags: [] }), false);
  const guest = () => useQuickTags(null, true);
  assert.deepEqual(plain(guest()), {
    tags: ['rain', 'moon', 'sun'],
    folders: [],
    placement: 'below',
    pinned: [],
    order: ['tag:rain', 'tag:moon', 'tag:sun'],
  });
  const sky = { name: '天空', tags: ['rain', 'sun'] };
  assert.equal(guest().save({ folders: [sky], placement: 'above' }), true);
  assert.equal(guest().save({ tags: ['sun', 'rain', 'moon', 'moon'] }), true);
  assert.deepEqual(guest().folders[0].tags, ['sun', 'rain']);
  assert.equal(guest().save({ tags: ['moon'] }), true);
  assert.deepEqual(JSON.parse(env.values.get(LS_KEYS.guestQuickLayout)).folders, [{ name: '天空', tags: [] }]);
  assert.equal(guest().save({ tags: ['moon', 'rain'] }), true);
  assert.deepEqual(guest().folders[0].tags, []);
  assert.equal(guest().save({ folders: [] }), true);
  assert.deepEqual(plain(guest()), {
    tags: ['moon', 'rain'],
    folders: [],
    placement: 'above',
    pinned: [],
    order: ['tag:moon', 'tag:rain'],
  });
  assert.deepEqual(JSON.parse(env.values.get(LS_KEYS.guestQuickTags)), ['moon', 'rain']);
  assert.equal(env.values.has(LS_KEYS.searchQuickTags), false);
  assert.equal(env.values.has(LS_KEYS.searchQuickLayout), false);
  assert.equal(env.events.at(-1), 'settings_updated');
});

test('undo restores only removed shortcuts in their slots and keeps subsequent edits', () => {
  const guest = () => useQuickTags(null, true);
  guest().save({ tags: ['moon', 'day', 'sky'], folders: [{ name: 'Night', tags: ['moon', 'sky'] }] });
  const before = guest();
  before.save({ tags: ['day'] });
  guest().save({
    tags: ['day', 'sky', 'rain'],
    folders: [
      { name: 'Night', tags: [] },
      { name: 'Weather', tags: ['sky', 'rain'] },
    ],
    placement: 'above',
  });
  before.save((current) => folders.restoreShortcuts(current, before, ['tag:sky', 'tag:moon']));
  assert.deepEqual(plain(guest().tags), ['moon', 'day', 'sky', 'rain']);
  assert.deepEqual(plain(guest().folders), [
    { name: 'Night', tags: ['moon'] },
    { name: 'Weather', tags: ['sky', 'rain'] },
  ]);
  assert.equal(guest().placement, 'above');
});

test('picked categories persist without a folder, track only saved tags and survive undo', () => {
  for (const token of [null, 'signed-in']) {
    if (token) env.values.set(LS_KEYS.userInfo, JSON.stringify({ token }));
    const quick = () => useQuickTags(token, true);
    const categories = {
      trixie: 'character',
      pony: 'species',
      g4: 'Content_Official',
      safe: 'error',
      stray: 'origin',
      sky: 'unknown',
      'artist:pony': 'species',
    };
    assert.equal(quick().save({ tags: ['trixie', 'pony', 'g4', 'sky', 'safe', 'artist:pony'], categories }), true);
    const before = quick();
    assert.deepEqual(plain(before.categories), { trixie: 'character', pony: 'species', g4: 'content-official' });
    before.save({ tags: ['pony'], categories: { pony: 'origin' } });
    assert.deepEqual(plain(quick().categories), { pony: 'origin' });
    quick().save((current) => folders.restoreShortcuts(current, before, ['tag:trixie']));
    assert.deepEqual(plain(quick().categories), { trixie: 'character', pony: 'origin' });
    quick().save({ tags: [] });
    assert.equal(quick().categories, undefined);
  }
});

test('dictionary labels that are invalid preference keys keep their shortcut, not the category cache', () => {
  const allowed = ['a'.repeat(128), '月'.repeat(42)];
  const invalid = ['a'.repeat(129), '月'.repeat(43), 'constructor', 'prototype', '__proto__', 'a\u007fb'];
  const tags = [...allowed, ...invalid];
  const categories = Object.fromEntries(tags.map((tag) => [tag, 'character']));
  const expected = Object.fromEntries(allowed.map((tag) => [tag, 'character']));
  assert.deepEqual(quickTagLayout({ categories }, tags).categories, expected);
  env.values.set(LS_KEYS.userInfo, JSON.stringify({ token: 'owner' }));
  assert.equal(useQuickTags('owner', true).save({ tags, categories }), true);
  assert.deepEqual(sync.readSyncedSetting('searchQuickTags'), tags);
  assert.deepEqual(sync.readSyncedSetting('searchQuickLayout').categories, expected);
});

test('account edits ignore guest data and stop when the session changes', () => {
  env.values.set(LS_KEYS.guestQuickTags, '["guest"]');
  env.values.set(LS_KEYS.userInfo, JSON.stringify({ token: 'owner' }));
  const account = () => useQuickTags('owner', true);
  assert.deepEqual(plain(account()), { tags: [], folders: [], placement: 'below', pinned: [], order: [] });
  const { save } = account();
  assert.equal(save({ tags: ['SUN'], folders: [{ name: 'A', tags: ['sun'] }] }), true);
  assert.equal(save({ placement: 'above' }), true);
  assert.deepEqual(plain(account()), {
    tags: ['sun'],
    folders: [{ name: 'A', tags: ['sun'] }],
    placement: 'above',
    pinned: [],
    order: ['tag:sun'],
  });
  assert.equal(account().save({ tags: [] }), true);
  assert.deepEqual(sync.readSyncedSetting('searchQuickLayout').folders, [{ name: 'A', tags: [] }]);
  const stale = account();
  env.values.delete(LS_KEYS.userInfo);
  assert.equal(stale.save({ tags: ['lost'] }), false);
  assert.deepEqual(sync.readSyncedSetting('searchQuickTags'), []);
  assert.equal(env.values.get(LS_KEYS.guestQuickTags), '["guest"]');
});

test('a mixed drag keeps filtered and unloaded slots, projecting both legacy lists without changing management order', () => {
  env.values.set(LS_KEYS.userInfo, JSON.stringify({ token: 'owner' }));
  const account = () => useQuickTags('owner', true);
  sync.changeSyncedSetting('tagGroupOrder', [3, 1, 2]);
  sync.changeSyncedSetting('searchGroupIds', [1, 2, 3]);
  account().save({ tags: ['rain', 'group:1', 'sun'], folders: [{ name: 'Weather', tags: ['rain', 'sun'] }] });
  assert.deepEqual(account().order, ['group:1', 'group:2', 'group:3', 'tag:rain', 'tag:group:1', 'tag:sun']);
  account().reorder(['tag:sun', 'group:3', 'tag:rain', 'group:1', 'group:1', 'group:404']);
  assert.deepEqual(account().order, ['tag:sun', 'group:2', 'group:3', 'tag:rain', 'tag:group:1', 'group:1']);
  assert.deepEqual(account().pinned, [2, 3, 1]);
  assert.deepEqual(account().tags, ['sun', 'rain', 'group:1']);
  assert.deepEqual(sync.readSyncedSetting('searchQuickLayout').groupOffsets, { 2: 1, 3: 1, 1: 3 });
  account().reorder(['tag:rain', 'tag:sun']);
  assert.deepEqual(account().order, ['tag:rain', 'group:2', 'group:3', 'tag:sun', 'tag:group:1', 'group:1']);
  assert.deepEqual(account().folders[0].tags, ['rain', 'sun']);
  assert.deepEqual(sync.readSyncedSetting('tagGroupOrder'), [3, 1, 2]);
});

test('a folder drop applies the chosen slot once without disturbing unrelated tags or pins', () => {
  env.values.set(LS_KEYS.userInfo, JSON.stringify({ token: 'owner' }));
  const account = () => useQuickTags('owner', true);
  sync.changeSyncedSetting('searchGroupIds', [1]);
  account().save({
    tags: ['moon', 'rain', 'sky', 'star'],
    folders: [
      { name: 'A', tags: ['moon', 'sky'] },
      { name: 'B', tags: ['star'] },
    ],
  });
  account().reorder(['tag:moon', 'group:1', 'tag:rain', 'tag:sky', 'tag:star']);
  const { fileShortcut } = account();
  assert.equal(fileShortcut('tag:star', 'A', ['tag:moon', 'tag:star', 'tag:sky']), true);
  assert.deepEqual(account().order, ['tag:moon', 'group:1', 'tag:rain', 'tag:star', 'tag:sky']);
  assert.deepEqual(account().folders, [
    { name: 'A', tags: ['moon', 'star', 'sky'] },
    { name: 'B', tags: [] },
  ]);
  assert.equal(fileShortcut('tag:star', '未分组'), true);
  assert.deepEqual(account().folders[0].tags, ['moon', 'sky']);
  const before = plain(account());
  assert.equal(fileShortcut('tag:star', 'missing', ['tag:sky', 'tag:moon']), false);
  assert.equal(fileShortcut('tag:gone', 'A', ['tag:sky', 'tag:moon']), false);
  assert.deepEqual(plain(account()), before);
});

test('mixed keys keep a literal group:1 tag distinct during filing, removal, undo and external unpin', () => {
  env.values.set(LS_KEYS.userInfo, JSON.stringify({ token: 'owner' }));
  const account = () => useQuickTags('owner', true);
  account().save({
    tags: ['group:1', 'rain', 'sky'],
    pinned: [1, 2],
    folders: [
      { name: 'A', tags: [] },
      { name: 'B', tags: ['sky'] },
    ],
  });
  account().save(({ folders }) => ({ folders: moveShortcuts(folders, ['tag:group:1', 'group:1', 'tag:rain'], 'A') }));
  assert.deepEqual(account().folders[0], { name: 'A', tags: ['group:1', 'rain'], groupIds: [1] });
  assert.equal(account().fileShortcut('group:2', 'A', ['tag:rain', 'group:2', 'tag:group:1', 'group:1']), true);
  const before = account();
  assert.deepEqual(before.order, ['tag:rain', 'group:2', 'tag:group:1', 'group:1', 'tag:sky']);
  account().save({ tags: ['group:1', 'sky'], pinned: [2] });
  assert.deepEqual(account().order, ['group:2', 'tag:group:1', 'tag:sky']);
  assert.deepEqual(account().folders[0], { name: 'A', tags: ['group:1'], groupIds: [2] });
  account().save((current) => folders.restoreShortcuts(current, before, ['tag:rain', 'group:1']));
  assert.deepEqual(plain(account()), plain(before));
  sync.changeSyncedSetting('searchGroupIds', [2]);
  assert.deepEqual(account().folders[0].groupIds, [2]);
  sync.changeSyncedSetting('searchGroupIds', [2, 1]);
  assert.deepEqual(account().folders[0].groupIds, [2]);
});

test('folder group IDs are unique and pinned; layouts without pins remain tag-only', () => {
  const layout = {
    folders: [
      { name: 'A', tags: ['rain'], groupIds: [2, 2, 1, 8, '3', -1] },
      { name: 'B', tags: [], groupIds: [2, 3] },
    ],
  };
  assert.deepEqual(quickTagLayout(layout, ['rain'], [1, 2, 3]).folders, [
    { name: 'A', tags: ['rain'], groupIds: [1, 2] },
    { name: 'B', tags: [], groupIds: [3] },
  ]);
  assert.deepEqual(quickTagLayout(layout, ['rain'], []).folders, [
    { name: 'A', tags: ['rain'] },
    { name: 'B', tags: [] },
  ]);
});

test('mixed slots survive folder edits, adding tags, pinning from either screen and undo', () => {
  env.values.set(LS_KEYS.userInfo, JSON.stringify({ token: 'owner' }));
  const account = () => useQuickTags('owner', true);
  sync.changeSyncedSetting('searchGroupIds', [7, 4]);
  account().save({ tags: ['moon', 'sky', 'rain'] });
  account().reorder(['tag:moon', 'group:7', 'tag:sky', 'group:4', 'tag:rain']);
  account().save({ placement: 'above', folders: [{ name: 'Night', tags: ['sky', 'moon'] }] });
  const before = account();
  assert.deepEqual(before.order, ['tag:moon', 'group:7', 'tag:sky', 'group:4', 'tag:rain']);
  before.save({ tags: ['moon', 'rain'] });
  assert.deepEqual(account().order, ['tag:moon', 'group:7', 'group:4', 'tag:rain']);
  sync.changeSyncedSetting('searchGroupIds', [7, 4, 9]);
  account().save({ tags: ['moon', 'rain', 'sun'] });
  sync.changeSyncedSetting('searchGroupIds', [4, 9]);
  before.save((current) => folders.restoreShortcuts(current, before, ['tag:sky']));
  assert.deepEqual(account().order, ['tag:moon', 'tag:sky', 'group:4', 'tag:rain', 'group:9', 'tag:sun']);
  assert.deepEqual(account().folders[0].tags, ['moon', 'sky']);
  assert.equal(account().placement, 'above');
  assert.deepEqual(sync.readSyncedSetting('searchQuickLayout').groupOffsets, { 4: 2, 9: 3 });
});

test('a guest or an expired drag cannot read, add or move account pins', () => {
  env.values.set(LS_KEYS.userInfo, JSON.stringify({ token: 'owner' }));
  sync.changeSyncedSetting('searchGroupIds', [5, 2]);
  const stale = useQuickTags('owner', true);
  env.values.delete(LS_KEYS.userInfo);
  stale.reorder(['group:2', 'group:5']);
  env.values.set(LS_KEYS.guestQuickTags, '["a","b"]');
  env.values.set(LS_KEYS.guestQuickLayout, JSON.stringify({ groupOffsets: { 5: 1 } }));
  const guest = () => useQuickTags(null, true);
  assert.deepEqual(plain(guest().pinned), []);
  guest().reorder(['tag:b', 'group:5', 'tag:a']);
  assert.deepEqual(guest().order, ['tag:b', 'tag:a']);
  assert.deepEqual(sync.readSyncedSetting('searchGroupIds'), [5, 2]);
  assert.equal(JSON.parse(env.values.get(LS_KEYS.guestQuickLayout)).groupOffsets, undefined);
});

test('orphaned guest references do not silently reassign a newly added tag', () => {
  env.values.set(LS_KEYS.guestQuickLayout, JSON.stringify({ folders: [{ name: 'A', tags: ['sun'] }] }));
  assert.equal(useQuickTags(null, true).save({ tags: ['sun'] }), true);
  assert.deepEqual(useQuickTags(null, true).folders[0].tags, []);
});

test('a rejected folder write rolls back the entire shortcut edit for guests and accounts', (t) => {
  const put = localStorage.setItem.bind(localStorage);
  t.mock.method(localStorage, 'setItem', (key, value) => {
    if (key === LS_KEYS.searchQuickLayout || key === LS_KEYS.guestQuickLayout) throw new Error('quota');
    put(key, value);
  });
  for (const token of [null, 'signed-in']) {
    if (token) env.values.set(LS_KEYS.userInfo, JSON.stringify({ token }));
    const current = () => useQuickTags(token, true);
    assert.equal(current().save({ tags: ['rain'] }), true);
    const previous = plain(current());
    assert.equal(current().save({ tags: ['rain', 'sky'], folders: [{ name: 'New', tags: ['sky'] }] }), false);
    assert.deepEqual(plain(current()), previous);
  }
});

test('blocked guest storage reports failure instead of accepting a change', (t) => {
  t.mock.method(localStorage, 'setItem', () => {
    throw new Error('denied');
  });
  assert.equal(useQuickTags(null, true).save({ placement: 'above' }), false);
  assert.equal(env.values.has(LS_KEYS.guestQuickLayout), false);
});

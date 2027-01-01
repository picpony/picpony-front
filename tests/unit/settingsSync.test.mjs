/**
 * Settings cloud sync (`lib/settingsSync.ts`), cross-tab sync (`P2-F1`, `P2-F2`, `P5-F1`), and
 * settings validation/screen contracts (`P2-F11`, `P5-F2`, `P5-F7`, `P5-O7`, `P5-O8`) with no live
 * service and mocked timers so every test is fast and runs cleanly in isolation.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, beforeEach, test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { flush, installBrowserEnv, readRepoFile } from '../helpers/env.mjs';

requireTypeStripping('settingsSync.test');

const env = installBrowserEnv({
  document: { cookie: '' },
});
after(() => env.restore());

const { values, root, window: win, document: doc } = env;

let writes = [];
let failNext = 0;
let failWritesStatus = 0;

function defaultSyncFetch(url, init = {}) {
  const target = new URL(String(url), 'https://app.invalid');
  if (target.pathname !== '/api/v1/me/preferences' || init.method !== 'PUT') {
    throw new Error(`unexpected request: ${init.method} ${target.pathname}`);
  }
  if (failNext > 0) {
    failNext -= 1;
    throw new TypeError('Failed to fetch');
  }
  if (failWritesStatus > 0) {
    return new Response('upstream down', { status: failWritesStatus });
  }
  const body = JSON.parse(init.body);
  writes.push(body.settings);
  /* `PUT /me/preferences` answers with what it stored and the next revision. */
  return Response.json({
    settings: body.settings,
    revision: body.expected_revision + 1,
    adjustments: [],
  });
}

env.setFetch(defaultSyncFetch);

const sync = await import('@/lib/settingsSync');
const appearance = await import('@/lib/appearance');
const seasonal = await import('@/lib/seasonalThemes');
const { LS_KEYS } = await import('@/lib/constants');
const { API_KEY_PATTERN } = await import('@/lib/validation');

const notices = [];
sync.setSettingsSyncNotifier((message) => notices.push(message));

/** The account the fake bridge answers with; a test edits it to play another device. */
let serverUser = null;
let reads = 0;
let browsingChanges = 0;
sync.bindSettingsSync({
  refreshSession: async (token) => {
    reads += 1;
    const startedAt = Date.now();
    await new Promise((resolve) => setTimeout(resolve, 5));
    sync.adoptCloudSettings(token, structuredClone(serverUser), startedAt);
  },
  writeSession: (_token, settings) => {
    serverUser = { ...serverUser, settings: structuredClone(settings) };
  },
  afterBrowsingChange: () => {
    browsingChanges += 1;
  },
});

const ACCOUNT = {
  id: 7,
  token: 'token-a',
  username: 'pony',
  birthday: '2000-01-01',
  settings_revision: 0,
};
const CLOUD = {
  contentFilter: 'spoilers',
  banAnthro: true,
  onlyPony: true,
  useHongKongRelay: false,
  theme: 'rarity',
  showFaves: false,
  hideIpLocation: true,
  mascotId: '12',
  publicFaveFolderIds: [3, 4],
  defaultFaveFolderName: '主收藏夹',
};

function signIn(user) {
  values.set(LS_KEYS.userInfo, JSON.stringify(user));
  win.dispatchEvent(new Event('user_info_updated'));
}
function signOut() {
  values.delete(LS_KEYS.userInfo);
  win.dispatchEvent(new Event('user_info_updated'));
}
function setupSignedIn(account = ACCOUNT, cloudSettings = CLOUD) {
  signIn(account);
  serverUser = { ...account, settings: structuredClone(cloudSettings) };
  sync.adoptCloudSettings(account.token, structuredClone(serverUser), Date.now());
}

/** What another tab does to shared storage, with the event this tab would receive. */
function otherTabWrites(key, value) {
  const oldValue = values.has(key) ? values.get(key) : null;
  if (value === null) values.delete(key);
  else values.set(key, value);
  win.dispatchEvent({ type: 'storage', key, oldValue, newValue: value });
}
const pendingRecord = (account, pending) => JSON.stringify({ account, pending });

/** Advances mocked timers past `WRITE_DELAY_MS` (600ms) and drains microtasks/refresh timers. */
async function settle(t, ms = 700) {
  await flush();
  t.mock.timers.tick(ms);
  for (let i = 0; i < 6; i += 1) {
    await flush();
    t.mock.timers.tick(10);
  }
  await flush();
}

let mockEpoch = 1_700_000_000_000;

beforeEach((t) => {
  mockEpoch += 10_000_000;
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: mockEpoch });
  signOut();
  env.reset();
  doc.cookie = '';
  writes = [];
  notices.length = 0;
  reads = 0;
  browsingChanges = 0;
  failNext = 0;
  failWritesStatus = 0;
  serverUser = null;
  env.setFetch(defaultSyncFetch);
});

test('signing in restores the account: device values replaced, account values from the copy or the backend default', () => {
  values.set(LS_KEYS.banAnthro, 'false');
  values.set(LS_KEYS.showUploads, 'false'); // a previous account's choice left on the device
  setupSignedIn();
  assert.equal(values.get(LS_KEYS.contentFilter), 'spoilers', 'a 26-year-old account keeps 中等限制');
  assert.equal(values.get(LS_KEYS.banAnthro), 'true');
  assert.equal(LS_KEYS.useApiRelay, 'picpony_hk_relay');
  assert.equal(values.get(LS_KEYS.useApiRelay), 'false');
  assert.equal(values.get(LS_KEYS.showFaves), 'false');
  assert.equal(values.get(LS_KEYS.hideIpLocation), 'true');
  assert.equal(values.has(LS_KEYS.showUploads), false, 'an account key the copy lacks is the backend default');
  assert.equal(values.has(LS_KEYS.emailNotifMessage), false, 'a missing key is the backend default (on)');
  assert.equal(values.get(LS_KEYS.palette), 'rarity', 'the theme is the palette');
  assert.equal(writes.length, 0, 'adopting writes nothing back');
});

test('a write sends the whole object: the copy, the change, and device values the account lacks', async (t) => {
  setupSignedIn();
  sync.changeSyncedSetting('banDiscomfort', false);
  sync.changeSyncedSetting('showTagCounts', true);
  assert.equal(values.get(LS_KEYS.banDiscomfort), 'false', 'stored at once');
  await settle(t);
  assert.equal(writes.length, 1, 'a run of changes is one request');
  const sent = writes.at(-1);
  assert.equal(sent.banDiscomfort, false);
  assert.equal(sent.showTagCounts, true);
  assert.equal(sent.mascotId, '12', 'a key this app does not manage rides through');
  assert.deepEqual(sent.publicFaveFolderIds, [3, 4]);
  assert.equal(sent.hideIpLocation, true, 'account values ride through unchanged');
  assert.equal(sent.showUploads, undefined, 'an account key is never filled in from the device');
  assert.equal(sent.defaultHomeSort, 'created_at', 'a device key the account lacks is filled in');
  assert.equal(sent.theme, 'rarity');
  assert.deepEqual(sync.settingsSyncSnapshot().pending, {});
});

test('a local change is newer than a read that started before it, even after its write landed', async (t) => {
  setupSignedIn();
  const startedBefore = Date.now() - 1;
  sync.changeSyncedSetting('onlyPony', false);
  await settle(t);
  assert.equal(writes.at(-1).onlyPony, false);
  /* The slow read comes back with the old value. */
  sync.adoptCloudSettings('token-a', { ...ACCOUNT, settings: { ...CLOUD, onlyPony: true } }, startedBefore);
  assert.equal(values.get(LS_KEYS.onlyPony), 'false');
  /* A read sent after the change speaks for it: another device turned it back on. */
  t.mock.timers.tick(10);
  sync.adoptCloudSettings('token-a', { ...ACCOUNT, settings: { ...serverUser.settings, onlyPony: true } }, Date.now());
  assert.equal(values.get(LS_KEYS.onlyPony), 'true');
});

test('a failed write keeps the local value, says so once, and is retried', async (t) => {
  setupSignedIn();
  const before = writes.length;
  failNext = 2;
  sync.changeSyncedSetting(sync.API_RELAY_SETTING, true);
  await settle(t);
  assert.equal(values.get(LS_KEYS.useApiRelay), 'true');
  assert.equal(sync.settingsSyncSnapshot().state, 'failed');
  assert.deepEqual(notices, [sync.SYNC_FAILED_MESSAGE]);
  assert.ok(sync.settingsSyncSnapshot().pending.useHongKongRelay, 'still pending');
  assert.ok(JSON.parse(values.get(LS_KEYS.settingsSyncPending)).pending.useHongKongRelay, 'and persisted');
  /* A read while pending cannot undo it. */
  sync.adoptCloudSettings(
    'token-a',
    { ...ACCOUNT, settings: { ...serverUser.settings, useHongKongRelay: false } },
    Date.now(),
  );
  assert.equal(values.get(LS_KEYS.useApiRelay), 'true');
  await settle(t); // the read scheduled a retry, which fails again
  assert.equal(notices.length, 1, 'one notice per run of failures');
  win.dispatchEvent(new Event('online'));
  await settle(t);
  assert.equal(writes.length, before + 1);
  assert.equal(writes.at(-1).useHongKongRelay, true);
  assert.equal(sync.settingsSyncSnapshot().state, 'idle');
  assert.equal(values.has(LS_KEYS.settingsSyncPending), false);
});

test('a stale copy is read again before it becomes the base of a write', async (t) => {
  setupSignedIn();
  /* Another device changed a key this app does not manage, and a minute has passed. */
  serverUser = { ...serverUser, settings: { ...serverUser.settings, mascotSizeMobile: 'large' } };
  const readsBefore = reads;
  t.mock.timers.tick(61_000);
  sync.changeSyncedSetting('showChineseTags', false);
  await settle(t);
  assert.equal(reads, readsBefore + 1);
  assert.equal(writes.at(-1).mascotSizeMobile, 'large', 'the other device’s change survives our write');
  assert.equal(writes.at(-1).showChineseTags, false);
});

test('a fresh device restores a hidden sidebar slider without resetting the cloud level', () => {
  setupSignedIn(ACCOUNT, { contentFilter: 'spoilers', showSidebarContentFilter: false });
  assert.equal(sync.readSyncedSetting('showSidebarContentFilter'), false);
  assert.equal(sync.readSyncedSetting('contentFilter'), 'spoilers');
  assert.equal(writes.length, 0);
});

test('sidebar slider visibility syncs without changing the selected level or refreshing browsing', async (t) => {
  setupSignedIn();
  assert.equal(sync.readSyncedSetting('showSidebarContentFilter'), true);
  const before = browsingChanges;

  sync.changeSyncedSetting('showSidebarContentFilter', false);
  assert.equal(values.get(LS_KEYS.showSidebarContentFilter), 'false');
  await settle(t);
  assert.equal(writes.at(-1).showSidebarContentFilter, false);
  assert.equal(writes.at(-1).contentFilter, 'spoilers');

  const settings = { ...serverUser.settings, showSidebarContentFilter: true };
  sync.adoptCloudSettings(ACCOUNT.token, { ...serverUser, settings }, Date.now());
  assert.equal(sync.readSyncedSetting('showSidebarContentFilter'), true);
  assert.equal(sync.readSyncedSetting('contentFilter'), 'spoilers');
  assert.equal(browsingChanges, before);
});

test('中等限制 unlocks at Beijing midnight on the sixteenth birthday', (t) => {
  const account = { birthday: '2010-12-05' };
  t.mock.timers.setTime(Date.parse('2026-12-04T15:59:59.999Z'));
  assert.equal(sync.spoilersBlockedBy(account), 'too-young');
  assert.equal(sync.gatedContentFilter('spoilers', account), 'safe');

  t.mock.timers.tick(1);
  assert.equal(sync.spoilersBlockedBy(account), null);
  assert.equal(sync.gatedContentFilter('spoilers', account), 'spoilers');
});

test('the content filter stays inside its gate', () => {
  setupSignedIn();
  sync.adoptCloudSettings(
    'token-a',
    {
      ...ACCOUNT,
      birthday: '2015-06-01',
      settings: { ...serverUser.settings, contentFilter: 'spoilers' },
    },
    Date.now(),
  );
  assert.equal(values.get(LS_KEYS.contentFilter), 'safe', 'too young for 中等限制');
  assert.equal(sync.spoilersBlockedBy({ birthday: '' }), 'no-birthday');
  assert.equal(sync.spoilersBlockedBy(null), 'signed-out');
  assert.equal(sync.ageFrom('2010-02-30'), null, 'not a real date');
  sync.adoptCloudSettings(
    'token-a',
    {
      ...ACCOUNT,
      developer_access: { active: true },
      settings: { ...serverUser.settings, contentFilter: 'developer' },
    },
    Date.now(),
  );
  assert.equal(values.get(LS_KEYS.developer), 'true', 'developer mode is the backend’s word');
  assert.equal(values.get(LS_KEYS.contentFilter), 'developer');
  sync.adoptCloudSettings(
    'token-a',
    {
      ...ACCOUNT,
      developer_access: { active: false },
      settings: { ...serverUser.settings, contentFilter: 'developer' },
    },
    Date.now(),
  );
  assert.equal(values.get(LS_KEYS.contentFilter), 'safe');
});

test('a palette picked here is noticed through the appearance store and sent as the theme', async (t) => {
  setupSignedIn();
  appearance.commitPalette('luna'); // what the palette chips' wipe ends in
  assert.ok(sync.settingsSyncSnapshot().pending.palette, 'noticed as a change');
  /* A read that still says the old theme cannot undo it. */
  sync.adoptCloudSettings('token-a', { ...ACCOUNT, settings: { ...serverUser.settings, theme: 'rarity' } }, Date.now());
  assert.equal(values.get(LS_KEYS.palette), 'luna');
  await settle(t);
  assert.equal(writes.at(-1).theme, 'luna');
  /* The engine's own adoption is not a change. */
  sync.adoptCloudSettings(
    'token-a',
    { ...ACCOUNT, settings: { ...serverUser.settings, theme: 'pinkie' } },
    Date.now() + 1,
  );
  assert.equal(values.get(LS_KEYS.palette), 'pinkie');
  assert.equal(sync.settingsSyncSnapshot().pending.palette, undefined);

  /* The dynamic sky palette syncs through the same theme key. */
  appearance.commitPalette('sky');
  assert.ok(sync.settingsSyncSnapshot().pending.palette);
  await settle(t);
  assert.equal(writes.at(-1).theme, 'sky');
  sync.adoptCloudSettings(
    'token-a',
    { ...ACCOUNT, settings: { ...serverUser.settings, theme: 'default' } },
    Date.now() + 2,
  );
  assert.equal(values.get(LS_KEYS.palette), 'default');
  sync.adoptCloudSettings(
    'token-a',
    { ...ACCOUNT, settings: { ...serverUser.settings, theme: 'sky' } },
    Date.now() + 3,
  );
  assert.equal(values.get(LS_KEYS.palette), 'sky');
  assert.equal(sync.settingsSyncSnapshot().pending.palette, undefined);

  /* The limited christmas palette and festiveEffects toggle sync through theme + themeFestiveEffects. */
  appearance.commitPalette('christmas');
  appearance.commitFestiveEffects(false);
  assert.ok(sync.settingsSyncSnapshot().pending.palette);
  assert.ok(sync.settingsSyncSnapshot().pending.festiveEffects);
  await settle(t);
  assert.equal(writes.at(-1).theme, 'christmas');
  assert.equal(writes.at(-1).themeFestiveEffects, false);
  assert.equal(root.dataset.festive, 'off');

  /* Cross-tab storage event updates root dataset and cookie without queueing a redundant write. */
  const writesBeforeTab = writes.length;
  values.set(LS_KEYS.festiveEffects, 'true');
  win.dispatchEvent(
    Object.assign(new Event('storage'), {
      key: LS_KEYS.festiveEffects,
      oldValue: 'false',
      newValue: 'true',
    }),
  );
  assert.equal(root.dataset.festive, undefined);
  assert.match(doc.cookie, /festiveEffects=true/);
  assert.equal(sync.settingsSyncSnapshot().pending.festiveEffects, undefined);
  assert.equal(writes.length, writesBeforeTab);
});

test('search shortcuts sync independently in order and never become guest or other-account data', async (t) => {
  values.set(LS_KEYS.guestQuickTags, '["rain"]');
  const guestLayout = { folders: [{ name: 'Weather', tags: ['rain'] }], placement: 'above' };
  values.set(LS_KEYS.guestQuickLayout, JSON.stringify(guestLayout));
  setupSignedIn(ACCOUNT, { ...CLOUD, tagGroupOrder: [8, 2], searchGroupIds: [2, 8], searchQuickTags: ['SAFE'] });
  assert.deepEqual(sync.readSyncedSetting('searchQuickTags'), ['safe']);
  const empty = { folders: [], placement: 'below' };
  assert.deepEqual(sync.readSyncedSetting('searchQuickLayout'), empty);
  sync.changeSyncedSetting('searchGroupIds', [8, 2]);
  sync.changeSyncedSetting('searchQuickTags', ['safe', 'moon']);
  const layout = { folders: [{ name: 'Sky', tags: ['moon'] }], placement: 'above' };
  sync.changeSyncedSetting('searchQuickLayout', layout);
  await settle(t);
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].tagGroupOrder, [8, 2]);
  assert.deepEqual(writes[0].searchGroupIds, [8, 2]);
  assert.deepEqual(writes[0].searchQuickTags, ['safe', 'moon']);
  assert.deepEqual(writes[0].searchQuickLayout, layout);
  signOut();
  for (const id of ['tagGroupOrder', 'searchGroupIds', 'searchQuickTags']) {
    assert.deepEqual(sync.readSyncedSetting(id), []);
    assert.equal(values.has(LS_KEYS[id]), false);
  }
  assert.deepEqual(sync.readSyncedSetting('searchQuickLayout'), empty);
  assert.equal(values.has(LS_KEYS.searchQuickLayout), false);
  assert.equal(values.get(LS_KEYS.guestQuickTags), '["rain"]');
  assert.deepEqual(JSON.parse(values.get(LS_KEYS.guestQuickLayout)), guestLayout);
  setupSignedIn(ACCOUNT, { ...writes[0], searchQuickTags: [] });
  assert.deepEqual(sync.readSyncedSetting('searchQuickLayout'), {
    folders: [{ name: 'Sky', tags: [] }],
    placement: 'above',
  });
});

test('a failed mixed shortcut edit never queues a partial preferences update', async (t) => {
  setupSignedIn(ACCOUNT, { ...CLOUD, searchQuickTags: ['rain'], searchGroupIds: [1] });
  const put = localStorage.setItem.bind(localStorage);
  t.mock.method(localStorage, 'setItem', (key, value) => {
    if (key === LS_KEYS.searchQuickLayout) throw new Error('quota');
    put(key, value);
  });
  const saved = sync.changeShortcutSettings({
    searchQuickTags: ['rain', 'sky'],
    searchGroupIds: [1, 2],
    searchQuickLayout: { folders: [], placement: 'above' },
  });
  assert.equal(saved, false);
  assert.deepEqual(sync.readSyncedSetting('searchQuickTags'), ['rain']);
  assert.deepEqual(sync.readSyncedSetting('searchGroupIds'), [1]);
  assert.deepEqual(sync.settingsSyncSnapshot().pending, {});
  await settle(t);
  assert.equal(writes.length, 0);
});

test('a record without settings is no base: nothing is written over it', async (t) => {
  const before = writes.length;
  signIn({ id: 8, token: 'token-b', username: 'zebra' });
  sync.adoptCloudSettings('token-b', { id: 8, token: 'token-b', username: 'zebra', birthday: '' }, Date.now());
  serverUser = { id: 8, username: 'zebra', birthday: '' };
  sync.changeSyncedSetting('banAnthro', true);
  await settle(t);
  assert.equal(writes.length, before, 'no write without a copy to lay the change over');
  assert.equal(sync.settingsSyncSnapshot().state, 'failed');
  signOut(); // Cancel the pending retry before this test releases its mocked clock.
});

test('mixed shortcut offsets sync without folder data and drop stale or malformed group references', async (t) => {
  setupSignedIn(ACCOUNT, {
    ...CLOUD,
    searchGroupIds: [1, 3, 6],
    searchQuickTags: ['moon', 'sky'],
    searchQuickLayout: { groupOffsets: { 1: -1, 3: 1, 6: '2', 88: 2 } },
  });
  assert.deepEqual(sync.readSyncedSetting('searchQuickLayout').groupOffsets, { 3: 1 });
  sync.changeSyncedSetting('searchGroupIds', [1, 3, 9]);
  await settle(t);
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].searchGroupIds, [1, 3, 9]);
  assert.deepEqual(writes[0].searchQuickLayout, { folders: [], placement: 'below', groupOffsets: { 3: 1, 9: 2 } });
  signOut();
  assert.equal(values.has(LS_KEYS.searchQuickLayout), false);
  setupSignedIn(ACCOUNT, writes[0]);
  assert.deepEqual(sync.readSyncedSetting('searchQuickLayout').groupOffsets, { 3: 1, 9: 2 });
  sync.changeSyncedSetting('searchGroupIds', []);
  assert.equal(values.has(LS_KEYS.searchQuickLayout), false);
  await settle(t);
  assert.deepEqual(writes.at(-1).searchQuickLayout, { folders: [], placement: 'below' });
});

test('signing out drops unconfirmed changes and returns account settings to their defaults', async (t) => {
  setupSignedIn();
  values.set(LS_KEYS.contentFilter, 'spoilers');
  values.set(LS_KEYS.showFaves, 'false');
  signOut();
  assert.equal(values.has(LS_KEYS.showFaves), false);
  assert.equal(values.get(LS_KEYS.contentFilter), 'safe', 'signed out, 中等限制 is not available');
  assert.equal(values.has(LS_KEYS.settingsSyncPending), false);
  assert.equal(values.get(LS_KEYS.banAnthro), 'true', 'a device value survives signing out');
  const before = writes.length;
  sync.changeSyncedSetting('onlyPony', true);
  await settle(t);
  assert.equal(writes.length, before, 'signed out, a change stays on the device');
});

test('signing out ends developer mode, and the developer filter returns to 完全安全', () => {
  signIn({ ...ACCOUNT, id: 9, token: 'token-dev', username: 'dev' });
  sync.adoptCloudSettings(
    'token-dev',
    {
      ...ACCOUNT,
      id: 9,
      token: 'token-dev',
      username: 'dev',
      developer_access: { active: true },
      settings: { contentFilter: 'developer' },
    },
    Date.now(),
  );
  assert.equal(values.get(LS_KEYS.developer), 'true');
  assert.equal(values.get(LS_KEYS.contentFilter), 'developer', 'signed in as a developer, the filter is theirs');
  signOut();
  /* The owner's report: the developer filter chosen while signed in was still on after signing out. */
  assert.equal(values.has(LS_KEYS.developer), false, 'developer mode is the account’s, not the device’s');
  assert.equal(values.get(LS_KEYS.contentFilter), 'safe', 'signed out, the developer filter is not available');
});

test('an old account custom palette cannot install after a different account adopts its theme', async (t) => {
  signIn(ACCOUNT);
  sync.adoptCloudSettings(
    ACCOUNT.token,
    { ...ACCOUNT, settings: { theme: 'custom', themeCustomSeed: '#aa3355' } },
    Date.now() + 1,
  );
  const next = { ...ACCOUNT, id: 88, token: 'palette-next', settings: { theme: 'luna' } };
  signIn(next);
  sync.adoptCloudSettings(next.token, next, Date.now() + 1);
  await settle(t, 50);
  assert.equal(appearance.currentPalette(), 'luna');
});

test('a finishing old-account write releases the new account pending settings', async (t) => {
  const sent = [];
  let release;
  env.setFetch(async (_url, init) => {
    const token = new Headers(init.headers).get('authorization');
    sent.push(token);
    if (token === 'Bearer token-a') {
      return new Promise((resolve) => {
        release = resolve;
      });
    }
    return Response.json({ settings: {}, revision: 1, adjustments: [] });
  });
  signIn(ACCOUNT);
  serverUser = { ...ACCOUNT, settings: { showFaves: true } };
  sync.adoptCloudSettings(ACCOUNT.token, serverUser, Date.now() + 1);
  sync.changeSyncedSetting('showFaves', false);
  await settle(t);
  assert.equal(typeof release, 'function');
  const next = { ...ACCOUNT, id: 88, token: 'flush-next', settings: { showFaves: true } };
  signIn(next);
  serverUser = next;
  sync.adoptCloudSettings(next.token, next, Date.now() + 1);
  sync.changeSyncedSetting('showFaves', false);
  release(Response.json({ settings: {}, revision: 1, adjustments: [] }));
  await settle(t);
  assert.deepEqual(sent, ['Bearer token-a', 'Bearer flush-next']);
  assert.equal(values.has(LS_KEYS.settingsSyncPending), false, 'new-account changes were acknowledged');
});

test('a stale revision is read again and the change laid over the newer copy, once', async (t) => {
  const sent = [];
  env.setFetch(async (_url, init) => {
    const body = JSON.parse(init.body);
    sent.push(body);
    if (body.expected_revision !== 5) {
      return Response.json(
        { error: { code: 'PREFERENCES_CONFLICT', message: '设置已在其他设备更新' } },
        { status: 409 },
      );
    }
    return Response.json({ settings: body.settings, revision: 6, adjustments: [] });
  });
  const account = {
    ...ACCOUNT,
    id: 91,
    token: 'token-conflict',
    settings_revision: 4,
    settings: { mascotId: '1' },
  };
  signIn(account);
  serverUser = account;
  sync.adoptCloudSettings(account.token, structuredClone(account), Date.now() + 1);
  /* Another device writes meanwhile: the next read answers with its copy. */
  serverUser = { ...account, settings_revision: 5, settings: { mascotId: '2' } };
  sync.changeSyncedSetting('showFaves', false);
  await settle(t);
  assert.deepEqual(
    sent.map((body) => body.expected_revision),
    [4, 5],
  );
  assert.equal(sent[1].settings.mascotId, '2', 'the other device’s copy is the base of the second send');
  assert.equal(sent[1].settings.showFaves, false);
  assert.deepEqual(sync.settingsSyncSnapshot().pending, {});
});

test('detailLayout syncs to storage, cookie, html dataset, cloud and cross-tab storage events', () => {
  delete root.dataset.detailLayout;
  doc.cookie = '';
  sync.changeSyncedSetting('detailLayout', 'split');
  assert.equal(values.get(LS_KEYS.detailLayout), 'split');
  assert.equal(root.dataset.detailLayout, 'split');
  assert.match(doc.cookie, /detailLayout=split/);

  /* Switching back to stacked clears storage, cookie and root dataset. */
  sync.changeSyncedSetting('detailLayout', 'stacked');
  assert.equal(values.has(LS_KEYS.detailLayout), false);
  assert.equal(root.dataset.detailLayout, undefined);
  assert.match(doc.cookie, /detailLayout=;.*max-age=0/);

  /* Cloud adoption installs split layout and dataset attribute. */
  const account = {
    ...ACCOUNT,
    id: 92,
    token: 'token-layout',
    settings_revision: 1,
    settings: { detailLayout: 'split' },
  };
  signIn(account);
  serverUser = account;
  sync.adoptCloudSettings(account.token, structuredClone(account), Date.now() + 1);
  assert.equal(values.get(LS_KEYS.detailLayout), 'split');
  assert.equal(root.dataset.detailLayout, 'split');

  /* Cross-tab storage event updates the root dataset and cookie in the background tab. */
  values.delete(LS_KEYS.detailLayout);
  const storageEvent = Object.assign(new Event('storage'), {
    key: LS_KEYS.detailLayout,
    oldValue: 'split',
    newValue: null,
  });
  win.dispatchEvent(storageEvent);
  assert.equal(root.dataset.detailLayout, undefined);
  assert.match(doc.cookie, /detailLayout=;.*max-age=0/);
});

test('mobile detail gestures and step buttons sync to storage, cookie, html dataset, cloud and cross-tab events', () => {
  delete root.dataset.detailMobileStep;
  doc.cookie = '';

  /* Gestures default to enabled and persist false/true in localStorage. */
  sync.changeSyncedSetting('detailMobilePullDismiss', false);
  sync.changeSyncedSetting('detailMobileSwipeStep', false);
  assert.equal(values.get(LS_KEYS.detailMobilePullDismiss), 'false');
  assert.equal(values.get(LS_KEYS.detailMobileSwipeStep), 'false');

  /* Disabling mobile step buttons writes storage, cookie and html[data-detail-mobile-step="off"]. */
  sync.changeSyncedSetting('detailMobileStepButtons', false);
  assert.equal(values.get(LS_KEYS.detailMobileStepButtons), 'false');
  assert.equal(root.dataset.detailMobileStep, 'off');
  assert.match(doc.cookie, /detailMobileStepButtons=false/);

  /* Re-enabling clears storage, cookie and root dataset back to default. */
  sync.changeSyncedSetting('detailMobileStepButtons', true);
  assert.equal(values.has(LS_KEYS.detailMobileStepButtons), false);
  assert.equal(root.dataset.detailMobileStep, undefined);
  assert.match(doc.cookie, /detailMobileStepButtons=;.*max-age=0/);

  /* Cloud adoption installs mobile detail preferences and root attribute. */
  const account = {
    ...ACCOUNT,
    id: 93,
    token: 'token-mobile-detail',
    settings_revision: 1,
    settings: {
      detailMobilePullDismiss: true,
      detailMobileSwipeStep: true,
      detailMobileStepButtons: false,
    },
  };
  signIn(account);
  serverUser = account;
  sync.adoptCloudSettings(account.token, structuredClone(account), Date.now() + 1);
  assert.equal(values.get(LS_KEYS.detailMobilePullDismiss), 'true');
  assert.equal(values.get(LS_KEYS.detailMobileSwipeStep), 'true');
  assert.equal(values.get(LS_KEYS.detailMobileStepButtons), 'false');
  assert.equal(root.dataset.detailMobileStep, 'off');

  /* Cross-tab storage event updates the root dataset and cookie in the background tab. */
  values.delete(LS_KEYS.detailMobileStepButtons);
  const storageEvent = Object.assign(new Event('storage'), {
    key: LS_KEYS.detailMobileStepButtons,
    oldValue: 'false',
    newValue: null,
  });
  win.dispatchEvent(storageEvent);
  assert.equal(root.dataset.detailMobileStep, undefined);
  assert.match(doc.cookie, /detailMobileStepButtons=;.*max-age=0/);
});

test('semanticSearch defaults to enabled, persists locally, and syncs across cloud adoption', () => {
  values.delete(LS_KEYS.semanticSearch);
  const entry = sync.SYNCED_SETTINGS.find((item) => item.id === 'semanticSearch');
  assert.ok(entry, 'semanticSearch is registered in SYNCED_SETTINGS');
  assert.equal(entry.read(), true, 'enabled by default when unset');

  sync.changeSyncedSetting('semanticSearch', false);
  assert.equal(values.get(LS_KEYS.semanticSearch), 'false');
  assert.equal(entry.read(), false);

  const account = {
    ...ACCOUNT,
    id: 94,
    token: 'token-semantic',
    settings_revision: 1,
    settings: { semanticSearch: true },
  };
  signIn(account);
  serverUser = account;
  sync.adoptCloudSettings(account.token, structuredClone(account), Date.now() + 1);
  assert.equal(entry.read(), true);
  assert.equal(values.get(LS_KEYS.semanticSearch), 'true');
});

/* ---- Cross-tab sync & account identity settling (review P2-F1, P2-F2, P2-F11, P5-F1) ---- */

const TAB_SETTINGS = { onlyPony: false, banAnthro: false, showTagCounts: false, mascotId: '3' };

test("P2-F1: this tab's change keeps the other tab's unconfirmed change in the shared record and in the write", async (t) => {
  setupSignedIn(ACCOUNT, TAB_SETTINGS);
  assert.deepEqual(sync.settingsSyncSnapshot().base, serverUser.settings);

  /* The other tab turns 只看小马 on; its write has not landed. */
  otherTabWrites(LS_KEYS.onlyPony, 'true');
  otherTabWrites(LS_KEYS.settingsSyncPending, pendingRecord('7', { onlyPony: Date.now() }));
  /* Meanwhile an account read here (a tab coming back into view) answers with the old copy. */
  sync.adoptCloudSettings(ACCOUNT.token, structuredClone(serverUser), Date.now() + 1);
  assert.equal(values.get(LS_KEYS.onlyPony), 'true', 'an unconfirmed change in another tab is not adopted over');
  /* This tab changes something else. */
  sync.changeSyncedSetting('banAnthro', true);
  const record = JSON.parse(values.get(LS_KEYS.settingsSyncPending));
  assert.ok(record.pending.onlyPony, "the other tab's entry survives this tab persisting its own");
  assert.ok(record.pending.banAnthro);
  await settle(t);
  const sent = writes.at(-1);
  assert.equal(sent.banAnthro, true);
  assert.equal(sent.onlyPony, true, "the write carries the other tab's change, not the cloud's old copy");
  assert.equal(sent.mascotId, '3');
  assert.equal(values.has(LS_KEYS.settingsSyncPending), false, 'both entries were confirmed by that write');
});

test("P2-F1: a confirmed change from the other tab is not reverted by this tab's stale copy or slow read", async (t) => {
  setupSignedIn(ACCOUNT, { ...TAB_SETTINGS, onlyPony: true });
  /* The other tab turns 显示标签数 on and its write lands (the account now says true). */
  const readStartedBefore = Date.now() - 1;
  otherTabWrites(LS_KEYS.showTagCounts, 'true');
  otherTabWrites(LS_KEYS.settingsSyncPending, pendingRecord('7', { showTagCounts: Date.now() }));
  serverUser = { ...serverUser, settings: { ...serverUser.settings, showTagCounts: true } };
  otherTabWrites(LS_KEYS.settingsSyncPending, null);
  /* A read this tab sent before all that answers now, with the old value. */
  sync.adoptCloudSettings(
    ACCOUNT.token,
    { ...ACCOUNT, settings: { ...serverUser.settings, showTagCounts: false } },
    readStartedBefore,
  );
  assert.equal(
    values.get(LS_KEYS.showTagCounts),
    'true',
    'a read older than the other tab’s change cannot speak for it',
  );
  /* This tab's next write must not lay its own (older) cloud copy over the other tab's write. */
  const readsBefore = reads;
  sync.changeSyncedSetting('onlyPony', false);
  await settle(t);
  assert.equal(reads, readsBefore + 1, 'the copy is read again first');
  assert.equal(writes.at(-1).showTagCounts, true);
  assert.equal(writes.at(-1).onlyPony, false);
});

test("P2-F2: an unconfirmed change survives the account's name settling from username to id", async (t) => {
  /* A fresh sign-in: the response carries no id, so the account is known by its username. */
  values.set(LS_KEYS.banAnthro, 'true');
  const fresh = { token: 'token-b', username: 'zebra' };
  signIn(fresh);
  assert.equal(sync.settingsSyncSnapshot().account, 'zebra');
  /* A change made before any account read: nothing to write over yet, so it stays pending. */
  sync.changeSyncedSetting('banAnthro', false);
  /* `GET /me` lands and the shell merges the id into the stored session. */
  signIn({ ...fresh, id: 12 });
  assert.equal(sync.settingsSyncSnapshot().account, '12');
  const record = JSON.parse(values.get(LS_KEYS.settingsSyncPending));
  assert.equal(record.account, '12', 'the record follows the settled name');
  assert.ok(record.pending.banAnthro, 'and keeps the change — a reload, keyed by id, finds it');
  await settle(t);
});

test('P2-F11: turning developer mode off takes the developer filter with it at once', async (t) => {
  const dev = {
    id: 21,
    token: 'token-dev',
    username: 'dev',
    birthday: '2000-01-01',
    developer_access: { active: true },
  };
  signIn(dev);
  sync.adoptCloudSettings(dev.token, { ...dev, settings: { contentFilter: 'developer' } }, Date.now());
  assert.equal(values.get(LS_KEYS.contentFilter), 'developer');
  /* What DeveloperGuideModal does on an accepted 关闭: the device flag goes, then the gate. */
  values.delete(LS_KEYS.developer);
  sync.enforceContentGate();
  assert.equal(values.get(LS_KEYS.contentFilter), 'safe');
  const modal = readRepoFile('components/DeveloperGuideModal.tsx');
  assert.match(modal, /if \(!enabled\) enforceContentGate\(\);/);
  await settle(t);
});

test("P5-F1: a change another tab confirmed ends this tab's failed state, and is not re-sent", async (t) => {
  const user = { id: 31, token: 'token-p5', username: 'p5', birthday: '2000-01-01' };
  setupSignedIn(user, { onlyPony: false });
  /* This tab's write fails: the change stays pending and the screen says so. */
  failWritesStatus = 503;
  sync.changeSyncedSetting('onlyPony', true);
  await settle(t);
  assert.equal(sync.settingsSyncSnapshot().state, 'failed');
  const record = values.get(LS_KEYS.settingsSyncPending);
  const at = JSON.parse(record).pending.onlyPony;
  assert.ok(at, 'the change is in the shared record');
  failWritesStatus = 0;
  /* The other tab's write carries it (the stored value) and drops it from the shared record. */
  const sentBefore = writes.length;
  otherTabWrites(LS_KEYS.settingsSyncPending, null);
  assert.equal(sync.settingsSyncSnapshot().state, 'idle', 'the banner goes with the confirmation');
  assert.deepEqual(sync.settingsSyncSnapshot().pending, {});
  await settle(t, 50);
  assert.equal(writes.length, sentBefore, 'nothing is re-sent');
  /* A later change here does not put the confirmed entry back into the shared record. */
  sync.changeSyncedSetting('banAnthro', true);
  assert.deepEqual(Object.keys(JSON.parse(values.get(LS_KEYS.settingsSyncPending)).pending), ['banAnthro']);
  await settle(t);
});

test('P5-F1: an entry the other tab re-keyed or replaced with a newer change is kept', async (t) => {
  const user = { id: 31, token: 'token-p5', username: 'p5', birthday: '2000-01-01' };
  setupSignedIn(user, { onlyPony: false, showChineseTags: true });
  failWritesStatus = 503;
  sync.changeSyncedSetting('showChineseTags', false);
  await settle(t);
  assert.equal(sync.settingsSyncSnapshot().state, 'failed');
  const mine = JSON.parse(values.get(LS_KEYS.settingsSyncPending)).pending.showChineseTags;
  /* Another account's record (a sign-in elsewhere being written) says nothing about this one. */
  otherTabWrites(LS_KEYS.settingsSyncPending, pendingRecord('someone-else', { onlyPony: Date.now() }));
  assert.ok(sync.settingsSyncSnapshot().pending.showChineseTags, 'kept across a foreign record');
  /* An older timestamp leaving the record does not cover this tab's newer change. */
  otherTabWrites(LS_KEYS.settingsSyncPending, pendingRecord('31', { showChineseTags: mine - 1000 }));
  otherTabWrites(LS_KEYS.settingsSyncPending, null);
  assert.ok(sync.settingsSyncSnapshot().pending.showChineseTags, 'an older confirmation does not cover a newer change');
  assert.equal(sync.settingsSyncSnapshot().state, 'failed');
  failWritesStatus = 0;
  sync.retrySettingsSync();
  await settle(t);
  assert.equal(sync.settingsSyncSnapshot().state, 'idle');
  assert.equal(writes.at(-1).showChineseTags, false);
});

/* ---- Settings screen validation & copy contracts (review P5-F2, P5-F7, P5-O7, P5-O8) ---- */

test('P5-F2: the settings field accepts exactly the keys Derpibooru mints', () => {
  /* Philomena: `:crypto.strong_rand_bytes(15) |> Base.url_encode64()`. */
  for (let i = 0; i < 500; i += 1) {
    const key = randomBytes(15).toString('base64url');
    assert.equal(key.length, 20);
    assert.ok(API_KEY_PATTERN.test(key), key);
  }
  for (const key of [
    'abcdefghij+lmnopqrst',
    'abcdefghij.lmnopqrst',
    'abcdefghij lmnopqrst',
    'abcdefghij/lmnopqrst',
    'abcdefghijklmnopqrs',
    'abcdefghijklmnopqrstu',
  ]) {
    assert.equal(API_KEY_PATTERN.test(key), false, key);
  }
  for (const key of ['A'.repeat(20), '-_'.repeat(10), 'a1B2c3D4e5F6g7H8i9J0']) {
    assert.ok(API_KEY_PATTERN.test(key), key);
  }
});

test('P5-F7: mixed settings sections identify the synced choice and the device-only choices', () => {
  const text = readRepoFile('app/settings/AppearanceSection.tsx');
  const section = (title) => text.split(`title="${title}"`)[1]?.split('</SettingsSection>')[0] ?? '';
  const motion = section('动画');
  assert.match(motion, /subtitle=\{signedIn \? '入场动画随账号同步，其余仅保存在本设备'/);
  assert.match(motion, /label="入场动画"[^]*changeSyncedSetting\('introAnimation'/);
  assert.match(section('主题配色'), /subtitle=\{signedIn \? '配色随账号同步，深浅模式仅保存在本设备'/);
});

test('P5-O7 / P5-O8: the avatar note drops GIF and profile bio counts characters', () => {
  assert.doesNotMatch(readRepoFile('app/settings/AccountPane.tsx'), /JPG、PNG 或 GIF/);
  assert.match(readRepoFile('app/settings/ProfileDialog.tsx'), /Array\.from\(text\)\.length/);
});

test('seasonal palette cloud sync avoids ping-pong writes, propagates opt-outs and restores custom seeds cleanly', async (t) => {
  const user = { id: 42, token: 'token-seasonal', username: 'winter', birthday: '2000-01-01', settings_revision: 0 };
  const autoWindow = {
    id: 'christmas',
    mode: 'auto',
    active: true,
    auto_switch: true,
    effective_start: '2026-12-10',
    effective_end: '2027-01-09',
    auto_epoch: 'auto:2026-12-10',
    apply_epoch: 0,
    restore_epoch: 0,
  };
  try {
    // 1. Entering auto window: simulate prePaint already switched local storage luna -> christmas.
    seasonal.installSeasonalThemes([autoWindow]);
    values.set(LS_KEYS.palette, 'christmas');
    values.set(LS_KEYS.paletteBeforeLimited, 'luna');
    values.set(LS_KEYS.seasonalSeen, 'christmas=2026-12-10|0|0');
    appearance.applyPalette('christmas');
    setupSignedIn(user, { theme: 'luna' });
    await settle(t);
    assert.equal(values.get(LS_KEYS.palette), 'christmas');
    assert.equal(values.get(LS_KEYS.paletteBeforeLimited), 'luna');
    assert.equal(writes.length, 0, 'cloud read matching prePaint auto-switch queues zero PUTs');

    // 2. Unrelated toggle does not force seasonal metadata writes on accounts lacking them when idle.
    // Opting out on Device 1 writes theme='luna' + themeSeasonalSeen so Device 2 honours the opt-out.
    appearance.commitPalette('luna');
    await settle(t);
    assert.equal(writes.at(-1).theme, 'luna');
    assert.equal(writes.at(-1).themeSeasonalSeen, 'christmas=2026-12-10|0|0');

    // Simulate Device 2 still on auto-switched christmas adopting Device 1's cloud copy.
    const optedOutCloud = structuredClone(writes.at(-1));
    const writesBeforeAdopt = writes.length;
    values.set(LS_KEYS.palette, 'christmas');
    values.set(LS_KEYS.paletteBeforeLimited, 'luna');
    values.set(LS_KEYS.seasonalSeen, 'christmas=2026-12-10|0|0');
    appearance.applyPalette('christmas');
    sync.adoptCloudSettings(user.token, { ...user, settings: optedOutCloud, settings_revision: 2 }, Date.now() + 100);
    await settle(t);
    assert.equal(values.get(LS_KEYS.palette), 'luna');
    assert.equal(values.has(LS_KEYS.paletteBeforeLimited), false);
    assert.equal(writes.length, writesBeforeAdopt, 'adopting opt-out queues zero PUTs');

    // 3. Admin bulk apply + reconcileSeasonalThemes updates the live tab silently with zero PUT.
    appearance.applySeasonalThemeSnapshot({ ...autoWindow, apply_epoch: 1 });
    appearance.reconcileSeasonalThemes();
    await settle(t);
    assert.equal(values.get(LS_KEYS.palette), 'christmas');
    assert.equal(values.get(LS_KEYS.paletteBeforeLimited), 'luna');
    assert.equal(values.get(LS_KEYS.seasonalSeen), 'christmas=2026-12-10|1|0');
    assert.equal(writes.length, writesBeforeAdopt, 'silent reconcile never triggers a PUT');

    // 4. Adopting cloud christmas with beforeLimited='custom' preserves cloud custom seed on a fresh device.
    values.delete(LS_KEYS.paletteCustom);
    sync.adoptCloudSettings(
      user.token,
      {
        ...user,
        settings: {
          theme: 'christmas',
          themeBeforeLimited: 'custom',
          themeCustomSeed: '#2266aa',
          themeCustomAccent: 'triadic',
          themeSeasonalSeen: 'christmas=2026-12-10|1|0',
        },
        settings_revision: 3,
      },
      Date.now() + 200,
    );
    assert.equal(values.get(LS_KEYS.paletteBeforeLimited), 'custom');
    assert.equal(values.get(LS_KEYS.paletteCustom), '#2266aa/triadic');

    // 5. After window closes, inactive cloud christmas with beforeLimited='custom' resolves back to custom with seed+accent.
    appearance.applySeasonalThemeSnapshot({
      ...autoWindow,
      mode: 'disabled',
      active: false,
      auto_switch: false,
      auto_epoch: null,
      apply_epoch: 1,
      restore_epoch: 1,
    });
    values.set(LS_KEYS.palette, 'luna');
    values.delete(LS_KEYS.paletteCustom);
    sync.adoptCloudSettings(
      user.token,
      {
        ...user,
        settings: {
          theme: 'christmas',
          themeBeforeLimited: 'custom',
          themeCustomSeed: '#aa3355',
          themeCustomAccent: 200,
          themeSeasonalSeen: 'christmas=2026-12-10|1|0',
        },
        settings_revision: 4,
      },
      Date.now() + 300,
    );
    const lazy = await import('@/lib/paletteLazy');
    await lazy.resolveCustomPalette({ seed: '#aa3355', accent: 200 });
    await flush();
    await flush();
    assert.equal(values.get(LS_KEYS.palette), 'custom');
    assert.equal(values.get(LS_KEYS.paletteCustom), '#aa3355/200');
    assert.equal(values.has(LS_KEYS.paletteBeforeLimited), false);
    assert.equal(writes.length, writesBeforeAdopt, 'inactive cloud restore triggers zero PUTs');

    // 6. Changing custom seed/accent and switching to christmas before debounce flushes still writes the new seed/accent over an older cloud base.
    appearance.applySeasonalThemeSnapshot({
      ...autoWindow,
      mode: 'enabled',
      active: true,
      auto_switch: false,
      auto_epoch: null,
      apply_epoch: 0,
      restore_epoch: 2,
    });
    const tonesOf = (seed) => ({
      light: { primary: seed, onPrimary: '#ffffff' },
      dark: { primary: seed, onPrimary: '#ffffff' },
      face: {
        light: { page: '#ffffff', pick: seed, accent: seed, monoPage: '#ffffff', monoPick: seed },
        dark: { page: '#111111', pick: seed, accent: seed, monoPage: '#111111', monoPick: seed },
      },
    });
    const baseUser = {
      ...user,
      settings: { theme: 'custom', themeCustomSeed: '#111111', themeCustomAccent: 120 },
      settings_revision: 5,
    };
    serverUser = structuredClone(baseUser);
    sync.adoptCloudSettings(user.token, structuredClone(baseUser), Date.now() + 400);
    await flush();
    // Change custom seed + accent (and clear accent to 自动 on a second pass), then switch to christmas before the 600ms debounce fires.
    appearance.commitCustomPalette({ seed: '#222222', accent: 'triadic', css: '', tones: tonesOf('#222222') });
    appearance.commitPalette('christmas');
    await settle(t);
    assert.equal(writes.at(-1).theme, 'christmas');
    assert.equal(writes.at(-1).themeBeforeLimited, 'custom');
    assert.equal(writes.at(-1).themeCustomSeed, '#222222');
    assert.equal(writes.at(-1).themeCustomAccent, 'triadic');

    // Also verify switching accent back to 自动 (null) while keeping the same seed before entering christmas.
    appearance.commitCustomPalette({ seed: '#222222', accent: null, css: '', tones: tonesOf('#222222') });
    appearance.commitPalette('christmas');
    await settle(t);
    assert.equal(writes.at(-1).theme, 'christmas');
    assert.equal(writes.at(-1).themeBeforeLimited, 'custom');
    assert.equal(writes.at(-1).themeCustomSeed, '#222222');
    assert.equal(writes.at(-1).themeCustomAccent, null);
  } finally {
    seasonal.resetSeasonalThemesForTest();
  }
});

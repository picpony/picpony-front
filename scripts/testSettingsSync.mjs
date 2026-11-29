/**
 * Settings cloud sync (`lib/settingsSync.ts`), with no live service: what a sign-in restores, which
 * copy wins when a local change and a cloud read cross, what a write sends (the whole object, since
 * `PUT /me/preferences` replaces it), one notice per run of failures, the content filter's gate, the
 * palette's `theme` key, and signing out.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requireTypeStripping } from './tsResolve.mjs';

requireTypeStripping('testSettingsSync');

const values = new Map();
globalThis.localStorage = {
  getItem: (key) => (values.has(key) ? values.get(key) : null),
  setItem: (key, value) => values.set(key, String(value)),
  removeItem: (key) => values.delete(key),
};
const listeners = new Map();
const on = (target) => ({
  addEventListener(type, listener) {
    if (!target.has(type)) target.set(type, new Set());
    target.get(type).add(listener);
  },
  removeEventListener(type, listener) {
    target.get(type)?.delete(listener);
  },
  dispatchEvent(event) {
    for (const listener of [...(target.get(event.type) ?? [])]) listener(event);
    return true;
  },
});
const documentListeners = new Map();
globalThis.window = {
  ...on(listeners),
  setTimeout,
  clearTimeout,
  requestAnimationFrame: (cb) => setTimeout(cb, 0),
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
};
const root = {
  dataset: {},
  classList: { contains: () => false, add() {}, remove() {}, toggle() {} },
  style: { setProperty() {} },
};
globalThis.document = {
  ...on(documentListeners),
  visibilityState: 'visible',
  documentElement: root,
  cookie: '',
  querySelector: () => null,
  querySelectorAll: () => [],
  getElementById: () => null,
  head: { appendChild() {} },
  createElement: () => ({ setAttribute() {} }),
};

const writes = [];
let failNext = 0;
globalThis.fetch = async (url, init = {}) => {
  const target = new URL(String(url), 'https://app.invalid');
  if (target.pathname !== '/api/v1/me/preferences' || init.method !== 'PUT')
    throw new Error(`unexpected request: ${init.method} ${target.pathname}`);
  if (failNext > 0) {
    failNext -= 1;
    throw new TypeError('Failed to fetch');
  }
  const body = JSON.parse(init.body);
  writes.push(body.settings);
  /* `PUT /me/preferences` answers with what it stored and the next revision. */
  return Response.json({
    settings: body.settings,
    revision: body.expected_revision + 1,
    adjustments: [],
  });
};

const sync = await import('../lib/settingsSync.ts');
const appearance = await import('../lib/appearance.ts');
const { LS_KEYS } = await import('../lib/constants.ts');

const notices = [];
sync.setSettingsSyncNotifier((message) => notices.push(message));

/** The account the fake bridge answers with; a test edits it to play another device. */
let serverUser = null;
let reads = 0;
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
  afterBrowsingChange: () => {},
});

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Past the write's pause, and the write itself. */
const settle = () => wait(700);

function signIn(user) {
  values.set(LS_KEYS.userInfo, JSON.stringify(user));
  window.dispatchEvent(new Event('user_info_updated'));
}
function signOut() {
  values.delete(LS_KEYS.userInfo);
  window.dispatchEvent(new Event('user_info_updated'));
}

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
  useCdn: true,
  theme: 'rarity',
  showFaves: false,
  hideIpLocation: true,
  mascotId: '12',
  publicFaveFolderIds: [3, 4],
  defaultFaveFolderName: '主收藏夹',
};

test('signing in restores the account: device values replaced, account values from the copy or the backend default', async () => {
  values.set(LS_KEYS.banAnthro, 'false');
  values.set(LS_KEYS.showUploads, 'false'); // a previous account's choice left on the device
  signIn({ id: 7, token: 'token-a', username: 'pony' });
  serverUser = { ...ACCOUNT, settings: structuredClone(CLOUD) };
  sync.adoptCloudSettings('token-a', structuredClone(serverUser), Date.now());
  assert.equal(values.get(LS_KEYS.contentFilter), 'spoilers', 'a 26-year-old account keeps 中等限制');
  assert.equal(values.get(LS_KEYS.banAnthro), 'true');
  assert.equal(values.get(LS_KEYS.useCdn), 'true');
  assert.equal(values.get(LS_KEYS.showFaves), 'false');
  assert.equal(values.get(LS_KEYS.hideIpLocation), 'true');
  assert.equal(values.has(LS_KEYS.showUploads), false, 'an account key the copy lacks is the backend default');
  assert.equal(values.has(LS_KEYS.emailNotifMessage), false, 'a missing key is the backend default (on)');
  assert.equal(values.get(LS_KEYS.palette), 'rarity', 'the theme is the palette');
  assert.equal(writes.length, 0, 'adopting writes nothing back');
});

test('a write sends the whole object: the copy, the change, and device values the account lacks', async () => {
  sync.changeSyncedSetting('banDiscomfort', false);
  sync.changeSyncedSetting('showTagCounts', true);
  assert.equal(values.get(LS_KEYS.banDiscomfort), 'false', 'stored at once');
  await settle();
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

test('a local change is newer than a read that started before it, even after its write landed', async () => {
  const startedBefore = Date.now() - 1;
  sync.changeSyncedSetting('onlyPony', false);
  await settle();
  assert.equal(writes.at(-1).onlyPony, false);
  /* The slow read comes back with the old value. */
  sync.adoptCloudSettings('token-a', { ...ACCOUNT, settings: { ...CLOUD, onlyPony: true } }, startedBefore);
  assert.equal(values.get(LS_KEYS.onlyPony), 'false');
  /* A read sent after the change speaks for it: another device turned it back on. */
  await wait(2);
  sync.adoptCloudSettings('token-a', { ...ACCOUNT, settings: { ...serverUser.settings, onlyPony: true } }, Date.now());
  assert.equal(values.get(LS_KEYS.onlyPony), 'true');
});

test('a failed write keeps the local value, says so once, and is retried', async () => {
  const before = writes.length;
  failNext = 2;
  sync.changeSyncedSetting('useCdn', false);
  await settle();
  assert.equal(values.get(LS_KEYS.useCdn), 'false');
  assert.equal(sync.settingsSyncSnapshot().state, 'failed');
  assert.deepEqual(notices, [sync.SYNC_FAILED_MESSAGE]);
  assert.ok(sync.settingsSyncSnapshot().pending.useCdn, 'still pending');
  assert.ok(JSON.parse(values.get(LS_KEYS.settingsSyncPending)).pending.useCdn, 'and persisted');
  /* A read while pending cannot undo it. */
  sync.adoptCloudSettings('token-a', { ...ACCOUNT, settings: { ...serverUser.settings, useCdn: true } }, Date.now());
  assert.equal(values.get(LS_KEYS.useCdn), 'false');
  await settle(); // the read scheduled a retry, which fails again
  assert.equal(notices.length, 1, 'one notice per run of failures');
  window.dispatchEvent(new Event('online'));
  await settle();
  assert.equal(writes.length, before + 1);
  assert.equal(writes.at(-1).useCdn, false);
  assert.equal(sync.settingsSyncSnapshot().state, 'idle');
  assert.equal(values.has(LS_KEYS.settingsSyncPending), false);
});

test('a stale copy is read again before it becomes the base of a write', async () => {
  /* Another device changed a key this app does not manage, and a minute has passed. */
  serverUser = { ...serverUser, settings: { ...serverUser.settings, mascotSizeMobile: 'large' } };
  const readsBefore = reads;
  const realNow = Date.now;
  Date.now = () => realNow() + 61_000;
  try {
    sync.changeSyncedSetting('showChineseTags', false);
    await settle();
  } finally {
    Date.now = realNow;
  }
  assert.equal(reads, readsBefore + 1);
  assert.equal(writes.at(-1).mascotSizeMobile, 'large', 'the other device’s change survives our write');
  assert.equal(writes.at(-1).showChineseTags, false);
});

test('the content filter stays inside its gate', async () => {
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
      is_developer: 1,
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
      is_developer: 0,
      settings: { ...serverUser.settings, contentFilter: 'developer' },
    },
    Date.now(),
  );
  assert.equal(values.get(LS_KEYS.contentFilter), 'safe');
});

test('the palette travels as the original front end’s theme', async () => {
  sync.adoptCloudSettings('token-a', { ...ACCOUNT, settings: { ...serverUser.settings, theme: 'auto' } }, Date.now());
  assert.equal(values.get(LS_KEYS.palette), 'default', 'auto reads as the default palette');
  sync.changeSyncedSetting('banAnthro', false);
  await settle();
  assert.equal(writes.at(-1).theme, 'auto', 'and is not rewritten while the default is what is chosen');
});

test('a palette picked here is noticed through the appearance store and sent as the theme', async () => {
  appearance.commitPalette('luna'); // what the palette chips' wipe ends in
  assert.ok(sync.settingsSyncSnapshot().pending.palette, 'noticed as a change');
  /* A read that still says the old theme cannot undo it. */
  sync.adoptCloudSettings('token-a', { ...ACCOUNT, settings: { ...serverUser.settings, theme: 'rarity' } }, Date.now());
  assert.equal(values.get(LS_KEYS.palette), 'luna');
  await settle();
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
  await settle();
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
});

test('a record without settings is no base: nothing is written over it', async () => {
  const before = writes.length;
  signIn({ id: 8, token: 'token-b', username: 'zebra' });
  sync.adoptCloudSettings('token-b', { id: 8, token: 'token-b', username: 'zebra', birthday: '' }, Date.now());
  serverUser = { id: 8, username: 'zebra', birthday: '' };
  sync.changeSyncedSetting('banAnthro', true);
  await settle();
  assert.equal(writes.length, before, 'no write without a copy to lay the change over');
  assert.equal(sync.settingsSyncSnapshot().state, 'failed');
});

test('signing out drops unconfirmed changes and returns account settings to their defaults', async () => {
  values.set(LS_KEYS.contentFilter, 'spoilers');
  values.set(LS_KEYS.showFaves, 'false');
  signOut();
  assert.equal(values.has(LS_KEYS.showFaves), false);
  assert.equal(values.get(LS_KEYS.contentFilter), 'safe', 'signed out, 中等限制 is not available');
  assert.equal(values.has(LS_KEYS.settingsSyncPending), false);
  assert.equal(values.get(LS_KEYS.banAnthro), 'true', 'a device value survives signing out');
  const before = writes.length;
  sync.changeSyncedSetting('onlyPony', true);
  await settle();
  assert.equal(writes.length, before, 'signed out, a change stays on the device');
});

test('signing out ends developer mode, and the developer filter returns to 完全安全', async () => {
  signIn({ ...ACCOUNT, id: 9, token: 'token-dev', username: 'dev' });
  sync.adoptCloudSettings(
    'token-dev',
    {
      ...ACCOUNT,
      id: 9,
      token: 'token-dev',
      username: 'dev',
      is_developer: 1,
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

test('an old account custom palette cannot install after a different account adopts its theme', async () => {
  signOut();
  signIn(ACCOUNT);
  sync.adoptCloudSettings(
    ACCOUNT.token,
    { ...ACCOUNT, settings: { theme: 'custom', themeCustomSeed: '#aa3355' } },
    Date.now() + 1,
  );
  const next = { ...ACCOUNT, id: 88, token: 'palette-next', settings: { theme: 'luna' } };
  signIn(next);
  sync.adoptCloudSettings(next.token, next, Date.now() + 1);
  await wait(50);
  assert.equal(appearance.currentPalette(), 'luna');
  signOut();
});

test('a finishing old-account write releases the new account pending settings', async () => {
  signOut();
  const fetchBefore = globalThis.fetch;
  const sent = [];
  let release;
  globalThis.fetch = async (_url, init) => {
    const token = new Headers(init.headers).get('authorization');
    sent.push(token);
    if (token === 'Bearer token-a')
      return new Promise((resolve) => {
        release = resolve;
      });
    return Response.json({ settings: {}, revision: 1, adjustments: [] });
  };
  try {
    signIn(ACCOUNT);
    serverUser = { ...ACCOUNT, settings: { showFaves: true } };
    sync.adoptCloudSettings(ACCOUNT.token, serverUser, Date.now() + 1);
    sync.changeSyncedSetting('showFaves', false);
    await settle();
    assert.equal(typeof release, 'function');
    const next = { ...ACCOUNT, id: 88, token: 'flush-next', settings: { showFaves: true } };
    signIn(next);
    serverUser = next;
    sync.adoptCloudSettings(next.token, next, Date.now() + 1);
    sync.changeSyncedSetting('showFaves', false);
    release(Response.json({ settings: {}, revision: 1, adjustments: [] }));
    await settle();
    assert.deepEqual(sent, ['Bearer token-a', 'Bearer flush-next']);
    assert.equal(values.has(LS_KEYS.settingsSyncPending), false, 'new-account changes were acknowledged');
  } finally {
    signOut();
    globalThis.fetch = fetchBefore;
  }
});

test('a stale revision is read again and the change laid over the newer copy, once', async () => {
  signOut();
  const fetchBefore = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    sent.push(body);
    if (body.expected_revision !== 5) {
      return Response.json(
        { error: { code: 'PREFERENCES_CONFLICT', message: '设置已在其他设备更新' } },
        { status: 409 },
      );
    }
    return Response.json({ settings: body.settings, revision: 6, adjustments: [] });
  };
  try {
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
    await settle();
    assert.deepEqual(
      sent.map((body) => body.expected_revision),
      [4, 5],
    );
    assert.equal(sent[1].settings.mascotId, '2', 'the other device’s copy is the base of the second send');
    assert.equal(sent[1].settings.showFaves, false);
    assert.deepEqual(sync.settingsSyncSnapshot().pending, {});
  } finally {
    signOut();
    globalThis.fetch = fetchBefore;
  }
});

test('detailLayout syncs to storage, cookie, html dataset, cloud and cross-tab storage events', async () => {
  signOut();
  delete root.dataset.detailLayout;
  document.cookie = '';
  sync.changeSyncedSetting('detailLayout', 'split');
  assert.equal(values.get(LS_KEYS.detailLayout), 'split');
  assert.equal(root.dataset.detailLayout, 'split');
  assert.match(document.cookie, /detailLayout=split/);

  /* Switching back to stacked clears storage, cookie and root dataset. */
  sync.changeSyncedSetting('detailLayout', 'stacked');
  assert.equal(values.has(LS_KEYS.detailLayout), false);
  assert.equal(root.dataset.detailLayout, undefined);
  assert.match(document.cookie, /detailLayout=;.*max-age=0/);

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
  window.dispatchEvent(storageEvent);
  assert.equal(root.dataset.detailLayout, undefined);
  assert.match(document.cookie, /detailLayout=;.*max-age=0/);
  signOut();
});

test('mobile detail gestures and step buttons sync to storage, cookie, html dataset, cloud and cross-tab events', async () => {
  signOut();
  delete root.dataset.detailMobileStep;
  document.cookie = '';

  /* Gestures default to enabled and persist false/true in localStorage. */
  sync.changeSyncedSetting('detailMobilePullDismiss', false);
  sync.changeSyncedSetting('detailMobileSwipeStep', false);
  assert.equal(values.get(LS_KEYS.detailMobilePullDismiss), 'false');
  assert.equal(values.get(LS_KEYS.detailMobileSwipeStep), 'false');

  /* Disabling mobile step buttons writes storage, cookie and html[data-detail-mobile-step="off"]. */
  sync.changeSyncedSetting('detailMobileStepButtons', false);
  assert.equal(values.get(LS_KEYS.detailMobileStepButtons), 'false');
  assert.equal(root.dataset.detailMobileStep, 'off');
  assert.match(document.cookie, /detailMobileStepButtons=false/);

  /* Re-enabling clears storage, cookie and root dataset back to default. */
  sync.changeSyncedSetting('detailMobileStepButtons', true);
  assert.equal(values.has(LS_KEYS.detailMobileStepButtons), false);
  assert.equal(root.dataset.detailMobileStep, undefined);
  assert.match(document.cookie, /detailMobileStepButtons=;.*max-age=0/);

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
  window.dispatchEvent(storageEvent);
  assert.equal(root.dataset.detailMobileStep, undefined);
  assert.match(document.cookie, /detailMobileStepButtons=;.*max-age=0/);
  signOut();
});

test('semanticSearch defaults to enabled, persists locally, and syncs across cloud adoption', () => {
  signOut();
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
  signOut();
});

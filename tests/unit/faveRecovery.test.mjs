import assert from 'node:assert/strict';
import { after, afterEach, beforeEach, test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { deferred, installBrowserEnv } from '../helpers/env.mjs';
import { readZipBlob } from '../helpers/zipVerify.mjs';
import { createReactHarness, findElement, loadTsModule } from '../helpers/vmLoader.mjs';

requireTypeStripping('faveRecovery.test');

let clipboard = [];
let clipboardFails = false;
const env = installBrowserEnv({
  routePolicy: { api: 'direct' },
  window: {
    location: { origin: 'https://fixture.invalid' },
    isSecureContext: true,
  },
  document: {
    createElement: () => ({ style: {}, setAttribute() {}, select() {}, remove() {} }),
    body: { appendChild() {} },
    execCommand: () => false,
  },
});
env.defineGlobal('HTMLElement', class {});
env.defineGlobal('navigator', {
  clipboard: {
    writeText: async (value) => {
      if (clipboardFails) throw new Error('denied');
      clipboard.push(value);
    },
  },
});
after(() => env.restore());
const { values, window: events, document: documentEvents } = env;

const { opOf, rustError, rustResponse } = await import('../../scripts/lib/rustRoutes.mjs');
let sent = [];
/* `OK`: the operation's ordinary success, in the Rust backend's shape (`rustOk`). */
const OK = Symbol('ok');
let answer = () => OK;
/** The picture id a `/…/{image_id}[/…]` route names. */
const imageOf = (target) => Number(/\/(?:favorites|browsing-history)\/(\d+)/.exec(target.pathname)?.[1]);
const space = (over = {}) => ({
  owner_id: 1,
  has_password: true,
  unlock_seconds: 15,
  active: false,
  unlocked: true,
  expires_at: null,
  ...over,
});
const favesOf = (ids, folders = {}) => ({
  image_ids: ids,
  items: ids.map((image_id) => ({
    image_id,
    created_at: '2026-01-01T00:00:00Z',
    folder_ids: folders[image_id] ?? [1],
  })),
  total: ids.length,
  page: 1,
  per_page: 100,
});
const privacyPage = (images) => ({
  owner_id: 1,
  items: images.map((image) => ({
    image_id: image.id,
    image,
    revision: 0,
    created_at: '2026-01-01T00:00:00Z',
  })),
  total: images.length,
  page: 1,
  limit: 100,
  metadata_source: 'user_snapshot',
});
function rustOk(action, body, target) {
  switch (action) {
    case 'PUT /me/favorites/:id':
      return {
        image_id: imageOf(target),
        folder_ids: body.saved ? [body.folder_id ?? 1] : [],
        favorited: body.saved,
      };
    case 'PUT /me/favorites/:id/folders':
      return {
        image_id: imageOf(target),
        folder_ids: body.folder_ids,
        favorited: body.folder_ids.length > 0,
      };
    case 'PUT /me/privacy-space/favorites/:id':
      return { image_id: imageOf(target), added: true, revision: 0 };
    case 'GET /me/privacy-space':
    case 'POST /me/privacy-space/unlock':
    case 'POST /me/privacy-space/password':
    case 'PUT /me/privacy-space/password':
    case 'PUT /me/privacy-space/presence':
      return space();
    case 'POST /me/password-verification':
      return { verified: true };
    case 'POST /me/favorite-imports':
      return {
        folder_id: body.folder_id ?? 1,
        requested_count: body.image_ids.length,
        inserted_count: body.image_ids.length,
        new_favorite_count: body.image_ids.length,
      };
    case 'GET /me/favorites':
      return favesOf([]);
    case 'GET /me/favorite-folders':
      return { folders: [], privacy_space: { ...space(), visible: true, image_count: 0 } };
    case 'POST /me/favorite-folder-merges':
      return { target_folder_id: body.target_folder_id };
    case 'GET /me':
      return { user: { id: 1, username: token } };
    default:
      return null;
  }
}
env.setFetch(async (url, init = {}) => {
  const target = new URL(url, 'https://fixture.invalid');
  const action = target.pathname.startsWith('/api/v1/') ? opOf(init.method, target.href) : null;
  const body = init.body ? JSON.parse(init.body) : null;
  sent.push({ action, body, target, init });
  const result = await answer(action, body, target, init);
  return rustResponse(result === OK ? rustOk(action, body, target) : result);
});

const { LS_KEYS } = await import('@/lib/constants');
const { clearAllResources } = await import('@/lib/resource');
const { faveIds, faveFolders, favePictures, tasks, isCurrentDerpiCredential } = await import('@/lib/resources');
const api = await import('@/lib/api/favorites');
const actions = await import('@/lib/favoritesActions');
const privacy = await import('@/lib/favoritesPrivacy');
const download = await import('@/lib/favoritesDownload');
const { copyFolderLink } = await import('@/lib/favoritesShare');
const { transferSummary } = await import('@/lib/favorites');
const { openFromSequence, activeImageSequence } = await import('@/lib/imageSequence');
await (await import('@/lib/route')).ensureRoutePolicy();

const token = 'recovery-fixture';
const picture = (id) => ({
  id,
  tags: ['safe'],
  width: 80,
  height: 60,
  format: 'png',
  view_url: `https://derpicdn.net/${id}/full.png`,
  representations: { full: `https://derpicdn.net/${id}/full.png` },
});
const flush = async () => {
  for (let i = 0; i < 25; i++) await Promise.resolve();
};
const paint = () => new Promise((resolve) => setTimeout(resolve, 10));
function setSession(next) {
  if (next) values.set(LS_KEYS.userInfo, JSON.stringify({ token: next, username: next, id: next === token ? 1 : 2 }));
  else values.delete(LS_KEYS.userInfo);
  events.dispatchEvent(new Event('user_info_updated'));
}
function visibility(visible) {
  document.visibilityState = visible ? 'visible' : 'hidden';
  document.hidden = !visible;
  documentEvents.dispatchEvent(new Event('visibilitychange'));
}
function privacyAnswers(action) {
  if (action === 'GET /me/privacy-space/favorites') return privacyPage([picture(1), picture(2)]);
  return OK;
}
beforeEach(() => {
  values.clear();
  clearAllResources();
  setSession(null);
  setSession(token);
  visibility(true);
  sent = [];
  answer = () => OK;
  clipboard = [];
  clipboardFails = false;
});
afterEach(() => {
  setSession(null);
  clearAllResources();
});

test('presence joins leases, beats every five seconds only while visible, and leaves with keepalive', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  answer = privacyAnswers;
  const leave1 = privacy.enterPrivacyScreen(token),
    leave2 = privacy.enterPrivacyScreen(token);
  await privacy.checkPrivacy(token);
  const beats = () => sent.filter((r) => r.action === 'PUT /me/privacy-space/presence');
  assert.deepEqual(
    beats().map((r) => r.body.active),
    [true],
  );
  t.mock.timers.tick(5000);
  await flush();
  leave1();
  assert.equal(privacy.privacySnapshot().beating, true);
  visibility(false);
  await flush();
  assert.deepEqual(
    beats().map((r) => r.body.active),
    [true, true, false],
  );
  assert.equal(beats().at(-1).init.keepalive, true);
  t.mock.timers.tick(14000);
  await flush();
  assert.equal(beats().length, 3);
  visibility(true);
  await flush();
  assert.equal(privacy.privacySnapshot().status, 'open');
  assert.equal(privacy.privacySnapshot().expiring, false);
  leave2();
  await flush();
  assert.equal(beats().at(-1).body.active, false);
});

test('a suspended timer cannot revive an expired space; locking also drops the active private sequence', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1000 });
  answer = privacyAnswers;
  const leave = privacy.enterPrivacyScreen(token);
  await privacy.checkPrivacy(token);
  openFromSequence({ key: `fave-privacy:${token}`, ids: () => [1, 2], preview: picture });
  visibility(false);
  t.mock.timers.setTime(17000); // Move the clock without delivering the suspended expiry callback.
  visibility(true);
  await flush();
  assert.equal(privacy.privacySnapshot().status, 'locked');
  assert.equal(privacy.privacySnapshot().images, null);
  assert.equal(activeImageSequence(), null);
  assert.equal(sent.filter((r) => r.action === 'DELETE /me/privacy-space/unlock').length, 1);
  leave();
});

test('pending and failed private-list reads expire too, and late responses cannot repopulate them', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const held = deferred();
  answer = (a) => (a === 'GET /me/privacy-space/favorites' ? held.promise : privacyAnswers(a));
  const leave = privacy.enterPrivacyScreen(token),
    checking = privacy.checkPrivacy(token);
  await flush();
  assert.equal(privacy.privacySnapshot().status, 'loading');
  leave();
  t.mock.timers.tick(15001);
  await flush();
  held.resolve(privacyPage([picture(9)]));
  await checking;
  assert.equal(privacy.privacySnapshot().images, null);
  answer = (a) =>
    a === 'GET /me/privacy-space/favorites'
      ? rustError(503, 'DATABASE_UNAVAILABLE', '数据库暂时不可用')
      : privacyAnswers(a);
  const leave2 = privacy.enterPrivacyScreen(token);
  await privacy.checkPrivacy(token);
  assert.equal(privacy.privacySnapshot().status, 'list-failed');
  leave2();
  t.mock.timers.tick(15001);
  await flush();
  assert.equal(privacy.privacySnapshot().status, 'locked');
});

test('account replacement drops private data, stops the old lease and ignores its late list', async () => {
  const held = deferred();
  answer = (a) => (a === 'GET /me/privacy-space/favorites' ? held.promise : privacyAnswers(a));
  const oldLeave = privacy.enterPrivacyScreen(token),
    first = privacy.checkPrivacy(token);
  await flush();
  setSession('next-account');
  answer = privacyAnswers;
  const newLeave = privacy.enterPrivacyScreen('next-account');
  await privacy.checkPrivacy('next-account');
  oldLeave();
  held.resolve(privacyPage([picture(99)]));
  await first;
  assert.equal(privacy.privacySnapshot().present, 1);
  assert.deepEqual(
    privacy.privacySnapshot().images.map((i) => i.id),
    [1, 2],
  );
  assert.equal(privacy.privacySnapshot().token, 'next-account');
  newLeave();
  setSession(null);
  assert.equal(privacy.privacySnapshot().images, null);
});

test('unlock completion after a local lock does not reopen, and passwords never enter storage', async () => {
  const held = deferred();
  answer = (a) => (a === 'POST /me/privacy-space/unlock' ? held.promise : privacyAnswers(a));
  const unlocking = privacy.unlockPrivacy(token, 'private123');
  await flush();
  privacy.lockPrivacy(token);
  held.resolve(space());
  await unlocking;
  assert.equal(privacy.privacySnapshot().images, null);
  assert.equal(
    sent.some((r) => r.action === 'GET /me/privacy-space/favorites'),
    false,
  );
  assert.equal(
    [...values.values()].some((v) => v.includes('private123')),
    false,
  );
});

test('a server relock refusal removes a previously visible list during refresh', async () => {
  answer = privacyAnswers;
  const leave = privacy.enterPrivacyScreen(token);
  await privacy.checkPrivacy(token);
  assert.equal(privacy.privacySnapshot().images.length, 2);
  answer = (a) =>
    a === 'GET /me/privacy-space/favorites'
      ? rustError(403, 'PRIVACY_LOCKED', '隐私空间未解锁或解锁已过期，请重新输入密码')
      : OK;
  await privacy.reloadPrivacy(token);
  assert.equal(privacy.privacySnapshot().status, 'locked');
  assert.equal(privacy.privacySnapshot().images, null);
  leave();
});

test('session changes between account-password verification and reset prevent the destructive second request', async () => {
  const held = deferred();
  answer = (a) => (a === 'POST /me/password-verification' ? held.promise : OK);
  const reset = privacy.resetPrivacy(token, 'account123');
  await flush();
  setSession('next-account');
  held.resolve({ verified: true });
  await assert.rejects(reset, { name: 'AbortError' });
  assert.equal(
    sent.some((r) => r.action === 'POST /me/privacy-space/reset'),
    false,
  );
});

test('privacy moves distinguish failed adds from failed removals and preserve both copies after a partial failure', async () => {
  faveIds.seed({ token }, { ids: [1, 2, 3], dates: {}, folders: { 1: [1], 2: [1], 3: [1] } }, Date.now());
  answer = (a, b, target) => {
    if (a === 'GET /me/privacy-space') return space({ unlocked: false });
    if (a === 'PUT /me/privacy-space/favorites/:id' && imageOf(target) === 2)
      return rustError(409, 'PRIVACY_FAVORITES_LIMIT', '隐私收藏数量已达10000张');
    if (a === 'PUT /me/favorites/:id' && imageOf(target) === 3)
      return rustError(503, 'DATABASE_UNAVAILABLE', '数据库暂时不可用');
    return OK;
  };
  const result = await actions.moveToPrivacy(token, [picture(1), picture(2), picture(3)]);
  assert.deepEqual(result.added, [1, 3]);
  assert.deepEqual(result.succeeded, [1]);
  assert.deepEqual(
    result.failed.map((f) => f.id),
    [2, 3],
  );
  assert.match(result.failed[1].error.message, /已存入隐私空间，原收藏未能移除/);
  assert.deepEqual(
    sent.filter((r) => r.action === 'PUT /me/favorites/:id').map((r) => [imageOf(r.target), r.body]),
    [
      [1, { saved: false }],
      [3, { saved: false }],
    ],
  );
  assert.deepEqual(faveIds.peek({ token }).data.ids, [2, 3]);
});

test('cancel during a two-step privacy move finishes the accepted picture and sends nothing for the next', async () => {
  const controller = new AbortController();
  answer = (a) => {
    if (a === 'GET /me/favorites') return favesOf([1, 2]);
    if (a === 'PUT /me/privacy-space/favorites/:id') controller.abort();
    return OK;
  };
  const result = await actions.moveToPrivacy(token, [picture(1), picture(2)], {
    signal: controller.signal,
  });
  assert.deepEqual(result.succeeded, [1]);
  assert.deepEqual(
    sent.filter((r) => r.init.method && r.init.method !== 'GET').map((r) => r.action),
    ['PUT /me/privacy-space/favorites/:id', 'PUT /me/favorites/:id'],
  );
});

test('partial folder removal preserves failures and memberships in the other folders', async () => {
  const index = { ids: [1, 2], dates: {}, folders: { 1: [1, 2], 2: [1] } };
  faveFolders.seed({ token }, { folders: [{ id: 1, isMain: true }, { id: 2 }], privacy: null }, Date.now());
  faveIds.seed({ token, folderId: 1 }, index, Date.now());
  answer = (a, b, target) =>
    a === 'GET /me/favorites'
      ? favesOf(index.ids, index.folders)
      : imageOf(target) === 2
        ? rustError(404, 'FOLDER_NOT_FOUND', '收藏夹不存在或不属于此账号')
        : { folder_ids: [2] };
  const result = await actions.removeFromFolder(token, [1, 2], 1);
  await paint();
  assert.deepEqual(result.succeeded, [1]);
  assert.deepEqual(
    result.failed.map((r) => r.id),
    [2],
  );
  assert.deepEqual(faveIds.peek({ token, folderId: 1 }).data.ids, [2]);
  assert.deepEqual(faveIds.peek({ token }).data.folders[1], [2]);
});

test('two removals before one paint compose correctly in every cached folder, even on a cold global index', async () => {
  const index = { ids: [1, 2, 3], dates: {}, folders: { 1: [1, 2], 2: [1, 2], 3: [1] } };
  faveFolders.seed({ token }, { folders: [{ id: 1, isMain: true }, { id: 2 }], privacy: null }, Date.now());
  faveIds.seed({ token, folderId: 1 }, index, Date.now());
  faveIds.seed({ token, folderId: 2 }, { ...index, ids: [1, 2] }, Date.now());
  answer = (a) => (a === 'GET /me/favorites' ? favesOf(index.ids, index.folders) : { folder_ids: [2] });
  const result = await actions.removeFromFolder(token, [1, 2], 1);
  await paint();
  assert.deepEqual(result.succeeded, [1, 2]);
  assert.deepEqual(faveIds.peek({ token, folderId: 1 }).data.ids, [3]);
  assert.deepEqual(faveIds.peek({ token, folderId: 2 }).data.ids, [1, 2]);
  assert.deepEqual(faveIds.peek({ token }).data.ids, [1, 2, 3]);
  assert.deepEqual(faveIds.peek({ token }).data.folders, { 1: [2], 2: [2], 3: [1] });
});

test('Derpi import checks and confirmations only belong to the current visible page', async () => {
  const hooks = createReactHarness();
  const checks = [];
  const imports = [];
  const notices = [];
  let path = '/favorites';
  let page = 1;
  let fp = 'safe';
  const user = { id: 1, token, upstream_credential_status: 'key_verified', upstream_credential_revision: 0 };
  values.set(LS_KEYS.userInfo, JSON.stringify(user));
  const read = { data: { total: 99, images: [picture(1)] }, isPrevious: false };
  const { default: DerpiPane } = loadTsModule('app/favorites/DerpiPane.tsx', {
    fallbackProxy: true,
    overrides: {
      ...hooks.dependencies,
      'next/navigation': { usePathname: () => path },
      '@/lib/hooks': { readToken: () => token, useSession: () => ({ user, ready: true }) },
      '@/lib/derpiCredential': await import('@/lib/derpiCredential'),
      '@/lib/screenState': { useScreenPage: () => ({ page }) },
      '@/lib/resource': {
        useResource(resource, args) {
          if (resource === faveFolders) return {};
          assert.deepEqual({ ...args }, { token, revision: user.upstream_credential_revision, page });
          return read;
        },
      },
      '@/lib/resources': {
        faveFolders,
        derpiFaves: {},
        isCurrentDerpiCredential,
        useDerpiListKey: (name, credential, fingerprint) => `${name}:${credential.revision}:${fingerprint}`,
      },
      '@/lib/api/favorites': api,
      '@/lib/api/errors': await import('@/lib/api/errors'),
      '@/lib/favorites': await import('@/lib/favorites'),
      '@/lib/settingsSync': { useSyncedSetting: () => ({ id: 1 }) },
      '@/lib/format': { formatCount: String },
      '@/lib/imageSequence': { createPagedSequence() {} },
      '@/lib/listReveal': { useListReveal() {} },
      '@/lib/favoritesActions': {
        freshIndex() {
          const check = deferred();
          checks.push(check);
          return check.promise;
        },
        async importFavourites(_, ids, folder) {
          imports.push({ ids: [...ids], folder });
          return { imported: ids, failed: [] };
        },
      },
      '@/components/Toast': { showToast: (message) => notices.push(message) },
      '@/components/favorites/FaveGrid': { useDeviceRules: () => ({ fp, withhold: (images) => ({ images }) }) },
      '@/components/favorites/ProgressDialog': {
        ...(await import('@/components/favorites/progressState')),
        useProgressRun: () => ({ begin: () => new AbortController(), end() {} }),
      },
    },
  });
  const render = async (active = true) => {
    const draw = () => DerpiPane({ token, active });
    hooks.render(draw); // Commit render-time state adjustments before reading the controls.
    const tree = hooks.render(draw);
    await hooks.effects();
    return {
      button: findElement(tree, (node) => node.props?.children === '导入本页到云端').props,
      dialog: findElement(tree, (node) => node.props?.onConfirm).props,
    };
  };

  (await render()).button.onClick();
  page = 2;
  read.isPrevious = true;
  for (const loading of [true, false]) {
    read.isLoading = loading;
    read.error = loading ? undefined : new Error('page failed');
    const { button } = await render();
    assert.equal(button.disabled, true);
    button.onClick();
  }
  assert.equal(checks.length, 1, 'neither a turn nor a failed turn can import retained rows');
  read.isPrevious = false;
  read.error = undefined;
  read.data.images = [picture(2), picture(3)];
  (await render()).button.onClick();
  checks[0].resolve({ ids: [] });
  await flush();
  assert.equal((await render()).button.loading, true, 'old result cannot finish a new check');
  await render(false);
  (await render()).button.onClick();
  checks[1].reject(new Error('hidden pane'));
  checks[2].resolve({ ids: [2] });
  await flush();
  const stale = (await render()).dialog;
  assert.equal(stale.count, 1);
  fp = 'stricter';
  assert.equal((await render()).dialog.open, false);
  stale.onConfirm(9);
  assert.deepEqual(imports, []);
  (await render()).button.onClick();
  path = '/pic/2';
  await render();
  path = '/favorites';
  checks[3].resolve({ ids: [] });
  await flush();
  assert.equal((await render()).dialog.open, false);
  (await render()).button.onClick();
  checks[4].resolve({ ids: [2] });
  await flush();
  const oldConfirmation = (await render()).dialog;
  user.upstream_credential_revision++;
  values.set(LS_KEYS.userInfo, JSON.stringify(user));
  oldConfirmation.onConfirm(9);
  assert.deepEqual(imports, [], 'a binding change invalidates the dialog before React re-renders');
  assert.equal((await render()).dialog.open, false);
  (await render()).button.onClick();
  checks[5].resolve({ ids: [2] });
  await flush();
  (await render()).dialog.onConfirm(7);
  await flush();
  assert.deepEqual(imports, [{ ids: [3], folder: 7 }]);
  assert.deepEqual(notices, ['已导入 1 张']);
  (await render()).button.onClick();
  hooks.dispose();
  checks[6].reject(new Error('unmounted'));
  await flush();
  assert.deepEqual(notices, ['已导入 1 张']);
});

test('import dedupes ids, skips existing favourites and sends the rest as one replayable batch; a refusal fails the batch', async () => {
  answer = (a) => (a === 'GET /me/favorites' ? favesOf([1]) : OK);
  const result = await actions.importFavourites(token, [1, 2, 2, 3, 4], 2);
  assert.deepEqual(result.imported, [2, 3, 4]);
  assert.deepEqual(result.skipped, [1]);
  assert.equal(result.failed.length, 0);
  const writes = sent.filter((r) => r.action === 'POST /me/favorite-imports');
  assert.deepEqual(
    writes.map((r) => r.body),
    [{ image_ids: [2, 3, 4], folder_id: 2 }],
  );
  assert.ok(new Headers(writes[0].init.headers).get('Idempotency-Key'));
  assert.deepEqual(faveIds.peek({ token }).data.folders[3], [2]);
  answer = (a) =>
    a === 'GET /me/favorites'
      ? favesOf([1])
      : a === 'POST /me/favorite-imports'
        ? rustError(404, 'FOLDER_NOT_FOUND', '收藏夹不存在或不属于此账号')
        : OK;
  const refused = await actions.importFavourites(token, [2, 3], 9);
  assert.deepEqual(refused.imported, []);
  assert.deepEqual(
    refused.failed.map((f) => f.id),
    [2, 3],
  );
});

test('batch summaries use actual affected counts and per-target shortfalls', () => {
  assert.deepEqual(transferSummary({ affected: 1, targets: [] }, 'move', 3), {
    text: '已移动 1 张，2 张失败',
    partial: true,
  });
  const summary = transferSummary(
    {
      affected: null,
      targets: [
        {
          folderId: 2,
          folderName: '风景',
          requested: 3,
          succeeded: 1,
          failed: 2,
          reasons: { 已存在: 2 },
        },
      ],
    },
    'copy',
    3,
  );
  assert.equal(summary.partial, true);
  assert.match(summary.text, /风景.*成功 1 张，2 张失败.*已存在 2 张/);
});

test('acknowledged favourite changes expire this account’s task progress without inventing counters', async (t) => {
  const expired = t.mock.method(tasks, 'expire', () => {});
  answer = (a) => (a === 'GET /me/favorites' ? favesOf([1]) : { folder_ids: [2] });
  await actions.setImageFolders(token, 1, [2]);
  assert.deepEqual(
    expired.mock.calls.map((call) => call.arguments),
    [[{ token }]],
  );
});

test('a rejected favourite and a batch with no acknowledged changes do not expire task progress', async (t) => {
  const expired = t.mock.method(tasks, 'expire', () => {});
  answer = (a) =>
    a === 'GET /me/favorites' ? favesOf([1]) : rustError(404, 'FOLDER_NOT_FOUND', '收藏夹不存在或不属于此账号');
  await assert.rejects(actions.setImageFolders(token, 1, [2]));
  const outcome = await actions.removeFromFolder(token, [1], 1);
  assert.equal(outcome.failed.length, 1);
  const imported = await actions.importFavourites(token, [2], 1);
  assert.equal(imported.failed.length, 1);
  assert.equal(expired.mock.callCount(), 0);
});

test('an acknowledged response for an old session cannot expire another account’s tasks', async (t) => {
  const expired = t.mock.method(tasks, 'expire', () => {});
  const held = deferred();
  faveIds.seed({ token }, { ids: [1], dates: {}, folders: { 1: [1] } }, Date.now());
  answer = (a) => (a === 'PUT /me/favorites/:id/folders' ? held.promise : OK);
  const saving = actions.setImageFolders(token, 1, [2]);
  await flush();
  setSession('next-account');
  held.resolve({ image_id: 1, folder_ids: [2], favorited: true });
  await saving;
  assert.equal(expired.mock.callCount(), 0);
});

test('download rejects error pages and empty bodies, and makes a readable partial ZIP', async () => {
  const media = new Uint8Array([137, 80, 78, 71, 9]);
  answer = (_a, _b, u) => {
    if (u.pathname.includes('/2/'))
      return new Response('<html>blocked</html>', { headers: { 'content-type': 'text/html' } });
    if (u.pathname.includes('/3/')) return new Response('', { headers: { 'content-type': 'image/png' } });
    return new Response(media, {
      headers: { 'content-type': 'application/octet-stream; charset=binary' },
    });
  };
  const progress = [];
  const result = await download.packFavourites([picture(1), picture(2), picture(3), picture(4)], {
    onProgress: (...p) => progress.push(p),
  });
  assert.equal(result.packed, 2);
  assert.equal(result.failed, 2);
  assert.equal(result.cancelled, false);
  assert.equal(sent.length, 4);
  assert.deepEqual(progress.at(-1), [4, 2, 4]);
  const parsed = await readZipBlob(result.archive);
  assert.deepEqual(parsed.namelist, ['full.png', 'full_2.png']);
  assert.deepEqual([...parsed.read('full.png')], [137, 80, 78, 71, 9]);
});

test('zero successes never produce a ZIP, empty selection does not fetch, and cancellation stops after the last accepted file', async () => {
  assert.equal((await download.packFavourites([])).archive, null);
  assert.equal(sent.length, 0);
  answer = () => new Response('forbidden', { status: 403 });
  const failed = await download.packFavourites([picture(1)]);
  assert.equal(failed.archive, null);
  assert.equal(failed.failed, 1);
  answer = () => new Response(new Uint8Array([1]), { headers: { 'content-type': 'image/png' } });
  const controller = new AbortController();
  sent = [];
  const cancelled = await download.packFavourites([picture(1), picture(2)], {
    signal: controller.signal,
    onProgress: () => controller.abort(),
  });
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.packed, 1);
  assert.equal(
    sent.some((r) => r.target.pathname.includes('/2/')),
    false,
  );
});

test('batch downloads apply the selected line to full and view_url without changing the original', async () => {
  env.values.set(LS_KEYS.mediaAcceleration, 'true');
  const raw = 'https://derpicdn.net/img/view/2024/1/1/1.png';
  const fetched = [];
  answer = (_a, _b, u) => {
    fetched.push(u.href);
    return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } });
  };
  const outcome = await download.packFavourites([
    { id: 1, view_url: raw, representations: {} },
    { id: 2, view_url: '', representations: { full: raw } },
  ]);
  assert.equal(outcome.packed, 2);
  const edge = raw.replace('derpicdn.net', 'derpicdn.muyni.dpdns.org');
  assert.deepEqual(fetched, [edge, edge]);
  env.values.set(LS_KEYS.mediaAcceleration, 'false');
  await download.packFavourites([{ id: 1, view_url: raw, representations: {} }]);
  assert.equal(fetched.at(-1), raw);
});

test('a folder link is the backend’s short link to the owner’s id, made signed in (the share counts there)', async () => {
  answer = (a) =>
    a === 'POST /share-links' ? { share_id: 'FolderLinkShareId0000001', preview_status: 'generic' } : OK;
  assert.equal(await copyFolderLink(token, '小马', 2, '风景'), true);
  await flush();
  assert.equal(clipboard[0], 'https://fixture.invalid/s/FolderLinkShareId0000001');
  const made = sent.filter((r) => r.action === 'POST /share-links');
  assert.equal(made.length, 1);
  assert.deepEqual(made[0].body, {
    target_url: 'https://fixture.invalid/favorites/shared/1/2',
    title: '风景',
    description: '小马 的收藏夹',
  });
  assert.equal(new Headers(made[0].init.headers).get('authorization'), `Bearer ${token}`);
  assert.equal(sent.length, 1, 'only POST /share-links is sent — no client-reported share counter');
});

test('a folder link the backend refuses is the long one', async () => {
  answer = (a) =>
    a === 'POST /share-links' ? rustError(400, 'SHARE_TARGET_NOT_ALLOWED', '分享目标只能是本站页面') : OK;
  assert.equal(await copyFolderLink(token, '小马', 2, '风景'), true);
  await flush();
  assert.equal(clipboard[0], 'https://fixture.invalid/favorites/shared/1/2');
});

test('a failed clipboard copy or a session that changed copies nothing', async () => {
  clipboardFails = true;
  assert.equal(await copyFolderLink(token, 'test', 2, 'folder'), false);
  clipboardFails = false;
  setSession('next-account');
  assert.equal(await copyFolderLink(token, 'test', 2, 'folder'), false);
  assert.equal(clipboard.length, 0);
  assert.equal(sent.filter((r) => r.action === 'POST /share-links').length, 1, 'an obsolete session makes no link');
});

test('shared privacy transport failures stay failures instead of masquerading as a password gate', async () => {
  for (const status of [429, 500]) {
    answer = () => rustError(status, status === 429 ? 'RATE_LIMITED' : 'INTERNAL', '不可用');
    await assert.rejects(api.getSharedPrivacyFaves(token, 2), (e) => e.status === status && e.retryable);
  }
});

test('packFavourites fetches every picture directly without pre-flight line probes (G3-008)', async () => {
  const media = new Uint8Array([137, 80, 78, 71, 7]);
  answer = () => new Response(media, { headers: { 'content-type': 'image/png' } });
  sent = [];
  const result = await download.packFavourites([picture(1), picture(2)]);
  assert.equal(result.packed, 2);
  assert.equal(result.failed, 0);
  assert.equal(sent.length, 2);
  assert.ok(sent.every((r) => r.target.hostname === 'derpicdn.net'));
});

test('下载全部 packs a page an archive, hands each over as it is finished and names them 1of3 (G3-013)', async () => {
  const media = new Uint8Array([137, 80, 78, 71, 8]);
  answer = () => new Response(media, { headers: { 'content-type': 'image/png' } });
  const total = 2 * download.ARCHIVE_LIMIT + 1;
  const images = Array.from({ length: total }, (_, i) => picture(i + 1));
  const handed = [];
  const progress = [];
  const result = await download.packArchives(images, {
    onProgress: (...p) => progress.push(p),
    onArchive: (archive, part, parts) => handed.push({ archive, part, parts }),
  });
  assert.deepEqual(result, { packed: total, failed: 0, cancelled: false, archives: 3 });
  assert.deepEqual(
    handed.map(({ part, parts }) => [part, parts]),
    [
      [1, 3],
      [2, 3],
      [3, 3],
    ],
  );
  assert.deepEqual(progress.at(-1), [total, 0, total]);
  assert.ok(
    progress.every(([done], at) => at === 0 || done > progress[at - 1][0]),
    'progress counts across the batch',
  );
  assert.equal(sent.length, total, 'every picture fetched directly with no pre-flight probe');
  const parsed = await readZipBlob(handed[0].archive);
  assert.equal(parsed.namelist.length, download.ARCHIVE_LIMIT);
  assert.equal(download.archiveName(1700000000000, 1, 3), 'picpony_batch_1700000000000_1of3.zip');
  assert.equal(download.archiveName(1700000000000), 'picpony_batch_1700000000000.zip');
  assert.equal(download.packedSentence(total, 0, 3), `已打包 ${total} 张，分为 3 个压缩包`);
  assert.equal(download.packedSentence(3, 1), '已打包 3 张，1 张失败');
});

test('a cancel keeps the archives already handed over and drops the one in progress (G3-013)', async () => {
  answer = () => new Response(new Uint8Array([1, 2]), { headers: { 'content-type': 'image/png' } });
  const images = Array.from({ length: download.ARCHIVE_LIMIT + 5 }, (_, i) => picture(i + 1));
  const controller = new AbortController();
  const handed = [];
  const result = await download.packArchives(images, {
    signal: controller.signal,
    onProgress: (done) => {
      if (done === download.ARCHIVE_LIMIT + 2) controller.abort();
    },
    onArchive: (_archive, part) => handed.push(part),
  });
  assert.equal(result.cancelled, true);
  assert.deepEqual(handed, [1]);
  assert.equal(result.archives, 1);
  assert.equal(result.packed, download.ARCHIVE_LIMIT);
});

test('a folder deletion rewrites the public list and the default as they are when it lands (G3-007)', async () => {
  values.set(LS_KEYS.publicFaveFolderIds, JSON.stringify([2, 3]));
  values.set(LS_KEYS.defaultFaveFolderId, '5');
  faveFolders.seed(
    { token },
    { folders: [1, 2, 3, 4, 5].map((id) => ({ id, isMain: id === 1 })), privacy: null },
    Date.now(),
  );
  const held = deferred();
  answer = (a) => (a === 'POST /me/favorite-folders/deletions' ? held.promise : OK);
  const deleting = actions.deleteFolders(token, [3]);
  await flush();
  /* Meanwhile, another tab makes 4 public and 3 the default. */
  values.set(LS_KEYS.publicFaveFolderIds, JSON.stringify([2, 3, 4]));
  values.set(LS_KEYS.defaultFaveFolderId, '3');
  held.resolve(null);
  await deleting;
  assert.deepEqual(JSON.parse(values.get(LS_KEYS.publicFaveFolderIds)), [2, 4]);
  assert.equal(values.get(LS_KEYS.defaultFaveFolderId) ?? null, null);
  assert.deepEqual(
    faveFolders.peek({ token }).data.folders.map((folder) => folder.id),
    [1, 2, 4, 5],
    'the card leaves as the request lands',
  );
});

test('a merge hands the default to its target as the default stands when it lands (G3-007)', async () => {
  values.set(LS_KEYS.defaultFaveFolderId, '4');
  faveFolders.seed(
    { token },
    { folders: [1, 2, 3, 4].map((id) => ({ id, isMain: id === 1 })), privacy: null },
    Date.now(),
  );
  const held = deferred();
  answer = (a) => (a === 'POST /me/favorite-folder-merges' ? held.promise : OK);
  const merging = actions.mergeFolders(token, [2, 3], { id: 4, name: '壁纸' });
  await flush();
  values.set(LS_KEYS.defaultFaveFolderId, '2');
  held.resolve({ target_folder_id: 4 });
  await merging;
  assert.equal(values.get(LS_KEYS.defaultFaveFolderId), '4');
  assert.equal(values.get(LS_KEYS.defaultFaveFolderName), '壁纸');
});

test('a removal writes the folder’s shifted pages from the pictures already held, stale underneath (M1-001)', async () => {
  const size = 50;
  const ids = Array.from({ length: size + 10 }, (_, i) => i + 1);
  const index = { ids, dates: {}, folders: Object.fromEntries(ids.map((id) => [id, [2]])) };
  faveFolders.seed({ token }, { folders: [{ id: 1, isMain: true }, { id: 2 }], privacy: null }, Date.now());
  faveIds.seed({ token, folderId: 2 }, index, Date.now());
  const pages = [ids.slice(0, size), ids.slice(size)];
  for (const page of pages) favePictures.seed({ ids: page }, { ids: page, images: page.map(picture) }, Date.now());
  answer = (a) => (a === 'GET /me/favorites' ? favesOf(ids, index.folders) : { folder_ids: [] });
  const result = await actions.removeFromFolder(token, [3], 2);
  assert.deepEqual(result.succeeded, [3]);
  const after = ids.filter((id) => id !== 3);
  const first = favePictures.peek({ ids: after.slice(0, size) });
  assert.deepEqual(
    first.data.images.map((image) => image.id),
    after.slice(0, size),
    'picture 51 shifts in from the page behind',
  );
  assert.equal(first.isStale, true, 'and is re-read underneath');
  assert.deepEqual(
    favePictures.peek({ ids: after.slice(size) }).data.images.map((image) => image.id),
    after.slice(size),
  );
});

test('a shifted page never counts a picture no cached page answered as missing (M1-001)', async () => {
  const size = 50;
  const ids = Array.from({ length: size + 10 }, (_, i) => i + 1);
  const index = { ids, dates: {}, folders: Object.fromEntries(ids.map((id) => [id, [2]])) };
  faveFolders.seed({ token }, { folders: [{ id: 1, isMain: true }, { id: 2 }], privacy: null }, Date.now());
  faveIds.seed({ token, folderId: 2 }, index, Date.now());
  const first = ids.slice(0, size);
  favePictures.seed({ ids: first }, { ids: first, images: first.map(picture) }, Date.now());
  answer = (a) => (a === 'GET /me/favorites' ? favesOf(ids, index.folders) : { folder_ids: [] });
  await actions.removeFromFolder(token, [3], 2);
  /* A write publishes on a paint boundary; the whole page's `expire` used to publish it at once. */
  await new Promise((resolve) => setTimeout(resolve, 0));
  const after = ids.filter((id) => id !== 3).slice(0, size);
  const shown = favePictures.peek({ ids: after });
  const written = shown.data;
  assert.deepEqual(
    written.ids,
    after.filter((id) => id !== size + 1),
  );
  assert.deepEqual(
    written.images.map((image) => image.id),
    written.ids,
  );
  assert.equal(
    shown.isStale,
    false,
    'a page left a picture short is not re-read quietly: the screen showing it reads it for real, and says so if that read fails',
  );
});

test('a finished run says what it did, from its own counts, in place of the running line', async () => {
  const { completeProgress, runSummary } = await import('@/components/favorites/progressState');
  /* The meter fills for every step the run went through, failed ones included, so the words carry
     the counts (FX-F8): 已<verb>, and the failures beside them. */
  assert.equal(runSummary('已导入', 50, 0), '已导入 50 张');
  assert.equal(runSummary('已移出', 1, 1), '已移出 1 张，1 张失败');
  const running = { title: '正在导入到云端收藏', detail: '正在导入', done: 49, total: 50 };
  const landed = () => {};
  assert.deepEqual(completeProgress('已导入 50 张', landed)(running), {
    ...running,
    title: '导入到云端收藏',
    done: 50,
    summary: '已导入 50 张',
    onLanded: landed,
  });
  assert.equal(completeProgress('已导入 50 张', landed)(null), null);
});

test('batch completion retires Stop immediately and follows only the final feedback transform', async () => {
  const hooks = createReactHarness();
  const { MOTION_SPEED_SCALE } = await import('@/lib/motionPreferences');
  const { COMPONENT_SPRING_MS } = await import('@/lib/spring');
  let feedback = 'standard';
  const timers = new Map();
  const dialog = loadTsModule('components/favorites/ProgressDialog.tsx', {
    fallbackProxy: true,
    globals: {
      document: { activeElement: {} },
      setTimeout(fn, ms) {
        timers.set(fn, ms);
        return fn;
      },
      clearTimeout: (fn) => timers.delete(fn),
    },
    overrides: {
      ...hooks.dependencies,
      './progressState': await import('@/components/favorites/progressState'),
      '@/lib/appearance': {
        MOTION_SPEED_SCALE,
        motionTier: (category) => (category === 'feedback' ? feedback : 'off'),
      },
      '@/lib/spring': { COMPONENT_SPRING_MS },
    },
  });
  const render = () => hooks.render(dialog.useProgressRun);
  const run = render();
  await hooks.effects();
  const begin = () => run.begin('正在移出收藏夹', '正在移出', 2);
  const showResult = async (animations) => {
    const { progress } = render();
    assert.equal(progress.done, 2);
    assert.equal(dialog.StopButton({ state: progress, onStop: run.stop }).props.onClick, undefined);
    const meter = hooks.render(() => {
      dialog.useProgressRun();
      return dialog.ProgressBody({ state: progress });
    });
    meter.props.ref.current = { querySelector: () => ({ getAnimations: () => animations }) };
    await hooks.effects();
  };

  const controller = begin();
  run.step(1, 2);
  const closing = run.end(controller, '已移出 2 张');
  run.stop(); // The old button is still mounted until React commits the summary.
  assert.equal(controller.signal.aborted, false);
  assert.equal(begin(), null);
  const fill = deferred();
  await showResult([
    { transitionProperty: 'background-color', finished: Promise.resolve() },
    { transitionProperty: 'transform', finished: fill.promise },
  ]);
  assert.equal(render().busy, true, 'overlay off and a finished colour must not cut the fill');
  assert.deepEqual([...timers.values()], [COMPONENT_SPRING_MS.progress * MOTION_SPEED_SCALE.slow]);
  fill.resolve();
  await closing;
  assert.equal(timers.size, 0);
  assert.equal(render().progress, null);

  for (const tier of ['off', 'reduced']) {
    feedback = tier;
    const completed = run.end(begin(), '已移出 2 张');
    await showResult(tier === 'off' ? [{ transitionProperty: 'transform', finished: deferred().promise }] : []);
    assert.equal(render().busy, false, 'no wait for disabled feedback or an already settled meter');
    await completed;
  }
  const stalled = run.end(begin(), '已移出 2 张');
  await showResult([{ transitionProperty: 'transform', finished: deferred().promise }]);
  timers.keys().next().value();
  await stalled;
  assert.equal(render().busy, false);
  const stopped = begin();
  run.stop();
  assert.ok(stopped.signal.aborted);
  assert.ok(render().progress.stopping);
  await run.end(stopped, '已移出 1 张');
  assert.equal(timers.size, 0);
  assert.equal(render().progress, null);
  hooks.dispose();
});

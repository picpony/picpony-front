/** D2 recovery: upload races, transport failures, and upload limits, with no live transport. */
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { deferred, flush, installBrowserEnv, plain } from '../helpers/env.mjs';
import { createReactHarness, findElement, loadTsModule } from '../helpers/vmLoader.mjs';

requireTypeStripping('uploadRecovery.test');

const env = installBrowserEnv({
  routePolicy: { api: 'direct' },
});

const upload = await import('@/lib/api/upload.ts');
const credentials = await import('@/lib/derpiCredential.ts');
const limits = await import('@/lib/uploadLimits.ts');
const tagInput = await import('@/lib/tagInput.ts');
const tagCategories = await import('@/lib/tagCategories.ts');

beforeEach(() => {
  env.reset();
});
after(() => {
  env.restore();
});

function storeFixture() {
  let token = 'account-a';
  const session = { upstream_credential_status: 'verified', upstream_credential_revision: 1 };
  const refreshed = [];
  const toasts = [];
  const stages = [];
  const submissions = [];
  const counted = [];
  const reported = [];
  const guards = new Set();
  const dependencies = {
    react: { useSyncExternalStore: (_subscribe, get) => get() },
    '@/components/Toast': { showToast: (message) => toasts.push(message) },
    '@/lib/api/errors': {
      apiErrorMessage: (error) => error.message,
      isAborted: (error) => error.name === 'AbortError',
    },
    '@/lib/api/upload': {
      ...upload,
      stageUpload(owner, file, options) {
        const pending = deferred();
        stages.push({ owner, file, ...options, ...pending });
        return pending.promise;
      },
      submitDerpiImage(input) {
        const pending = deferred();
        submissions.push({ input, ...pending });
        return pending.promise;
      },
    },
    '@/lib/hooks': { readToken: () => token, readUserInfo: () => ({ token, ...session }) },
    '@/lib/derpiCredential': credentials,
    /* A confirmed upload reports itself, with the id Derpibooru gave, toward the weekly task. */
    '@/lib/api/tasks': {
      recordWeeklyUpload: async (owner, imageId) => {
        counted.push(owner);
        reported.push(imageId);
      },
    },
    '@/lib/resources': { tasks: { expire() {} }, sessionUser: { expire: ({ token }) => refreshed.push(token) } },
    '@/lib/upload/queries': { autoTagStatus: { peek: () => ({ data: true }) } },
  };
  const exports = loadTsModule('app/upload/uploadStore.ts', {
    jsx: false,
    overrides: dependencies,
    globals: {
      window: {
        addEventListener: (name) => guards.add(name),
        removeEventListener: (name) => guards.delete(name),
      },
    },
  });
  return {
    store: exports,
    hooks: dependencies['@/lib/hooks'],
    session,
    refreshed,
    toasts,
    stages,
    submissions,
    counted,
    reported,
    guards,
    account: (value) => {
      token = value;
    },
    start: (owner = token, revision = 1) =>
      exports.startUpload({
        credential: { token: owner, revision },
        tagInput: 'safe, pony, cute',
        navigate() {},
      }),
    read: (owner = token) => exports.useUpload(owner),
    draft: (name = 'fixture.png') =>
      exports.updateDraft(token, {
        file: { name, type: 'image/png', size: 7 },
        rating: 'safe',
        tags: ['pony', 'cute'],
        description: '保留草稿',
      }),
  };
}

test('an unknown, unverified or changed binding cannot publish under a previous confirmation', async () => {
  const stale = storeFixture();
  stale.draft();
  stale.session.upstream_credential_revision++;
  await stale.start();
  assert.equal(stale.stages.length, 0);
  assert.match(stale.toasts[0], /重新确认/);
  for (const change of [
    { upstream_credential_revision: 2 },
    { upstream_credential_revision: undefined },
    { upstream_credential_status: undefined },
    { upstream_credential_status: 'unbound' },
    { upstream_credential_status: 'no_activity' },
    { upstream_credential_status: 'invalid' },
  ]) {
    const f = storeFixture();
    f.draft();
    const pending = f.start();
    Object.assign(f.session, change);
    f.stages[0].resolve('https://api.picpony.top/staged');
    await flush();
    assert.equal(f.submissions.length, 0);
    await pending;
    assert.equal(f.read().job, null);
    assert.equal(f.read().draft.file.name, 'fixture.png');
    assert.match(f.toasts[0], /重新确认/);
    assert.equal(f.reported.length, 0);
  }
});

test('a cancellation that races a completed transfer still stops publication', async () => {
  const f = storeFixture();
  f.draft();
  const pending = f.start();
  f.stages[0].resolve('https://api.picpony.top/staged');
  f.store.cancelUpload('account-a');
  await pending;
  assert.equal(f.submissions.length, 0);
  assert.equal(f.read().job, null);
  assert.equal(f.read().draft.file.name, 'fixture.png');
});

test('a credential conflict refreshes the account without resending until the next confirmation', async () => {
  const f = storeFixture();
  f.session.upstream_credential_status = 'key_verified';
  f.draft();
  const pending = f.start();
  const url = 'https://api.picpony.top/staged';
  f.stages[0].resolve(url);
  await flush();
  assert.deepEqual(plain(f.submissions[0].input), {
    credential: { token: 'account-a', revision: 1 },
    url,
    tagInput: 'safe, pony, cute',
    description: '保留草稿',
  });
  f.submissions[0].resolve({
    kind: 'rejected',
    fields: {},
    message: upload.UPLOAD_CREDENTIAL_CHANGED,
    credentialConflict: true,
  });
  await pending;
  assert.deepEqual(f.refreshed, ['account-a']);
  assert.equal(f.submissions.length, 1);
  assert.match(f.read().job.outcome.message, /重新确认/);
  assert.equal(f.read().draft.file.name, 'fixture.png');
  f.session.upstream_credential_revision = 2;
  const retry = f.start('account-a', 2);
  await flush();
  assert.equal(f.stages.length, 1);
  assert.equal(f.submissions[1].input.credential.revision, 2);
  f.submissions[1].resolve({ kind: 'uploaded', imageId: 13 });
  await retry;
  assert.deepEqual(f.reported, [13]);
});

test('a changed revision after sending preserves the draft without crediting the new binding', async () => {
  const f = storeFixture();
  f.draft();
  const pending = f.start();
  f.stages[0].resolve('https://api.picpony.top/staged');
  await flush();
  f.session.upstream_credential_revision++;
  f.submissions[0].resolve({ kind: 'uploaded', imageId: 12 });
  await pending;
  assert.equal(f.read().job.outcome.kind, 'unconfirmed');
  assert.match(f.read().job.outcome.message, /原 Derpibooru 账号/);
  assert.equal(f.read().draft.file.name, 'fixture.png');
  assert.equal(f.reported.length, 0);
  assert.equal(f.submissions.length, 1);
});

test('an old account staging failure cannot disable cancellation of the new account upload', async () => {
  const f = storeFixture();
  f.draft('a.png');
  const a = f.start();
  f.account('account-b');
  f.draft('b.png');
  const b = f.start();
  f.stages[0].reject(new Error('late failure from A'));
  await a;
  f.store.cancelUpload('account-b');
  assert.equal(f.stages[1].signal.aborted, true);
  f.stages[1].reject(new DOMException('cancelled', 'AbortError'));
  await b;
  assert.equal(f.submissions.length, 0);
  assert.equal(f.read().draft.file.name, 'b.png');
  assert.equal(f.read().job, null);
});

test('switching the draft owner cancels staging and cannot submit the old account file', async () => {
  const f = storeFixture();
  f.draft();
  const pending = f.start();
  f.account('account-b');
  f.draft('b.png');
  assert.equal(f.stages[0].signal.aborted, true);
  f.stages[0].resolve(`https://api.picpony.top/api/v1/media/${'a'.repeat(64)}?cap=${'b'.repeat(64)}`);
  await pending;
  assert.equal(f.submissions.length, 0);
  assert.equal(f.read().draft.file.name, 'b.png');
});

test('a late submission result leaves the new owner draft and cancellation handle intact', async () => {
  const f = storeFixture();
  f.draft('a.png');
  const a = f.start();
  f.stages[0].resolve(`https://api.picpony.top/api/v1/media/${'a'.repeat(64)}?cap=${'b'.repeat(64)}`);
  await flush();
  f.account('account-b');
  f.draft('b.png');
  const b = f.start();
  f.submissions[0].resolve({ kind: 'uploaded', imageId: 12 });
  await a;
  assert.equal(f.counted.length, 0);
  assert.equal(f.read().draft.file.name, 'b.png');
  f.store.cancelUpload('account-b');
  assert.equal(f.stages[1].signal.aborted, true);
  f.stages[1].reject(new DOMException('cancelled', 'AbortError'));
  await b;
});

test('re-entry sends one upload; a field refusal reuses staging; only confirmed success counts', async () => {
  const f = storeFixture();
  f.draft();
  const first = f.start();
  await f.start();
  assert.equal(f.stages.length, 1);
  f.stages[0].resolve(`https://api.picpony.top/api/v1/media/${'a'.repeat(64)}?cap=${'b'.repeat(64)}`);
  await flush();
  f.submissions[0].resolve({ kind: 'rejected', fields: { tags: 'fix tags' }, message: 'fix tags' });
  await first;
  assert.equal(f.counted.length, 0);
  const second = f.start();
  await flush();
  assert.equal(f.stages.length, 1);
  f.submissions[1].resolve({ kind: 'uploaded', imageId: 13 });
  await second;
  assert.deepEqual(f.counted, ['account-a']);
  assert.deepEqual(f.reported, [13]);
  assert.equal(f.read().draft.file, null);
  assert.equal(f.read().job.outcome.imageId, 13);
  assert.equal(f.guards.has('beforeunload'), false);
});

test('a duplicate after a lost answer stays unconfirmed, retains the draft and never counts', async () => {
  const f = storeFixture();
  const detach = f.store.attachUploadScreen();
  f.draft();
  const first = f.start();
  f.stages[0].resolve(`https://api.picpony.top/api/v1/media/${'a'.repeat(64)}?cap=${'b'.repeat(64)}`);
  await flush();
  f.submissions[0].resolve({ kind: 'unconfirmed', message: 'unknown' });
  await first;
  const second = f.start();
  await flush();
  f.submissions[1].resolve({
    kind: 'rejected',
    fields: { image: upload.DUPLICATE_COMPLAINT },
    message: upload.DUPLICATE_COMPLAINT,
  });
  await second;
  assert.equal(f.read().job.outcome.kind, 'unconfirmed');
  assert.match(f.read().job.outcome.message, /上一次未能确认/);
  assert.match(f.read().job.outcome.message, /查看你的上传以确认$/);
  assert.ok(f.read().draft.file);
  assert.equal(f.counted.length, 0);
  assert.equal(f.guards.has('beforeunload'), true, 'the kept draft asks before a reload while its screen is open');
  detach();
});

test('a rejected staging URL needs a manual restage and cannot disprove a previous lost answer', async () => {
  const f = storeFixture();
  f.draft();
  const first = f.start();
  f.stages[0].resolve('https://api.picpony.top/staged');
  await flush();
  f.submissions[0].resolve({ kind: 'unconfirmed', message: 'unknown' });
  await first;
  const second = f.start();
  f.submissions[1].resolve({ kind: 'rejected', fields: { image: '暂存文件已失效' }, message: '暂存文件已失效' });
  await second;
  assert.equal(f.stages.length, 1);
  assert.equal(f.submissions.length, 2);
  const third = f.start();
  f.stages[1].resolve('https://api.picpony.top/restaged');
  await flush();
  assert.equal(f.submissions[2].input.url, 'https://api.picpony.top/restaged');
  f.submissions[2].resolve({
    kind: 'rejected',
    fields: { image: upload.DUPLICATE_COMPLAINT },
    message: upload.DUPLICATE_COMPLAINT,
  });
  await third;
  assert.equal(f.read().job.outcome.kind, 'unconfirmed');
  assert.equal(f.reported.length, 0);
});

/* G4-007: an unsent draft asked before every reload, on every screen, with nothing there saying what
   would be lost. The draft guards only its own screen; an upload in flight guards everywhere, because
   closing the tab kills it. */
test('a draft arms the unload guard only on its screen; an upload in flight arms it everywhere', async () => {
  const f = storeFixture();
  f.draft();
  assert.equal(f.guards.has('beforeunload'), false, 'a draft with no screen showing it');
  const detach = f.store.attachUploadScreen();
  assert.equal(f.guards.has('beforeunload'), true, 'the screen opens on the draft');
  detach();
  assert.equal(f.guards.has('beforeunload'), false, 'the screen is left; the draft is kept, unguarded');
  assert.ok(f.read().draft.file);
  const pending = f.start();
  assert.equal(f.guards.has('beforeunload'), true, 'an upload in flight, with no screen open');
  f.stages[0].resolve(`https://api.picpony.top/api/v1/media/${'a'.repeat(64)}?cap=${'b'.repeat(64)}`);
  await flush();
  f.submissions[0].resolve({ kind: 'uploaded', imageId: 21 });
  await pending;
  assert.equal(f.guards.has('beforeunload'), false, 'landed: nothing left to lose');
});

test('staging sends one multipart file with Bearer and preserves cancellation and invalid-answer errors', async (t) => {
  const previous = globalThis.XMLHttpRequest;
  t.after(() => {
    if (previous === undefined) delete globalThis.XMLHttpRequest;
    else globalThis.XMLHttpRequest = previous;
  });
  const requests = [];
  globalThis.XMLHttpRequest = class {
    upload = {};
    headers = {};
    open(method, url) {
      Object.assign(this, { method, url });
    }
    setRequestHeader(key, value) {
      this.headers[key] = value;
    }
    send(body) {
      this.body = body;
      requests.push(this);
    }
    abort() {
      this.onabort();
    }
  };
  const progress = [];
  const file = new File(['fixture'], 'image.png', { type: 'image/png' });
  const first = upload.stageUpload('fixture', file, { onProgress: (v) => progress.push(v) });
  const xhr = requests[0];
  assert.equal(xhr.method, 'POST');
  assert.equal(xhr.url, '/api/v1/me/uploads/works');
  assert.equal(xhr.headers.Authorization, 'Bearer fixture');
  assert.equal(xhr.body.get('file').name, 'image.png');
  xhr.upload.onprogress({ lengthComputable: true, loaded: 5, total: 10 });
  const asset = 'a'.repeat(64);
  const issued = `https://API.picpony.top:443/api/v1/media/${asset}?cap=${'b'.repeat(64)}`;
  xhr.status = 201;
  xhr.responseText = JSON.stringify({
    asset,
    url: issued,
    mime: 'image/png',
    size_bytes: 7,
    width: 1,
    height: 1,
    expires_at: '2026-10-19T00:00:00Z',
    max_bytes: 52428800,
  });
  xhr.onload();
  assert.equal(await first, issued, 'the exact address PicPony issued, not URL.href');
  assert.deepEqual(progress, [0.5, 1]);
  const aborted = new AbortController();
  const second = upload.stageUpload('fixture', file, { signal: aborted.signal });
  aborted.abort();
  await assert.rejects(second, { name: 'AbortError' });
  const third = upload.stageUpload('fixture', file);
  requests[2].status = 200;
  requests[2].responseText = '<html>bad gateway</html>';
  requests[2].onload();
  await assert.rejects(third, (error) => error.kind === 'invalid');
});

function screenFixture(t) {
  const f = storeFixture();
  const hooks = createReactHarness();
  const categories = new Map();
  t.after(() => hooks.dispose());
  const confirmations = [];
  const confirm = () => {
    const pending = deferred();
    confirmations.push(pending);
    return pending.promise;
  };
  const { testComponent: UploadScreen } = loadTsModule('app/upload/page.tsx', {
    expose: 'UploadScreen',
    fallbackProxy: true,
    overrides: {
      ...hooks.dependencies,
      'next/navigation': { useRouter: () => ({}) },
      '@/components/ConfirmDialog': { useConfirm: () => ({ confirm }) },
      '@/components/groups/TagComboField': { usePickedTagCategories: () => ({ categories: {} }) },
      '@/components/subscriptions/useTagNames': { useTagLabels: () => ({ categoryOf: (tag) => categories.get(tag) }) },
      '@/lib/tagCategories': tagCategories,
      '@/lib/tagTranslations': { peekTagGlossary: () => ({ categories: Object.fromEntries(categories) }) },
      '@/app/settings/tabs': { settingsHref: (tab) => `/settings?tab=${tab}` },
      '@/lib/derpiCredential': credentials,
      '@/lib/api/upload': upload,
      '@/lib/hooks': f.hooks,
      '@/lib/tagInput': tagInput,
      '@/lib/uploadLimits': limits,
      './uploadStore': f.store,
    },
  });
  const render = () =>
    hooks.render(() => UploadScreen({ ready: true, token: f.hooks.readToken(), user: f.hooks.readUserInfo() }));
  return { ...f, render, confirmations, categories };
}

test('verified accounts can publish; only known binding failures prompt, unknown status or revision waits', (t) => {
  const f = screenFixture(t);
  const render = (status, revision = 1) => {
    f.session.upstream_credential_status = status;
    f.session.upstream_credential_revision = revision;
    return f.render();
  };
  const prompt = (tree) => findElement(tree, (node) => node.type === '@/components/EmptyState:default')?.props.title;
  const form = (tree) => findElement(tree, (node) => node.type === 'form');
  for (const [status, title] of [
    ['unbound', '需要绑定 API Key'],
    ['no_activity', '需要核验 API Key'],
    ['invalid', 'API Key 已失效'],
  ]) {
    const tree = render(status);
    assert.equal(prompt(tree), title);
    assert.equal(form(tree), undefined);
    assert.equal(findElement(tree, (node) => node.props?.children === '前往设置')?.props.href, '/settings?tab=account');
  }
  for (const tree of [render(undefined), render('verified', null), render('key_verified', -1)]) {
    assert.equal(prompt(tree), undefined);
    assert.equal(form(tree), undefined);
    assert.ok(findElement(tree, (node) => node.type?.name === 'UploadSkeleton'));
  }
  for (const status of ['key_verified', 'verified']) {
    const verified = render(status);
    assert.equal(prompt(verified), undefined);
    assert.ok(form(verified));
  }
});

test('confirmation cannot silently switch session or credential revision', async (t) => {
  const f = screenFixture(t);
  f.draft();
  const submit = () => {
    const form = findElement(f.render(), (node) => node.type === 'form');
    form.props.onSubmit({ preventDefault() {} });
  };
  submit();
  f.session.upstream_credential_revision++;
  f.render();
  f.confirmations[0].resolve(true);
  await flush();
  assert.equal(f.stages.length, 0);
  assert.match(f.toasts[0], /重新确认/);
  submit();
  f.account('account-b');
  f.draft('b.png');
  f.confirmations[1].resolve(true);
  await flush();
  assert.equal(f.stages.length, 0);
  assert.equal(f.read().draft.file.name, 'b.png');
});

test('artist credits are shown once under their field, without taking namesakes out of the tag well', (t) => {
  const f = screenFixture(t);
  const read = () => {
    const tree = f.render();
    return {
      artists: findElement(tree, (node) => node.props?.label === '已添加的艺术家').props,
      regular: findElement(tree, (node) => node.props?.title === '已添加的标签').props,
      input: findElement(tree, (node) => node.props?.label === '添加标签').props,
    };
  };
  read().input.onAdd(['artist:sky', 'sky', 'oc:sky', 'artist： 星光', 'dawn', 'cloud']);
  assert.deepEqual(plain(read().artists.tags), ['artist:sky', 'artist:星光']);
  f.categories.set('sky', 'artist');
  f.categories.set('dawn', 'artist');
  const { artists, regular } = read();
  assert.deepEqual(plain(artists.tags), ['artist:sky', 'artist:星光', 'artist:dawn']);
  assert.deepEqual(plain(regular.tags), ['oc:sky', 'cloud']);
  assert.equal(artists.displayName('artist:sky'), 'sky');
  artists.onRemove('artist:sky');
  assert.deepEqual(plain(f.read().draft.tags), ['oc:sky', 'artist:星光', 'dawn', 'cloud']);
  assert.deepEqual(plain(read().artists.tags), ['artist:星光', 'artist:dawn']);
});

test('a cached artist typed just before submit cannot inflate the minimum or bypass the length limit', (t) => {
  const f = screenFixture(t);
  f.draft();
  f.categories.set('sunprint', 'artist');
  for (const other of ['artist:sunprint', 'x'.repeat(9982)]) {
    f.store.updateDraft(f.hooks.readToken(), { tags: [other] });
    const tree = f.render();
    const field = findElement(tree, (node) => node.props?.label === '添加标签').props;
    let focused = false;
    field.ref.current = {
      commit: () => field.onAdd(['sunprint']),
      focus: () => {
        focused = true;
      },
    };
    findElement(tree, (node) => node.type === 'form').props.onSubmit({ preventDefault() {} });
    assert.equal(focused, true);
    assert.equal(f.confirmations.length, 0);
    assert.ok(!f.read().draft.tags.includes('sunprint'));
  }
});

test('replacing a repeated final fragment with a suggestion keeps every preceding tag', () => {
  assert.deepEqual(tagInput.splitTags('pony, artist:night, pony', { beforeLast: true }), ['pony', 'artist:night']);
});

test('optional artist names become distinct tags, including when both fields commit at submit', async (t) => {
  const f = screenFixture(t);
  f.draft();
  f.store.updateDraft(f.hooks.readToken(), { tags: [], rating: null });
  const tree = f.render();
  const artists = findElement(tree, (node) => node.props?.label === '艺术家').props;
  const tags = findElement(tree, (node) => node.props?.label === '添加标签').props;
  assert.ok(!artists.required);
  artists.ref.current = {
    commit: () => artists.onAdd(tagInput.splitTags(' Dawn Sky，Artist: Dawn Sky, artist:, Safe')),
  };
  tags.ref.current = { commit: () => tags.onAdd(['safe', 'artist:dawn sky', 'pony']) };
  findElement(tree, (node) => node.type === 'form').props.onSubmit({ preventDefault() {} });
  assert.deepEqual(plain(f.read().draft.tags), ['artist:dawn sky', 'artist:safe', 'pony']);
  f.confirmations[0].resolve(true);
  await flush();
  f.stages[0].resolve('https://example.test/staged');
  await flush();
  assert.equal(f.submissions[0].input.tagInput, 'safe, artist:dawn sky, artist:safe, pony');
  f.submissions[0].resolve({ kind: 'uploaded', imageId: 123 });
  await flush();
  assert.deepEqual(plain(f.read().draft.tags), []);
});

test('invalid upload fields stop before confirmation or staging', (t) => {
  const f = screenFixture(t);
  f.draft();
  const valid = f.read().draft;
  for (const patch of [
    { source: 'javascript:alert(1)' },
    { source: 'https://user:pass@example.test/a.png' },
    { tags: ['pony', 'a'.repeat(10_000)] },
    { description: '马'.repeat(16_667) },
  ]) {
    f.store.updateDraft(f.hooks.readToken(), { ...valid, ...patch });
    const form = findElement(f.render(), (node) => node.type === 'form');
    form.props.onSubmit({ preventDefault() {} });
    assert.equal(f.confirmations.length, 0);
    assert.equal(f.stages.length, 0);
  }
});

test('the upload form measures trimmed descriptions in UTF-8 bytes', () => {
  assert.equal(limits.uploadDescriptionProblem('马'.repeat(16_666)), null, '49,998 bytes fit');
  assert.match(
    limits.uploadDescriptionProblem('马'.repeat(20_000)) ?? '',
    /60000 字节/,
    '20,000 Chinese characters do not',
  );
  assert.equal(limits.uploadDescriptionProblem('a'.repeat(50_000)), null);
  assert.equal(limits.uploadDescriptionProblem(` ${'a'.repeat(50_000)} \n`), null, 'measured trimmed, as sent');
  assert.match(limits.uploadDescriptionProblem('马'.repeat(16_667)), /50001 字节/);
});

test('the upload form checks source addresses and builds the tag list with the rating first', () => {
  for (const [value, ok] of [
    ['https://example.test/art', true],
    ['https://user:pass@example.test/art', false],
    [`https://example.test/${'a'.repeat(2100)}`, false],
    ['example.test', false],
    ['ftp://example.test/a', false],
  ]) {
    assert.equal(Boolean(limits.uploadSourceUrl(value)), ok, value);
  }
  assert.equal(limits.uploadTagInput('safe', ['pony', 'cute']), 'safe, pony, cute');
  assert.equal(limits.uploadTagInput(null, ['pony']), 'pony');
});

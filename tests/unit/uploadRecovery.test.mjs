/** D2 recovery: upload races, transport failures, and upload limits, with no live transport. */
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { deferred, flush, installBrowserEnv, readRepoFile } from '../helpers/env.mjs';
import { createReactHarness, findElement, loadTsModule } from '../helpers/vmLoader.mjs';

requireTypeStripping('uploadRecovery.test');

const env = installBrowserEnv({
  routePolicy: { api: 'direct' },
});

const upload = await import('@/lib/api/upload.ts');
const limits = await import('@/lib/uploadLimits.ts');
const { POST } = await import('@/app/api/upload/submit/route.ts');

beforeEach(() => {
  env.reset();
});
after(() => {
  env.restore();
});

function storeFixture() {
  let token = 'account-a';
  const device = { derpiApiKey: 'fixtureKey123', upstream_binding_revision: 1 };
  const binding = { has_key: true, identity: { status: 'verified' }, binding_revision: 1 };
  const stages = [];
  const submissions = [];
  const counted = [];
  const reported = [];
  const guards = new Set();
  const dependencies = {
    react: { useSyncExternalStore: (_subscribe, get) => get() },
    '@/components/Toast': { showToast() {} },
    '@/lib/api/errors': {
      apiErrorMessage: (error) => error.message,
      isAborted: (error) => error.name === 'AbortError',
    },
    '@/lib/api/upload': {
      DUPLICATE_COMPLAINT: upload.DUPLICATE_COMPLAINT,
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
    '@/lib/hooks': { readToken: () => token, readUserInfo: () => ({ token, ...device }) },
    '@/lib/api/picpony': { getUpstreamCredential: async () => binding },
    /* A confirmed upload reports itself, with the id Derpibooru gave, toward the weekly task. */
    '@/lib/api/tasks': {
      recordWeeklyUpload: async (owner, imageId) => {
        counted.push(owner);
        reported.push(imageId);
      },
    },
    '@/lib/resources': { tasks: { expire() {} } },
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
    device,
    binding,
    stages,
    submissions,
    counted,
    reported,
    guards,
    account: (value) => {
      token = value;
    },
    start: (owner = token) =>
      exports.startUpload({
        owner,
        apiKey: 'fixtureKey123',
        tagInput: 'safe, pony, cute',
        navigate() {},
      }),
    read: (owner = token) => exports.useUpload(owner),
    draft: (name = 'fixture.png') =>
      exports.updateDraft(token, {
        file: { name },
        rating: 'safe',
        tags: ['pony', 'cute'],
        description: '保留草稿',
      }),
  };
}

test('a changed device or cloud binding never uploads under the previous confirmation', async () => {
  const stale = storeFixture();
  stale.draft();
  stale.device.derpiApiKey = 'replacement';
  await stale.start();
  assert.equal(stale.stages.length, 0);
  for (const change of [
    (f) => {
      f.device.derpiApiKey = 'replacement';
    },
    (f) => {
      f.device.derpiApiKey = undefined;
    },
    (f) => {
      f.binding.binding_revision++;
    },
    (f) => {
      f.binding.has_key = false;
    },
    (f) => {
      f.binding.identity.status = 'invalid';
    },
  ]) {
    const f = storeFixture();
    f.draft();
    const pending = f.start();
    change(f);
    f.stages[0].resolve('https://api.picpony.top/staged');
    await flush();
    assert.equal(f.submissions.length, 0);
    await pending;
    assert.equal(f.read().job, null);
    assert.equal(f.read().draft.file.name, 'fixture.png');
    assert.equal(f.reported.length, 0);
  }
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
  xhr.status = 201;
  xhr.responseText = JSON.stringify({
    asset,
    url: `https://api.picpony.top/api/v1/media/${asset}?cap=${'b'.repeat(64)}`,
    mime: 'image/png',
    size_bytes: 7,
    width: 1,
    height: 1,
    expires_at: '2026-10-19T00:00:00Z',
    max_bytes: 52428800,
  });
  xhr.onload();
  assert.equal(
    await first,
    `https://api.picpony.top/api/v1/media/${asset}?cap=${'b'.repeat(64)}`,
    'the address Derpibooru fetches it by',
  );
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

test('upload distinguishes the account binding from the device copy and keeps first uploads available', async () => {
  const hooks = createReactHarness();
  const { testComponent: UploadScreen } = loadTsModule('app/upload/page.tsx', {
    expose: 'UploadScreen',
    fallbackProxy: true,
    overrides: {
      ...hooks.dependencies,
      'next/navigation': { useRouter: () => ({}) },
      '@/components/ConfirmDialog': { useConfirm: () => ({}) },
      '@/components/groups/TagComboField': { usePickedTagCategories: () => ({}) },
      '@/app/settings/tabs': { settingsHref: (tab) => `/settings?tab=${tab}` },
      '@/lib/derpiCredential': await import('@/lib/derpiCredential'),
      '@/lib/api/upload': upload,
      './uploadStore': { useUpload: () => ({ draft: { file: null, tags: [] }, job: null }) },
    },
  });
  const render = (status, key) =>
    hooks.render(() =>
      UploadScreen({
        ready: true,
        token: 'A',
        user: { token: 'A', upstream_credential_status: status, derpiApiKey: key },
      }),
    );
  const prompt = (tree) => findElement(tree, (node) => node.type === '@/components/EmptyState:default')?.props.title;
  assert.equal(prompt(render('unbound', 'stale')), '需要绑定 API Key');
  assert.equal(prompt(render('no_activity')), '需要核验 API Key');
  assert.equal(prompt(render('invalid', 'stale')), 'API Key 已失效');
  assert.equal(prompt(render('verified')), '本设备未填写 API Key');
  assert.equal(prompt(render('key_verified')), '本设备未填写 API Key');
  const pending = render('no_activity', 'usable');
  assert.ok(findElement(pending, (node) => node.type === 'form'));
  assert.equal(
    findElement(pending, (node) => node.props?.children === '前往核验')?.props.href,
    '/settings?tab=account',
  );
  for (const status of ['key_verified', 'verified']) {
    const verified = render(status, 'usable');
    assert.ok(findElement(verified, (node) => node.type === 'form'));
    assert.equal(
      findElement(verified, (node) => node.props?.children === '前往核验'),
      undefined,
    );
  }
  hooks.dispose();
});

test('submission distinguishes refused, lost and confirmed answers without automatic retries', async () => {
  const input = {
    apiKey: 'fixtureKey123',
    url: `https://api.picpony.top/api/v1/media/${'a'.repeat(64)}?cap=${'b'.repeat(64)}`,
    tagInput: 'safe, pony, cute',
  };
  let calls = 0;
  const urls = [];
  for (const [status, body, kind] of [
    [200, { success: true }, 'unconfirmed'],
    [502, {}, 'unconfirmed'],
    [504, {}, 'unconfirmed'],
    [401, {}, 'rejected'],
    [422, { errors: { tag_input: ['must contain a rating'] } }, 'rejected'],
    [201, { image: { id: 32 } }, 'uploaded'],
  ]) {
    env.setFetch(async (url) => {
      calls++;
      urls.push(String(url));
      return Response.json(body, { status });
    });
    const result = await upload.submitDerpiImage(input);
    assert.equal(result.kind, kind);
    if (status === 401) assert.match(result.message, /核验 API Key/);
  }
  assert.equal(calls, 6);
  assert.ok(urls.every((url) => url === '/api/upload/submit'));
  env.setFetch(async () => {
    calls++;
    throw new TypeError('offline');
  });
  assert.equal((await upload.submitDerpiImage(input)).kind, 'unconfirmed');
  assert.equal(calls, 7);
});

const validBody = {
  key: 'fixtureKey123',
  url: `https://api.picpony.top/api/v1/media/${'a'.repeat(64)}?cap=${'b'.repeat(64)}`,
  tag_input: 'safe, pony, cute',
};
const submit = (body) =>
  POST(
    new Request('https://app.invalid/api/upload/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );

test('the submit hop rejects malformed bodies without contacting any upstream', async () => {
  env.setFetch(async () => {
    assert.fail('An invalid form contacted the upstream');
  });
  for (const patch of [
    { url: 'javascript:alert(1)' },
    { url: 'https://user:pass@example.test/a.png' },
    { key: '!' },
    { source_url: 'example.test' },
    { tag_input: '' },
  ]) {
    const response = await submit({ ...validBody, ...patch });
    assert.equal(response.status, 400);
  }
});

test('P4-F2: the description is measured in UTF-8 bytes, on the form and on the hop alike', async () => {
  assert.equal(limits.utf8Length('小马'), 6);
  assert.equal(limits.uploadDescriptionProblem('马'.repeat(16_666)), null, '49,998 bytes fit');
  assert.match(
    limits.uploadDescriptionProblem('马'.repeat(20_000)) ?? '',
    /60000 字节/,
    '20,000 Chinese characters do not',
  );
  assert.equal(limits.uploadDescriptionProblem('a'.repeat(50_000)), null);
  assert.equal(limits.uploadDescriptionProblem(` ${'a'.repeat(50_000)} \n`), null, 'measured trimmed, as sent');

  const forwarded = [];
  env.setFetch(async (_url, init) => {
    forwarded.push(JSON.parse(String(init.body)));
    return Response.json({ image: { id: 9 } }, { status: 201 });
  });
  /* The longest description the form accepts reaches Derpibooru — line breaks, which JSON
     doubles, included — where the 128KB cap answered 413. */
  const longest = '马'.repeat(16_000) + '\n'.repeat(1_900);
  assert.equal(limits.uploadDescriptionProblem(longest), null);
  const accepted = await submit({ ...validBody, description: longest });
  assert.notEqual(accepted.status, 413);
  assert.notEqual(accepted.status, 400);
  assert.equal(forwarded.length, 1);
  assert.equal(forwarded[0].image.description, longest.trim());

  /* One the form refuses, the hop refuses too — as an invalid description, never as 请求过大. */
  const refused = await submit({ ...validBody, description: '马'.repeat(20_000) });
  assert.equal(refused.status, 400);
  assert.equal((await refused.json()).error.message, '作品描述无效');
  assert.equal(forwarded.length, 1);
});

test('P4-F2: the form and the hop agree on a source address and on the tag list', () => {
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

  const page = readRepoFile('app/upload/page.tsx');
  assert.match(page, /uploadSourceUrl\(text\)/, "the form checks a source with the hop's own function");
  assert.match(page, /uploadDescriptionProblem\(draft\.description\)/);
  assert.match(page, /UPLOAD_MAX_TAG_INPUT/);
  assert.doesNotMatch(page, /Array\.from\(draft\.description\)\.length/, 'no character count left');
  const route = readRepoFile('app/api/upload/submit/route.ts');
  assert.match(route, /const webUrl = uploadSourceUrl;/);
  assert.match(route, /UPLOAD_MAX_DESCRIPTION_BYTES/);
});

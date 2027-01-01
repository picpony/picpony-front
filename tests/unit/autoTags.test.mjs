/** Upload auto-tagging: real adapters over an in-memory transport; no pictures leave the tests. */
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { deferred, installBrowserEnv, plain } from '../helpers/env.mjs';
import { createReactHarness, findElement, loadTsModule } from '../helpers/vmLoader.mjs';

requireTypeStripping('autoTags.test');
const env = installBrowserEnv({ raf: 'queue', rafGlobals: true });
const upload = await import('@/lib/api/upload.ts');
const tagInput = await import('@/lib/tagInput.ts');
const errors = await import('@/lib/api/errors.ts');
const hooks = await import('@/lib/hooks.ts');
const { clearAllResources, SKIP } = await import('@/lib/resource.ts');
const { autoTagStatus } = await import('@/lib/upload/queries.ts');
const token = 'session-a';
const image = () => new File(['original bytes'], 'work.png', { type: 'image/png', lastModified: 123 });
const answer = (tags, fields = {}) => Response.json({ tags, cached: true, image_sha256: 'a'.repeat(64), ...fields });

beforeEach(async () => {
  /* Drain the shared publication queue before clearing the browser frame queue. */
  await env.flushFrames();
  clearAllResources();
  env.reset();
  hooks.writeUserInfo({
    token,
    csrfToken: 'csrf',
    upstream_credential_status: 'verified',
    upstream_credential_revision: 1,
  });
});
after(() => env.restore());

test('only a session-scoped status check is shared, without a body or CSRF token', async () => {
  const calls = [];
  env.setFetch(async (url, init) => {
    calls.push({ url, init });
    return Response.json({ available: calls.length === 1 });
  });
  assert.equal(await autoTagStatus.read({ token }), true);
  assert.equal(await autoTagStatus.read({ token }), true);
  assert.equal(await autoTagStatus.read({ token: 'session-b' }), false);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, '/api/v1/me/auto-tags/status');
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.body, undefined);
  assert.equal(calls[0].init.headers.get('Authorization'), `Bearer ${token}`);
  assert.equal(calls[0].init.headers.has('X-CSRF-Token'), false);
});

test('videos, empty and oversized images never start requests; invalid 2xx is not an empty success', async () => {
  const calls = [];
  env.setFetch(async (url) => {
    calls.push(url);
    return Response.json({});
  });
  for (const file of [
    new File(['clip'], 'work.mp4', { type: 'video/mp4' }),
    new File([], 'empty.jpg', { type: 'image/jpeg' }),
    { type: 'image/png', size: upload.UPLOAD_MAX_BYTES + 1 },
  ]) {
    await assert.rejects(upload.createAutoTags(token, file), { retryable: false });
  }
  assert.equal(upload.canAutoTag({ type: 'image/gif', size: 50 * 1024 * 1024 }), true);
  assert.equal(calls.length, 0);
  await assert.rejects(upload.getAutoTagStatus(token), { kind: 'invalid' });
  await assert.rejects(upload.createAutoTags(token, image()), { kind: 'invalid' });
  assert.equal(calls.length, 2);
});

function fixture(available = true) {
  autoTagStatus.seed({ token }, available, Date.now());
  const requests = [];
  env.setFetch((url, init) => {
    const request = deferred();
    requests.push({ url, ...init, ...request });
    return request.promise;
  });
  const store = loadTsModule('app/upload/uploadStore.ts', {
    fallbackProxy: true,
    globals: { window: env.window },
    overrides: {
      react: { useSyncExternalStore: (_subscribe, get) => get() },
      '@/lib/hooks': hooks,
      '@/lib/api/upload': upload,
      '@/lib/tagInput': tagInput,
      '@/lib/api/errors': errors,
      '@/lib/upload/queries': { autoTagStatus },
    },
  });
  const draft = () => store.useUpload(hooks.readToken()).draft;
  const edit = (patch) => store.updateDraft(hooks.readToken(), patch);
  const start = (file = draft().file) => store.startAutoTags(hooks.readToken(), file);
  return { store, draft, edit, start, requests };
}

function rowFixture(f) {
  const harness = createReactHarness();
  let args;
  const Row = loadTsModule('app/upload/UploadAutoTags.tsx', {
    fallbackProxy: true,
    overrides: {
      ...harness.dependencies,
      './uploadStore': f.store,
      '@/lib/upload/queries': { autoTagStatus },
      '@/lib/api/upload': upload,
      '@/lib/api/errors': errors,
      '@/lib/resource': {
        SKIP,
        useResource(resource, key) {
          args = key;
          if (key === SKIP) return {};
          return { ...resource.peek(key), refresh: () => resource.read(key, { force: true }).catch(() => {}) };
        },
      },
    },
  }).default;
  const render = (disabled = false) =>
    harness.render(() => Row({ token, file: f.draft().file, result: f.draft().autoTags, disabled }));
  const action = (label, disabled = false) =>
    findElement(render(disabled), (el) => el.props?.children === label)?.props;
  const hint = () => findElement(render(), (el) => el.props?.role === 'status').props.children;
  return { render, args: () => args, action, hint };
}

test('no analysis before explicit activation; only original file, session and CSRF go to the tagging endpoint', async () => {
  const f = fixture(false);
  const { render, args } = rowFixture(f);
  const button = (tree) => findElement(tree, (el) => el.props?.children === '自动打标').props;
  render();
  assert.equal(args(), SKIP);
  f.edit({ file: new File(['clip'], 'work.webm', { type: 'video/webm' }) });
  assert.equal(button(render()).disabled, true);
  assert.equal(args(), SKIP);
  const file = image();
  f.edit({ file });
  const unavailable = render();
  assert.equal(args().token, token);
  assert.equal(button(unavailable).disabled, true);
  await f.start();
  autoTagStatus.invalidate({ token });
  autoTagStatus.seed({ token }, true, Date.now());
  const ready = render();
  const hint = findElement(ready, (el) => el.props?.id === button(ready)['aria-describedby']);
  assert.match(hint.props.children, /模型分析.*请核对/);
  assert.equal(f.requests.length, 0);
  assert.equal(button(ready).disabled, false);
  button(ready).onClick();
  button(ready).onClick();
  assert.equal(button(render()).loading, true);
  assert.equal(f.requests.length, 1);
  const request = f.requests[0];
  assert.equal(request.url, '/api/v1/me/auto-tags');
  assert.equal(request.method, 'POST');
  assert.equal(request.credentials, 'same-origin');
  assert.equal(request.headers.get('Authorization'), `Bearer ${token}`);
  assert.equal(request.headers.get('X-CSRF-Token'), 'csrf');
  assert.equal(request.headers.has('Content-Type'), false);
  assert.deepEqual([...request.body.keys()], ['file']);
  assert.equal(request.body.get('file'), file);
  request.resolve(answer([]));
  await env.flushFrames();
  assert.equal(f.draft().autoTags.phase, 'empty');
  assert.equal(findElement(render(), (el) => el.props?.children === '已分析').props.disabled, true);
  await f.start();
  assert.equal(f.requests.length, 1);
});

test('rechecking a disabled model refreshes only the status, never the selected file', async () => {
  const f = fixture(false);
  const { action, hint, render } = rowFixture(f);
  f.edit({ file: new File(['clip'], 'work.webm', { type: 'video/webm' }) });
  assert.equal(action('重新检查'), undefined);
  const file = image();
  f.edit({ file, rating: 'safe', tags: ['pony'] });
  assert.equal(action('重新检查', true).disabled, true);
  action('重新检查').onClick();
  await env.flushFrames();
  assert.equal(action('重新检查').loading, true);
  assert.match(hint(), /正在检查/);
  f.requests[0].reject(new TypeError('offline'));
  await env.flushFrames();
  const error = findElement(render(), (el) => el.props?.title === '自动打标状态加载失败');
  error.props.onRetry();
  await env.flushFrames();
  f.requests[1].resolve(Response.json({ available: true }));
  await env.flushFrames();
  assert.equal(action('重新检查'), undefined);
  assert.equal(action('自动打标').disabled, false);
  assert.equal(f.draft().file, file);
  assert.equal(f.draft().rating, 'safe');
  assert.deepEqual(plain(f.draft().tags), ['pony']);
  assert.equal(f.requests.length, 2);
  for (const request of f.requests) {
    assert.equal(request.url, '/api/v1/me/auto-tags/status');
    assert.equal(request.method, 'GET');
    assert.equal(request.body, undefined);
  }
});

test('stopping the wait blocks late answers; manual retries preserve edits and removals', async () => {
  const f = fixture();
  const { action, hint } = rowFixture(f);
  const file = image();
  f.edit({ file, tags: ['removed'] });
  const first = f.start();
  assert.match(hint(), /停止等待.*已提交的分析仍可能继续/);
  f.edit({ tags: ['pony'], rating: 'suggestive', description: '手动描述' });
  action('停止等待').onClick();
  assert.equal(f.requests[0].signal.aborted, true);
  assert.match(hint(), /已停止等待.*仍可能继续/);
  assert.equal(action('自动打标').disabled, false);
  f.requests[0].resolve(answer(['late', 'safe']));
  await first;
  assert.equal(f.draft().autoTags.phase, 'stopped');
  assert.deepEqual(plain(f.draft().tags), ['pony']);
  const second = f.start();
  f.edit({ tags: ['pony', 'temporary'] });
  f.requests[1].reject(new TypeError('offline'));
  await second;
  f.edit({ tags: ['pony'] });
  const retry = f.start();
  f.requests[2].resolve(answer(['safe', 'pony', 'removed', 'temporary', 'solo']));
  await retry;
  assert.deepEqual(plain(f.draft().tags), ['pony', 'solo']);
  f.edit({ file: image() });
  assert.deepEqual(plain(f.draft().tags), ['pony']);
  assert.equal(f.draft().rating, 'suggestive');
  assert.equal(f.draft().description, '手动描述');
  assert.equal(f.draft().autoTags, null);
});

test('first-frame-only results add tags, never apply ratings and keep their warning through edits and undo', async () => {
  const f = fixture();
  const { action, hint } = rowFixture(f);
  const animation = () => new File(['animated'], 'work.webp', { type: 'image/webp' });
  const warning = /仅分析首帧，请手动核对分级/;
  f.edit({ file: animation(), tags: ['pony'] });
  const work = f.start();
  f.requests[0].resolve(answer(['safe', 'grimdark', 'pony', 'solo'], { first_frame_only: true }));
  await work;
  assert.match(hint(), warning);
  assert.equal(f.draft().rating, null);
  assert.deepEqual(plain(f.draft().tags), ['pony', 'solo']);
  f.edit({ rating: 'questionable', tags: ['pony', 'solo', 'manual'] });
  assert.match(hint(), warning);
  action('撤销打标').onClick();
  assert.match(hint(), warning);
  assert.deepEqual(plain(f.draft().tags), ['pony', 'manual']);
  assert.equal(f.draft().rating, 'questionable');
  await f.start();
  assert.equal(f.requests.length, 1);
  for (const tags of [[], ['pony']]) {
    f.edit({ file: animation() });
    const pending = f.start();
    f.requests.at(-1).resolve(answer(tags, { first_frame_only: true, cached: false }));
    await pending;
    assert.match(hint(), warning);
    assert.equal(f.draft().rating, 'questionable');
    assert.equal(action('已分析').disabled, true);
  }
  f.edit({ file: image() });
  assert.doesNotMatch(hint(), warning);
});

test('a malformed first-frame flag is not a valid full-image analysis', async () => {
  const f = fixture();
  f.edit({ file: image() });
  const work = f.start();
  f.requests[0].resolve(answer(['safe'], { first_frame_only: 'true' }));
  await work;
  assert.equal(f.draft().rating, null);
  assert.equal(f.draft().autoTags.phase, 'failed');
});

test('navigation retains one pending action; merging honours additions, removals and rating changes made during analysis', async () => {
  const f = fixture();
  const leave = f.store.attachUploadScreen();
  f.edit({ file: image(), tags: ['pony', 'removed'], rating: 'safe' });
  const work = f.start();
  leave();
  assert.equal(f.draft().autoTags.phase, 'pending');
  const detach = f.store.attachUploadScreen();
  await f.start();
  await f.store.startUpload({ credential: { token, revision: 1 }, tagInput: 'safe, pony, removed' });
  assert.equal(f.store.useUpload(token).job, null);
  f.edit({ tags: ['pony', 'added', 'temporary'], rating: 'suggestive' });
  f.edit({ tags: ['pony', 'added'], description: '手动描述' });
  f.requests[0].resolve(answer(['safe', 'pony', 'removed', 'added', 'temporary', 'solo', 'solo', 'flying']));
  await work;
  assert.deepEqual(plain(f.draft().tags), ['pony', 'added', 'solo', 'flying']);
  assert.equal(f.draft().rating, 'suggestive');
  assert.equal(f.draft().description, '手动描述');
  f.edit({ tags: ['pony', 'added', 'flying'] });
  f.edit({ tags: ['pony', 'added', 'flying', 'solo'] });
  f.store.undoAutoTags(token, f.draft().file);
  assert.deepEqual(plain(f.draft().tags), ['pony', 'added', 'solo']);
  assert.equal(f.draft().rating, 'suggestive');
  await f.start();
  assert.equal(f.requests.length, 1);
  detach();
});

test('automatic artist credits respect manual additions, removals and undo', async () => {
  const f = fixture();
  f.edit({ file: image(), tags: ['artist:old', 'sunprint'] });
  const work = f.start();
  f.store.updateDraft(token, { tags: ['artist:dawn'] }, 'artist:sunprint');
  f.requests[0].resolve(
    answer(['Artist: Old', 'artist:dawn', 'artist：Dusk', 'artist:dusk', 'artist:', ' Artist:Sunprint ']),
  );
  await work;
  assert.deepEqual(plain(f.draft().tags), ['artist:dawn', 'artist:dusk']);
  f.store.undoAutoTags(token, f.draft().file);
  assert.deepEqual(plain(f.draft().tags), ['artist:dawn']);
});

test('a rating fills only an empty choice; swapping files drops only automatic additions', async () => {
  const f = fixture();
  f.edit({ file: image(), tags: ['pony'] });
  const work = f.start();
  f.requests[0].resolve(answer(['safe', 'solo', 'pony']));
  await work;
  assert.equal(f.draft().rating, 'safe');
  assert.deepEqual(plain(f.draft().tags), ['pony', 'solo']);
  await f.start();
  f.edit({ tags: ['pony', 'solo', 'other'] });
  f.edit({ file: image() });
  assert.equal(f.draft().rating, null);
  assert.deepEqual(plain(f.draft().tags), ['pony', 'other']);
  const next = f.start();
  f.requests[1].resolve(answer(['suggestive', 'solo']));
  await next;
  f.edit({ rating: 'safe' });
  f.edit({ file: null });
  assert.equal(f.draft().rating, 'safe');
  assert.deepEqual(plain(f.draft().tags), ['pony', 'other']);
});

test('a successful analysis with no new tags also stays consumed, and cannot replace a manual rating', async () => {
  const f = fixture();
  f.edit({ file: image(), tags: ['pony'], rating: 'safe' });
  const work = f.start();
  f.requests[0].resolve(answer(['suggestive', 'pony']));
  await work;
  assert.equal(f.draft().autoTags.phase, 'unchanged');
  assert.equal(f.draft().rating, 'safe');
  f.edit({ tags: [] });
  await f.start();
  assert.equal(f.requests.length, 1);
});

test('old requests cannot mutate a replaced file, cancelled request, reset, or new account', async () => {
  const f = fixture();
  const old = image();
  const file = image();
  f.edit({ file: old });
  const a = f.start();
  f.edit({ file });
  assert.equal(f.requests[0].signal.aborted, true);
  await f.start(old);
  const b = f.start();
  f.store.cancelAutoTags(token, file);
  const c = f.start();
  assert.equal(f.requests[1].signal.aborted, true);
  f.requests[0].resolve(answer(['old']));
  f.requests[1].reject(new Error('late failure'));
  await Promise.all([a, b]);
  assert.equal(f.draft().autoTags.phase, 'pending');
  f.store.resetUpload(token);
  assert.equal(f.requests[2].signal.aborted, true);
  f.edit({ file });
  const d = f.start();
  f.requests[2].resolve(answer(['old']));
  await c;
  hooks.writeUserInfo({ token: 'session-b' });
  assert.equal(f.draft().file, null);
  f.edit({ file, tags: ['other account'] });
  assert.equal(f.requests[3].signal.aborted, true);
  f.requests[3].resolve(answer(['leaked']));
  await d;
  assert.deepEqual(plain(f.draft().tags), ['other account']);
  assert.equal(f.draft().autoTags, null);
});

test('a late reply after logout is ignored even if a new draft has not been started yet', async () => {
  const f = fixture();
  f.edit({ file: image(), tags: ['pony'] });
  const work = f.start();
  hooks.clearUserInfo(token, { revoke: false });
  f.requests[0].resolve(answer(['solo', 'safe']));
  await work;
  const draft = f.store.useUpload(token).draft;
  assert.deepEqual(plain(draft.tags), ['pony']);
  assert.equal(draft.rating, null);
  assert.equal(draft.autoTags, null);
  assert.equal(f.draft().file, null);
});

test('transient failure waits for manual retry; deconfiguration closes the gate even for another image', async () => {
  const f = fixture();
  f.edit({ file: image(), tags: ['pony'] });
  const first = f.start();
  f.requests[0].resolve(Response.json({ error: { code: 'AUTO_TAG_TIMEOUT' } }, { status: 504 }));
  await first;
  assert.equal(f.draft().autoTags.phase, 'failed');
  assert.equal(f.draft().autoTags.retryable, true);
  assert.equal(f.requests.length, 1);
  const retry = f.start();
  f.requests[1].resolve(Response.json({ error: { code: 'AUTO_TAG_NOT_CONFIGURED' } }, { status: 503 }));
  await retry;
  await env.flushFrames();
  assert.equal(autoTagStatus.peek({ token }).data, false);
  f.edit({ file: image() });
  await f.start();
  assert.equal(f.requests.length, 2);
  assert.deepEqual(plain(f.draft().tags), ['pony']);
});

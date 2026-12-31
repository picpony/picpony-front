/** The production PicPony submission adapter over a stubbed session and transport. */
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { installBrowserEnv } from '../helpers/env.mjs';

requireTypeStripping('uploadSubmission.test');
const env = installBrowserEnv();
const { DUPLICATE_COMPLAINT, submitDerpiImage } = await import('@/lib/api/upload.ts');
const { writeUserInfo } = await import('@/lib/hooks.ts');
const input = {
  credential: { token: 'account-a', revision: 7 },
  url: `https://api.picpony.top/api/v1/media/${'a'.repeat(64)}?cap=${'b'.repeat(64)}`,
  tagInput: 'safe, pony, cute',
};

beforeEach(() => {
  env.reset();
  writeUserInfo({ token: input.credential.token, csrfToken: 'csrf' });
});
after(() => env.restore());

test('one same-origin publication carries the session, CSRF and confirmed revision, never a Derpibooru key', async () => {
  const calls = [];
  env.setFetch(async (url, init) => {
    calls.push({ url, ...init });
    return Response.json({ image: { id: 32 } }, { status: 201 });
  });
  const extra = { source: 'https://example.test/art', description: '保留描述' };
  assert.deepEqual(await submitDerpiImage({ ...input, ...extra }), { kind: 'uploaded', imageId: 32 });
  assert.equal(calls.length, 1);
  const [call] = calls;
  assert.equal(call.url, '/api/v1/me/derpi/images');
  assert.equal(call.method, 'POST');
  assert.equal(call.credentials, 'same-origin');
  assert.equal(call.redirect, 'error');
  assert.equal(call.headers.get('Authorization'), 'Bearer account-a');
  assert.equal(call.headers.get('X-CSRF-Token'), 'csrf');
  assert.equal(call.headers.get('Content-Type'), 'application/json');
  const required = { expected_credential_revision: 7, url: input.url, tag_input: input.tagInput };
  assert.deepEqual(JSON.parse(call.body), { ...required, source_url: extra.source, description: extra.description });
  await submitDerpiImage(input);
  assert.deepEqual(JSON.parse(calls[1].body), required);
});

test('4xx refusals keep their meaning: session, permissions, staging, account conflict, rate and fields', async () => {
  let writes = 0;
  const refuse = async (status, code, message, errors) => {
    const before = writes;
    env.setFetch(async (url, init) => {
      /* A PicPony 401 asks GET /me to confirm the session; this is not a second write. */
      if ((init.method ?? 'GET') === 'GET' && url === '/api/v1/me') return Response.json({});
      writes++;
      return Response.json({ error: { code, message }, errors }, { status });
    });
    const outcome = await submitDerpiImage(input);
    assert.equal(outcome.kind, 'rejected');
    assert.equal(writes, before + 1);
    return outcome;
  };
  assert.equal((await refuse(401, 'UNAUTHORIZED', '请重新登录')).message, '请重新登录');
  assert.equal((await refuse(403, 'FORBIDDEN', '无权执行此操作')).message, '无权执行此操作');
  const media = await refuse(403, 'MEDIA_NOT_OWNED', '暂存文件已失效');
  assert.equal(media.fields.image, '暂存文件已失效');
  const conflict = await refuse(409, 'CREDENTIAL_CONFLICT');
  assert.equal(conflict.credentialConflict, true);
  assert.match(conflict.message, /重新确认发布账号/);
  assert.match((await refuse(422, 'DERPI_UPLOAD_DENIED')).message, /核验 API Key.*上传权限/);
  assert.match((await refuse(429, 'DERPI_RATE_LIMITED')).message, /过于频繁/);
  const invalid = await refuse(422, 'DERPI_UPLOAD_REJECTED', '原站拒绝上传', {
    tag_input: ['must contain a rating'],
    source_url: ['invalid source'],
    description: ['too long'],
    image: ['already been uploaded'],
  });
  assert.deepEqual(invalid.fields, {
    tags: '需要且只能有一个分级标签',
    source: 'Derpibooru：invalid source',
    description: 'Derpibooru：too long',
    image: DUPLICATE_COMPLAINT,
  });
});

test('missing IDs, malformed successes, server failure and network loss stay unconfirmed with no replay', async () => {
  for (const answer of [
    () => Response.json({}),
    () => Response.json({ image: { id: '32' } }),
    () => Response.json({ image: { id: 0 } }),
    () => new Response('truncated'),
    () => Response.json({ errors: { image: ['duplicate'] } }, { status: 500 }),
    () => Response.json({}, { status: 502 }),
    () => Response.json({}, { status: 504 }),
    () => {
      throw new TypeError('offline');
    },
  ]) {
    let calls = 0;
    env.setFetch(async () => {
      calls++;
      return answer();
    });
    const outcome = await submitDerpiImage(input);
    assert.equal(outcome.kind, 'unconfirmed');
    assert.match(outcome.message, /请先检查/);
    assert.equal(calls, 1);
  }
});

test('the single submission deadline covers the upstream and proxy waits without retrying', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const signals = [];
  env.setFetch((_url, { signal }) => {
    signals.push(signal);
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  });
  const pending = submitDerpiImage(input);
  t.mock.timers.tick(105_000);
  assert.equal(signals[0].aborted, false);
  t.mock.timers.tick(15_000);
  assert.equal(signals[0].aborted, true);
  assert.equal((await pending).kind, 'unconfirmed');
  assert.equal(signals.length, 1);
});

/**
 * The forum: its data model and bodies, the transport's contract, the words a quote and a teaser are
 * built from, the draft kept on this device, picture preparation, the post form's publishing flow,
 * container transforms, reply navigation, and short links. No server, browser, credentials or network.
 */
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { flush, installBrowserEnv, plain, readRepoFile } from '../helpers/env.mjs';
import { createReactHarness, loadTsModule } from '../helpers/vmLoader.mjs';

requireTypeStripping('forum.test');

const env = installBrowserEnv({
  routePolicy: { api: 'direct' },
  fetch: async () => {
    throw new Error('Unexpected request during initialization');
  },
});

const model = await import('@/lib/forumModel.ts');
const forum = await import('@/lib/api/forum.ts');
const { ApiError } = await import('@/lib/api/errors.ts');
const bbcode = await import('@/lib/bbcode.ts');
const text = await import('@/lib/forumText.ts');
const drafts = await import('@/lib/forumDraft.ts');
const images = await import('@/lib/forumImages.ts');
const { forumListKey, DEFAULT_FORUM_LIST } = await import('@/lib/forumKeys.ts');
const idempotency = await import('@/lib/api/idempotency.ts');
const container = await import('@/lib/forumContainer.ts');
const heroConstants = await import('@/lib/hero/constants.ts');
const spring = await import('@/lib/spring.ts');

let calls;
let respond;
beforeEach(() => {
  env.reset();
  globalThis.localStorage = env.localStorage;
  calls = [];
  respond = () => Response.json({});
  env.setFetch(async (url, init = {}) => {
    const request = { url: new URL(String(url), 'https://app.invalid'), init };
    calls.push(request);
    return respond(request);
  });
});
after(() => {
  env.restore();
});

/* ----- the model ---------------------------------------------------------------------------- */

const author = {
  id: 3,
  username: 'u',
  avatar: null,
  role: 'admin',
  experience: 250,
  equipped_badges: [{ id: 1, name: 'A', color: '#fff' }],
};
const wirePost = (overrides = {}) => ({
  id: 7,
  user_id: 3,
  title: 'T',
  excerpt: '  简介  ',
  content: { type: 'discussion', html: 'c' },
  cover_image: '  ',
  category: 'discussion',
  is_pinned: true,
  views: 12,
  revision: 4,
  created_at: '2026-01-01T02:00:00Z',
  updated_at: '2026-01-02T02:00:00Z',
  author,
  reply_count: 0,
  like_count: 2,
  is_liked: true,
  ...overrides,
});

test('rows are read at the boundary: the author, the badges, the body by kind', () => {
  const post = model.postOf(wirePost());
  assert.equal(post.id, 7);
  assert.equal(post.content, 'c');
  assert.equal(post.excerpt, '简介');
  assert.deepEqual([post.views, post.reply_count, post.like_count, post.revision], [12, 0, 2, 4]);
  assert.deepEqual([post.is_pinned, post.is_liked], [true, true]);
  assert.equal(post.cover_image, null, 'a blank cover is none');
  assert.deepEqual([post.username, post.role, post.experience], ['u', 'admin', 250]);
  assert.deepEqual(post.badges, [{ badge_name: 'A', badge_color: '#fff' }]);
  assert.equal(model.sortOf('views'), 'views');

  const commission = model.postOf(
    wirePost({
      category: 'commission',
      content: { type: 'commission', description: '[b]d[/b]', commission_link: 'https://x.test' },
    }),
  );
  assert.deepEqual(
    [commission.content, commission.commission_link, commission.shared_groups],
    ['[b]d[/b]', 'https://x.test', null],
  );
  const share = model.postOf(
    wirePost({
      category: 'taggroups',
      content: {
        type: 'taggroups',
        description: '说明',
        tag_groups: [{ name: '小马', tags: ['pony'] }],
        block_groups: [{ name: '屏蔽', hidden_tags: ['gore'], spoilered_tags: ['blood'] }],
      },
    }),
  );
  assert.equal(share.content, '说明');
  assert.deepEqual(
    share.shared_groups,
    {
      tagGroups: [{ name: '小马', tags: ['pony'] }],
      blockGroups: [{ name: '屏蔽', hidden_tags: ['gore'], spoilered_tags: ['blood'] }],
    },
    'a shared block group carries its hidden and its 打码 tags',
  );
});

test('a post is written as the backend’s typed document, by kind', () => {
  assert.deepEqual(model.contentWire('discussion', 'c', '', null), {
    type: 'discussion',
    html: 'c',
  });
  assert.deepEqual(model.contentWire('commission', 'd', ' https://x.test ', null), {
    type: 'commission',
    description: 'd',
    commission_link: 'https://x.test',
  });
  assert.deepEqual(
    model.contentWire('taggroups', '说明', '', {
      tag_groups: [{ name: 'g', tags: ['a'] }],
      block_groups: [{ name: 'b', hidden_tags: ['x'], spoilered_tags: ['y'] }],
    }),
    {
      type: 'taggroups',
      description: '说明',
      tag_groups: [{ name: 'g', tags: ['a'] }],
      block_groups: [{ name: 'b', hidden_tags: ['x'], spoilered_tags: ['y'] }],
    },
  );
  assert.equal(model.isCommissionLink('http://x.test'), true);
  assert.equal(model.isCommissionLink('ftp://x.test'), false);
});

test('the list key normalises its defaults, so the server seed and the first read agree', () => {
  assert.equal(forumListKey({ page: 1 }), forumListKey(DEFAULT_FORUM_LIST));
  assert.equal(
    forumListKey({ page: 1, category: 'all', sort: 'updated_at', search: '  ', token: null }),
    forumListKey({ page: 1 }),
  );
  assert.notEqual(
    forumListKey({ page: 1, token: 'a' }),
    forumListKey({ page: 1 }),
    'a signed-in list is its own answer',
  );
});

/* ----- the transport ------------------------------------------------------------------------- */

test('the list read sends the category, the order and a trimmed search, and names the session', async () => {
  respond = () => Response.json({ posts: [wirePost({ id: 1 })], total: 1, page: 2, total_pages: 0 });
  const list = await forum.getForumPosts({
    page: 2,
    category: 'commission',
    sort: 'views',
    search: '  pony ',
    token: 'T',
  });
  assert.equal(calls[0].url.pathname, '/api/v1/forum/posts');
  const query = calls[0].url.searchParams;
  assert.deepEqual(
    [query.get('page'), query.get('category'), query.get('sort'), query.get('search')],
    ['2', 'commission', 'views', 'pony'],
  );
  assert.equal(new Headers(calls[0].init.headers).get('Authorization'), 'Bearer T');
  assert.deepEqual(
    list.posts.map((post) => post.id),
    [1],
  );
  assert.deepEqual([list.total, list.totalPages, list.signedIn], [1, 1, true]);

  await forum.getForumPosts({ page: 1, category: 'all', search: '   ' });
  assert.equal(calls[1].url.searchParams.has('search'), false, 'an empty search is not sent');
  assert.equal(calls[1].url.searchParams.has('category'), false, '「all」 is no category');
});

test('a thread is its post and a page of replies; past its last page it is that page; a missing thread is not found', async () => {
  respond = ({ url }) =>
    url.pathname.endsWith('/comments')
      ? Response.json({
          comments:
            url.searchParams.get('page') === '2'
              ? [{ id: 21, post_id: 5, user_id: 3, content: 'r', created_at: 'x', author }]
              : [],
          total: 21,
          total_pages: 2,
        })
      : Response.json({ post: wirePost({ id: 5 }) });
  const detail = await forum.getForumPostDetail('5', 9999, undefined, 'T');
  assert.equal(detail.page, 2);
  assert.equal(detail.total_comments, 21);
  assert.deepEqual(
    detail.comments.map((row) => [row.id, row.username]),
    [[21, 'u']],
  );
  assert.equal(
    calls.filter((call) => call.url.pathname === '/api/v1/forum/posts/5').length,
    1,
    'the post is read once',
  );
  respond = () => Response.json({ error: { code: 'POST_NOT_FOUND', message: '帖子不存在' } }, { status: 404 });
  await assert.rejects(
    forum.getForumPostDetail('404'),
    (error) => error instanceof ApiError && error.notFound && !error.retryable,
  );
  respond = () => Response.json({ error: { code: 'BAD_REQUEST', message: '无效' } }, { status: 400 });
  await assert.rejects(
    forum.getForumPostDetail('x'),
    (error) => error instanceof ApiError && error.notFound,
    'a malformed id is not found too',
  );
});

test('writes speak /api/v1, carry their Idempotency-Key, and fail as sentences', async () => {
  respond = () => Response.json({ id: 42, revision: 0 }, { status: 201 });
  const body = {
    title: '标题标题标题',
    excerpt: '',
    content: 'c',
    commission_link: '',
    category: 'discussion',
    cover_image: null,
    shared_groups: null,
  };
  assert.equal(await forum.createForumPost('T', body, 'k1'), 42);
  assert.equal(calls[0].url.pathname, '/api/v1/forum/posts');
  assert.equal(new Headers(calls[0].init.headers).get('Idempotency-Key'), 'k1');
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    title: '标题标题标题',
    excerpt: '',
    content: { type: 'discussion', html: 'c' },
    cover_image: null,
  });

  respond = () => Response.json({ id: 42, revision: 5 });
  assert.equal(await forum.updateForumPost('T', 42, body, 4, 'k2'), 5);
  assert.equal(calls.at(-1).init.method, 'PUT');
  assert.equal(calls.at(-1).url.pathname, '/api/v1/forum/posts/42');
  assert.equal(JSON.parse(calls.at(-1).init.body).expected_revision, 4);

  respond = () => new Response(null, { status: 204 });
  await forum.deleteForumPost('T', 42);
  assert.deepEqual([calls.at(-1).init.method, calls.at(-1).url.pathname], ['DELETE', '/api/v1/forum/posts/42']);
  await forum.deleteForumComment('T', 9);
  assert.deepEqual([calls.at(-1).init.method, calls.at(-1).url.pathname], ['DELETE', '/api/v1/forum/comments/9']);

  respond = () => Response.json({ id: 1, content: 'hi' }, { status: 201 });
  await forum.createForumComment('T', { postId: 42, content: 'hi', replyToUserId: 3 }, 'k3');
  assert.equal(calls.at(-1).url.pathname, '/api/v1/forum/posts/42/comments');
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), { content: 'hi', reply_to_user_id: 3 });
  await forum.createForumComment('T', { postId: 42, content: 'top' }, 'k4');
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), { content: 'top' }, 'a top-level reply names nobody');

  respond = () => Response.json({ liked: true, like_count: 8 });
  assert.deepEqual(await forum.setForumPostLike('T', 42, true), { liked: true, count: 8 });
  assert.deepEqual(
    [calls.at(-1).init.method, calls.at(-1).url.pathname, JSON.parse(calls.at(-1).init.body)],
    ['PUT', '/api/v1/me/forum/posts/42/like', { liked: true }],
  );

  respond = () =>
    Response.json({ error: { code: 'POST_VERSION_CONFLICT', message: '帖子已更新，请刷新后重试' } }, { status: 409 });
  await assert.rejects(
    forum.updateForumPost('T', 42, body, 4, 'k5'),
    (error) => error instanceof ApiError && error.message === '帖子已更新，请刷新后重试',
  );

  respond = () => Response.json({ id: 9, revision: 0 }, { status: 201 });
  await forum.createForumPost(
    'T',
    {
      ...body,
      category: 'taggroups',
      shared_groups: {
        tag_groups: [],
        block_groups: [{ name: 'b', hidden_tags: [], spoilered_tags: ['s'] }],
      },
    },
    'k6',
  );
  assert.deepEqual(
    JSON.parse(calls.at(-1).init.body).content.block_groups,
    [{ name: 'b', hidden_tags: [], spoilered_tags: ['s'] }],
    "a block group's 打码 tags travel in a share",
  );

  respond = () => Response.json({ id: 1, revision: 0 }, { status: 201 });
  await forum.importSharedTagGroup('T', { name: 'g', tags: ['a'] });
  assert.deepEqual(
    [calls.at(-1).url.pathname, JSON.parse(calls.at(-1).init.body)],
    ['/api/v1/me/tag-group-imports', { name: 'g', tags: ['a'] }],
  );
  await forum.importSharedBlockGroup('T', { name: 'b', hidden_tags: ['x'], spoilered_tags: [] });
  assert.deepEqual(
    [calls.at(-1).url.pathname, JSON.parse(calls.at(-1).init.body)],
    ['/api/v1/me/block-group-imports', { name: 'b', hidden_tags: ['x'], spoilered_tags: [], active: false }],
  );

  respond = () =>
    Response.json({
      tag_groups: [{ id: 1, name: 'g', tags: ['a'], revision: 0 }],
      block_groups: [{ id: 2, name: 'b', hidden_tags: ['h'], spoilered_tags: [], revision: 1 }],
    });
  assert.deepEqual(await forum.getMyShareableGroups('T'), {
    tagGroups: [{ id: 1, name: 'g', tags: ['a'] }],
    blockGroups: [{ id: 2, name: 'b', hidden_tags: ['h'], spoilered_tags: [] }],
  });
});

class FakeXHR {
  static last = null;
  constructor() {
    FakeXHR.last = this;
    this.upload = {};
    this.headers = {};
    this.status = 0;
    this.responseText = '';
  }
  open(method, url) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(name, value) {
    this.headers[name] = value;
  }
  send(body) {
    this.body = body;
  }
  abort() {
    this.onabort?.();
  }
  respond(status, body) {
    this.status = status;
    this.responseText = typeof body === 'string' ? body : JSON.stringify(body);
    this.onload?.();
  }
}

test('a picture uploads over XHR with progress and the session’s CSRF token, and every failure is a sentence', async (t) => {
  const prevXhr = globalThis.XMLHttpRequest;
  const prevFormData = globalThis.FormData;
  t.after(() => {
    if (prevXhr === undefined) delete globalThis.XMLHttpRequest;
    else globalThis.XMLHttpRequest = prevXhr;
    globalThis.FormData = prevFormData;
  });
  globalThis.XMLHttpRequest = FakeXHR;
  globalThis.FormData = class {
    constructor() {
      this.parts = [];
    }
    append(...args) {
      this.parts.push(args);
    }
  };
  const asset = 'a'.repeat(64);
  const progress = [];
  let pending = forum.uploadForumImage('T', new Blob(['x']), {
    onProgress: (fraction) => progress.push(fraction),
  });
  const xhr = FakeXHR.last;
  assert.equal(xhr.method, 'POST');
  assert.equal(xhr.url, '/api/v1/me/uploads/forum-images');
  assert.equal(xhr.headers.Authorization, 'Bearer T');
  assert.equal(xhr.body.parts[0][0], 'image');
  xhr.upload.onprogress({ lengthComputable: true, loaded: 50, total: 100 });
  xhr.respond(201, {
    asset,
    url: `/api/v1/media/${asset}`,
    mime: 'image/png',
    size_bytes: 1,
    width: 1,
    height: 1,
    expires_at: 'x',
    max_bytes: 5,
  });
  assert.equal(await pending, `/api/v1/media/${asset}`);
  assert.deepEqual(progress, [0.5, 1]);

  pending = forum.uploadForumImage('T', new Blob(['x']));
  FakeXHR.last.respond(413, {
    error: { code: 'FILE_TOO_LARGE', message: '文件超过该用途的上传限制' },
  });
  await assert.rejects(
    pending,
    (error) => error instanceof ApiError && error.message === '图片太大，服务器拒绝了此次上传',
  );

  pending = forum.uploadForumImage('T', new Blob(['x']));
  FakeXHR.last.respond(400, { error: { code: 'BAD_REQUEST', message: '图片格式不支持' } });
  await assert.rejects(pending, (error) => error instanceof ApiError && error.message === '图片格式不支持');

  pending = forum.uploadForumImage('T', new Blob(['x']));
  FakeXHR.last.respond(201, '<html></html>');
  await assert.rejects(pending, (error) => error instanceof ApiError && error.kind === 'invalid');

  const controller = new AbortController();
  pending = forum.uploadForumImage('T', new Blob(['x']), { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, (error) => error.name === 'AbortError', 'a cancelled upload stays a cancellation');
});

test('a picture is checked before it is sent: kind, size, and a GIF is never redrawn', async (t) => {
  const prevCreateBitmap = globalThis.createImageBitmap;
  t.after(() => {
    if (prevCreateBitmap === undefined) delete globalThis.createImageBitmap;
    else globalThis.createImageBitmap = prevCreateBitmap;
  });
  const file = (type, size) => ({ type, size, name: 'f' });
  await assert.rejects(images.prepareForumImage(file('text/plain', 10)), /请选择图片文件/);
  await assert.rejects(images.prepareForumImage(file('image/png', 60 * 1024 * 1024)), /50 MB/);
  await assert.rejects(images.prepareForumImage(file('image/gif', 6 * 1024 * 1024)), /动图超过 5 MB/);
  const small = file('image/gif', 1024);
  assert.equal(await images.prepareForumImage(small), small, 'a small picture goes as it is');
  globalThis.createImageBitmap = async () => {
    throw new Error('cannot decode');
  };
  await assert.rejects(images.prepareForumImage(file('image/heic', 6 * 1024 * 1024)), /无法在浏览器中压缩/);
  assert.equal(images.storedAssetPath(`/api/v1/media/${'a'.repeat(64)}`), `/api/v1/media/${'a'.repeat(64)}`);
  env.window.location = { origin: 'https://app.invalid' };
  assert.equal(
    images.storedAssetPath(`https://app.invalid/api/v1/media/${'a'.repeat(64)}`),
    `/api/v1/media/${'a'.repeat(64)}`,
  );
  assert.equal(images.storedAssetPath('https://derpicdn.net/a.png'), 'https://derpicdn.net/a.png');
});

function fakeEncoder(sizes) {
  const callsLog = [];
  return {
    calls: callsLog,
    encoder: {
      async encode(type, quality) {
        callsLog.push(`${type}@${quality}`);
        const size = sizes[type]?.(quality) ?? 1;
        return { size, type };
      },
      flatten() {
        callsLog.push('flatten');
      },
    },
  };
}

test('P4-F4: a large PNG is redrawn as a PNG when that fits, and only flattened before a JPEG', async () => {
  const fits = fakeEncoder({ 'image/png': () => images.FORUM_IMAGE_MAX_BYTES - 1 });
  const kept = await images.encodeWithinLimit(fits.encoder, 'image/png');
  assert.equal(kept.type, 'image/png');
  assert.deepEqual(fits.calls, ['image/png@1']);

  const heavy = fakeEncoder({
    'image/png': () => images.FORUM_IMAGE_MAX_BYTES + 1,
    'image/jpeg': (quality) => (quality > 0.6 ? images.FORUM_IMAGE_MAX_BYTES + 1 : images.FORUM_IMAGE_MAX_BYTES),
  });
  const jpeg = await images.encodeWithinLimit(heavy.encoder, 'image/webp');
  assert.equal(jpeg.type, 'image/jpeg');
  assert.deepEqual(heavy.calls, ['image/png@1', 'flatten', 'image/jpeg@0.9', 'image/jpeg@0.75', 'image/jpeg@0.6']);

  const photo = fakeEncoder({ 'image/jpeg': () => images.FORUM_IMAGE_MAX_BYTES * 2 });
  const last = await images.encodeWithinLimit(photo.encoder, 'image/jpeg');
  assert.equal(last.type, 'image/jpeg', 'the last step is taken as it is; the caller reports the size');
  assert.equal(photo.calls[0], 'flatten', 'a photo never tries PNG');
  assert.equal(photo.calls.at(-1), 'image/jpeg@0.3', 'JPEG quality stops at 0.3');
});

/* ----- words ---------------------------------------------------------------------------------- */

test('a quote is built from the words it answers: no tags, no nested quote, no cut mid-tag (R6-031)', () => {
  const quoted = text.replyQuote('fl"utter]shy', '[quote="a"]旧的[/quote]逆天图？[img]/api/v1/media/x[/img]');
  assert.match(quoted, /^\[quote="fluttershy"\]\n/);
  assert.doesNotMatch(quoted, /\[img\]|旧的/);
  assert.match(quoted, /逆天图？/);
  assert.match(quoted, /\[图片\]/);
  const long = text.replyQuote('u', `[url=https://example.test/${'a'.repeat(200)}]链接[/url]${'字'.repeat(150)}`);
  const inner = long.slice(long.indexOf('\n') + 1, long.indexOf('\n[/quote]'));
  assert.ok(Array.from(inner).length <= text.QUOTE_LENGTH + 1);
  assert.doesNotMatch(inner, /\[|\]/, 'nothing left open');
  assert.equal(text.replyQuote('u', '[img]/a.png[/img]').includes('[图片]'), true, 'a picture alone is 「[图片]」');
});

test('a teaser prefers the 简介, then the body’s own words', () => {
  const base = { title: '标题', excerpt: '', category: 'discussion' };
  assert.equal(text.forumTeaser({ ...base, excerpt: '简介', content: '正文' }), '简介');
  assert.equal(text.forumTeaser({ ...base, content: '[img]/a.png[/img]正文[b]粗[/b]' }), '正文粗');
  assert.equal(
    text.forumTeaser({
      ...base,
      category: 'commission',
      content: '',
      commission_link: 'https://x.test',
    }),
    '附有约稿链接',
  );
  const shared_groups = { tagGroups: [{ name: 'a', tags: [] }], blockGroups: [] };
  assert.equal(text.forumTeaser({ ...base, category: 'taggroups', content: '', shared_groups }), '分享了 1 个标签组');
  assert.equal(text.isBlankRichText('[p][br][/p]'), true);
  assert.equal(text.isBlankRichText('[img]/a.png[/img]'), false, 'a picture is something to send');
});

/* ----- the draft ------------------------------------------------------------------------------- */

test('a draft is kept per account and per post, and an empty one is not kept (R6-042)', () => {
  const draft = { ...drafts.EMPTY_DRAFT, title: '写到一半', content: '[b]内容[/b]' };
  drafts.writeDraft('1', null, draft);
  assert.equal(drafts.readDraft('2', null), null, 'another account sees nothing');
  const read = drafts.readDraft('1', null);
  assert.equal(read.title, '写到一半');
  assert.equal(read.content, '[b]内容[/b]');
  assert.equal(typeof read.savedAt, 'number');
  drafts.writeDraft('1', 42, { ...draft, title: '修改' });
  assert.equal(drafts.readDraft('1', 42).title, '修改');
  assert.equal(drafts.readDraft('1', null).title, '写到一半', 'an edit is its own draft');
  drafts.writeDraft('1', null, { ...drafts.EMPTY_DRAFT, content: '[p][br][/p]' });
  assert.equal(drafts.readDraft('1', null), null, 'emptied, it is removed');
  drafts.clearDraft('1', 42);
  assert.equal(drafts.readDraft('1', 42), null);
  globalThis.localStorage = {
    ...env.localStorage,
    setItem() {
      throw new Error('QuotaExceededError');
    },
  };
  try {
    assert.doesNotThrow(() => drafts.writeDraft('1', null, draft), 'refused storage is not an error');
  } finally {
    globalThis.localStorage = env.localStorage;
  }
});

test('a legacy bare forum_post_draft key is ignored rather than adopted', () => {
  env.localStorage.setItem(
    'forum_post_draft',
    JSON.stringify({
      title: '旧草稿',
      excerpt: '',
      content: '<p><br></p>',
      category: 'commission',
      commissionLink: 'https://x.test',
    }),
  );
  assert.equal(drafts.readDraft('1', null), null);
});

/* ----- components, through the shared VM loader + React harness -------------------------------- */

function find(tree, predicate) {
  if (!tree || typeof tree !== 'object') return undefined;
  if (Array.isArray(tree)) {
    for (const item of tree) {
      const result = find(item, predicate);
      if (result) return result;
    }
    return undefined;
  }
  if (predicate(tree)) return tree;
  for (const value of Object.values(tree.props ?? {})) {
    const result = find(value, predicate);
    if (result) return result;
  }
  return undefined;
}
const byType = (tree, type) => find(tree, (node) => node.type === type);
const byLabel = (tree, label) => find(tree, (node) => node.props?.label === label);

test('the reply quote retains its last target through collapse and accepts a replacement immediately', () => {
  const hooks = createReactHarness();
  const { default: ReplyQuote } = loadTsModule('components/ReplyQuote.tsx', {
    fallbackProxy: true,
    overrides: { ...hooks.dependencies, '@/components/Collapse': { default: 'Collapse' } },
  });
  const render = (target, open) => hooks.render(() => ReplyQuote({ target, open, excerpt: (line) => line.content }));
  const first = { username: 'user', content: '原回复' };
  assert.equal(render(first).props.open, true);
  const closing = render(null);
  assert.equal(closing.type, 'Collapse');
  assert.equal(closing.props.open, false);
  assert.ok(find(closing, (node) => node.props?.children === first.content));
  assert.equal(render(null, true).props.open, true, 'a closing composer may hold the quote open');
  const next = render({ username: 'other', content: '新回复' });
  assert.ok(find(next, (node) => node.props?.children === '新回复'));
  assert.equal(
    find(next, (node) => node.props?.children === first.content),
    undefined,
  );
  hooks.dispose();
});

test('automatic covers use only the first image still in the post body', () => {
  const { draftOf, coverOf } = loadTsModule('components/forum/PostComposer.tsx', {
    expose: '{ draftOf, coverOf }',
    fallbackProxy: true,
    overrides: {
      '@/lib/api/idempotency': idempotency,
      '@/lib/bbcode': bbcode,
      '@/lib/forumDraft': drafts,
      '@/lib/forumImages': images,
    },
  }).testComponent;
  const first = `/api/v1/media/${'a'.repeat(64)}`;
  const second = `/api/v1/media/${'b'.repeat(64)}`;
  const draft = { ...drafts.EMPTY_DRAFT, content: `[img]${first}[/img][img]${second}[/img]` };
  assert.equal(coverOf(draft), first);
  assert.equal(coverOf({ ...draft, firstImageAsCover: false }), null);
  assert.equal(coverOf({ ...draft, firstImageAsCover: false, cover: second }), second);
  assert.equal(coverOf({ ...draft, content: '仅剩文字', images: [first] }), null, 'ignore legacy upload history');
  assert.equal(coverOf({ ...draft, category: 'taggroups', cover: first }), null);

  const post = model.postOf(wirePost({ cover_image: null, content: { type: 'discussion', html: draft.content } }));
  const { draft: edit } = draftOf(post);
  assert.equal(coverOf({ ...edit, title: '只改标题' }), null, 'editing must not add a cover');
  assert.equal(coverOf({ ...edit, firstImageAsCover: true }), first);
});

test('the post form checks every field, blocks on an upload, sends once and keeps the draft until it lands', async () => {
  const hooks = createReactHarness();
  const created = [];
  let createReply = null;
  const toasts = [];
  const saved = [];
  const cleared = [];
  const done = [];
  const timers = [];
  const fakeWindow = {
    setTimeout: (callback) => {
      timers.push(callback);
      return timers.length;
    },
    clearTimeout: () => {},
    addEventListener() {},
    removeEventListener() {},
  };
  const { default: PostComposer } = loadTsModule('components/forum/PostComposer.tsx', {
    fallbackProxy: true,
    overrides: {
      ...hooks.dependencies,
      '@/components/Button': { default: 'Button' },
      '@/components/Input': { Input: 'Input', Textarea: 'Textarea' },
      '@/components/Radio': { default: 'Radio' },
      '@/components/ToggleSwitch': { default: 'ToggleSwitch' },
      '@/components/ConfirmDialog': {
        useConfirm: () => ({ confirm: async () => true, confirmDialog: null }),
      },
      '@/components/Toast': { showToast: (message) => toasts.push(message) },
      '@/components/RichTextEditorShell': { EditorPlaceholder: 'EditorPlaceholder' },
      '@/components/forum/CoverField': { default: 'CoverField' },
      '@/components/forum/ForumBadges': { CategoryIcon: 'CategoryIcon' },
      '@/components/forum/SharedGroupsPicker': {
        default: 'SharedGroupsPicker',
        sharedGroupsOf: () => ({ tag_groups: [], block_groups: [] }),
      },
      '@/lib/api/forum': {
        ...model,
        createForumPost: async (token, body, key) => {
          created.push({ token, body, key });
          return createReply();
        },
        updateForumPost: async () => {},
      },
      '@/lib/api/errors': { apiErrorMessage: (error, fallback) => error?.message || fallback },
      '@/lib/api/idempotency': idempotency,
      '@/lib/bbcode': bbcode,
      '@/lib/forumDraft': {
        EMPTY_DRAFT: drafts.EMPTY_DRAFT,
        readDraft: () => null,
        writeDraft: (...args) => saved.push(args),
        clearDraft: (...args) => cleared.push(args),
      },
      '@/lib/forumImages': { storedAssetPath: images.storedAssetPath },
      '@/lib/forumText': { isBlankRichText: text.isBlankRichText },
      '@/lib/format': { formatShortDateTime: () => 'time' },
      '@/lib/hooks': { readToken: () => 'T' },
      '@/lib/icons': { ICON: { control: 20, dense: 18 } },
      '@/lib/resources': { shareableGroups: { peek: () => ({ data: undefined }) } },
    },
    globals: {
      window: fakeWindow,
      document: { addEventListener() {}, removeEventListener() {}, visibilityState: 'visible' },
    },
  });

  const props = { userId: '1', token: 'T', onDone: (...args) => done.push(args), onCancel() {} };
  let tree = hooks.render(() => PostComposer(props));
  await hooks.effects();
  const submit = async () => {
    await byType(tree, 'form').props.onSubmit({ preventDefault() {} });
    await flush();
    tree = hooks.render(() => PostComposer(props));
    await hooks.effects();
  };

  byLabel(tree, '标题').props.onChange({ target: { value: '短' } });
  tree = hooks.render(() => PostComposer(props));
  await submit();
  assert.equal(created.length, 0);
  assert.equal(byLabel(tree, '标题').props.error, '标题至少需要 5 个字符', 'the message is the field’s');
  assert.equal(byType(tree, 'DynamicComponent').props.invalid, true, 'and an empty body is flagged at the editor');
  assert.deepEqual(toasts, [], 'no toast for a problem that belongs to a field');

  byLabel(tree, '标题').props.onChange({ target: { value: '一个足够长的标题' } });
  tree = hooks.render(() => PostComposer(props));
  byType(tree, 'DynamicComponent').props.onChange(`[img]https://app.invalid/api/v1/media/${'c'.repeat(64)}[/img]正文`);
  byType(tree, 'CoverField').props.onBusyChange(true);
  tree = hooks.render(() => PostComposer(props));
  assert.equal(byLabel(tree, '标题').props.error, undefined, 'typing clears the field’s message');
  await submit();
  assert.equal(created.length, 0, 'a cover still uploading holds the post');
  assert.ok(find(tree, (node) => node.type === 'p' && node.props.children === '图片还在上传，请稍候'));

  byType(tree, 'CoverField').props.onBusyChange(false);
  tree = hooks.render(() => PostComposer(props));
  createReply = async () => {
    throw new ApiError('network');
  };
  await submit();
  assert.equal(created.length, 1);
  /* Through JSON: the component runs in its own realm, whose objects have their own prototype. */
  assert.deepEqual(
    plain(created[0].body),
    {
      title: '一个足够长的标题',
      excerpt: '',
      category: 'discussion',
      content: `[img]https://app.invalid/api/v1/media/${'c'.repeat(64)}[/img]正文`,
      commission_link: '',
      cover_image: `/api/v1/media/${'c'.repeat(64)}`,
      shared_groups: null,
    },
    'the first picture stands in for the cover, in its stored form',
  );
  assert.equal(done.length, 0);
  assert.equal(cleared.length, 0, 'a failed publish keeps the draft');

  timers.splice(0).forEach((callback) => callback());
  assert.equal(saved.at(-1)?.[2].title, '一个足够长的标题', 'the form is saved as it changes');

  createReply = async () => 88;
  await submit();
  assert.equal(created.length, 2, 'retried by the writer');
  assert.equal(created[1].key, created[0].key, 'a retry after a lost answer is the same post (one Idempotency-Key)');
  assert.deepEqual(
    done.map(([id]) => id),
    [88],
  );
  assert.deepEqual(plain(cleared.at(-1)), ['1', null], 'published: the draft goes');
  assert.deepEqual(toasts, ['已发布']);
  const savesBefore = saved.length;
  timers.splice(0).forEach((callback) => callback());
  hooks.dispose();
  assert.equal(saved.length, savesBefore, 'nothing is written back after the post is out');
});

test('a reply’s floor number does not assume the page size (R6-038)', () => {
  const { floorOf } = loadTsModule('components/forum/ThreadComments.tsx', {
    fallbackProxy: true,
    overrides: {
      react: { memo: (component) => component },
      'react/jsx-runtime': { jsx() {}, jsxs() {} },
      '@/components/IconButton': { default: 'IconButton' },
      '@/components/Pagination': { default: 'Pagination' },
      '@/components/SectionHeading': { default: 'SectionHeading' },
      '@/components/EmptyState': { default: 'EmptyState' },
      '@/components/ErrorRetry': { default: 'ErrorRetry' },
      '@/components/RichTextRenderer': { default: 'RichTextRenderer' },
      '@/components/LoadingIndicator': { PageLoadingIndicator: 'PageLoadingIndicator' },
      '@/components/forum/ForumAuthor': { default: 'ForumAuthor' },
      '@/lib/api/errors': { apiErrorMessage: String, isRetryable: () => true },
      '@/lib/format': { formatCompactDateTime: String, formatDate: String, formatDateTime: String },
      '@/lib/hooks': { useNow: () => null },
      '@/lib/utils': { cn: (...args) => args.filter(Boolean).join(' ') },
    },
  });
  assert.equal(floorOf(0, 1, 3, 15, 40), 1);
  assert.equal(floorOf(4, 2, 3, 15, 40), 20, 'a full page before the last');
  assert.equal(floorOf(0, 3, 3, 10, 40), 31, 'the last page ends at the total');
  assert.equal(floorOf(9, 3, 3, 10, 40), 40);
  assert.equal(floorOf(2, 1, 1, 3, 3), 3);
});

test('P4-F3: a reply that lands keeps the words typed and the target picked while it was out', () => {
  const composer = readRepoFile('components/forum/ReplyComposer.tsx');
  assert.match(composer, /const sent = content;/);
  assert.match(composer, /setContent\(\(current\) => \(current === sent \? '' : current\)\)/);
  assert.match(composer, /latestReplyTo\.current\?\.commentId === target\.commentId\) onCancelReply\(\)/);
  assert.doesNotMatch(composer, /setContent\(''\);\n\s*onCancelReply\(\);/, 'no unconditional clear left');
});

test('P4-O10: forum short links follow edits', () => {
  assert.match(readRepoFile('components/forum/threadActions.ts'), /JSON\.stringify\(\[post\.id, post\.title/);
});

/* ----- the container transform: its geometry and its clock ---------------------------------- */

test('the container transform’s clip is the container at every sample, in both of its forms', () => {
  const card = { left: 416, top: 96, width: 896, height: 724 };
  const row = { left: 416, top: 416, width: 896, height: 112 };
  const narrow = { left: 430, top: 300, width: 860, height: 120 };
  const cases = [
    [card, row, container.shutterLevels({ left: 416, width: 896 })],
    [card, narrow, container.shutterLevels(null)],
    [row, card, container.shutterLevels(null)],
  ];
  assert.ok(container.sameColumn(card, row));
  assert.ok(!container.sameColumn(card, narrow));
  for (const [from, to, levels] of cases) {
    for (let i = 0; i <= 20; i += 1) {
      const box = container.boxAt(from, to, container.forumTransformProgress(i / 20));
      const { clip, origin } = container.resolveShutter(levels, box);
      for (const key of ['left', 'top', 'width', 'height'])
        assert.ok(Math.abs(clip[key] - box[key]) < 1e-6, `${key} at ${i}`);
      /* The content frame sits at the container's top left: the contents ride it, unscaled. */
      assert.ok(Math.abs(origin[0] - box.left) < 1e-6 && Math.abs(origin[1] - box.top) < 1e-6);
    }
    /* Every clipping level owns a corner of its own, and all four are owned. */
    const owned = levels.flatMap((level) => level.corners).sort();
    assert.deepEqual(owned, [0, 1, 2, 3]);
  }
});

test('the container flies the picture flight’s spring: Compose’s shared-element spring, moving from its first frame, never past its rectangle', () => {
  const p = container.forumTransformProgress;
  /* One gesture, one motion: the flight's clock and the flight spring's shape (`FLIGHT_SPRING`). */
  assert.equal(container.FORUM_TRANSFORM_MS, heroConstants.HERO_DURATIONS.forward);
  assert.equal(container.FORUM_TRANSFORM_MS, spring.springDurationMs(spring.FLIGHT_SPRING));
  assert.equal(container.FORUM_TRANSFORM_EASING, spring.springToLinear(spring.FLIGHT_SPRING));
  assert.equal(p(0), 0);
  assert.equal(p(1), 1);
  const frame = 1000 / 60 / container.FORUM_TRANSFORM_MS;
  const steps = [];
  for (let t = frame; t < 1 + frame; t += frame) steps.push(p(Math.min(1, t)) - p(t - frame));
  /* It answers the press on the next frame and only gains speed for a frame or two. */
  assert.ok(steps[0] > 0.02, `first frame ${steps[0]}`);
  const fastest = steps.indexOf(Math.max(...steps));
  assert.ok(fastest >= 1 && fastest <= 4, `fastest frame ${fastest}`);
  const at = (q) => {
    for (let ms = 0; ms <= container.FORUM_TRANSFORM_MS; ms += 0.5)
      if (p(ms / container.FORUM_TRANSFORM_MS) >= q) return ms;
    return Infinity;
  };
  /* Unhurried but not slow: half by ~53ms, nine tenths by ~123ms, then a soft settle. */
  assert.ok(at(0.5) < 100, `half at ${at(0.5)}`);
  assert.ok(at(0.9) < 220, `nine tenths at ${at(0.9)}`);
  assert.ok(steps.at(-1) < 0.003, `last frame ${steps.at(-1)}`);
  for (let t = 0; t < 1; t += 0.01) assert.ok(p(t + 0.01) >= p(t), 'monotone: nothing overshoots its rectangle');
});

test('the contents hand over on the flight’s windows, one after the other', () => {
  const { open, back } = container.FORUM_FADE;
  /* Opening: the row goes over the first stretch, as a card's marks go at take-off; the page comes
     in over the flight's content window. Returning: the page goes from the first frame and the row
     comes in once the container is most of the way home. */
  assert.deepEqual(open.incoming, heroConstants.HERO_CONTENT_FADE.forward);
  assert.deepEqual(back.outgoing, heroConstants.HERO_CONTENT_FADE.back);
  assert.deepEqual(back.incoming, heroConstants.HERO_CONTAINER_FADE.back);
  assert.equal(open.outgoing.start, 0);
  assert.equal(back.outgoing.start, 0);
  /* Never two contents on screen at once: anchored at one corner and unscaled, two lines of text
     that do not line up read as one doubled line. */
  for (const leg of [open, back]) {
    assert.ok(
      leg.outgoing.end <= leg.incoming.start + 1e-9,
      'the outgoing content is gone before the incoming one comes',
    );
    for (let p = 0; p <= 1; p += 0.01) {
      const shown = container.fadeAt(leg.outgoing, p, true) + container.fadeAt(leg.incoming, p);
      assert.ok(shown <= 1 + 1e-9, `both at ${p}`);
    }
  }
  assert.ok(back.incoming.start >= 0.5, 'returning, the row arrives late');
});

test('the container starts from what is on screen of a card, and not at all from nothing', () => {
  const view = { left: 300, top: 76, width: 1128, height: 812 };
  assert.deepEqual(container.visibleBox({ left: 416, top: -400, width: 896, height: 2385 }, view), {
    left: 416,
    top: 76,
    width: 896,
    height: 812,
  });
  assert.equal(container.visibleBox({ left: 416, top: 900, width: 896, height: 112 }, view), null);
  assert.deepEqual(container.radiiAt([12, 12, 12, 12], [4, 4, 16, 16], 0.5), [8, 8, 14, 14]);
});

test('a fresh leg fades each content over its window, exactly as the window states it', () => {
  for (const leg of [container.FORUM_FADE.open, container.FORUM_FADE.back]) {
    const win = leg.incoming;
    assert.deepEqual(container.fadeTrack(win, 0, 1), [
      { offset: 0, opacity: 0 },
      { offset: win.start, opacity: 0 },
      { offset: win.end, opacity: 1 },
      { offset: 1, opacity: 1 },
    ]);
    /* The outgoing one starts with the leg: no keyframe at its own start but the leg's. */
    assert.deepEqual(container.fadeTrack(leg.outgoing, 0, 1, true), [
      { offset: 0, opacity: 1 },
      { offset: leg.outgoing.end, opacity: 0 },
      { offset: 1, opacity: 0 },
    ]);
  }
});

/** The track's opacity at progress `u`, read off its keyframes the way Web Animations does. */
function trackAt(track, u) {
  for (let i = 1; i < track.length; i += 1) {
    const a = track[i - 1];
    const b = track[i];
    if (u <= b.offset)
      return b.offset === a.offset
        ? b.opacity
        : a.opacity + ((b.opacity - a.opacity) * (u - a.offset)) / (b.offset - a.offset);
  }
  return track[track.length - 1].opacity;
}

test('a turned leg sends each content back over the same stretch of travel it came over', () => {
  const windows = [container.FORUM_FADE.open, container.FORUM_FADE.back].flatMap((leg) => [
    [leg.outgoing, true],
    [leg.incoming, false],
  ]);
  for (const [win, out] of windows) {
    for (const p of [0.02, 0.1, 0.3, 0.45, 0.62, 0.8, 0.95, 1]) {
      for (const to of [0, 1]) {
        const track = container.fadeTrack(win, p, to, out);
        for (let i = 1; i < track.length; i += 1) assert.ok(track[i].offset > track[i - 1].offset, 'offsets climb');
        assert.equal(track[0].offset, 0);
        assert.equal(track.at(-1).offset, 1);
        for (let u = 0; u <= 1.0001; u += 0.025) {
          const expected = container.fadeAt(win, p + (to - p) * Math.min(1, u), out);
          assert.ok(Math.abs(trackAt(track, Math.min(1, u)) - expected) < 1e-9, `p ${p} → ${to} at ${u}`);
        }
        /* It leaves from exactly what was on screen at the turn: no step in the content's opacity. */
        assert.ok(Math.abs(track[0].opacity - container.fadeAt(win, p, out)) < 1e-12);
      }
    }
  }
});

test('a turn leaves from where the container is, at once, on the curve, over what is left of the way', () => {
  const full = container.FORUM_TRANSFORM_MS;
  const leg = container.freshContainerLeg(full);
  const frame = 1000 / 60;
  for (const elapsed of [frame, 30, 60, 120, 180, full]) {
    const turned = container.turnContainer(leg, elapsed, full);
    const p = container.forumTransformProgress(elapsed / full);
    assert.ok(Math.abs(turned.from - p) < 1e-9, 'from the pose on screen');
    assert.equal(turned.to, 0, 'back towards the first end');
    /* The flight's reversal rule: a share of a full leg that shrinks with the way left to undo,
       never under its floor. */
    const share = Math.max(
      heroConstants.HERO_REVERSE_MIN_DURATION_MS / full,
      heroConstants.HERO_REVERSE_BASE_RATIO + heroConstants.HERO_REVERSE_TRAVEL_RATIO * Math.sqrt(p),
    );
    assert.ok(Math.abs(turned.duration - full * share) < 1e-9, `duration ${turned.duration}`);
    assert.ok(turned.duration <= full + 1e-9);
    /* It moves on its first frame, the way it was sent, and lands on its end without passing it. */
    const travel = (ms) => container.legAt(turned, ms).travel;
    assert.ok(travel(frame) < turned.from - 1e-6, `elapsed ${elapsed}: still on the first frame`);
    for (let ms = 0; ms < turned.duration; ms += 1) assert.ok(travel(ms + 1) <= travel(ms) + 1e-12, 'one way');
    assert.ok(Math.abs(travel(turned.duration)) < 1e-12, 'lands on the first end');
  }
  /* A turn of a turn heads for the second end again, from where the turned leg had got to. */
  const back = container.turnContainer(leg, 120, full);
  const again = container.turnContainer(back, 40, full);
  assert.equal(again.to, 1);
  assert.ok(again.from < back.from, 'from where the turned leg had got to');
  assert.ok(Math.abs(again.from - container.legAt(back, 40).travel) < 1e-12);
});

test('a turn reads the container off the leg on the display’s clock: the clip the shutters draw then, tone and corners with it', () => {
  const full = container.FORUM_TRANSFORM_MS;
  const leg = container.freshContainerLeg(full);
  const card = {
    box: { left: 603, top: 309, width: 253, height: 249.8 },
    radii: [12, 12, 12, 12],
    colour: 'rgb(232, 222, 248)',
  };
  const page = {
    box: { left: 334, top: 100, width: 1060, height: 788 },
    radii: [0, 0, 0, 0],
    colour: 'rgb(255, 248, 248)',
  };
  for (const levels of [container.shutterLevels(null), container.shutterLevels({ left: 416, width: 896 })]) {
    for (const elapsed of [0, 1000 / 60, 90, 200, 333, full, full + 50]) {
      const pose = container.containerPose(leg, card, page, elapsed);
      const p = container.forumTransformProgress(Math.min(1, elapsed / full));
      /* Each level's keyframes run between its translations at the two ends on the leg's easing, and
         a translation is linear in the box: the pose is what the shutters show at that moment. */
      levels.forEach((level) => {
        const [ax, ay] = level.translate(card.box);
        const [bx, by] = level.translate(page.box);
        const [x, y] = level.translate(pose.box);
        assert.ok(
          Math.abs(ax + (bx - ax) * p - x) < 1e-6 && Math.abs(ay + (by - ay) * p - y) < 1e-6,
          `level at ${elapsed}`,
        );
      });
      assert.ok(Math.abs(pose.radii[0] - 12 * (1 - p)) < 1e-9, `corner at ${elapsed}`);
    }
  }
  assert.deepEqual(container.containerPose(leg, card, page, 0).box, card.box);
  assert.deepEqual(container.containerPose(leg, card, page, full).box, page.box);
  /* The tone too, between two computed colours; one the browser would not print stays at its end. */
  assert.equal(container.colourAt('rgb(0, 0, 0)', 'rgba(255, 255, 255, 0.5)', 0.5), 'rgba(128, 128, 128, 0.75)');
  assert.equal(container.colourAt('rgb(1, 2, 3)', 'rgb(1, 2, 3)', 0.3), 'rgb(1, 2, 3)');
  assert.equal(container.colourAt('color(display-p3 1 0 0)', 'rgb(0, 0, 0)', 0.2), 'color(display-p3 1 0 0)');
  /* The turned leg starts exactly there: its own first pose is the pose it was turned at. */
  const elapsed = 120;
  const now = container.containerPose(leg, card, page, elapsed);
  const turned = container.turnContainer(leg, elapsed, full);
  assert.deepEqual(container.containerPose(turned, now, card, 0), now);
});

test('a shared cover morph stays isotropic and covers every edge of its clipping box at every sample', () => {
  const cases = [
    {
      ratio: 16 / 9,
      from: { left: 0, top: 0, width: 308, height: 231 },
      to: { left: 0, top: 0, width: 308, height: 173 },
      aY: 0.5,
      bY: 0.5,
    },
    {
      ratio: 3 / 4,
      from: { left: 0, top: 0, width: 308, height: 231 },
      to: { left: 0, top: 0, width: 308, height: 411 },
      aY: 0.5,
      bY: 0.5,
    },
    {
      ratio: 1,
      from: { left: 0, top: 0, width: 240, height: 180 },
      to: { left: 0, top: 0, width: 308, height: 308 },
      aY: 0.5,
      bY: 0.5,
    },
    {
      ratio: 0.3,
      from: { left: 0, top: 0, width: 308, height: 231 },
      to: { left: 0, top: 0, width: 308, height: 462 },
      aY: 0.5,
      bY: 0,
    },
  ];
  for (const { ratio, from, to, aY, bY } of cases) {
    const a = container.coverImageRect(from.width, from.height, ratio, aY);
    const b = container.coverImageRect(to.width, to.height, ratio, bY);
    assert.ok(Math.abs(a.width / a.height - ratio) < 1e-9, 'start is isotropic');
    assert.ok(Math.abs(b.width / b.height - ratio) < 1e-9, 'end is isotropic');
    if (bY === 0) assert.equal(b.top, 0, 'top-aligned tall card anchors at 0');
    for (let p = 0; p <= 1.0001; p += 0.05) {
      const u = Math.min(1, p);
      const box = container.boxAt(from, to, u);
      const img = container.boxAt(a, b, u);
      assert.ok(Math.abs(img.width / img.height - ratio) < 1e-9, `ratio held at ${u}`);
      assert.ok(img.left <= 1e-6, `covers left at ${u}`);
      assert.ok(img.top <= 1e-6, `covers top at ${u}`);
      assert.ok(img.left + img.width >= box.width - 1e-6, `covers right at ${u}`);
      assert.ok(img.top + img.height >= box.height - 1e-6, `covers bottom at ${u}`);
    }
  }
});

test('shared content alignment keeps the slot locked onto the flying picture and clears the header at every sample', () => {
  const page = { left: 312, top: 116, width: 1096, height: 784 };
  const slot0 = { left: 312, top: 244, width: 262, height: 147 };
  const inOffset = { x: slot0.left - page.left, y: slot0.top - page.top };
  const cards = [
    { left: 312, top: 336, width: 262, height: 250 },
    { left: 590, top: 336, width: 262, height: 250 },
    { left: 1146, top: 580, width: 262, height: 250 },
    { left: 590, top: 96, width: 262, height: 250 },
  ];
  for (const card of cards) {
    const cover = { left: card.left, top: card.top, width: card.width, height: 196 };
    const outOffset = { x: cover.left - card.left, y: cover.top - card.top };
    const outA = container.sharedContentShift(card, cover, outOffset);
    const outB = container.sharedContentShift(page, slot0, outOffset);
    const inA = container.sharedContentShift(card, cover, inOffset);
    const inB = container.sharedContentShift(page, slot0, inOffset);
    assert.deepEqual(outA, { x: 0, y: 0 }, 'outgoing starts aligned at rest');
    assert.deepEqual(inB, { x: 0, y: 0 }, 'incoming ends aligned at rest');
    for (let p = 0; p <= 1.0001; p += 0.1) {
      const u = Math.min(1, p);
      const box = container.boxAt(card, page, u);
      const shared = container.boxAt(cover, slot0, u);
      const outShift = {
        x: container.lerp(outA.x, outB.x, u),
        y: container.lerp(outA.y, outB.y, u),
      };
      const inShift = { x: container.lerp(inA.x, inB.x, u), y: container.lerp(inA.y, inB.y, u) };
      const exactIn = container.sharedContentShift(box, shared, inOffset);
      assert.ok(
        Math.abs(inShift.x - exactIn.x) < 1e-9 && Math.abs(inShift.y - exactIn.y) < 1e-9,
        `affine inShift at ${u}`,
      );
      /* Incoming slot #0 sits at `box + inOffset + inShift`, matching the flying picture exactly. */
      assert.ok(Math.abs(box.left + inOffset.x + inShift.x - shared.left) < 1e-9, `slot x at ${u}`);
      assert.ok(Math.abs(box.top + inOffset.y + inShift.y - shared.top) < 1e-9, `slot y at ${u}`);
      /* Outgoing cover slot sits at `box + outOffset + outShift`, matching the flying picture too. */
      assert.ok(Math.abs(box.left + outOffset.x + outShift.x - shared.left) < 1e-9, `out x at ${u}`);
      assert.ok(Math.abs(box.top + outOffset.y + outShift.y - shared.top) < 1e-9, `out y at ${u}`);
    }
  }
});

test('forum list always requests summary=1 and renders taggroup counts in teasers', async () => {
  const summaryShare = model.postOf(
    wirePost({
      id: 55,
      excerpt: '',
      category: 'taggroups',
      content_summary: true,
      content: {
        type: 'taggroups',
        description: '推荐合集',
        tag_group_count: 2,
        block_group_count: 3,
      },
    }),
  );
  assert.equal(summaryShare.summary, true);
  assert.equal(summaryShare.shared_groups, null);
  assert.deepEqual(summaryShare.shared_group_counts, { tagGroups: 2, blockGroups: 3 });
  assert.equal(text.forumTeaser(summaryShare), '推荐合集 · 分享了 2 个标签组、3 个屏蔽组');

  // Sends summary=1 directly with no legacy retry.
  calls.length = 0;
  respond = () =>
    Response.json({
      posts: [wirePost({ id: 55, content_summary: true, content: { type: 'discussion', html: '' } })],
      total: 1,
      page: 1,
      total_pages: 1,
    });
  const slim = await forum.getForumPosts({ page: 1 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.searchParams.get('summary'), '1');
  assert.equal(slim.posts[0].summary, true);

  // 400 validation errors propagate directly without a fallback retry.
  calls.length = 0;
  respond = () => Response.json({ error: { code: 'BAD_REQUEST', message: '搜索词过长' } }, { status: 400 });
  await assert.rejects(() => forum.getForumPosts({ page: 1, search: 'x'.repeat(200) }));
  assert.equal(calls.length, 1);
});

test('truncated summary rows strip unclosed BBCode tags, trailing partial tags and split entities', () => {
  const truncatedPost = model.postOf(
    wirePost({
      id: 56,
      excerpt: '',
      content_summary: true,
      content: {
        type: 'discussion',
        html: '[p][center][b]欢迎来到小马&amp;同人论坛[quote="alice"]这段引用被截断没有闭合',
      },
    }),
  );
  assert.equal(truncatedPost.summary, true);
  assert.equal(text.forumTeaser(truncatedPost), '欢迎来到小马&同人论坛');

  const splitTail = model.postOf(
    wirePost({
      id: 57,
      excerpt: '',
      content_summary: true,
      content: {
        type: 'discussion',
        html: '[p]长文开头[img]/api/v1/media/abcdef012345',
      },
    }),
  );
  assert.equal(text.forumTeaser(splitTail), '长文开头');

  const partialTagAndEntity = model.postOf(
    wirePost({
      id: 58,
      excerpt: '',
      content_summary: true,
      content: {
        type: 'discussion',
        html: '[p]测试正文 A &amp',
      },
    }),
  );
  assert.equal(text.forumTeaser(partialTagAndEntity), '测试正文 A');

  const partialTagOnly = model.postOf(
    wirePost({
      id: 59,
      excerpt: '',
      content_summary: true,
      content: {
        type: 'discussion',
        html: '[p]链接测试[url=https://example.test/very-long',
      },
    }),
  );
  assert.equal(text.forumTeaser(partialTagOnly), '链接测试');

  const literalBracket = model.postOf(
    wirePost({
      id: 60,
      excerpt: '',
      content_summary: true,
      content: {
        type: 'discussion',
        html: '[p][原创] 作品分享',
      },
    }),
  );
  assert.equal(text.forumTeaser(literalBracket), '[原创] 作品分享');
});

test('edit page ignores summary previews and waits for the full forumThread payload', () => {
  const summaryPreview = model.postOf(
    wirePost({
      id: 77,
      user_id: 3,
      content_summary: true,
      content: { type: 'discussion', html: '' },
    }),
  );
  const fullPost = model.postOf(
    wirePost({
      id: 77,
      user_id: 3,
      content: { type: 'discussion', html: '[p]完整正文内容[/p]' },
    }),
  );

  const makePage = (cachedPreview, readData) => {
    const hooks = createReactHarness();
    const { default: EditForumPostPage } = loadTsModule('app/forum/[id]/edit/page.tsx', {
      fallbackProxy: true,
      overrides: {
        ...hooks.dependencies,
        '@/components/Button': { default: 'Button' },
        '@/components/EmptyState': { default: 'EmptyState' },
        '@/components/ErrorRetry': { default: 'ErrorRetry' },
        '@/components/PageBack': { default: 'PageBack' },
        '@/components/PageHeader': { default: 'PageHeader' },
        '@/components/SignInRequired': { default: 'SignInRequired' },
        '@/components/forum/ComposerSkeleton': { default: 'ComposerSkeleton' },
        '@/components/forum/PostComposer': { default: 'PostComposer' },
        '@/lib/api/errors': {
          apiErrorMessage: () => 'err',
          isNotFound: () => false,
          isRetryable: () => true,
        },
        '@/lib/backNavigation': { useBackOrParent: () => () => {} },
        '@/lib/useDocumentTitle': { useDocumentTitle: () => {} },
        '@/lib/forumCache': { patchListedPost: () => {}, patchThreadPage: () => {} },
        '@/lib/forumTransition': {
          readForumPreview: () => cachedPreview,
          rememberForumPreview: () => {},
        },
        '@/lib/hooks': {
          useEscapeBack: () => {},
          useSession: () => ({ user: { id: 3 }, token: 'T', ready: true }),
        },
        '@/lib/resource': {
          useResource: () => ({ data: readData, error: undefined, refresh: () => {} }),
          SKIP: Symbol('SKIP'),
        },
        '@/lib/resources': { forumThread: { invalidate: () => {} } },
      },
    });
    const params = Object.assign(Promise.resolve({ id: '77' }), { status: 'fulfilled', value: { id: '77' } });
    return hooks.render(() => EditForumPostPage({ params }));
  };

  // While full thread is still loading, a summary preview MUST NOT open PostComposer.
  const waitingTree = makePage(summaryPreview, undefined);
  assert.equal(byType(waitingTree, 'PostComposer'), undefined);
  assert.ok(byType(waitingTree, 'ComposerSkeleton'));

  // Once the full thread arrives, PostComposer mounts with the full non-summary post.
  const loadedTree = makePage(summaryPreview, { post: fullPost });
  const composer = byType(loadedTree, 'PostComposer');
  assert.ok(composer);
  assert.equal(composer.props.post.content, '[p]完整正文内容[/p]');
  assert.equal(composer.props.post.summary, undefined);

  // A non-summary cached preview (e.g. visited thread first) still opens immediately.
  const immediateTree = makePage(fullPost, undefined);
  const immediateComposer = byType(immediateTree, 'PostComposer');
  assert.ok(immediateComposer);
  assert.equal(immediateComposer.props.post.content, '[p]完整正文内容[/p]');
});

test('rememberForumOrigin ignores summary list previews for cache while arming cold-open container hold', () => {
  const expected = [];
  let warmedCrossFade = 0;
  const row = { getBoundingClientRect: () => ({ left: 10, top: 20, width: 600, height: 100 }) };
  const transition = loadTsModule('lib/forumTransition.ts', {
    fallbackProxy: true,
    overrides: {
      '@/lib/appScroller': { heroOwnsScreen: () => false },
      '@/lib/appearance': { motionTier: () => 'standard' },
      '@/lib/pageTransit': { expectRouteContainer: (pathname) => expected.push(pathname) },
      '@/lib/routeCrossFade': { warmRouteCrossFade: () => (warmedCrossFade += 1) },
      '@/lib/forumTransitionPlay': { forumReturnInFlight: () => false },
    },
    globals: { performance: { now: () => 1000 } },
  });
  const summaryPost = model.postOf(
    wirePost({
      id: 88,
      content_summary: true,
      content: { type: 'discussion', html: '[p]摘要[/p]' },
    }),
  );
  const fullPost = model.postOf(
    wirePost({
      id: 88,
      content_summary: false,
      content: { type: 'discussion', html: '[p]完整正文[/p]' },
    }),
  );

  transition.rememberForumOrigin(88, row, summaryPost);
  assert.equal(transition.readForumPreview(88), null, 'summary row is not stored as a complete preview');
  assert.deepEqual(
    expected,
    ['/forum/88'],
    'cold summary click still arms route container hold so the thread flies once full payload arrives',
  );
  assert.ok(warmedCrossFade >= 1, 'rememberForumOrigin warms route cross-fade playback alongside container playback');

  expected.length = 0;
  transition.rememberForumOrigin(88, row, fullPost);
  assert.equal(transition.readForumPreview(88)?.content, '[p]完整正文[/p]');
  assert.deepEqual(expected, ['/forum/88'], 'complete post arms route container transform');

  transition.rememberForumOrigin(88, row, summaryPost);
  assert.equal(
    transition.readForumPreview(88)?.content,
    '[p]完整正文[/p]',
    'summary click never downgrades a cached full preview',
  );
});

test('forum container transforms return to the originating pathname and per-comment rowKey', () => {
  const expected = [];
  let now = 1000;
  const location = { pathname: '/user/7' };
  const fakeWindow = { innerHeight: 900, location };
  const makeRow = (rowKey) => ({
    getAttribute: (name) => (name === 'data-forum-row' ? rowKey : null),
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 600, height: 100 }),
  });
  const card = { getBoundingClientRect: () => ({ left: 10, top: 80, width: 600, height: 400 }) };
  const transition = loadTsModule('lib/forumTransition.ts', {
    fallbackProxy: true,
    overrides: {
      '@/lib/appScroller': { heroOwnsScreen: () => false },
      '@/lib/appearance': { motionTier: () => 'standard' },
      '@/lib/pageTransit': { expectRouteContainer: (pathname) => expected.push(pathname) },
      '@/lib/routeCrossFade': { warmRouteCrossFade: () => {} },
      '@/lib/forumTransitionPlay': { forumReturnInFlight: () => false },
    },
    globals: { performance: { now: () => now }, window: fakeWindow },
  });
  const fullPost = model.postOf(
    wirePost({
      id: 42,
      content_summary: false,
      content: { type: 'discussion', html: '[p]正文[/p]' },
    }),
  );

  // Profile comment row keys by comment id so multiple comments on one post never collide.
  transition.rememberForumOrigin(42, makeRow('comment:101'), fullPost);
  assert.deepEqual(expected, ['/forum/42']);
  const origin = transition.readForumOrigin(42);
  assert.equal(origin?.rowKey, 'comment:101');
  assert.equal(origin?.fromPath, '/user/7');

  // Leaving the thread arms return to /user/7 with the exact pressed comment rowKey.
  expected.length = 0;
  location.pathname = '/forum/42';
  transition.rememberForumReturn(42, card);
  assert.deepEqual(expected, ['/user/7']);
  const ret = transition.readForumReturn();
  assert.equal(ret?.rowKey, 'comment:101');
  assert.equal(ret?.fromPath, '/user/7');

  // Return focus only applies on the originating pathname, not an unrelated destination.
  location.pathname = '/';
  assert.equal(transition.readForumLeft(), null);
  location.pathname = '/user/7';
  assert.equal(transition.readForumLeft(), 'comment:101');

  // Direct visit with no recorded press still defaults return to the home forum list.
  expected.length = 0;
  location.pathname = '/forum/99';
  transition.rememberForumReturn(99, card);
  assert.deepEqual(expected, ['/']);
  assert.equal(transition.readForumReturn()?.rowKey, '99');
  location.pathname = '/';
  assert.equal(transition.readForumLeft(), '99');

  // Profile post row also records /user/7, arms cold-open container hold, and returns cleanly.
  expected.length = 0;
  location.pathname = '/user/7';
  transition.rememberForumOrigin(55, makeRow('55'), undefined);
  assert.deepEqual(expected, ['/forum/55'], 'cold profile post press arms opening container hold');
  expected.length = 0;
  location.pathname = '/forum/55';
  transition.rememberForumReturn(55, card);
  assert.deepEqual(expected, ['/user/7'], 'cold open still returns with container transform to /user/7');
  assert.equal(transition.readForumReturn()?.rowKey, '55');
  location.pathname = '/user/7';
  assert.equal(transition.readForumLeft(), '55');

  // Stale entries expire after TTL.
  now += 4000;
  assert.equal(transition.readForumLeft(), null);
  assert.equal(transition.readForumReturn(), null);
});

test('detailTransit disambiguates duplicate image-comment rows and focuses the row link over rich-text links', () => {
  const makeLink = (label) => ({ label });
  const makeRow = (id, ownLink, nestedLink, activePane = true) => ({
    id,
    isConnected: true,
    getClientRects: () => [{ width: 600, height: 100 }],
    closest: (selector) =>
      selector === '[data-tab-pane]'
        ? { hasAttribute: (attr) => attr === 'data-tab-pane-active' && activePane, parentElement: null }
        : null,
    matches: () => false,
    querySelector: (selector) => {
      if (selector === ':scope > a[href]') return ownLink;
      if (selector === 'a[href]') return nestedLink;
      return null;
    },
  });
  const firstOwn = makeLink('first-own');
  const secondOwn = makeLink('second-own');
  const richTextLink = makeLink('rich-text');
  const row1 = makeRow('777', firstOwn, richTextLink, true);
  const row2 = makeRow('777', secondOwn, richTextLink, true);

  const transit = loadTsModule('lib/detailTransit.ts', {
    fallbackProxy: true,
    overrides: {
      '@/lib/appearance': { motionTier: () => 'standard', MOTION_SPEED_SCALE: { slow: 1.4 } },
      '@/lib/hero/runtime': {
        getImageHeroRuntime: () => ({ phase: 'gallery-idle' }),
        isImageHeroTransitionRunning: () => false,
      },
      '@/lib/motionTokens': { TRAVEL_PX: { small: 8, standard: 16 } },
      '@/lib/spring': { SPRING_MS: { defaultEffects: 200 } },
      '@/lib/springTiming': { springTiming: () => ({}), surfaceArrival: () => ({}) },
      '@/lib/pageSnapshot': { captureVisualClone: () => null, restoreSnapshotScroll: () => {} },
    },
    globals: {
      CSS: { escape: (value) => String(value) },
      performance: { now: () => 1000 },
      document: {
        querySelectorAll: () => [row1, row2],
      },
    },
  });

  // Pressing the second comment on image 777 pins row2 over row1 and resolves its own link.
  transit.rememberDetailOrigin(777, row2);
  assert.equal(transit.findDetailOriginRow(777), row2);
  assert.equal(transit.findDetailOriginLink(777), secondOwn);

  // Once row2 disconnects, lookup falls back to the remaining connected visible row.
  row2.isConnected = false;
  assert.equal(transit.findDetailOriginRow(777), row1);
  assert.equal(transit.findDetailOriginLink(777), firstOwn);
});

test('forumTransition carries replyId for direct comment opens/returns and honors allowFly: false', () => {
  const expected = [];
  const now = 2000;
  const location = { pathname: '/user/7' };
  const transition = loadTsModule('lib/forumTransition.ts', {
    fallbackProxy: true,
    overrides: {
      react: { useLayoutEffect: () => {} },
      '@/lib/appScroller': { heroOwnsScreen: () => false },
      '@/lib/appearance': { motionTier: () => 'standard' },
      '@/lib/pageTransit': { expectRouteContainer: (pathname) => expected.push(pathname) },
      '@/lib/routeCrossFade': { warmRouteCrossFade: () => {} },
      '@/lib/forumTransitionPlay': { forumReturnInFlight: () => false },
    },
    globals: {
      performance: { now: () => now },
      window: { innerHeight: 900, location },
    },
  });
  const makeRow = (marker) => ({
    getAttribute: (name) => (name === 'data-forum-row' ? marker : null),
    getBoundingClientRect: () => ({ left: 20, top: 200, width: 700, height: 96 }),
  });
  const onScreen = { getBoundingClientRect: () => ({ left: 20, top: 120, width: 700, height: 140 }) };
  const offScreen = { getBoundingClientRect: () => ({ left: 20, top: -400, width: 700, height: 140 }) };

  // Warm page-1 reply open records replyId and arms the container transform.
  transition.rememberForumOrigin(42, makeRow('comment:102'), { id: 42, summary: false }, { replyId: 102 });
  assert.deepEqual(expected, ['/forum/42']);
  assert.equal(transition.readForumOrigin(42)?.replyId, 102);

  // Detach order: post card fallback runs first, then visible reply overwrites returning with replyId.
  expected.length = 0;
  location.pathname = '/forum/42';
  transition.rememberForumReturn(42, onScreen);
  transition.rememberForumReturn(42, onScreen, { replyId: 102 });
  assert.equal(transition.readForumReturn()?.replyId, 102);
  assert.equal(transition.readForumReturn()?.rowKey, 'comment:102');

  // If the reader scrolled back up to the post card and the reply is off-screen, post card fallback stays.
  transition.clearForumReturn();
  transition.rememberForumReturn(42, onScreen);
  transition.rememberForumReturn(42, offScreen, { replyId: 102 });
  assert.equal(transition.readForumReturn()?.replyId, undefined);
  assert.equal(transition.readForumReturn()?.rowKey, 'comment:102');

  // Multi-page reply not on page 1: allowFly: false skips opening transform even with cached post preview,
  // while still recording openedFrom so returning from the located page flies back to comment:305.
  expected.length = 0;
  location.pathname = '/user/7';
  transition.rememberForumOrigin(42, makeRow('comment:305'), undefined, { replyId: 305, allowFly: false });
  assert.deepEqual(expected, []);
  assert.equal(transition.readForumOrigin(42), null);
  location.pathname = '/forum/42';
  transition.rememberForumReturn(42, onScreen, { replyId: 305 });
  assert.deepEqual(expected, ['/user/7']);
  assert.equal(transition.readForumReturn()?.replyId, 305);
  assert.equal(transition.readForumReturn()?.rowKey, 'comment:305');
});

test('findForumReplyPage binary-searches comment pages without re-reading the post', async () => {
  const pages = new Map([
    [1, [10, 12, 14]],
    [2, [20, 22, 24]],
    [3, [30, 32, 34]],
    [4, [40, 42, 44]],
    [5, [50, 52, 54]],
    [6, [60, 62, 64]],
    [7, [70, 72, 74]],
  ]);
  const pageReads = [];
  const readPage = async (_postId, page) => {
    pageReads.push(page);
    return {
      comments: (pages.get(page) ?? []).map((id) => ({ id })),
      total: 21,
      totalPages: 7,
      page,
    };
  };

  // Locates id 52 on page 5 via binary search (<= 3 reads, never re-reading page 1).
  const found = await forum.findForumReplyPage(
    '42',
    52,
    { page: 1, total_pages: 7, comments: pages.get(1).map((id) => ({ id })) },
    undefined,
    readPage,
  );
  assert.equal(found?.page, 5);
  assert.ok(pageReads.length <= 3, `expected O(log n) reads, got ${pageReads.join(',')}`);
  assert.ok(!pageReads.includes(1), 'never re-reads the already loaded page');

  // Deleted id inside page 1's range stops immediately with 0 reads.
  pageReads.length = 0;
  const missingLocal = await forum.findForumReplyPage(
    '42',
    11,
    { page: 1, total_pages: 7, comments: pages.get(1).map((id) => ({ id })) },
    undefined,
    readPage,
  );
  assert.equal(missingLocal, null);
  assert.deepEqual(pageReads, []);

  // Deleted id inside another page's range stops cleanly once that page is checked.
  pageReads.length = 0;
  const missingRemote = await forum.findForumReplyPage(
    '42',
    41,
    { page: 1, total_pages: 7, comments: pages.get(1).map((id) => ({ id })) },
    undefined,
    readPage,
  );
  assert.equal(missingRemote, null);
  assert.ok(pageReads.length <= 3);

  // Empty current page (e.g. mid page emptied) does not break prematurely when mid hits current.page.
  pageReads.length = 0;
  const fromEmptyMid = await forum.findForumReplyPage(
    '42',
    32,
    { page: 2, total_pages: 3, comments: [] },
    undefined,
    async (_postId, page) => {
      pageReads.push(page);
      return { comments: (pages.get(page) ?? []).map((id) => ({ id })), total: 9, totalPages: 3, page };
    },
  );
  assert.equal(fromEmptyMid?.page, 3, 'nudges past an empty checked midpoint instead of stopping early');

  // Single-comment descending last page still locates earlier pages without misclassifying order.
  const descPages = new Map([
    [1, [74, 72, 70]],
    [2, [54, 52, 50]],
    [3, [10]],
  ]);
  const fromSingleDesc = await forum.findForumReplyPage(
    '42',
    72,
    { page: 3, total_pages: 3, comments: [{ id: 10 }] },
    undefined,
    async (_postId, page) => ({
      comments: (descPages.get(page) ?? []).map((id) => ({ id })),
      total: 7,
      totalPages: 3,
      page,
    }),
  );
  assert.equal(fromSingleDesc?.page, 1, 'infers descending order across a 1-comment page');

  // Growing total_pages expands the upper search bound when new replies pushed the target further.
  const grown = await forum.findForumReplyPage(
    '42',
    72,
    { page: 1, total_pages: 5, comments: pages.get(1).map((id) => ({ id })) },
    undefined,
    readPage,
  );
  assert.equal(grown?.page, 7, 'expands upper bound when totalPages grows beyond cached page 1');

  // Respects an already-aborted signal.
  const controller = new AbortController();
  controller.abort();
  pageReads.length = 0;
  const aborted = await forum.findForumReplyPage(
    '42',
    72,
    { page: 1, total_pages: 7, comments: pages.get(1).map((id) => ({ id })) },
    controller.signal,
    readPage,
  );
  assert.equal(aborted, null);
  assert.deepEqual(pageReads, []);
});

test('rememberForumOrigin with allowFly: false still warms forumTransitionPlay for cold mobile swipe-back', async () => {
  const playCalls = [];
  const expected = [];
  const location = { pathname: '/user/7' };
  const scroller = { getBoundingClientRect: () => ({ top: 64, bottom: 844 }) };
  const transition = loadTsModule('lib/forumTransition.ts', {
    fallbackProxy: true,
    overrides: {
      react: { useLayoutEffect: () => {} },
      '@/lib/appScroller': {
        heroOwnsScreen: () => false,
        getAppScroller: () => scroller,
      },
      '@/lib/appearance': { motionTier: () => 'standard' },
      '@/lib/pageTransit': { expectRouteContainer: (pathname) => expected.push(pathname) },
      '@/lib/routeCrossFade': { warmRouteCrossFade: () => {} },
      '@/lib/forumTransitionPlay': {
        forumReturnInFlight: () => false,
        playForumReturn: (row, origin) => {
          playCalls.push({ row, origin });
          return () => {};
        },
      },
    },
    globals: {
      performance: { now: () => 2000 },
      window: { innerHeight: 844, location },
    },
  });
  const row = {
    getAttribute: (name) => (name === 'data-forum-row' ? 'comment:305' : null),
    getBoundingClientRect: () => ({ left: 16, top: 200, width: 358, height: 96 }),
  };

  // Cold mobile tap skips opening fly (allowFly: false) and has no hover warmup.
  transition.rememberForumOrigin(42, row, undefined, { replyId: 305, allowFly: false });
  assert.equal(transition.readForumOrigin(42), null);
  assert.deepEqual(expected, []);

  // Let the dynamic import started during rememberForumOrigin resolve while the user reads the thread.
  await Promise.resolve();
  await Promise.resolve();

  // An element tucked completely behind the 64px top app bar (bottom: 48 <= scroller.top: 64) is off-screen.
  location.pathname = '/forum/42';
  const tuckedBehindAppBar = { getBoundingClientRect: () => ({ left: 16, top: -60, width: 358, height: 108 }) };
  transition.rememberForumReturn(42, tuckedBehindAppBar, { replyId: 305 });
  assert.equal(transition.readForumReturn(), null, 'reply hidden under the app bar must not arm return');

  // Visible reply arms the return and plays immediately on the returning list frame.
  const visibleReply = { getBoundingClientRect: () => ({ left: 16, top: 220, width: 358, height: 120 }) };
  transition.rememberForumReturn(42, visibleReply, { replyId: 305 });
  const ret = transition.readForumReturn();
  assert.equal(ret?.replyId, 305);
  assert.equal(ret?.rowKey, 'comment:305');
  assert.deepEqual(expected, ['/user/7']);

  location.pathname = '/user/7';
  transition.playForumReturn(row, ret);
  assert.equal(playCalls.length, 1, 'cold mobile allowFly: false tap must have play loaded for swipe-back');
  assert.equal(playCalls[0].origin.replyId, 305);
});

test('playForumContainerTransform joins an in-flight chunk import and skips expired hold snapshots', async () => {
  const opened = [];
  let cleaned = 0;
  const transition = loadTsModule('lib/forumTransition.ts', {
    fallbackProxy: true,
    overrides: {
      react: { useLayoutEffect: () => {} },
      '@/lib/appScroller': { heroOwnsScreen: () => false },
      '@/lib/appearance': { motionTier: () => 'standard' },
      '@/lib/pageTransit': { expectRouteContainer: () => {} },
      '@/lib/routeCrossFade': { warmRouteCrossFade: () => {} },
      '@/lib/forumTransitionPlay': {
        forumReturnInFlight: () => false,
        playForumContainerTransform: (card, origin) => {
          opened.push({ card, origin });
          return () => {
            cleaned += 1;
          };
        },
      },
    },
    globals: { performance: { now: () => 2000 } },
  });

  const card = { isConnected: true };
  const origin = { id: '42', rowKey: '42', left: 0, top: 0, width: 600, height: 100, at: 2000 };
  const stop = transition.playForumContainerTransform(card, origin);
  assert.equal(opened.length, 0, 'awaits dynamic playback module before invoking');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(opened.length, 1, 'starts opening transform as soon as playback chunk resolves');
  stop();
  assert.equal(cleaned, 1, 'cleanup tears down deferred playback cleanly');

  // Verify playForumContainerTransform stands down when the route hold already timed out into ThreadLoading.
  const flew = [];
  let revealed = 0;
  const rafs = [];
  const rowCopy = {
    getBoundingClientRect: () => ({ left: 10, top: 100, width: 600, height: 100 }),
    cloneNode: () => ({}),
  };
  const expiredFrame = {
    hasAttribute: (name) => name === 'data-container-hold-expired',
  };
  const playMod = loadTsModule('lib/forumTransitionPlay.ts', {
    fallbackProxy: true,
    overrides: {
      '@/lib/pageSnapshot': { captureVisualClone: () => ({ node: {} }) },
      '@/lib/forumContainer': {
        FORUM_FADE: { open: {}, back: {} },
        visibleBox: (box) => box,
      },
      '@/lib/containerTransformPlay': {
        hide: (_el, _prop, list) => list.push('hidden'),
        rectOf: () => ({ left: 10, top: 100, width: 600, height: 320 }),
        reveal: (list) => {
          revealed += list.length;
          list.length = 0;
        },
        surfaceOf: (_el, box) => ({ box }),
      },
      '@/lib/routeContainerPlay': {
        claimable: () => null,
        crossFadeLayer: () => ({
          firstElementChild: expiredFrame,
          querySelector: () => rowCopy,
        }),
        dismissFlight: () => {},
        flightOn: () => null,
        flyOnRoute: (run) => {
          flew.push(run);
          return {};
        },
        inShownPanes: () => true,
        release: () => {},
        routePlayable: () => true,
        turnFlight: () => false,
      },
    },
    globals: {
      CSS: { escape: (value) => String(value) },
      getComputedStyle: () => ({ opacity: '1' }),
      requestAnimationFrame: (fn) => {
        rafs.push(fn);
        return rafs.length;
      },
      cancelAnimationFrame: () => {},
    },
  });

  playMod.playForumContainerTransform({}, origin);
  assert.equal(rafs.length, 1);
  rafs[0]();
  assert.equal(flew.length, 0, 'must not launch a headless container transform once hold expired into loading');
  assert.equal(revealed, 1, 'restores hidden card opacity immediately when standing down');
});

test('useHashEntityId keeps the active pathname hash across async popstate until unmount', () => {
  const listeners = new Map();
  const fakeWindow = {
    location: { pathname: '/forum/42', hash: '#reply-301' },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn();
    },
  };

  let nextId = 1;
  let currentId = '';
  let subscribedCleanup = null;
  let storeNotifies = 0;
  let latestSnapshot = null;
  const hooks = loadTsModule('lib/hooks.ts', {
    fallbackProxy: true,
    overrides: {
      react: {
        useId: () => currentId,
        useCallback: (fn) => fn,
        useEffect: () => {},
        useMemo: (fn) => fn(),
        useRef: (v) => ({ current: v }),
        useState: (v) => [v, () => {}],
        useSyncExternalStore(subscribe, getSnapshot) {
          if (!subscribedCleanup) {
            subscribedCleanup = subscribe(() => {
              storeNotifies += 1;
              latestSnapshot = getSnapshot();
            });
          }
          latestSnapshot = getSnapshot();
          return latestSnapshot;
        },
      },
      '@/lib/constants': { LS_KEYS: {}, MEDIA: {} },
      '@/lib/hero/runtime': { getImageHeroRuntime: () => ({ phase: 'gallery-idle' }), interruptImageHero: () => {} },
    },
    globals: { window: fakeWindow },
  });

  // Mount on /forum/42#reply-301.
  currentId = `inst-${nextId++}`;
  assert.equal(hooks.useHashEntityId('reply-', '/forum/42'), 301);

  // Swipe back updates window.location to /user/7 before Next.js unmounts /forum/42:
  // neither the subscription nor an incidental re-render may drop targetReplyId before unmount.
  fakeWindow.location.pathname = '/user/7';
  fakeWindow.location.hash = '';
  fakeWindow.dispatch('popstate');
  assert.equal(storeNotifies, 0, 'cross-route popstate does not re-render outgoing thread before unmount');
  assert.equal(hooks.useHashEntityId('reply-', '/forum/42'), 301);

  // Same-route hash clearing on an explicit page turn still clears immediately.
  fakeWindow.location.pathname = '/forum/42';
  fakeWindow.location.hash = '';
  fakeWindow.dispatch('hashchange');
  assert.equal(storeNotifies, 1);
  assert.equal(latestSnapshot, null);

  // Unmount deletes per-instance state so a fresh mount on /forum/42 without hash never reads stale state.
  subscribedCleanup();
  subscribedCleanup = null;
  currentId = `inst-${nextId++}`;
  fakeWindow.location.pathname = '/user/7';
  fakeWindow.location.hash = '';
  assert.equal(hooks.useHashEntityId('reply-', '/forum/42'), null);
  subscribedCleanup?.();
});

test('revealCloneImage strips data-loading and pageTransit tracks active container hold budget', () => {
  const attrs = new Map([['data-loading', '']]);
  const shimmer = {
    getAttribute: (name) => (name === 'aria-hidden' ? 'true' : null),
    style: { transition: '', opacity: '1' },
  };
  class FakeElement {}
  Object.setPrototypeOf(shimmer, FakeElement.prototype);
  const img = {
    removeAttribute: (name) => attrs.delete(name),
    style: { transition: '', opacity: '0', visibility: 'hidden' },
    previousElementSibling: shimmer,
  };
  const snapshot = loadTsModule('lib/pageSnapshot.ts', {
    globals: { HTMLElement: FakeElement },
  });
  snapshot.revealCloneImage(img);
  assert.equal(attrs.has('data-loading'), false, 'decoded rich-text clone must shed data-loading 16rem box');
  assert.equal(img.style.opacity, '1');
  assert.equal(img.style.visibility, 'visible');
  assert.equal(shimmer.style.opacity, '0');

  let now = 1000;
  const transit = loadTsModule('lib/pageTransit.ts', {
    overrides: { '@/lib/appScroller': { getAppScroller: () => null } },
    globals: { performance: { now: () => now } },
  });
  assert.equal(transit.hasRouteContainerExpectation('/forum/42'), false);
  transit.expectRouteContainer('/forum/42', 500);
  assert.equal(transit.hasRouteContainerExpectation('/forum/42'), true, 'peeks without consuming expectation');
  assert.equal(transit.takeRouteContainerExpectation('/forum/42'), true, 'still consumes once');
  assert.equal(transit.hasRouteContainerExpectation('/forum/42'), false);

  assert.equal(transit.containerHoldRemainingMs(), 0);
  transit.setContainerHoldUntil(1600);
  assert.equal(transit.containerHoldRemainingMs(), 600);
  now = 1420;
  assert.equal(transit.containerHoldRemainingMs(), 180);
  now = 1700;
  assert.equal(transit.containerHoldRemainingMs(), 0);
  transit.setContainerHoldUntil(0);
  assert.equal(transit.containerHoldRemainingMs(), 0);
});

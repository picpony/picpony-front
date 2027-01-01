/**
 * /messages without a browser: what a message's text is (plain text, links, emoji, the original
 * front end's BBCode), the composer's value and undo, the share-card wire format, the thread's
 * arithmetic (merging pages, read receipts, outgoing messages, the tab a visit opens on) and the
 * inbox adapters' strict reads.
 */
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { readRepoFile } from '../helpers/env.mjs';
import { createReactHarness, findElement, loadTsModule } from '../helpers/vmLoader.mjs';

requireTypeStripping('messages.test');

const originalFetch = globalThis.fetch;
const originalWindow = globalThis.window;
globalThis.window = { __picponyRoutePolicy: { api: 'direct' } };

const text = await import('@/app/messages/messageText');
const sanitized = await import('@/lib/sanitizedText');
const composer = await import('@/app/messages/composerModel');
const model = await import('@/app/messages/threadModel');
const messaging = await import('@/lib/api/messages');
const { ApiError } = await import('@/lib/api/errors');
const { PONY_EMOJI } = await import('@/lib/generated/emoji');

let respond;
let calls;
beforeEach(() => {
  calls = [];
  respond = () => Response.json({});
  globalThis.fetch = async (url, init = {}) => {
    const request = { url: new URL(String(url), 'https://app.invalid'), init };
    calls.push(request);
    return respond(request);
  };
});
after(() => {
  globalThis.fetch = originalFetch;
  if (originalWindow === undefined) delete globalThis.window;
  else globalThis.window = originalWindow;
});

const ORIGIN = 'https://picpony.top';
const plain = (tokens) => tokens.map((token) => (token.type === 'text' ? token.text : `<${token.type}>`)).join('');

test('a direct message is plain text: line breaks and Markdown characters survive as typed', () => {
  const tokens = text.messageTokens('1. 早上好\n# 这不是标题\n> 这不是引用\n**加粗**', ORIGIN);
  assert.deepEqual(tokens, [{ type: 'text', text: '1. 早上好\n# 这不是标题\n> 这不是引用\n**加粗**' }]);
});

test('links are found in running text and end at Chinese punctuation and sentence ends', () => {
  const tokens = text.messageTokens(
    '地址：https://dev.picpony.top/，测试 see https://example.com/a. 和 (https://en.wikipedia.org/wiki/Pony_(horse))',
    ORIGIN,
  );
  const links = tokens.filter((token) => token.type === 'link');
  assert.deepEqual(
    links.map((link) => link.text),
    ['https://dev.picpony.top/', 'https://example.com/a', 'https://en.wikipedia.org/wiki/Pony_(horse)'],
  );
  assert.equal(links[1].internal, false);
  assert.equal(plain(tokens), '地址：<link>，测试 see <link>. 和 (<link>)');
});

test('PicPony pages and mirrored Derpibooru pictures open in the app; non-app handlers and other schemes stay outside', () => {
  assert.deepEqual(text.resolveLink('https://picpony.top/pic/12', ORIGIN), {
    href: '/pic/12',
    internal: true,
  });
  assert.deepEqual(text.resolveLink('https://www.picpony.top/forum/5/#reply-9', ORIGIN), {
    href: '/forum/5#reply-9',
    internal: true,
  });
  assert.deepEqual(text.resolveLink('https://dev.picpony.top/subscriptions', ORIGIN), {
    href: '/subscriptions',
    internal: true,
  });
  assert.deepEqual(text.resolveLink('https://picpony.top/admin', ORIGIN), {
    href: '/admin',
    internal: true,
  });
  assert.deepEqual(text.resolveLink('https://derpibooru.org/images/3456', ORIGIN), {
    href: '/pic/3456',
    internal: true,
  });
  for (const nonApp of [
    'https://picpony.top/api/v1/me',
    'https://picpony.top/api/relay?url=x',
    'https://picpony.top/api/v1/me/derpi/images',
    'https://picpony.top/api/search/api/upload-search',
    'https://picpony.top/s/AbCdEfGhIjKlMnOpQrStUvWx',
  ]) {
    assert.equal(text.resolveLink(nonApp, ORIGIN).internal, false, nonApp);
  }
  assert.equal(text.resolveLink('javascript:alert(1)', ORIGIN), null);
  assert.deepEqual(text.messageTokens('javascript:alert(1)', ORIGIN), [{ type: 'text', text: 'javascript:alert(1)' }]);
});

test('notificationTokens turns canonical bare Rust notification paths into internal links without affecting prose or DMs', () => {
  /* Exact strings emitted by picpony-rust (`src/pg/forum.rs`, `src/pg/interactions.rs`, `src/pg/subscriptions.rs`). */
  const forumReply = text.notificationTokens('用户 #42 回复或提及了你：/forum/100#reply-55', ORIGIN);
  assert.deepEqual(forumReply, [
    { type: 'text', text: '用户 #42 回复或提及了你：' },
    { type: 'link', text: '/forum/100#reply-55', href: '/forum/100#reply-55', internal: true },
  ]);

  const imageComment = text.notificationTokens('用户 #7 回复或提及了你：/pic/42#comment-99', ORIGIN);
  assert.deepEqual(imageComment, [
    { type: 'text', text: '用户 #7 回复或提及了你：' },
    { type: 'link', text: '/pic/42#comment-99', href: '/pic/42#comment-99', internal: true },
  ]);

  const tagSub = text.notificationTokens('订阅标签更新：pony +10（共1个标签），前往 /subscriptions 查看', ORIGIN);
  assert.deepEqual(tagSub, [
    { type: 'text', text: '订阅标签更新：pony +10（共1个标签），前往 ' },
    { type: 'link', text: '/subscriptions', href: '/subscriptions', internal: true },
    { type: 'text', text: ' 查看' },
  ]);

  /* Other canonical notification paths and full URLs also resolve cleanly. */
  const extras = text.notificationTokens(
    '查看 /subscriptions/fluttershy、/user/12、/favorites/shared/7/3、/favorites/privacy/7 和 https://picpony.top/forum/8',
    ORIGIN,
  );
  assert.deepEqual(
    extras.filter((token) => token.type === 'link').map((token) => [token.text, token.href, token.internal]),
    [
      ['/subscriptions/fluttershy', '/subscriptions/fluttershy', true],
      ['/user/12', '/user/12', true],
      ['/favorites/shared/7/3', '/favorites/shared/7/3', true],
      ['/favorites/privacy/7', '/favorites/privacy/7', true],
      ['https://picpony.top/forum/8', '/forum/8', true],
    ],
  );

  /* Prose slashes, non-canonical paths, and route handlers never become links. */
  for (const prose of [
    '进度 1/2 已完成',
    '比例 a/b 正常',
    'foo/forum/1 不算路径',
    'example.com/pic/1 没协议不算',
    '//pic/1 协议相对不算',
    '/api/forum/1 和 /api/v1/me 和 /s/abc',
    '/forum/abc 或 /tag-subscriptions',
  ]) {
    const tokens = text.notificationTokens(prose, ORIGIN);
    assert.equal(
      tokens.some((token) => token.type === 'link'),
      false,
      `must not linkify: ${prose}`,
    );
  }

  /* Direct messages never linkify bare paths. */
  for (const bare of [
    '用户 #42 回复或提及了你：/forum/100#reply-55',
    '用户 #7 回复或提及了你：/pic/42#comment-99',
    '前往 /subscriptions 查看',
  ]) {
    assert.deepEqual(text.messageTokens(bare, ORIGIN), [{ type: 'text', text: bare }]);
  }
});

test('remarkNotificationLinks makes a notification’s bare in-app paths links inside Markdown, and leaves a link alone', () => {
  const tree = {
    type: 'root',
    children: [
      {
        type: 'paragraph',
        children: [
          { type: 'text', value: '用户 #42 回复或提及了你：' },
          { type: 'strong', children: [{ type: 'text', value: '/forum/100#reply-55' }] },
          { type: 'link', url: 'https://example.com', children: [{ type: 'text', value: '/pic/42#comment-99' }] },
          { type: 'inlineCode', value: '/subscriptions' },
        ],
      },
    ],
  };
  text.remarkNotificationLinks()(tree);
  assert.deepEqual(tree.children[0].children, [
    { type: 'text', value: '用户 #42 回复或提及了你：' },
    {
      type: 'strong',
      children: [
        { type: 'link', url: '/forum/100#reply-55', children: [{ type: 'text', value: '/forum/100#reply-55' }] },
      ],
    },
    { type: 'link', url: 'https://example.com', children: [{ type: 'text', value: '/pic/42#comment-99' }] },
    { type: 'inlineCode', value: '/subscriptions' },
  ]);
});

test('emoji markers draw as pictures; a marker naming no picture stays text', () => {
  const name = PONY_EMOJI[0].name;
  const tokens = text.messageTokens(`你好$emoji_${name}$$emoji_nosuchface$`, ORIGIN);
  assert.equal(tokens[0].text, '你好');
  assert.equal(tokens[1].type, 'emoji');
  assert.equal(tokens[1].emoji.name, name);
  assert.deepEqual(tokens[2], { type: 'text', text: '$emoji_nosuchface$' });
});

test('a contact row’s preview is one line: cards by their summary, emoji by their name', () => {
  assert.equal(text.messagePreview('[image_share:12:https%3A%2F%2Fderpicdn.net%2Fa.png]'), '[图片]');
  assert.equal(text.messagePreview(`看$emoji_${PONY_EMOJI[0].name}$\n第二行`), `看[${PONY_EMOJI[0].label}] 第二行`);
});

test('a cut contact preview (/me/contacts sends 120 characters) never shows half a card, marker or entity', () => {
  assert.equal(
    text.contactPreview('你好 &amp; 再见'),
    '你好 & 再见',
    'an uncut preview is the usual line, entities decoded',
  );
  assert.equal(text.contactPreview('[image_share:12:https%3A%2F%2Fderpicdn.net%2Fimg%2F2026', true), '[图片]');
  assert.equal(text.contactPreview('[fave_folder_share:7:3:%E6%94%B6', true), '[收藏夹]');
  assert.equal(text.contactPreview('[privacy_space_share:7:ali', true), '[隐私空间]');
  assert.equal(text.contactPreview('猫 &am', true), '猫…');
  assert.equal(text.contactPreview('猫 &amp;', true), '猫 &…', 'a complete entity right at the cut decodes normally');
  assert.equal(text.contactPreview('猫 &#x2', true), '猫…', 'a truncated hex entity tail is dropped');
  assert.equal(text.contactPreview('R&D 讨论', true), 'R&D 讨论…', 'non-entity ampersand text survives intact');
  assert.equal(text.contactPreview(`看$emoji_${PONY_EMOJI[0].name.slice(0, 2)}`, true), '看…');
  assert.equal(text.contactPreview(`看$emoji_${PONY_EMOJI[0].name}$然后`, true), `看[${PONY_EMOJI[0].label}]然后…`);
});

test('decodeSanitizedText decodes serializer entities once and strips only incomplete trailing entities when truncated', () => {
  assert.equal(sanitized.decodeSanitizedText('&amp;&lt;&gt;&quot;&nbsp;&#39;&#x27;'), "&<>\"\u00a0''");
  assert.equal(
    sanitized.decodeSanitizedText('&amp;lt; &amp;amp; &amp;#39; &amp;#x27;'),
    '&lt; &amp; &#39; &#x27;',
    'single-pass decode never double-decodes literal entity text',
  );
  for (const tail of [
    '&',
    '&a',
    '&am',
    '&amp',
    '&l',
    '&lt',
    '&g',
    '&gt',
    '&q',
    '&qu',
    '&quo',
    '&quot',
    '&n',
    '&nb',
    '&nbs',
    '&nbsp',
    '&#',
    '&#3',
    '&#39',
    '&#x',
    '&#x2',
    '&#x27',
  ]) {
    assert.equal(sanitized.stripTruncatedSanitizedEntity(`hi ${tail}`), 'hi ', `strips truncated ${tail}`);
    assert.equal(sanitized.decodeSanitizedText(`A &amp; B ${tail}`, { truncated: true }), 'A & B ');
  }
  assert.equal(sanitized.decodeSanitizedText('A &amp;', { truncated: true }), 'A &');
  assert.equal(sanitized.decodeSanitizedText('R&D', { truncated: true }), 'R&D');
  assert.equal(sanitized.decodeSanitizedText('hi &am'), 'hi &am', 'untruncated text keeps incomplete tails intact');
});

test('the composer holds pictures and sends markers', () => {
  const name = PONY_EMOJI[1].name;
  const value = `你好$emoji_${name}$\n再见`;
  const pieces = composer.parseComposerValue(value);
  assert.deepEqual(pieces, [
    { type: 'text', text: '你好' },
    { type: 'emoji', name },
    { type: 'text', text: '\n再见' },
  ]);
  assert.equal(composer.serializePieces(pieces), value);
  assert.equal(composer.readablePieces(pieces), `你好[${PONY_EMOJI[1].label}]\n再见`);
  assert.equal(composer.isBlankValue(' \n '), true);
  assert.equal(composer.isBlankValue(`$emoji_${name}$`), false);
  assert.equal(composer.outgoingValue('  第一行\n第二行 \n'), '第一行\n第二行');
});

test('the composer’s undo coalesces typing and keeps an insertion its own step', () => {
  const history = composer.createComposerHistory({ value: '', caret: 0 });
  history.record({ value: '你', caret: 1 }, 'type', 0);
  history.record({ value: '你好', caret: 2 }, 'type', 200);
  history.record({ value: '你好$emoji_joy$', caret: 3 }, 'insert', 300);
  history.record({ value: '你好$emoji_joy$！', caret: 4 }, 'type', 400);
  assert.equal(history.undo().value, '你好$emoji_joy$');
  assert.equal(history.undo().value, '你好');
  assert.equal(history.undo().value, '');
  assert.equal(history.undo(), null);
  assert.equal(history.redo().value, '你好');
  history.record({ value: '你好呀', caret: 3 }, 'type', 5000);
  assert.equal(history.redo(), null, 'a new edit drops the redo branch');
});

test('share cards use canonical wire formats (numeric ownerId for folders)', () => {
  const image = {
    kind: 'image',
    imageId: 3456,
    thumbUrl: 'https://derpicdn.net/img/2024/1/1/3456/small.png',
  };
  assert.equal(
    messaging.encodeShare(image),
    '[image_share:3456:https%3A%2F%2Fderpicdn.net%2Fimg%2F2024%2F1%2F1%2F3456%2Fsmall.png]',
  );
  assert.deepEqual(messaging.parseShare(messaging.encodeShare(image)), image);

  const folder = {
    kind: 'fave-folder',
    ownerId: 42,
    folderId: 7,
    folderName: '最爱:第一',
  };
  assert.equal(messaging.encodeShare(folder), '[fave_folder_share:42:7:%E6%9C%80%E7%88%B1%3A%E7%AC%AC%E4%B8%80]');
  assert.deepEqual(messaging.parseShare(messaging.encodeShare(folder)), folder);

  const privacy = { kind: 'privacy-space', ownerId: 12, ownerName: '小马' };
  assert.equal(messaging.encodeShare(privacy), '[privacy_space_share:12:小马]');
  assert.deepEqual(messaging.parseShare(' [privacy_space_share:12:小马] '), privacy);

  assert.equal(messaging.parseShare('看 [image_share:1:x]'), null, 'a card is the whole message');
  assert.equal(messaging.parseShare('[image_share:abc:x]'), null);
  assert.equal(messaging.parseShare('[fave_folder_share:alice:7:name]'), null, 'non-numeric owner is rejected');
  assert.deepEqual(messaging.parseShare('[image_share:5:javascript%3Aalert(1)]'), {
    kind: 'image',
    imageId: 5,
    thumbUrl: '',
  });

  assert.equal(messaging.shareHref(image), '/pic/3456');
  assert.equal(messaging.shareHref(folder), '/favorites/shared/42/7');
  assert.equal(messaging.shareSummary(folder), '[收藏夹] 最爱:第一');
});

test('new restricted share cards contain a link but no preview URL', () => {
  const image = { id: 42, representations: { small: 'https://derpicdn.net/img/2024/1/1/42/small.png' } };
  for (const tags of [undefined, [], ['explicit'], ['questionable'], ['suggestive'], ['safe', 'grimdark']]) {
    const target = messaging.imageShareTarget({ ...image, tags });
    assert.equal(messaging.encodeShare(target), '[image_share:42:]');
    assert.equal(messaging.shareHref(messaging.parseShare('[image_share:42:]')), '/pic/42');
  }
  assert.equal(messaging.imageShareTarget({ ...image, tags: ['safe'] }).thumbUrl, image.representations.small);
});

test('a card’s thumbnail is the small rendition as an absolute URL', () => {
  assert.equal(
    messaging.shareThumbUrl({
      small: '//derpicdn.net/a/small.png',
      thumb: '//derpicdn.net/a/thumb.png',
    }),
    'https://derpicdn.net/a/small.png',
  );
  assert.equal(messaging.shareThumbUrl({ small: '/img/a/small.png' }), 'https://derpibooru.org/img/a/small.png');
  assert.equal(messaging.shareThumbUrl({ thumb: '//derpicdn.net/a/thumb.png' }), '');
  assert.equal(messaging.shareThumbUrl(null), '');
});

test('a video share uses a canonical GIF poster and never asks an image element to decode video', () => {
  const base = 'https://derpicdn.net/img/2025/1/1/123/';
  const small = `${base}small.webm`;
  assert.equal(messaging.shareThumbUrl({ small, thumb: `${base}thumb.webm` }), `${base}thumb.gif`);
  assert.equal(messaging.shareThumbUrl({ small, thumb: `${base}full.webm` }), '');
  assert.equal(messaging.parseShare(`[image_share:123:${encodeURIComponent(small)}]`).thumbUrl, '');
});

const READ_AT = '2026-09-24T12:00:00Z';
const message = (id, sender, extra = {}) => ({
  id,
  sender_id: sender,
  receiver_id: sender === 2 ? 1 : 2,
  content: `m${id}`,
  read_at: null,
  created_at: '2026-09-24 12:00:00',
  sender_name: '',
  sender_avatar: null,
  ...extra,
});
const isOwn = (m) => m.sender_id !== 2;

test('pages merge into one thread: repeats once, a later copy wins, oldest first', () => {
  const page1 = [message(3, 2), message(4, 1)];
  const merged = model.mergeMessages([], page1);
  assert.deepEqual(
    merged.map((m) => m.id),
    [3, 4],
  );
  assert.equal(model.mergeMessages(merged, [message(3, 2)]), merged, 'nothing new keeps the identity');
  const withOlder = model.mergeMessages(merged, [message(1, 1), message(2, 2), message(3, 2)]);
  assert.deepEqual(
    withOlder.map((m) => m.id),
    [1, 2, 3, 4],
  );
  const read = model.mergeMessages(withOlder, [message(4, 1, { read_at: READ_AT })]);
  assert.equal(read.find((m) => m.id === 4).read_at, READ_AT);
});

test('已读 sits under the newest message they have read, 已送达 under a newer one', () => {
  assert.deepEqual(model.receiptPlacement([message(1, 1, { read_at: READ_AT }), message(2, 2), message(3, 1)], isOwn), {
    readId: 1,
    deliveredId: 3,
  });
  assert.deepEqual(model.receiptPlacement([message(1, 1), message(2, 1, { read_at: READ_AT })], isOwn), {
    readId: 2,
    deliveredId: null,
  });
  assert.deepEqual(model.receiptPlacement([message(1, 2)], isOwn), {
    readId: null,
    deliveredId: null,
  });
});

test('a turn breaks at a five-minute pause and at midnight', () => {
  const a = message(1, 1, { created_at: '2026-09-24 12:00:00' });
  assert.equal(model.breaksRun(a, message(2, 1, { created_at: '2026-09-24 12:04:59' })), false);
  assert.equal(model.breaksRun(a, message(2, 1, { created_at: '2026-09-24 12:05:00' })), true);
  assert.equal(
    model.breaksRun(
      message(1, 1, { created_at: '2026-09-24 23:59:00' }),
      message(2, 1, { created_at: '2026-09-25 00:00:30' }),
    ),
    true,
  );
});

test('an outgoing message leaves the screen when its server copy arrives, and only then', () => {
  const item = (localId, content, status, afterId = 10) => ({
    localId,
    contactId: 2,
    content,
    status,
    afterId,
    createdAt: '',
  });
  const outgoing = [item('a', '你好', 'sent'), item('b', '再见', 'sending'), item('c', '失败', 'failed')];
  assert.deepEqual(
    model.matchOutgoing([message(9, 1, { content: '你好' })], outgoing, isOwn),
    {
      pending: outgoing,
      arrived: [],
    },
    'a message older than the send is not its copy',
  );
  const server = [
    message(11, 1, { content: '你好' }),
    message(12, 1, { content: '再见' }),
    message(13, 2, { content: '失败' }),
  ];
  const matched = model.matchOutgoing(server, outgoing, isOwn);
  assert.deepEqual(matched.arrived, ['a', 'b']);
  assert.deepEqual(
    matched.pending.map((entry) => entry.localId),
    ['c'],
    'a failure stays until it is retried or deleted',
  );
  /* A server that normalises what it stores still settles an accepted message, in order. */
  const normalised = model.matchOutgoing(
    [message(11, 1, { content: '你好 ' })],
    [item('a', '你好', 'sent'), item('b', '你好', 'sending')],
    isOwn,
  );
  assert.deepEqual(normalised.arrived, ['a']);
  assert.deepEqual(
    normalised.pending.map((entry) => entry.localId),
    ['b'],
  );
});

test('a visit opens on the tab with something unread', () => {
  const unread = { notification: 0, interaction: 2, chat: 1 };
  const choose = (requested, stored, counts) =>
    model.chooseInitialTab({ requested, stored, unread: counts, signedIn: true });
  assert.equal(choose('announcement', 'chat', unread), 'announcement');
  assert.equal(choose(null, 'chat', unread), 'chat');
  assert.equal(choose(null, 'notification', unread), 'interaction');
  assert.equal(choose(null, 'announcement', unread), 'interaction');
  assert.equal(choose(null, 'chat', { notification: 0, interaction: 0, chat: 0 }), 'chat');
  assert.equal(choose(null, null, null), 'announcement');
  assert.equal(model.isMessagesTab('chat'), true);
  assert.equal(model.isMessagesTab('admin'), false);
});

test('signed out, the row is 公告 and 系统 and a personal link lands on 系统 (decision 22)', () => {
  assert.deepEqual([...model.PUBLIC_TABS], ['announcement', 'notification']);
  assert.equal(model.landingTab('chat', false), 'notification');
  assert.equal(model.landingTab('interaction', false), 'notification');
  assert.equal(model.landingTab('announcement', false), 'announcement');
  assert.equal(model.landingTab('notification', false), 'notification');
  assert.equal(model.landingTab('chat', true), 'chat', 'signed in, every tab is offered');
  const choose = (requested, stored) => model.chooseInitialTab({ requested, stored, unread: null, signedIn: false });
  assert.equal(choose('chat', null), 'notification');
  assert.equal(choose('interaction', 'announcement'), 'notification', 'the link outranks the last tab');
  assert.equal(choose('announcement', null), 'announcement');
  assert.equal(choose(null, 'announcement'), 'announcement');
  assert.equal(choose(null, 'chat'), 'notification', 'a remembered personal tab is not offered either');
  assert.equal(choose(null, null), 'announcement', 'a bare visit opens on 公告');
  assert.equal(
    model.chooseInitialTab({
      requested: null,
      stored: null,
      unread: { notification: 0, interaction: 3, chat: 2 },
      signedIn: false,
    }),
    'announcement',
    'no unread count can pick a tab the row does not have',
  );
});

test('a signed-out link keeps what only an account can show', () => {
  assert.deepEqual(model.personalRequest('chat', null), { tab: 'chat', user: null });
  assert.deepEqual(model.personalRequest('interaction', null), { tab: 'interaction', user: null });
  assert.deepEqual(model.personalRequest(null, 42), { tab: 'chat', user: 42 }, 'a person opens their conversation');
  assert.deepEqual(
    model.personalRequest('announcement', 42),
    { tab: 'chat', user: 42 },
    'the person wins, as signed in',
  );
  assert.equal(model.personalRequest('notification', null), null);
  assert.equal(model.personalRequest('announcement', null), null);
  assert.equal(model.personalRequest(null, null), null);
});

test('a contact row prints the clock today and a day label otherwise', () => {
  const now = Date.parse('2026-09-26T04:00:00Z'); /* 12:00 in Beijing */
  assert.equal(model.contactTime('2026-09-26 09:05:00', now), '09:05');
  assert.equal(model.contactTime('2026-09-25 23:00:00', now), '昨天');
  assert.equal(model.contactTime('2026-09-24 12:00:00', now), '周四');
  assert.equal(model.contactTime('', now), '');
  assert.equal(model.contactTime('2026-09-24 12:00:00', null), '2026/09/24');
});

test('inbox reads speak /api/v1: keyset pages read by number, rows mapped field for field', async () => {
  const message = (id, sender, read) => ({
    id,
    sender_id: sender,
    receiver_id: sender === 2 ? 1 : 2,
    content: `m${id}`,
    read_at: read ? '2026-10-01T00:00:00Z' : null,
    created_at: '2026-10-01T00:00:00Z',
    sender: { id: sender, username: `u${sender}`, avatar: null },
  });
  respond = ({ url, init }) => {
    if (init.method === 'POST') return Response.json({ marked: 1 });
    return url.searchParams.get('before') === '7'
      ? Response.json({ messages: [message(5, 2, true), message(6, 1, false)], next_cursor: null })
      : Response.json({ messages: [message(7, 2, false), message(8, 1, false)], next_cursor: 7 });
  };
  const first = await messaging.readConversation('t', 2, 1);
  assert.deepEqual(
    first.messages.map((m) => m.id),
    [7, 8],
    'the backend’s order, oldest first',
  );
  assert.equal(first.hasMore, true);
  assert.equal(first.messages[0].sender_name, 'u2');
  assert.equal(first.messages[0].read_at, null);
  const read = calls.find((call) => call.init.method === 'GET');
  assert.equal(read.url.pathname, '/api/v1/me/conversations/2/messages');
  assert.equal(read.init.cache, 'no-store', 'a poll must never be answered from a cache');
  const receipt = calls.find((call) => call.init.method === 'POST');
  assert.equal(receipt.url.pathname, '/api/v1/me/conversations/2/read-receipts');
  assert.deepEqual(JSON.parse(receipt.init.body), { up_to: 7 }, 'page 1 marks their newest unread message read');

  calls.length = 0;
  const second = await messaging.readConversation('t', 2, 2);
  assert.equal(calls[0].url.searchParams.get('before'), '7', 'page 2 starts where page 1 ended');
  assert.deepEqual(
    second.messages.map((m) => m.id),
    [5, 6],
  );
  assert.equal(second.hasMore, false);
  assert.equal(
    calls.some((call) => call.init.method === 'POST'),
    false,
    'only page 1 sends a receipt',
  );

  respond = () =>
    Response.json({
      users: [{ id: 7, username: '七', avatar: null, experience: 3 }],
      next_cursor: null,
    });
  assert.deepEqual(await messaging.searchUsers('t', '七'), [{ id: 7, username: '七', avatar: null }]);
  assert.equal(calls.at(-1).url.pathname, '/api/v1/users');
  assert.equal(calls.at(-1).url.searchParams.get('keyword'), '七');

  respond = () =>
    Response.json({
      notifications: [
        {
          id: 3,
          kind: 'announcement',
          title: 'a',
          content: 'c',
          important: true,
          broadcast: true,
          created_at: 'x',
          read: false,
        },
        {
          id: 1,
          kind: 'system',
          title: 't',
          content: 'c',
          important: false,
          broadcast: true,
          created_at: 'x',
          read: true,
        },
      ],
      next_cursor: null,
    });
  const guest = await messaging.readNotifications(null, 'system', 1);
  assert.deepEqual(
    guest.notifications.map((n) => n.id),
    [3, 1],
    'the backend leaves the interactions out; every row it sends is shown',
  );
  assert.equal(guest.notifications[1].read, true);
  assert.equal(guest.totalPages, 1);
  assert.equal(calls.at(-1).url.searchParams.has('kind'), false);
  assert.equal(
    calls.at(-1).url.searchParams.get('exclude_kind'),
    'interaction',
    '系统 is asked for as `exclude_kind=interaction`',
  );
  assert.equal(
    new Headers(calls.at(-1).init.headers).has('Authorization'),
    false,
    'the public list is read without a token',
  );
  await messaging.readNotifications('t', 'interaction', 1);
  assert.equal(calls.at(-1).url.searchParams.get('kind'), 'interaction');
  assert.equal(calls.at(-1).url.searchParams.has('exclude_kind'), false);

  respond = () =>
    Response.json({
      contacts: [
        {
          id: 90,
          user_id: 3,
          username: '三',
          avatar: null,
          experience: 0,
          last_message_at: 'y',
          unread_count: 2,
          last_message: {
            id: 90,
            sender_id: 3,
            preview: '[image_share:12:https%3A%2F%2Fderpicdn.net%2Fimg%2F2026%2F1%2F1%2F12%2Fsmall.png',
            truncated: true,
            created_at: 'y',
          },
        },
      ],
      next_cursor: null,
    });
  assert.deepEqual(await messaging.readRecentContacts('t'), [
    {
      id: 3,
      username: '三',
      avatar: null,
      last_msg_time: 'y',
      unread_count: 2,
      last_message: '[image_share:12:https%3A%2F%2Fderpicdn.net%2Fimg%2F2026%2F1%2F1%2F12%2Fsmall.png',
      last_message_truncated: true,
    },
  ]);
});

test('sending is one JSON write with an Idempotency-Key, whose refusal is its own sentence', async () => {
  respond = () => Response.json({ id: 1, content: '你好', notification_queued: false }, { status: 201 });
  await messaging.sendMessage('t', 2, '你好', 'key-1');
  const { url, init } = calls.at(-1);
  assert.equal(url.pathname, '/api/v1/me/conversations/2/messages');
  assert.equal(init.method, 'POST');
  assert.deepEqual(JSON.parse(init.body), { content: '你好' });
  assert.equal(new Headers(init.headers).get('Idempotency-Key'), 'key-1');
  respond = () => Response.json({ error: { code: 'BLOCKED', message: '对方已将你屏蔽' } }, { status: 403 });
  await assert.rejects(
    messaging.sendMessage('t', 2, '你好'),
    (error) => error instanceof ApiError && error.message === '对方已将你屏蔽',
  );
});

test('the emoji table has unique names and Chinese labels', () => {
  assert.equal(new Set(PONY_EMOJI.map((emoji) => emoji.name)).size, PONY_EMOJI.length);
  assert.ok(
    PONY_EMOJI.every((emoji) => /^[一-鿿·]/.test(emoji.label)),
    'names are Chinese',
  );
});

test("P4-F7: a share card's thumbnail is drawn only from Derpibooru's hosts", () => {
  const real = 'https://derpicdn.net/img/2026/1/1/123/small.png';
  assert.equal(text.shareThumbSrc(real), real);
  for (const hostile of [
    `https://proxy.example/?url=${encodeURIComponent(real)}`,
    `https://147052.xyz/?url=${encodeURIComponent(real)}`,
    `https://wsrv.nl/?url=${encodeURIComponent(real)}`,
    'https://tracker.example/pixel.gif',
    'https://derpicdn.net.example/a.png',
    'http://derpicdn.net/img/a.png',
    'https://user@derpicdn.net/a.png',
    'javascript:alert(1)',
    '',
  ]) {
    assert.equal(text.shareThumbSrc(hostile), '', hostile);
  }
  const card = readRepoFile('app/messages/ShareCard.tsx');
  assert.match(card, /shareThumbSrc[(]shareThumbUrl[(]preview[.]representations[)][)]/);
  assert.doesNotMatch(card, /target[.]thumbUrl/, 'never draw the URL embedded by a sender');
});

test('P4-O8: shares queue behind the conversation outbox', () => {
  assert.match(readRepoFile('components/ShareToContactDialog.tsx'), /sendInLine\(/);
  assert.match(readRepoFile('app/messages/outbox.ts'), /export function sendInLine/);
});

test('jump to latest follows a growing log and yields immediately to the reader', () => {
  const hooks = createReactHarness();
  const log = Object.assign(new EventTarget(), {
    style: { overflowAnchor: 'auto' },
    isConnected: true,
    scrollTop: 100,
    clientHeight: 400,
    scrollHeight: 1600,
  });
  let frame;
  const scroll = loadTsModule('lib/scrollTo.ts', {
    fallbackProxy: true,
    globals: {
      document: new EventTarget(),
      window: new EventTarget(),
      performance: { now: () => 0 },
      requestAnimationFrame: (step) => {
        frame = step;
        return 1;
      },
      cancelAnimationFrame: () => {
        frame = undefined;
      },
    },
    overrides: {
      '@/lib/appearance': { motionTier: () => 'standard', scaledMs: (ms) => ms },
      '@/lib/utils': { clamp: (n, min, max) => Math.min(max, Math.max(min, n)) },
      '@/lib/tabStrip': { stripProgress: () => (t) => t },
    },
  });
  const { default: ChatJump } = loadTsModule('components/ChatJump.tsx', {
    fallbackProxy: true,
    overrides: { ...hooks.dependencies, '@/lib/scrollTo': scroll, '@/lib/utils': { cn: () => '' } },
  });
  const button = hooks.render(() => ChatJump({ label: '查看最新回复', scrollerRef: { current: log } })).props.children;
  const jump = () => button.props.onClick({ currentTarget: { matches: () => false } });
  jump();
  frame(100);
  assert.ok(log.scrollTop > 100 && log.scrollTop < 1200);
  log.scrollHeight += 200;
  log.clientHeight -= 60;
  frame(1200);
  assert.equal(log.scrollTop, 1460);
  assert.equal(log.style.overflowAnchor, 'auto');
  log.scrollTop = 100;
  jump();
  frame(100);
  log.dispatchEvent(new Event('wheel'));
  assert.equal(frame, undefined);
  assert.equal(log.style.overflowAnchor, 'auto');
  hooks.dispose();
});

test('narrow conversation releases only its own page lock on close, route change and resize', async () => {
  const hooks = createReactHarness();
  const main = { inert: false };
  const column = { clientWidth: 360 };
  let path = '/messages';
  let resize;
  let covered = false;
  const { default: ChatPane } = loadTsModule('app/messages/ChatPane.tsx', {
    fallbackProxy: true,
    globals: {
      document: { documentElement: {} },
      getComputedStyle: () => ({ fontSize: '16px' }),
      ResizeObserver: class {
        constructor(measure) {
          resize = measure;
        }
        observe() {}
        disconnect() {}
      },
    },
    overrides: {
      ...hooks.dependencies,
      'next/navigation': { usePathname: () => path },
      '@/lib/overlay': { useExitAnimation: () => true },
      '@/lib/appScroller': { getAppScroller: () => main },
      '@/lib/hooks': { useEscapeBack() {} },
      '@/lib/resource': { useResource: () => ({}) },
      '@/lib/screenState': { useScreenState: () => [false, () => {}] },
    },
  });
  const props = {
    token: 'session',
    me: { id: 1 },
    active: true,
    target: null,
    onScreenChange: (open) => {
      covered = open;
    },
  };
  const render = async () => {
    const tree = hooks.render(() => ChatPane(props));
    tree.props.ref.current = column;
    await hooks.effects();
    return findElement(tree, (node) => node.props?.onClickCapture)?.props;
  };
  await render();
  const list = findElement(
    hooks.render(() => ChatPane(props)),
    (node) => node.props?.mode === 'list',
  );
  const open = () => list.props.onSelect({ id: 2, username: 'Alice' });
  open();
  const screen = await render();
  assert.ok(covered && main.inert && screen.open);
  screen.onClose();
  assert.equal((await render()).open, false, 'retain an inert departing thread');
  assert.ok(!covered && !main.inert);
  open();
  await render();
  path = '/pic/17';
  assert.equal(await render(), undefined, 'a route handoff must not leave the chat portal above the next page');
  assert.ok(!covered && !main.inert);
  path = '/messages';
  await render();
  column.clientWidth = 720;
  resize();
  assert.equal(await render(), undefined);
  assert.ok(!main.inert && !covered);
  main.inert = true;
  column.clientWidth = 390;
  resize();
  await render();
  hooks.dispose();
  assert.equal(covered, false);
  assert.equal(main.inert, true, 'do not release an existing lock');
});

test('conversation screen uses an uncontained overlay and reverses from its painted pose', async () => {
  const hooks = createReactHarness();
  const tracks = [];
  const panel = {
    style: {},
    animate(frames, timing) {
      const track = {
        frames,
        timing,
        cancel() {
          this.cancelled = true;
        },
      };
      tracks.push(track);
      return track;
    },
  };
  const host = {};
  const painted = { opacity: '0.62', transform: 'matrix(1, 0, 0, 1, 0, 4)' };
  const main = { animate: panel.animate };
  const behind = { transform: 'matrix(1, 0, 0, 1, -6, 0)' };
  let tier = 'reduced';
  let scope;
  const { testComponent: Screen } = loadTsModule('app/messages/ChatPane.tsx', {
    expose: 'ConversationScreen',
    fallbackProxy: true,
    globals: {
      document: { querySelector: () => ({ parentElement: host }) },
      getComputedStyle: (node) => (node === main ? behind : painted),
    },
    overrides: {
      ...hooks.dependencies,
      '@/lib/appScroller': { getAppScroller: () => main },
      'react-dom': { createPortal: (node) => node },
      '@/lib/overlay': {
        useMounted: () => true,
        OverlayLayerContext: { Provider: 'provider' },
        useOverlayLayer(open, _ref, options) {
          scope = { open, ...options };
          return {};
        },
      },
      '@/lib/appearance': { motionTier: (category) => (category === 'overlay' ? tier : 'off') },
      '@/lib/motionTokens': { TRAVEL_PX: { small: 8, standard: 16 } },
      '@/lib/springTiming': {
        surfaceArrival: (size, category) => ({ effects: size + category, spatial: size + category }),
        surfaceDeparture: (size, category) => size + category,
      },
    },
  });
  const render = async (open) => {
    const tree = hooks.render(() => Screen({ open, contact: { id: 2, username: 'Alice' } }));
    const section = tree.props.children.props;
    section.ref.current = panel;
    await hooks.effects();
    assert.equal(scope.open, open);
    assert.equal(scope.history, true);
    assert.equal(scope.containFocus, false);
    assert.equal(section['aria-modal'], undefined);
    assert.equal(section.inert, !open);
    assert.equal(section.children.props.active, open);
  };
  await render(true);
  assert.equal(tracks[1].frames[0].transform, 'translateX(8px)');
  assert.equal(tracks[1].timing, 'slowoverlay');
  await render(false);
  assert.ok(tracks[0].cancelled && tracks[1].cancelled);
  assert.equal(tracks[2].frames[0].opacity, painted.opacity);
  assert.equal(tracks[3].timing, 'defaultoverlay');
  await render(true);
  assert.equal(tracks[5].frames[0].transform, painted.transform);
  tier = 'off';
  await render(false);
  assert.equal(panel.style.opacity, '0');
  assert.equal(tracks.length, 6, 'off commits the target without a new animation');

  tier = 'standard';
  await render(true);
  assert.equal(tracks[7].frames[1].transform, 'translateX(-16px)');
  await render(false);
  assert.equal(tracks[8].frames[0].transform, painted.transform);
  assert.equal(tracks[8].frames[1].transform, 'translateX(100%)');
  assert.equal(tracks[9].frames[0].transform, behind.transform);
  assert.equal(tracks[9].frames[1].transform, 'none');
  hooks.dispose();
  assert.ok(
    tracks.every((track) => track.cancelled),
    'drop all moving layers on handoff',
  );
});

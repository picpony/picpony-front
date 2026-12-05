import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { createStorage, deferred, installBrowserEnv, readRepoFile } from '../helpers/env.mjs';
import { createReactHarness, loadTsModule } from '../helpers/vmLoader.mjs';

requireTypeStripping('assistantRecovery');

const env = installBrowserEnv({ document: { title: 'PicPony' } });

const { createActionRunner, UncertainAction, CLIENT_CALLS } = await import('@/lib/assistant/runner.ts');
const { createReceiptJournal, parseExchange, parsePendingChat } = await import('@/lib/assistant/journal.ts');
const {
  READ_ENDPOINTS,
  WRITE_ENDPOINTS,
  assistantHref,
  actionIsWrite,
  actionLabel,
  actionSupported,
  requireIds,
  toolLabel,
  validateSiteSpec,
} = await import('@/lib/assistant/actions.ts');
const { receiptData, clientCallAction, parseState, MAX_REPLY, MAX_THINKING } =
  await import('@/lib/assistant/protocol.ts');
const { approvalFor, approvedAction, parseApprovals, taskRejected } = await import('@/lib/assistant/approval.ts');

beforeEach(() => {
  env.reset();
  env.document.title = 'PicPony';
  env.window.location = {
    origin: 'https://app.invalid',
    pathname: '/',
    search: '',
    hash: '',
    href: 'https://app.invalid/',
  };
});

after(() => {
  env.restore();
});

/** Task ids are the backend's turn UUIDs. */
const T = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const action = () => ({
  name: 'call_site_api',
  arguments: { endpoint: 'create_fave_folder', parameters: { name: '精选壁纸' } },
  call_id: 'call-1',
  risk: 'read',
  approval_granted: false,
});

function fixture() {
  const { storage } = createStorage();
  const journal = createReceiptJournal(storage, '1');
  const counts = { claim: 0, dispatch: 0, save: 0 };
  let current = true;
  const deps = {
    assertCurrent() {
      if (!current) throw new Error('账号已切换');
    },
    permission: async () => 'default',
    claim: async () => {
      counts.claim++;
      return {
        success: true,
        request: { endpoint: 'create_fave_folder', method: 'POST', body: { name: '精选壁纸' } },
      };
    },
    save: async (receipt) => {
      counts.save++;
      return { success: true, result: receipt };
    },
    dispatch: async () => {
      counts.dispatch++;
      return { ok: true, summary: '已创建收藏夹', data: { folder: { id: 9, name: '精选壁纸' } } };
    },
    journal,
    failure: (error) => error.message,
    definitive: (error) => error.definitive === true,
  };
  return {
    deps,
    counts,
    storage,
    journal,
    runner: createActionRunner(deps),
    switchAccount: () => {
      current = false;
    },
  };
}

test('server/model read risk cannot downgrade a known write; default permission requires confirmation', async () => {
  const f = fixture();
  assert.equal(actionIsWrite(action()), true);
  const result = await f.runner.run(action(), T(10));
  assert.equal(result.error, 'confirmation_required');
  assert.deepEqual(f.counts, { claim: 0, dispatch: 0, save: 0 });
});

test('concurrent calls, retry and a new runner after reload dispatch a confirmed operation once', async () => {
  const f = fixture();
  const [a, b] = await Promise.all([f.runner.run(action(), T(10), true), f.runner.run(action(), T(10), true)]);
  assert.deepEqual(a, b);
  await createActionRunner(f.deps).run(action(), T(10), true);
  assert.equal(f.counts.dispatch, 1);
  assert.equal(f.counts.claim, 1);
});

test('ambiguous write leaves a durable intent and a pending claim never replays it after reload', async () => {
  const f = fixture();
  f.deps.dispatch = async () => {
    f.counts.dispatch++;
    throw new TypeError('response lost');
  };
  await assert.rejects(f.runner.run(action(), T(10), true), UncertainAction);
  assert.equal(f.journal.get(T(10), 'call-1').state, 'started');
  f.deps.claim = async () => ({ success: true, pending: true });
  await assert.rejects(createActionRunner(f.deps).run(action(), T(10), true), UncertainAction);
  assert.equal(f.counts.dispatch, 1);
});

test('lost receipt acknowledgement retries only the stored receipt, never the business action', async () => {
  const f = fixture();
  f.deps.save = async (receipt) => {
    f.counts.save++;
    return f.counts.save === 1 ? {} : { success: true, result: receipt };
  };
  await assert.rejects(f.runner.run(action(), T(10), true), UncertainAction);
  assert.equal(f.journal.get(T(10), 'call-1').state, 'receipt');
  const recovered = await createActionRunner(f.deps).run(action(), T(10), true);
  assert.equal(recovered.ok, true);
  assert.equal(f.counts.dispatch, 1);
  assert.equal(f.counts.save, 2);
});

test('account switch while a claim is pending prevents dispatch; account journals are separate', async () => {
  const f = fixture();
  f.deps.claim = async () => {
    f.switchAccount();
    return { success: true, request: { endpoint: 'create_fave_folder', method: 'POST', body: { name: '精选壁纸' } } };
  };
  await assert.rejects(f.runner.run(action(), T(10), true), /账号已切换/);
  assert.equal(f.counts.dispatch, 0);
  const other = createReceiptJournal(f.storage, '2');
  f.journal.start(T(77), 'old-call');
  assert.equal(other.get(T(77), 'old-call'), undefined);
});

test('server cached receipts are identity checked and never dispatch again', async () => {
  const f = fixture();
  /* `api_claim` answers a completed call with the stored tool result; its `data` is the receipt this client sent. */
  f.deps.claim = async () => ({
    success: true,
    cached: true,
    result: {
      name: 'call_site_api',
      call_id: 'model-call',
      ok: true,
      summary: '已领取',
      data: { task_id: T(10), call_id: 'call-1', data: {} },
    },
  });
  assert.equal((await f.runner.run(action(), T(10), true)).ok, true);
  assert.equal(f.counts.dispatch, 0);
  f.deps.claim = async () => ({
    success: true,
    cached: true,
    result: { ok: true, data: { task_id: T(999), call_id: 'call-2' } },
  });
  await assert.rejects(f.runner.run({ ...action(), call_id: 'call-2' }, T(11), true), UncertainAction);
});

test('unsupported endpoints and manual credentials are rejected before dispatch', async () => {
  const f = fixture();
  const dangerous = { ...action(), arguments: { endpoint: 'admin_delete_user' } };
  f.deps.claim = async () => ({
    success: true,
    request: { endpoint: 'admin_delete_user', method: 'POST', body: { user_id: 2 } },
  });
  assert.equal((await f.runner.run(dangerous, T(10), true)).error, 'unsupported_action');
  assert.equal(f.counts.dispatch, 0);
  assert.throws(() =>
    validateSiteSpec(action(), {
      endpoint: 'create_fave_folder',
      method: 'POST',
      body: { token: 'not-current' },
    }),
  );
  const blockedClaimTask = {
    ...action(),
    arguments: { endpoint: 'claim_task', parameters: { task_type: 'login' } },
  };
  assert.equal(actionSupported(blockedClaimTask), false, 'claim_task is blocked in call_site_api');
  f.deps.claim = async () => ({
    success: true,
    request: { endpoint: 'claim_task', method: 'POST', body: { task_type: 'login' } },
  });
  assert.equal((await f.runner.run(blockedClaimTask, T(12), true)).error, 'unsupported_action');
});

test('an explicit refusal produces a failed receipt, without an uncertain/repeated mutation', async () => {
  const f = fixture();
  f.deps.dispatch = async () => {
    f.counts.dispatch++;
    throw Object.assign(new Error('领取被拒绝'), { definitive: true });
  };
  const r = await f.runner.run(action(), T(10), true);
  assert.equal(r.ok, false);
  await f.runner.run(action(), T(10), true);
  assert.equal(f.counts.dispatch, 1);
});

test('full permission needs server approval; revoked default permission does not dispatch', async () => {
  const f = fixture();
  f.deps.permission = async () => 'full';
  assert.equal((await f.runner.run(action(), T(10))).error, 'confirmation_required');
  f.deps.permission = async () => 'default';
  assert.equal((await f.runner.run({ ...action(), approval_granted: true }, T(10))).error, 'confirmation_required');
  assert.equal(f.counts.dispatch, 0);
});

test('route allowlist, bounded drafts and redaction preserve the account boundary', () => {
  for (const href of [
    'javascript:alert(1)',
    'https://example.test',
    '//evil.test',
    '/api.php?action=anything',
    '/admin',
    '/favorites/privacy/secret',
    '/\\evil.test',
  ]) {
    assert.equal(assistantHref(href), null);
  }
  assert.equal(assistantHref('/pic/123'), '/pic/123');
  assert.equal(assistantHref('/settings?tab=account'), '/settings?tab=account');
  const sizeDescriptor = Object.getOwnPropertyDescriptor(URLSearchParams.prototype, 'size');
  delete URLSearchParams.prototype.size;
  try {
    assert.equal(
      assistantHref('/settings?tab=account'),
      '/settings?tab=account',
      'Chrome 109 lacks URLSearchParams.prototype.size',
    );
    assert.equal(assistantHref('/search?q=pony&page=2'), '/search?q=pony&page=2');
    assert.equal(assistantHref('/pic/123'), '/pic/123');
  } finally {
    if (sizeDescriptor) Object.defineProperty(URLSearchParams.prototype, 'size', sizeDescriptor);
  }
  assert.equal(parsePendingChat(JSON.stringify({ requestId: 'id', message: 'x'.repeat(2001) })), null);
  assert.equal(
    parseExchange(JSON.stringify({ requestId: 'stable-id', coins: 3, pointsPerCoin: 2 })),
    null,
    'A journal without the revisions it was sent against cannot be replayed',
  );
  assert.deepEqual(
    parseExchange(
      JSON.stringify({
        requestId: 'stable-id',
        coins: 3,
        revision: 4,
        configRevision: 1,
        pointsPerCoin: 2,
      }),
    ),
    { requestId: 'stable-id', coins: 3, revision: 4, configRevision: 1, pointsPerCoin: 2 },
  );
  assert.deepEqual(
    receiptData({
      username: 'name',
      email: 'private',
      token: 'private',
      data: { password: 'private', coins: 34 },
    }),
    { username: 'name', data: { coins: 34 } },
  );
});

test('human approval survives an interrupted confirmation but binds exact arguments and call identity', () => {
  const original = action();
  const approvals = parseApprovals(JSON.stringify([approvalFor(T(17), [original])]));
  assert.equal(approvedAction(approvals, T(17), original), true);
  assert.equal(approvedAction(approvals, T(18), original), false);
  assert.equal(approvedAction(approvals, T(17), { ...original, call_id: 'new-call' }), false);
  assert.equal(
    approvedAction(approvals, T(17), {
      ...original,
      arguments: { endpoint: 'create_fave_folder', parameters: { name: '其他收藏夹' } },
    }),
    false,
  );
  assert.equal(approvedAction(parseApprovals('[17]'), T(17), original), false, 'Old bare IDs grant no new authority');
});

test('an explicit local rejection remains a rejection across a lost reply and reload', () => {
  const approvals = parseApprovals(JSON.stringify([approvalFor(T(17), [action()], 'reject')]));
  assert.equal(taskRejected(approvals, T(17)), true);
  assert.equal(approvedAction(approvals, T(17), action()), false);
});

test('a claimed request cannot substitute a different reviewed recipient or message', () => {
  const request = {
    ...action(),
    arguments: {
      endpoint: 'send_message',
      parameters: { receiver_id: 3, content: '已核对的文字' },
    },
  };
  assert.throws(() =>
    validateSiteSpec(request, {
      endpoint: 'send_message',
      method: 'POST',
      body: { receiver_id: 4, content: '已核对的文字' },
    }),
  );
  assert.throws(() =>
    validateSiteSpec(request, {
      endpoint: 'send_message',
      method: 'POST',
      body: { receiver_id: 3, content: '不同文字' },
    }),
  );
  assert.equal(
    validateSiteSpec(request, {
      endpoint: 'send_message',
      method: 'POST',
      body: { receiver_id: '3', content: '已核对的文字' },
    }).endpoint,
    'send_message',
  );
});

test('receipt retention is bounded and preserves unresolved intents while pruning acknowledged records', () => {
  const { storage } = createStorage();
  const journal = createReceiptJournal(storage, '1');
  journal.start(T(1), 'pending');
  for (let id = 2; id < 180; id++) {
    journal.save({
      task_id: T(id),
      call_id: 'done',
      name: 'call_site_api',
      action: 'call_site_api',
      ok: true,
      summary: '已完成',
      data: {},
    });
    journal.acknowledge(T(id), 'done');
  }
  assert.equal(journal.get(T(1), 'pending').state, 'started');
  assert.equal(journal.get(T(179), 'done').acknowledged, true);
  assert.equal(journal.get(T(2), 'done'), undefined);
});

test('a confirmation names every destructive target accepted by dispatch', () => {
  const folderIds = Array.from({ length: 200 }, (_, i) => i + 1);
  const label = actionLabel({
    ...action(),
    arguments: { endpoint: 'delete_fave_folders', parameters: { folder_ids: folderIds } },
  });
  assert.deepEqual(
    label
      .slice(label.indexOf('\uff1a') + 1)
      .split('\u3001')
      .map(Number),
    requireIds(folderIds),
  );
});

/* --- Issued client calls (`state` / turn `client_calls`, `assistant_actions::issued_calls`) --- */
const issued = (fields = {}) => ({
  id: '11111111-2222-4333-8444-555555555555',
  task_id: T(30),
  operation: 'get_page_controls',
  arguments: {},
  request: { observe: true },
  risk: 'read',
  created_at: '2026-10-18T14:00:00Z',
  ...fields,
});

test('an issued client call becomes an action; only a server-issued write_confirm carries approval', () => {
  assert.deepEqual(clientCallAction(issued()), {
    name: 'get_page_controls',
    arguments: {},
    call_id: issued().id,
    risk: 'read',
    approval_granted: false,
  });
  const write = clientCallAction(
    issued({
      operation: 'call_site_api',
      arguments: { endpoint: 'send_message', parameters: { receiver_id: 2, content: 'hi' } },
      risk: 'write_confirm',
    }),
  );
  assert.equal(
    write.approval_granted,
    true,
    'the server issues a write_confirm call only after a confirmation or under a current full grant',
  );
  assert.deepEqual(
    CLIENT_CALLS,
    ['call_site_api', 'get_page_controls', 'interact_page'],
    'assistant_runner::CLIENT_TOOLS',
  );
  const state = parseState({
    conversation: { id: T(1), revision: 3 },
    messages: [],
    active_turns: [{ id: T(30), state: 'running', request_id: T(31), created_at: '2026-10-18T14:00:00Z' }],
    client_calls: [issued()],
  });
  assert.equal(state.conversation_id, T(1));
  assert.equal(state.revision, 3);
  assert.deepEqual(state.tasks, [{ id: T(30), status: 'running' }]);
  assert.deepEqual(state.client_calls, [issued()], 'conversation messages carry issued client_calls at the top level');
});

test('get_page_controls is claimed and receipted like every other issued call', async () => {
  const f = fixture();
  const claims = [];
  f.deps.claim = async (task, call) => {
    claims.push([task, call]);
    f.counts.claim++;
    return { success: true, request: { observe: true } };
  };
  f.deps.dispatch = async (_action, claim) => {
    f.counts.dispatch++;
    assert.deepEqual(claim.request, { observe: true });
    return { ok: true, summary: '已读取当前可用的页面入口', data: {} };
  };
  const issuedAction = clientCallAction(issued());
  const result = await f.runner.run(issuedAction, T(30), issuedAction.approval_granted);
  assert.equal(result.ok, true);
  assert.deepEqual(claims, [[T(30), issued().id]]);
  assert.deepEqual(f.counts, { claim: 1, dispatch: 1, save: 1 });
  /* Polled again before the next state read: the journal answers, nothing runs twice. */
  await createActionRunner(f.deps).run(issuedAction, T(30));
  assert.equal(f.counts.dispatch, 1);
});

test("interact_page reads its control from the claim's request ({control: the model's arguments})", async () => {
  const { writeUserInfo } = await import('@/lib/hooks.ts');
  const { dispatchAssistantAction } = await import('@/lib/assistant/siteActions.ts');
  writeUserInfo({ token: 'tok', csrfToken: 'c' });
  const control = { control_id: 'nav.tasks', action: 'click', page_instance: 'p_1' };
  const pageAction = {
    name: 'interact_page',
    arguments: control,
    call_id: issued().id,
    risk: 'read',
    approval_granted: false,
  };
  const opened = await dispatchAssistantAction('tok', 'p_1', pageAction, {
    success: true,
    request: { control },
  });
  assert.equal(opened.ok, true);
  assert.equal(opened.defer_navigation, '/tasks');
  const stale = await dispatchAssistantAction('tok', 'p_1', pageAction, { success: true, control });
  assert.equal(stale.ok, false, "a control outside `request` is not the server's envelope");
  const otherPage = await dispatchAssistantAction('tok', 'p_2', pageAction, {
    success: true,
    request: { control },
  });
  assert.equal(otherPage.error, 'manual_control');
});

test('assistant state parses persisted thinking traces and raises reply/thinking caps for 512K models', () => {
  assert.equal(MAX_REPLY, 131_072);
  assert.equal(MAX_THINKING, 131_072);
  const state = parseState({
    conversation: { id: T(2), revision: 1 },
    messages: [
      { id: 'm1', role: 'user', content: '帮我查任务', thinking: '   ' },
      { id: 'm2', role: 'assistant', content: '已经查好了', thinking: '先读取任务列表，再汇总奖励' },
    ],
    active_turns: [],
    client_calls: [],
  });
  assert.equal('thinking' in state.messages[0], false, 'blank thinking is omitted');
  assert.equal(state.messages[1].thinking, '先读取任务列表，再汇总奖励');
});

test('SSE parser supports comments, multi-line data frames, sync events, and EOF flush', async () => {
  const { createSseParser } = await import('@/lib/api/assistant.ts');
  const received = [];
  const parser = createSseParser((event) => received.push(event));
  parser.push(': connected\r\n\r\n');
  parser.push('data: {"type":"sync"}\r\n\r\n');
  parser.push('data: {\n');
  parser.push('data: "type":"thinking","text":"先想"\n');
  parser.push('data: }\n\n');
  parser.push('data: {"type":"delta","text":"你好"}');
  parser.finish();
  assert.deepEqual(received, [{ type: 'sync' }, { type: 'thinking', text: '先想' }, { type: 'delta', text: '你好' }]);
});

test('assistant Markdown formatter protects code blocks, inline code, tables, and trailing streaming pipes', async () => {
  const { formatAssistantMarkdown, splitStreamingMarkdown } = await import('@/lib/assistant/format.ts');
  assert.equal(formatAssistantMarkdown('第一句||第二句'), '第一句\n\n第二句');
  assert.equal(formatAssistantMarkdown('用 `a || b` 或 || 换段'), '用 `a || b` 或 \n\n 换段');
  const fenced = '前文||后文\n```js\nconst ok = a || b;\n```\n结尾||再见';
  assert.equal(formatAssistantMarkdown(fenced), '前文\n\n后文\n```js\nconst ok = a || b;\n```\n结尾\n\n再见');
  const table = '| A | B |\n|---|---|\n| 1 || 2 |';
  assert.equal(formatAssistantMarkdown(table), table, 'GFM table rows are untouched');
  assert.equal(formatAssistantMarkdown('你好|', true), '你好', 'holds back trailing single pipe while streaming');
  assert.equal(formatAssistantMarkdown('你好|', false), '你好|', 'keeps trailing single pipe when settled');

  const split = splitStreamingMarkdown('第一段\n\n```ts\nconst x = 1;\n\nconst y = 2;\n```\n\n正在输出');
  assert.deepEqual(split.settled, ['第一段', '```ts\nconst x = 1;\n\nconst y = 2;\n```']);
  assert.equal(split.active, '正在输出');

  const withRef = splitStreamingMarkdown('见 [官网][1]\n\n[1]: https://example.test');
  assert.deepEqual(withRef.settled, []);
  assert.equal(withRef.active, '见 [官网][1]\n\n[1]: https://example.test');
});

test('usableReply accepts emoji replies while still rejecting stray punctuation', async () => {
  const { usableReply } = await import('@/lib/assistant/session.ts');
  assert.equal(usableReply('🦄✨'), '🦄✨');
  assert.equal(usableReply('你好'), '你好');
  assert.equal(usableReply('...'), '');
  assert.equal(usableReply('—'), '');
});

test('ChatBubble preserves default /messages DOM when aside is omitted and anchors aside beside own bubbles', () => {
  const hooks = createReactHarness();
  const { default: ChatBubble } = loadTsModule('components/ChatBubble.tsx', {
    resolveImports: false,
    overrides: {
      ...hooks.dependencies,
      '@/lib/utils': { cn: (...parts) => parts.filter(Boolean).join(' ') },
    },
  });

  const plainMessage = ChatBubble({ own: true, children: '你好' });
  const plainChildren = Array.isArray(plainMessage.props.children)
    ? plainMessage.props.children.filter(Boolean)
    : [plainMessage.props.children].filter(Boolean);
  assert.equal(plainChildren.length, 1, 'omitting aside keeps the single-column /messages DOM unchanged');
  assert.equal(plainMessage.props.className.includes('gap-1'), false);

  const marker = { type: 'button', props: { 'aria-label': '删除' } };
  const ownWithAside = ChatBubble({ own: true, children: '你好', aside: marker });
  const ownChildren = ownWithAside.props.children.filter(Boolean);
  assert.equal(ownChildren.length, 2);
  assert.equal(ownChildren[0].props.children, marker, 'own bubble places aside immediately to its left');

  const incomingWithAside = ChatBubble({ own: false, children: '回复', aside: marker });
  const incomingChildren = incomingWithAside.props.children.filter(Boolean);
  assert.equal(incomingChildren.length, 2);
  assert.equal(incomingChildren[1].props.children, marker, 'incoming bubble places aside immediately to its right');
});

test('assistant image compression helpers validate MIME, scaling, base64 sizing and wire limits', async () => {
  const {
    bytesToBase64,
    compressWithEncoder,
    computeScaledDimensions,
    estimateBase64Bytes,
    MAX_TOTAL_CHAT_IMAGE_BYTES,
    resolveInputImageMime,
    stripDataUrlPrefix,
    TARGET_IMAGE_BYTES,
    TINY_PNG_BYTES,
    validateChatImages,
  } = await import('@/lib/assistant/imageCompress.ts');

  assert.equal(resolveInputImageMime('image/jpeg'), 'image/jpeg');
  assert.equal(resolveInputImageMime('image/jpg'), 'image/jpeg');
  assert.equal(resolveInputImageMime('', 'pony.WEBP'), 'image/webp');
  assert.equal(resolveInputImageMime('', 'anim.gif'), 'image/gif');
  assert.equal(resolveInputImageMime('image/svg+xml', 'x.svg'), null);
  assert.equal(resolveInputImageMime('application/pdf', 'doc.pdf'), null);

  assert.deepEqual(computeScaledDimensions(800, 600, 1280), { width: 800, height: 600 }, 'never upscales');
  assert.deepEqual(computeScaledDimensions(2560, 1440, 1280), { width: 1280, height: 720 });
  assert.deepEqual(computeScaledDimensions(1000, 2000, 1280), { width: 640, height: 1280 });

  const sample = new Uint8Array([0, 1, 2, 253, 254, 255, 42]);
  const b64 = bytesToBase64(sample);
  assert.equal(estimateBase64Bytes(b64), sample.byteLength);
  assert.deepEqual(stripDataUrlPrefix(`data:image/webp;base64,${b64}`), { mimeType: 'image/webp', base64: b64 });
  assert.equal(stripDataUrlPrefix(b64), null);

  const validImg = { mime_type: 'image/webp', data: b64, width: 640, height: 480 };
  validateChatImages([validImg, validImg, validImg, validImg]);
  assert.throws(() => validateChatImages([validImg, validImg, validImg, validImg, validImg]), /最多发送 4 张/);
  assert.throws(() => validateChatImages([{ ...validImg, mime_type: 'image/gif' }]), /仅支持/);
  assert.throws(() => validateChatImages([{ ...validImg, data: `data:image/webp;base64,${b64}` }]), /编码格式/);
  assert.throws(() => validateChatImages([{ ...validImg, width: 0 }]), /尺寸无效/);
  const big520k = bytesToBase64(new Uint8Array(520 * 1024));
  assert.throws(() => validateChatImages([{ ...validImg, data: big520k }]), /超过限制/);
  const chunk512k = bytesToBase64(new Uint8Array(512 * 1024));
  validateChatImages([
    { ...validImg, data: chunk512k },
    { ...validImg, data: chunk512k },
    { ...validImg, data: chunk512k },
    { ...validImg, data: chunk512k },
  ]);
  assert.equal(4 * 512 * 1024, MAX_TOTAL_CHAT_IMAGE_BYTES);

  // 1. Tiny PNG stays lossless PNG without invoking lossy WebP.
  const pngCalls = [];
  const tinyPng = await compressWithEncoder({
    sourceWidth: 640,
    sourceHeight: 480,
    sourceMime: 'image/png',
    sourceBytes: TINY_PNG_BYTES - 1024,
    encode: async (w, h, mime, q) => {
      pngCalls.push([w, h, mime, q]);
      return { mimeType: 'image/png', bytes: 80 * 1024 };
    },
  });
  assert.equal(tinyPng.mimeType, 'image/png');
  assert.deepEqual(pngCalls, [[640, 480, 'image/png', undefined]]);

  // 2. WebP encoder unavailable (returns image/png) falls back automatically to JPEG & steps quality.
  const fallbackCalls = [];
  const fallback = await compressWithEncoder({
    sourceWidth: 2400,
    sourceHeight: 1600,
    sourceMime: 'image/jpeg',
    sourceBytes: 3 * 1024 * 1024,
    encode: async (w, h, mime, q) => {
      fallbackCalls.push([w, h, mime, q]);
      if (mime === 'image/webp') return { mimeType: 'image/png', bytes: 900 * 1024 };
      return { mimeType: 'image/jpeg', bytes: q && q <= 0.72 ? TARGET_IMAGE_BYTES - 10_000 : 320 * 1024 };
    },
  });
  assert.equal(fallback.mimeType, 'image/jpeg');
  assert.equal(fallback.width, 1280);
  assert.equal(fallback.height, 853);
  assert.deepEqual(fallbackCalls, [
    [1280, 853, 'image/webp', 0.82],
    [1280, 853, 'image/jpeg', 0.82],
    [1280, 853, 'image/jpeg', 0.72],
  ]);

  // 3. Steps edge down from 1280 -> 960 -> 768 when needed to reach target size.
  const shrunk = await compressWithEncoder({
    sourceWidth: 3000,
    sourceHeight: 2000,
    sourceMime: 'image/png',
    sourceBytes: 5 * 1024 * 1024,
    encode: async (w, _h, mime, q) => ({
      mimeType: mime,
      bytes: w <= 960 && q === 0.5 ? TARGET_IMAGE_BYTES - 1 : 400 * 1024,
    }),
  });
  assert.equal(shrunk.mimeType, 'image/webp');
  assert.equal(shrunk.width, 960);

  // 4. Rejects cleanly when even the smallest candidate exceeds 512 KiB.
  await assert.rejects(
    compressWithEncoder({
      sourceWidth: 2000,
      sourceHeight: 2000,
      sourceMime: 'image/jpeg',
      sourceBytes: 6 * 1024 * 1024,
      encode: async (_w, _h, mime) => ({ mimeType: mime, bytes: 600 * 1024 }),
    }),
    /超过限制/,
  );
});

test('parseState preserves multimodal image metadata including image-only user messages', () => {
  const state = parseState({
    conversation: { id: T(3), revision: 2 },
    messages: [
      {
        id: 'm-img-1',
        role: 'user',
        content: '',
        images: [
          { mime_type: 'image/webp', width: 1280, height: 720 },
          { mime_type: 'image/jpeg', width: 800, height: 600 },
          { mime_type: 'image/gif', width: 0, height: 0 },
        ],
      },
      {
        id: 'm-img-2',
        role: 'assistant',
        content: '这是紫悦的同人插画！',
      },
    ],
    active_turns: [],
    client_calls: [],
  });
  assert.equal(state.messages.length, 2);
  assert.equal(state.messages[0].content, '');
  assert.deepEqual(state.messages[0].images, [
    { mime_type: 'image/webp', width: 1280, height: 720 },
    { mime_type: 'image/jpeg', width: 800, height: 600 },
  ]);
  assert.equal('images' in state.messages[1], false);
});

test('proxy route buffers native multimodal /me/assistant/conversations/{id}/turns payloads up to 6 MiB whole without chunking', async () => {
  let captured;
  const route = loadTsModule('app/api/v1/[...path]/route.ts', {
    jsx: false,
    overrides: {
      'next/cache': { revalidateTag: () => {} },
      '@/lib/blockFilters.server': {
        BLOCK_FILTERS_CACHE_TAG: 'a',
        PUBLIC_BLACKLIST_CACHE_TAG: 'b',
        clearBlockFiltersMemo: () => {},
        clearPublicBlacklistMemo: () => {},
      },
      '@/lib/constants': { COOKIE_KEYS: {}, SITE_STATUS_CACHE_TAG: 'c' },
      '@/lib/upstream.server': { upstreamOrigin: () => 'https://picpony.top' },
    },
    globals: {
      AbortSignal: {
        any: (signals) => AbortSignal.any(signals),
        timeout: () => new AbortController().signal,
      },
      fetch: async (_url, init) => {
        captured = init;
        return Response.json({ id: T(42), state: 'queued', conversation_revision: 1 });
      },
    },
  });

  const payload = JSON.stringify({ prompt: '看图', images: [{ data: 'A'.repeat(5 * 1024 * 1024) }] });
  const payloadBytes = Buffer.byteLength(payload, 'utf8');
  const nativeReq = new Request(`https://app.invalid/api/v1/me/assistant/conversations/${T(1)}/turns`, {
    method: 'POST',
    body: payload,
    headers: { 'content-type': 'application/json', 'content-length': String(payloadBytes) },
  });
  Object.defineProperty(nativeReq, 'nextUrl', {
    value: new URL(`https://app.invalid/api/v1/me/assistant/conversations/${T(1)}/turns`),
  });
  const nativeResponse = await route.POST(nativeReq, {
    params: Promise.resolve({ path: ['me', 'assistant', 'conversations', T(1), 'turns'] }),
  });
  assert.equal(nativeResponse.status, 200);
  assert.equal(
    Object.prototype.toString.call(captured.body),
    '[object ArrayBuffer]',
    'native /conversations/{id}/turns buffers 5 MiB multimodal payloads up to 6 MiB whole with Content-Length',
  );
  assert.equal(captured.body.byteLength, payloadBytes);

  // SSE proxy always strips buffering/transform headers when upstream returns text/event-stream,
  // even if the client omitted Accept: text/event-stream (e.g. fetch-based SSE).
  const sseRoute = loadTsModule('app/api/v1/[...path]/route.ts', {
    jsx: false,
    overrides: {
      'next/cache': { revalidateTag: () => {} },
      '@/lib/blockFilters.server': {
        BLOCK_FILTERS_CACHE_TAG: 'a',
        PUBLIC_BLACKLIST_CACHE_TAG: 'b',
        clearBlockFiltersMemo: () => {},
        clearPublicBlacklistMemo: () => {},
      },
      '@/lib/constants': { COOKIE_KEYS: {}, SITE_STATUS_CACHE_TAG: 'c' },
      '@/lib/upstream.server': { upstreamOrigin: () => 'https://picpony.top' },
    },
    globals: {
      AbortSignal: {
        any: (signals) => AbortSignal.any(signals),
        timeout: () => new AbortController().signal,
      },
      fetch: async () =>
        new Response('data: {"type":"sync"}\n\n', {
          status: 200,
          headers: { 'content-type': 'text/event-stream; charset=utf-8' },
        }),
    },
  });
  const sseReq = new Request(`https://app.invalid/api/v1/me/assistant/tasks/${T(2)}/events`, {
    method: 'GET',
  });
  Object.defineProperty(sseReq, 'nextUrl', {
    value: new URL(`https://app.invalid/api/v1/me/assistant/tasks/${T(2)}/events`),
  });
  const sseRes = await sseRoute.GET(sseReq, {
    params: Promise.resolve({ path: ['me', 'assistant', 'tasks', T(2), 'events'] }),
  });
  assert.equal(sseRes.headers.get('cache-control'), 'no-cache, no-store, no-transform');
  assert.equal(sseRes.headers.get('x-accel-buffering'), 'no');
});

test('session.cancel() stops a streaming turn via native /conversations/{cid}/turns/{tid}/cancellation without an error banner', async () => {
  env.window.location = { origin: 'https://app.invalid', pathname: '/policy', search: '' };
  const { writeUserInfo } = await import('@/lib/hooks.ts');
  const { createAssistantSession } = await import('@/lib/assistant/session.ts');
  writeUserInfo({ token: 'tok-cancel', csrfToken: 'csrf-cancel' });

  const cid = T(70);
  const taskId = T(77);
  const quotaPayload = {
    enabled: true,
    user_enabled: true,
    revision: 2,
    config_revision: 1,
    daily_points: 10,
    points_per_coin: 5,
    daily_remaining: 10,
    purchased_remaining: 5,
    remaining: 15,
    reserved: 0,
    coins: 20,
  };

  let cancelled = false;
  let cancelBody = null;
  let cancelIdempotencyKey = '';
  let streamAborted = false;

  env.setFetch(async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const pathname = new URL(url, 'http://localhost').pathname;
    const method = (init.method ?? 'GET').toUpperCase();
    if (pathname === '/api/v1/me/assistant/runtime') {
      return Response.json({ model_configured: true, quota: quotaPayload });
    }
    if (pathname === '/api/v1/me/assistant/quota') {
      return Response.json(quotaPayload);
    }
    if (pathname === '/api/v1/me/assistant/conversations' && method === 'GET') {
      return Response.json({
        conversations: [{ id: cid, client_key: 'account-cloud-v1', title: '彩彩 AI', revision: 3 }],
      });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cid}/messages` && method === 'GET') {
      return Response.json({
        conversation: { id: cid, revision: 3 },
        messages: [],
        active_turns: [],
        client_calls: [],
      });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cid}/turns` && method === 'POST') {
      const body = JSON.parse(String(init.body));
      assert.equal(body.expected_revision, 3);
      assert.equal(body.prompt, '帮我写一段很长的回复');
      assert.equal('session_key' in body, false);
      return Response.json(
        {
          id: taskId,
          state: 'queued',
          code: null,
          conversation_revision: 4,
          messages: [],
          pending_confirmation: null,
          client_calls: [],
          notice: null,
        },
        { status: 202 },
      );
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cid}/turns/${taskId}` && method === 'GET') {
      return Response.json({
        id: taskId,
        state: cancelled ? 'cancelled' : 'running',
        code: cancelled ? 'USER_CANCELLED' : null,
        conversation_revision: cancelled ? 5 : 4,
        messages: [],
        pending_confirmation: null,
        client_calls: [],
        notice: null,
      });
    }
    if (pathname === `/api/v1/me/assistant/tasks/${taskId}/events`) {
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode('data: {"type":"delta","text":"正在生成内容"}\n\n'));
          init.signal?.addEventListener(
            'abort',
            () => {
              streamAborted = true;
              try {
                controller.close();
              } catch {}
            },
            { once: true },
          );
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cid}/turns/${taskId}/cancellation` && method === 'POST') {
      cancelBody = JSON.parse(String(init.body));
      cancelIdempotencyKey = new Headers(init.headers).get('Idempotency-Key') ?? '';
      cancelled = true;
      return Response.json({
        id: taskId,
        state: 'cancelled',
        code: 'USER_CANCELLED',
        conversation_revision: 5,
        messages: [],
        pending_confirmation: null,
        client_calls: [],
        notice: null,
      });
    }
    throw new Error(`Unexpected fetch in cancel test: ${method} ${pathname}`);
  });

  const session = createAssistantSession('tok-cancel', '99', {
    active: () => true,
    navigate: async () => {},
  });
  try {
    session.setActive(true);
    await session.restore();
    session.setDraft('帮我写一段很长的回复');
    const sendPromise = session.send();

    for (let i = 0; i < 40; i += 1) {
      if (session.getSnapshot().task?.id === taskId && session.getSnapshot().streamingActive) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(session.getSnapshot().task?.id, taskId, 'active task is visible before cancel');
    assert.equal(session.getSnapshot().busy, true, 'session is busy while follow() runs');

    await session.cancel();
    await sendPromise;

    const final = session.getSnapshot();
    assert.deepEqual(cancelBody, { expected_revision: 4 }, 'posts { expected_revision } to native cancellation');
    assert.ok(cancelIdempotencyKey.length > 0, 'native cancellation carries Idempotency-Key');
    assert.equal(streamAborted, true, 'aborts live SSE stream immediately');
    assert.equal(final.task, null);
    assert.equal(final.busy, false);
    assert.equal(final.cancelling, false);
    assert.equal(final.live.length, 0);
    assert.equal(final.error, '', 'user-initiated stop does not trigger an ErrorRetry banner');
    assert.equal(final.status, '已停止生成');
  } finally {
    session.dispose();
  }
});

test('all 11 backend tools, 8 reward tasks, and 22 call_site_api endpoints have clean Chinese labels with zero snake_case leaks', async () => {
  assert.equal(READ_ENDPOINTS.size, 12);
  assert.equal(WRITE_ENDPOINTS.size, 10);
  const backendTools = [
    'account_summary',
    'my_collections',
    'assistant_quota_status',
    'my_task_status',
    'claim_task_reward',
    'get_site_api_catalog',
    'call_site_api',
    'get_page_controls',
    'interact_page',
    'search_by_image',
    'search_images',
  ];
  assert.equal(toolLabel('search_images', {}), '按标签搜图');
  for (const name of backendTools) {
    const label = toolLabel(name, {});
    assert.ok(label.length > 0 && !/[a-z]_[a-z]/.test(label), `toolLabel(${name}) must be Chinese: ${label}`);
  }
  const tasks = [
    'login',
    'fav',
    'share',
    'comment',
    'weekly_upload',
    'novice_bind_api',
    'novice_verify_api',
    'novice_set_bg',
  ];
  for (const task of tasks) {
    const tLabel = toolLabel('claim_task_reward', { task });
    const aLabel = actionLabel({
      name: 'claim_task_reward',
      arguments: { task },
      call_id: 'c',
      risk: 'write_confirm',
      approval_granted: false,
    });
    assert.ok(!tLabel.includes(task), `toolLabel must not leak ${task}: ${tLabel}`);
    assert.ok(!aLabel.includes(task), `actionLabel must not leak ${task}: ${aLabel}`);
    assert.ok(aLabel.startsWith('领取任务奖励（'), aLabel);
  }
  for (const ep of [...READ_ENDPOINTS, ...WRITE_ENDPOINTS]) {
    const label = toolLabel('call_site_api', { endpoint: ep });
    assert.ok(label.startsWith('执行操作 · ') && !/[a-z]_[a-z]/.test(label), `endpoint ${ep} label: ${label}`);
  }
  assert.equal(
    toolLabel('call_site_api', { endpoint: 'tasks_shop/get_shop_items' }),
    '执行操作 · 查询商店商品',
    'namespaced domain/endpoint normalizes cleanly',
  );
  assert.equal(toolLabel('get_site_api_catalog', { domain: 'tasks_shop' }), '查询可用功能 · 任务与商店');
  assert.equal(
    actionLabel({
      name: 'interact_page',
      arguments: { control_id: 'nav.subscriptions', action: 'click' },
      call_id: 'c',
      risk: 'read',
      approval_granted: false,
    }),
    '前往「标签订阅」页面',
  );
  assert.equal(
    actionIsWrite({
      name: 'interact_page',
      arguments: { control_id: 'nav.subscriptions', action: 'fill', value: 'x' },
      call_id: 'c',
      risk: 'read',
      approval_granted: false,
    }),
    true,
    'non-click or non-empty value on nav.* is treated as a write and unsupported',
  );
  assert.equal(
    actionSupported({
      name: 'interact_page',
      arguments: { control_id: 'nav.subscriptions', action: 'click', value: 'x' },
      call_id: 'c',
      risk: 'read',
      approval_granted: false,
    }),
    false,
  );
  assert.equal(
    actionLabel({
      name: 'call_site_api',
      arguments: { endpoint: 'set_image_fave_folders', parameters: { image_id: 42, folder_ids: [] } },
      call_id: 'c',
      risk: 'write_confirm',
      approval_granted: false,
    }),
    '取消收藏图片 42',
  );
  assert.equal(
    actionLabel({
      name: 'call_site_api',
      arguments: { endpoint: 'save_my_ponies', parameters: { ponies: [] } },
      call_id: 'c',
      risk: 'write_confirm',
      approval_granted: false,
    }),
    '清空桌面小马',
  );
  assert.equal(
    actionLabel(
      {
        name: 'call_site_api',
        arguments: { endpoint: 'toggle_fave', parameters: { image_id: 7, folder_id: 12 } },
        call_id: 'c',
        risk: 'write_confirm',
        approval_granted: false,
      },
      (id) => (id === 12 ? '壁纸' : undefined),
    ),
    '收藏图片 7 至 「壁纸」（12）',
  );

  // Verify all 12 READ_ENDPOINTS map to real `/api/v1` endpoints in readAssistantSiteInfo.
  const { writeUserInfo } = await import('@/lib/hooks.ts');
  const { readAssistantSiteInfo } = await import('@/lib/api/assistant.ts');
  writeUserInfo({ token: 'tok-reads', csrfToken: 'c' });
  const requested = [];
  env.setFetch(async (input) => {
    const url = typeof input === 'string' ? input : input.url;
    requested.push(new URL(url, 'http://localhost').pathname);
    return Response.json({ ok: true });
  });
  for (const ep of READ_ENDPOINTS) {
    await readAssistantSiteInfo('tok-reads', ep, ep === 'get_faves' ? { folder_id: 5 } : {});
  }
  assert.equal(requested.length, 12);
  assert.ok(requested.includes('/api/v1/ponies'));
  assert.ok(requested.includes('/api/v1/shop/items'));
  assert.ok(requested.includes('/api/v1/me/badges'));
  assert.ok(requested.includes('/api/v1/me/unread-counts'));
  assert.ok(requested.includes('/api/v1/announcements/latest'));
});

test('assistantPageContext stays under backend 1536-byte cap even on extreme search URLs and hides privacy paths', async () => {
  env.window.location = {
    origin: 'https://app.invalid',
    pathname: '/search',
    search: `?q=${encodeURIComponent('紫悦 高清 壁纸 '.repeat(120))}&sort=score&dir=desc`,
  };
  const { assistantPageContext } = await import('@/lib/assistant/siteActions.ts');
  const ctx = assistantPageContext(`p_${T(1)}`);
  const bytes = Buffer.byteLength(JSON.stringify(ctx), 'utf8');
  assert.ok(bytes <= 1400, `page_context must stay <= 1400 UTF-8 bytes, got ${bytes}`);

  env.window.location = { origin: 'https://app.invalid', pathname: '/favorites/privacy/123', search: '' };
  const priv = assistantPageContext(`p_${T(2)}`);
  assert.equal(priv.path, '/favorites', 'privacy space path is never exposed');
});

test('PendingChat preserves imageCount across reload and runner marks cached claims acknowledged for pruning', async () => {
  const parsed = parsePendingChat(JSON.stringify({ requestId: 'req-1', message: '看图', imageCount: 2 }));
  assert.deepEqual(parsed, { requestId: 'req-1', message: '看图', imageCount: 2 });
  assert.deepEqual(parsePendingChat(JSON.stringify({ requestId: 'req-2', message: '纯文本', imageCount: 99 })), {
    requestId: 'req-2',
    message: '纯文本',
  });

  const f = fixture();
  for (let i = 1; i <= 150; i += 1) {
    const taskId = T(i);
    const callId = `cached-${i}`;
    f.deps.claim = async () => ({
      success: true,
      cached: true,
      result: { ok: true, summary: 'ok', data: { task_id: taskId, call_id: callId, data: {} } },
    });
    const res = await f.runner.run({ ...action(), call_id: callId }, taskId, true);
    assert.equal(res.ok, true);
  }
  assert.equal(f.journal.get(T(150), 'cached-150')?.acknowledged, true);
  assert.equal(f.journal.get(T(1), 'cached-1'), undefined, 'acknowledged cached receipts prune cleanly past 128');
});

test('session handles native turns, confirmed interact_page, confirmed server write, backend failure notice, transient attachment send, and cancel-during-action cleanly', async () => {
  const { writeUserInfo } = await import('@/lib/hooks.ts');
  const { createAssistantSession } = await import('@/lib/assistant/session.ts');
  const { cancelAssistantTurn } = await import('@/lib/api/assistant.ts');
  writeUserInfo({ token: 'tok-flow', csrfToken: 'csrf-flow' });

  const quotaPayload = {
    enabled: true,
    user_enabled: true,
    revision: 1,
    config_revision: 1,
    daily_points: 10,
    points_per_coin: 5,
    daily_remaining: 10,
    purchased_remaining: 0,
    remaining: 10,
    reserved: 0,
    coins: 20,
  };

  // 1. cancelAssistantTurn rejects cleanly on backend 409 refusal.
  env.setFetch(async () =>
    Response.json({ error: { code: 'HISTORY_CONFLICT', message: '聊天记录已更新，请刷新后取消' } }, { status: 409 }),
  );
  await assert.rejects(cancelAssistantTurn('tok-flow', T(98), T(99), 1), /聊天记录已更新，请刷新后取消/);

  // 2. Confirmed interact_page dispatches with name='interact_page', preserves persisted message UUID, and recovers once from 409 HISTORY_CONFLICT.
  const cid1 = T(200);
  const taskId = T(201);
  const pendingId = T(202);
  const callId = T(203);
  const msgId = T(204);
  const navigated = [];
  let savedReceipt = null;
  let capturedPageInstance = '';
  let turnPoll = 0;
  let turnCreateAttempts = 0;
  let convCreated = false;

  env.setFetch(async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const pathname = new URL(url, 'http://localhost').pathname;
    const method = (init.method ?? 'GET').toUpperCase();
    if (pathname === '/api/v1/me/assistant/runtime') {
      return Response.json({ model_configured: true, quota: quotaPayload });
    }
    if (pathname === '/api/v1/me/assistant/quota') return Response.json(quotaPayload);
    if (pathname === '/api/v1/me/assistant/permissions') return Response.json({ mode: 'default', revision: 1 });
    if (pathname === '/api/v1/me/assistant/conversations' && method === 'GET') {
      return Response.json({
        conversations: convCreated ? [{ id: cid1, client_key: 'account-cloud-v1', title: '彩彩 AI', revision: 0 }] : [],
      });
    }
    if (pathname === '/api/v1/me/assistant/conversations' && method === 'POST') {
      convCreated = true;
      return Response.json({ id: cid1, client_key: 'account-cloud-v1', title: '彩彩 AI', revision: 0 });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cid1}/messages` && method === 'GET') {
      return Response.json({
        conversation: { id: cid1, revision: turnCreateAttempts > 0 ? 2 : 0 },
        messages: [],
        active_turns: [],
        client_calls: [],
      });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cid1}/turns` && method === 'POST') {
      turnCreateAttempts += 1;
      const body = JSON.parse(String(init.body));
      capturedPageInstance = body.page_context.page_instance;
      if (turnCreateAttempts === 1) {
        return Response.json(
          { error: { code: 'HISTORY_CONFLICT', message: '聊天记录已更新，请刷新后发送' } },
          { status: 409 },
        );
      }
      assert.equal(body.expected_revision, 2, 'retries turn creation with refreshed conversation revision');
      return Response.json(
        {
          id: taskId,
          state: 'queued',
          code: null,
          conversation_revision: 3,
          messages: [],
          pending_confirmation: null,
          client_calls: [],
          notice: null,
        },
        { status: 202 },
      );
    }
    if (pathname === `/api/v1/me/assistant/tasks/${taskId}/events`) {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: {"type":"paused"}\n\n'));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cid1}/turns/${taskId}` && method === 'GET') {
      turnPoll += 1;
      if (turnPoll === 1) {
        return Response.json({
          id: taskId,
          state: 'waiting_confirmation',
          code: null,
          conversation_revision: 3,
          messages: [],
          pending_confirmation: {
            id: pendingId,
            operation: 'interact_page',
            arguments: { control_id: 'nav.tasks', action: 'click', page_instance: capturedPageInstance },
            expires_at: '2099-01-01T00:00:00Z',
          },
          client_calls: [],
          notice: null,
        });
      }
      return Response.json({
        id: taskId,
        state: 'done',
        code: null,
        conversation_revision: 4,
        messages: [{ id: msgId, sequence: 2, content: '已为你打开任务页', thinking: '' }],
        pending_confirmation: null,
        client_calls: [],
        notice: null,
      });
    }
    if (pathname === `/api/v1/me/assistant/action-requests/${pendingId}/confirmations`) {
      return Response.json({
        success: true,
        status: 'running',
        dispatched: true,
        call_id: callId,
        request: { control: { control_id: 'nav.tasks', action: 'click', page_instance: capturedPageInstance } },
      });
    }
    if (pathname === '/api/v1/me/assistant/api-claims') {
      return Response.json({
        success: true,
        request: { control: { control_id: 'nav.tasks', action: 'click', page_instance: capturedPageInstance } },
      });
    }
    if (pathname === '/api/v1/me/assistant/receipts') {
      savedReceipt = JSON.parse(String(init.body)).result;
      return Response.json({ success: true, result: savedReceipt });
    }
    throw new Error(`Unexpected fetch in interact_page test: ${method} ${pathname}`);
  });

  const session1 = createAssistantSession('tok-flow', '201', {
    active: () => true,
    navigate: async (href) => {
      navigated.push(href);
    },
  });
  try {
    session1.setActive(true);
    await session1.restore();
    assert.equal(convCreated, true, 'creates cloud conversation automatically when missing');
    session1.setDraft('带我去任务页');
    await session1.send();
    assert.equal(turnCreateAttempts, 2, 'recovers once from 409 HISTORY_CONFLICT');
    assert.equal(session1.getSnapshot().task?.pending_id, pendingId);

    await session1.decide('confirm');
    assert.deepEqual(navigated, ['/tasks'], 'confirmed interact_page executes navigation');
    assert.equal(savedReceipt?.name, 'interact_page');
    assert.equal(savedReceipt?.ok, true);
    assert.equal(session1.getSnapshot().error, '');
    assert.equal(session1.getSnapshot().messages.at(-1)?.content, '已为你打开任务页');
    assert.equal(session1.getSnapshot().messages.at(-1)?.id, msgId, 'retains persisted assistant message UUID');
  } finally {
    session1.dispose();
  }

  // 3. Confirmed server write (claim_task_reward) with empty reply settles cleanly without bogus error.
  const cid2 = T(300);
  const taskId2 = T(301);
  const pendingId2 = T(302);
  let rewardPolls = 0;
  env.setFetch(async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const pathname = new URL(url, 'http://localhost').pathname;
    const method = (init.method ?? 'GET').toUpperCase();
    if (pathname === '/api/v1/me/assistant/runtime') {
      return Response.json({ model_configured: true, quota: quotaPayload });
    }
    if (pathname === '/api/v1/me/assistant/quota') return Response.json(quotaPayload);
    if (pathname === '/api/v1/me/assistant/conversations' && method === 'GET') {
      return Response.json({
        conversations: [{ id: cid2, client_key: 'account-cloud-v1', title: '彩彩 AI', revision: 5 }],
      });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cid2}/messages` && method === 'GET') {
      return Response.json({
        conversation: { id: cid2, revision: 5 },
        messages: [],
        active_turns: [{ id: taskId2, state: 'waiting_confirmation' }],
        client_calls: [],
      });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cid2}/turns/${taskId2}` && method === 'GET') {
      rewardPolls += 1;
      if (rewardPolls === 1) {
        return Response.json({
          id: taskId2,
          state: 'waiting_confirmation',
          code: null,
          conversation_revision: 5,
          messages: [],
          pending_confirmation: {
            id: pendingId2,
            operation: 'claim_task_reward',
            arguments: { task: 'weekly_upload' },
            expires_at: '2099-01-01T00:00:00Z',
          },
          client_calls: [],
          notice: null,
        });
      }
      return Response.json({
        id: taskId2,
        state: 'done',
        code: null,
        conversation_revision: 6,
        messages: [],
        pending_confirmation: null,
        client_calls: [],
        notice: null,
      });
    }
    if (pathname === `/api/v1/me/assistant/action-requests/${pendingId2}/confirmations`) {
      return Response.json({ success: true, status: 'completed', results: [{ ok: true }] });
    }
    if (pathname === `/api/v1/me/assistant/tasks/${taskId2}/events`) {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: {"type":"done","reply":"","thinking":""}\n\n'));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    throw new Error(`Unexpected fetch in claim_task_reward test: ${method} ${pathname}`);
  });

  const session2 = createAssistantSession('tok-flow', '301', {
    active: () => true,
    navigate: async () => {},
  });
  try {
    session2.setActive(true);
    await session2.restore();
    await session2.resume();
    assert.equal(session2.getSnapshot().task?.pending_id, pendingId2);
    await session2.decide('confirm');
    assert.equal(rewardPolls, 2);
    assert.equal(session2.getSnapshot().error, '', 'confirmed server write does not show empty-reply error');
    assert.equal(session2.getSnapshot().status, '已完成 领取任务奖励（每周上传）');
  } finally {
    session2.dispose();
  }

  // 4. Failed turn surfaces backend `turn.notice` instead of generic fallback copy.
  const cidFail = T(350);
  const taskFail = T(351);
  env.setFetch(async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const pathname = new URL(url, 'http://localhost').pathname;
    const method = (init.method ?? 'GET').toUpperCase();
    if (pathname === '/api/v1/me/assistant/runtime') {
      return Response.json({ model_configured: true, quota: quotaPayload });
    }
    if (pathname === '/api/v1/me/assistant/quota') return Response.json(quotaPayload);
    if (pathname === '/api/v1/me/assistant/conversations' && method === 'GET') {
      return Response.json({
        conversations: [{ id: cidFail, client_key: 'account-cloud-v1', title: '彩彩 AI', revision: 1 }],
      });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cidFail}/messages` && method === 'GET') {
      return Response.json({
        conversation: { id: cidFail, revision: 1 },
        messages: [],
        active_turns: [],
        client_calls: [],
      });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cidFail}/turns` && method === 'POST') {
      return Response.json(
        {
          id: taskFail,
          state: 'queued',
          code: null,
          conversation_revision: 2,
          messages: [],
          pending_confirmation: null,
          client_calls: [],
          notice: null,
        },
        { status: 202 },
      );
    }
    if (pathname === `/api/v1/me/assistant/tasks/${taskFail}/events`) {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: {"type":"failed"}\n\n'));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cidFail}/turns/${taskFail}` && method === 'GET') {
      return Response.json({
        id: taskFail,
        state: 'failed',
        code: 'COMPACTION_FAILED',
        conversation_revision: 3,
        messages: [],
        pending_confirmation: null,
        client_calls: [],
        notice: '对话上下文压缩失败，本次未扣除额度，请稍后重试',
      });
    }
    throw new Error(`Unexpected fetch in failed-notice test: ${method} ${pathname}`);
  });
  const sessionFail = createAssistantSession('tok-flow', '351', {
    active: () => true,
    navigate: async () => {},
  });
  try {
    sessionFail.setActive(true);
    await sessionFail.restore();
    sessionFail.setDraft('长对话测试');
    await sessionFail.send();
    assert.equal(
      sessionFail.getSnapshot().error,
      '对话上下文压缩失败，本次未扣除额度，请稍后重试',
      'surfaces exact backend notice on failed turn',
    );
  } finally {
    sessionFail.dispose();
  }

  // 5. send() clears composer attachments immediately (no duplicate thumbnail), and reload with imageCount blocks retry.
  const cid3 = T(400);
  const fakeAttachment = {
    id: 'att-1',
    payload: { mime_type: 'image/webp', data: 'UklGRg==', width: 64, height: 64 },
    previewUrl: 'blob:test-preview-1',
    bytes: 4,
    name: 'pony.webp',
  };
  let seenAttachmentsDuringSend = null;
  env.setFetch(async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const pathname = new URL(url, 'http://localhost').pathname;
    const method = (init.method ?? 'GET').toUpperCase();
    if (pathname === '/api/v1/me/assistant/runtime') {
      return Response.json({ model_configured: true, quota: quotaPayload });
    }
    if (pathname === '/api/v1/me/assistant/quota') return Response.json(quotaPayload);
    if (pathname === '/api/v1/me/assistant/conversations' && method === 'GET') {
      return Response.json({
        conversations: [{ id: cid3, client_key: 'account-cloud-v1', title: '彩彩 AI', revision: 0 }],
      });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cid3}/messages` && method === 'GET') {
      return Response.json({
        conversation: { id: cid3, revision: 0 },
        messages: [],
        active_turns: [],
        client_calls: [],
      });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cid3}/turns` && method === 'POST') {
      throw new TypeError('network down');
    }
    throw new Error(`Unexpected fetch in attachment test: ${method} ${pathname}`);
  });

  const session3 = createAssistantSession('tok-flow', '401', {
    active: () => true,
    navigate: async () => {},
  });
  try {
    session3.setActive(true);
    await session3.restore();
    session3.addAttachments([fakeAttachment]);
    session3.setDraft('看看这张图');
    const unsub = session3.subscribe(() => {
      if (session3.getSnapshot().pending && seenAttachmentsDuringSend === null) {
        seenAttachmentsDuringSend = session3.getSnapshot().attachments.length;
      }
    });
    await session3.send();
    unsub();
    assert.equal(seenAttachmentsDuringSend, 0, 'composer attachments clear immediately while pending bubble renders');
    assert.equal(
      session3.getSnapshot().attachments.length,
      0,
      'attachments stay cleared after transient network error',
    );
    assert.equal(session3.getSnapshot().pending?.imageCount, 1);
  } finally {
    session3.dispose();
  }

  // Simulate reload: fresh session sees persisted pending.imageCount=1 but no in-memory image bytes.
  const reloaded = createAssistantSession('tok-flow', '401', {
    active: () => true,
    navigate: async () => {},
  });
  try {
    reloaded.setActive(true);
    await reloaded.restore();
    assert.equal(reloaded.getSnapshot().pending?.imageCount, 1);
    await reloaded.send();
    assert.match(reloaded.getSnapshot().error, /图片附件已失效/, 'reloaded multimodal pending blocks text-only resend');
    reloaded.discardPending();
    assert.equal(reloaded.getSnapshot().pending, null);
    assert.equal(reloaded.getSnapshot().draft, '看看这张图');
  } finally {
    reloaded.dispose();
  }

  // 6. cancel() during runActions() does not reconnect SSE or show an error banner on 409 TURN_NOT_RUNNING.
  const cid5 = T(500);
  const taskId5 = T(501);
  const callId5 = T(502);
  const claimStarted = deferred();
  const claimGate = deferred();
  let sseOpens = 0;

  env.setFetch(async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const pathname = new URL(url, 'http://localhost').pathname;
    const method = (init.method ?? 'GET').toUpperCase();
    if (pathname === '/api/v1/me/assistant/runtime') {
      return Response.json({ model_configured: true, quota: quotaPayload });
    }
    if (pathname === '/api/v1/me/assistant/quota') return Response.json(quotaPayload);
    if (pathname === '/api/v1/me/assistant/conversations' && method === 'GET') {
      return Response.json({
        conversations: [{ id: cid5, client_key: 'account-cloud-v1', title: '彩彩 AI', revision: 1 }],
      });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cid5}/messages` && method === 'GET') {
      return Response.json({
        conversation: { id: cid5, revision: 1 },
        messages: [],
        active_turns: [],
        client_calls: [],
      });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cid5}/turns` && method === 'POST') {
      return Response.json(
        {
          id: taskId5,
          state: 'queued',
          code: null,
          conversation_revision: 2,
          messages: [],
          pending_confirmation: null,
          client_calls: [],
          notice: null,
        },
        { status: 202 },
      );
    }
    if (pathname === `/api/v1/me/assistant/tasks/${taskId5}/events`) {
      sseOpens += 1;
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: {"type":"paused"}\n\n'));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cid5}/turns/${taskId5}` && method === 'GET') {
      return Response.json({
        id: taskId5,
        state: 'running',
        code: null,
        conversation_revision: 2,
        messages: [],
        pending_confirmation: null,
        client_calls: [
          {
            id: callId5,
            task_id: taskId5,
            operation: 'get_page_controls',
            arguments: {},
            request: { observe: true },
            risk: 'read',
            created_at: '2026-11-29T00:00:00Z',
          },
        ],
        notice: null,
      });
    }
    if (pathname === '/api/v1/me/assistant/api-claims') {
      claimStarted.resolve();
      await claimGate.promise;
      return Response.json({ success: true, request: { observe: true } });
    }
    if (pathname === '/api/v1/me/assistant/receipts') {
      return Response.json(
        { error: { code: 'TURN_NOT_RUNNING', message: '该对话轮次已结束或已取消，不再接收回执' } },
        { status: 409 },
      );
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cid5}/turns/${taskId5}/cancellation` && method === 'POST') {
      return Response.json({
        id: taskId5,
        state: 'cancelled',
        code: 'USER_CANCELLED',
        conversation_revision: 3,
        messages: [],
        pending_confirmation: null,
        client_calls: [],
        notice: null,
      });
    }
    throw new Error(`Unexpected fetch in cancel-during-action test: ${method} ${pathname}`);
  });

  const session5 = createAssistantSession('tok-flow', '501', {
    active: () => true,
    navigate: async () => {},
  });
  try {
    session5.setActive(true);
    await session5.restore();
    session5.setDraft('查看控件');
    const sendPromise = session5.send();
    await claimStarted.promise;
    const opensBeforeCancel = sseOpens;
    const cancelPromise = session5.cancel();
    claimGate.resolve();
    await Promise.all([cancelPromise, sendPromise]);
    const final = session5.getSnapshot();
    assert.equal(sseOpens, opensBeforeCancel, 'cancel during runActions must not reopen SSE');
    assert.equal(final.streamingActive, false);
    assert.equal(final.task, null);
    assert.equal(final.error, '', '409 TURN_NOT_RUNNING after user cancel does not show an error banner');
    assert.equal(final.status, '已停止生成');
  } finally {
    session5.dispose();
  }
});

test('getAssistantRuntime requires both model_configured and quota.enabled and seeds assistantQuota', async () => {
  const { writeUserInfo } = await import('@/lib/hooks.ts');
  const { getAssistantRuntime } = await import('@/lib/api/assistant.ts');
  const { assistantRuntime, assistantQuota } = await import('@/lib/assistant/queries.ts');
  writeUserInfo({ token: 'tok-rt', csrfToken: 'csrf-rt' });

  const baseQuota = {
    enabled: true,
    user_enabled: true,
    revision: 3,
    config_revision: 1,
    daily_points: 10,
    points_per_coin: 5,
    daily_remaining: 8,
    purchased_remaining: 2,
    remaining: 10,
    reserved: 0,
    coins: 42,
  };
  let nextResponse = { model_configured: false, quota: baseQuota };
  env.setFetch(async (input) => {
    const url = typeof input === 'string' ? input : input.url;
    const pathname = new URL(url, 'http://localhost').pathname;
    if (pathname === '/api/v1/me/assistant/runtime') return Response.json(nextResponse);
    throw new Error(`Unexpected fetch in assistantRuntime test: ${pathname}`);
  });
  try {
    const noModel = await getAssistantRuntime('tok-rt');
    assert.equal(noModel.enabled, false, 'disabled when no assistant model is configured');
    assert.equal(noModel.modelConfigured, false);

    nextResponse = { model_configured: true, quota: { ...baseQuota, enabled: false } };
    const siteOff = await getAssistantRuntime('tok-rt');
    assert.equal(siteOff.enabled, false, 'disabled when site quota switch is off');

    nextResponse = { model_configured: true, quota: baseQuota };
    assistantRuntime.invalidate({ token: 'tok-rt' });
    assistantQuota.invalidate({ token: 'tok-rt' });
    const ready = await assistantRuntime.read({ token: 'tok-rt' });
    assert.equal(ready.enabled, true);
    assert.equal(ready.quota.coins, 42);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(
      assistantQuota.peek({ token: 'tok-rt' }).data?.coins,
      42,
      'reading assistantRuntime populates assistantQuota cache without a second fetch',
    );
    const cachedQuota = await assistantQuota.read({ token: 'tok-rt' });
    assert.equal(cachedQuota.coins, 42, 'subsequent assistantQuota.read uses the fresh entry without hitting /quota');
  } finally {
    assistantRuntime.invalidate({ token: 'tok-rt' });
    assistantQuota.invalidate({ token: 'tok-rt' });
  }
});

/* --- Review part 5 & 7 assistant regressions --- */

test('P5-F6: a read left started by a lost page is asked again; a write left started is not', async () => {
  const { storage } = createStorage();
  const journal = createReceiptJournal(storage, '1');
  const counts = { dispatch: 0 };
  const deps = {
    assertCurrent() {},
    permission: async () => 'default',
    claim: async () => ({
      success: true,
      request: { endpoint: 'get_my_ponies', method: 'GET', query: {} },
    }),
    save: async (receipt) => ({ success: true, result: receipt }),
    dispatch: async () => {
      counts.dispatch += 1;
      return { ok: true, summary: '已读取', data: {} };
    },
    journal,
    failure: (error) => error.message,
    definitive: () => false,
  };
  const taskId = T(10);
  const read = {
    name: 'open_image',
    arguments: { image_id: 5 },
    call_id: 'read-1',
    risk: 'read',
    approval_granted: false,
  };
  journal.start(taskId, 'read-1');
  const result = await createActionRunner(deps).run(read, taskId);
  assert.equal(result.ok, true);
  assert.equal(counts.dispatch, 1);
  /* A claimed read (a site read through the server's claim) likewise. */
  const siteRead = {
    name: 'call_site_api',
    arguments: { endpoint: 'get_my_ponies' },
    call_id: 'read-2',
    risk: 'read',
    approval_granted: false,
  };
  journal.start(taskId, 'read-2');
  assert.equal((await createActionRunner(deps).run(siteRead, taskId)).ok, true);
  assert.equal(counts.dispatch, 2);
  /* A write keeps its guard: a recorded start is never permission to send it again. */
  const write = {
    name: 'call_site_api',
    arguments: { endpoint: 'claim_task', parameters: { task_type: 'login' } },
    call_id: 'write-1',
    risk: 'write',
    approval_granted: false,
  };
  deps.claim = async () => ({
    success: true,
    request: { endpoint: 'claim_task', method: 'POST', body: { task_type: 'login' } },
  });
  journal.start(taskId, 'write-1');
  await assert.rejects(createActionRunner(deps).run(write, taskId, true), UncertainAction);
  const nav = {
    name: 'toggle_unknown_write',
    arguments: {},
    call_id: 'write-2',
    risk: 'write',
    approval_granted: false,
  };
  journal.start(taskId, 'write-2');
  await assert.rejects(createActionRunner(deps).run(nav, taskId, true), UncertainAction);
  assert.equal(counts.dispatch, 2);
});

test('P5-O2: a confirmation card names the folders it acts on', () => {
  const folderAction = {
    name: 'call_site_api',
    call_id: 'c',
    arguments: { endpoint: 'delete_fave_folders', parameters: { folder_ids: [12, 15] } },
  };
  const names = new Map([
    [12, '日常'],
    [15, '壁纸'],
  ]);
  assert.equal(
    actionLabel(folderAction, (id) => names.get(id)),
    '删除收藏夹及其中记录：「日常」（12）、「壁纸」（15）',
  );
  assert.equal(actionLabel(folderAction), '删除收藏夹及其中记录：12、15');
});

test('P5-O3: assistant session merges stored approvals before saving', () => {
  assert.match(
    readRepoFile('lib/assistant/session.ts'),
    /approvals = parseApprovals\(readJournalText\(accountId, 'approved-tasks'\)\)\.filter/,
  );
});

test('SSE parser handles compacting events and optional sync.compacting snapshot', async () => {
  const { createSseParser } = await import('@/lib/api/assistant.ts');
  const received = [];
  const parser = createSseParser((event) => received.push(event));
  parser.push('data: {"type":"compacting","active":true,"attempt":1,"max_attempts":3}\n\n');
  parser.push('data: {"type":"compacting","active":true,"attempt":2,"max_attempts":3}\n\n');
  parser.push('data: {"type":"compacting","active":false}\n\n');
  parser.push('data: {"type":"sync","compacting":{"active":true,"attempt":2,"max_attempts":3}}\n\n');
  parser.push('data: {"type":"sync","compacting":null}\n\n');
  parser.push('data: {"type":"sync"}\n\n');
  parser.finish();

  assert.deepEqual(received, [
    { type: 'compacting', active: true, attempt: 1, max_attempts: 3 },
    { type: 'compacting', active: true, attempt: 2, max_attempts: 3 },
    { type: 'compacting', active: false },
    { type: 'sync', compacting: { attempt: 2, maxAttempts: 3 } },
    { type: 'sync', compacting: null },
    { type: 'sync' },
  ]);
});

test('session tracks live compacting attempts, sync reconnect hydration, and clears cleanly on finish/delta', async () => {
  const { writeUserInfo } = await import('@/lib/hooks.ts');
  const { compactingStatusText, createAssistantSession, REPLYING_STATUS, THINKING_STATUS } =
    await import('@/lib/assistant/session.ts');
  writeUserInfo({ token: 'tok-compact', csrfToken: 'csrf-compact' });

  assert.equal(compactingStatusText({ attempt: 1, maxAttempts: 3 }), '正在压缩历史上下文…');
  assert.equal(compactingStatusText({ attempt: 2, maxAttempts: 3 }), '正在压缩历史上下文（第 2/3 次重试）…');

  const cid = T(600);
  const taskId = T(601);
  const msgId = T(602);
  const quotaPayload = {
    enabled: true,
    user_enabled: true,
    revision: 1,
    config_revision: 1,
    daily_points: 10,
    points_per_coin: 5,
    daily_remaining: 10,
    purchased_remaining: 0,
    remaining: 10,
    reserved: 0,
    coins: 20,
  };

  let sseController = null;
  const sseConnected = deferred();
  let turnFinished = false;

  env.setFetch(async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const pathname = new URL(url, 'http://localhost').pathname;
    const method = (init.method ?? 'GET').toUpperCase();
    if (pathname === '/api/v1/me/assistant/runtime') {
      return Response.json({ model_configured: true, quota: quotaPayload });
    }
    if (pathname === '/api/v1/me/assistant/quota') return Response.json(quotaPayload);
    if (pathname === '/api/v1/me/assistant/conversations' && method === 'GET') {
      return Response.json({
        conversations: [{ id: cid, client_key: 'account-cloud-v1', title: '彩彩 AI', revision: 1 }],
      });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cid}/messages` && method === 'GET') {
      return Response.json({
        conversation: { id: cid, revision: 1 },
        messages: [],
        active_turns: [{ id: taskId, state: 'running', request_id: T(603), created_at: '2026-12-05T07:00:00Z' }],
        client_calls: [],
      });
    }
    if (pathname === `/api/v1/me/assistant/tasks/${taskId}/events`) {
      const stream = new ReadableStream({
        start(controller) {
          sseController = controller;
          sseConnected.resolve();
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cid}/turns/${taskId}` && method === 'GET') {
      return Response.json({
        id: taskId,
        state: turnFinished ? 'done' : 'running',
        code: null,
        conversation_revision: turnFinished ? 2 : 1,
        messages: turnFinished ? [{ id: msgId, sequence: 2, content: '压缩后继续回答', thinking: '' }] : [],
        pending_confirmation: null,
        client_calls: [],
        notice: null,
      });
    }
    throw new Error(`Unexpected fetch in compacting test: ${method} ${pathname}`);
  });

  const encoder = new TextEncoder();
  const pushSse = (obj) => sseController.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
  const waitTick = () => new Promise((r) => setTimeout(r, 15));

  const session = createAssistantSession('tok-compact', '601', {
    active: () => true,
    navigate: async () => {},
  });
  try {
    session.setActive(true);
    await session.restore();
    await sseConnected.promise;

    // 1. Reconnect sync hydrates active mid-compaction state.
    pushSse({ type: 'sync', compacting: { active: true, attempt: 1, max_attempts: 3 } });
    await waitTick();
    assert.deepEqual(session.getSnapshot().compacting, { attempt: 1, maxAttempts: 3 });
    assert.equal(session.getSnapshot().status, '正在压缩历史上下文…');

    // 2. Retry event increments attempt and updates copy cleanly.
    pushSse({ type: 'compacting', active: true, attempt: 2, max_attempts: 3 });
    await waitTick();
    assert.deepEqual(session.getSnapshot().compacting, { attempt: 2, maxAttempts: 3 });
    assert.equal(session.getSnapshot().status, '正在压缩历史上下文（第 2/3 次重试）…');

    // 3. Explicit active:false clears compacting and restores thinking status.
    pushSse({ type: 'compacting', active: false });
    await waitTick();
    assert.equal(session.getSnapshot().compacting, null);
    assert.equal(session.getSnapshot().status, THINKING_STATUS);

    // 4. Starting compaction again then receiving a delta clears compacting immediately.
    pushSse({ type: 'compacting', active: true, attempt: 1, max_attempts: 3 });
    await waitTick();
    assert.deepEqual(session.getSnapshot().compacting, { attempt: 1, maxAttempts: 3 });
    pushSse({ type: 'delta', text: '压缩后继续回答' });
    await waitTick();
    assert.equal(session.getSnapshot().compacting, null);
    assert.equal(session.getSnapshot().status, REPLYING_STATUS);

    // 5. Done settles cleanly with compacting cleared.
    turnFinished = true;
    pushSse({ type: 'done', reply: '压缩后继续回答', thinking: '' });
    sseController.close();
    for (let i = 0; i < 30; i += 1) {
      if (session.getSnapshot().task === null) break;
      await waitTick();
    }
    assert.equal(session.getSnapshot().compacting, null);
    assert.equal(session.getSnapshot().messages.at(-1)?.content, '压缩后继续回答');
  } finally {
    session.dispose();
  }
});

test('streamPacer smooths bursts adaptively, preserves UTF-16 graphemes & atomic delimiters, flushes instantly, and honors reduced motion', async () => {
  const { computeDrainTarget, createStreamPacer, takeSafePrefix } = await import('@/lib/assistant/streamPacer.ts');

  // 1. UTF-16 surrogate pairs, ZWJ emoji clusters, flags, combining marks, and skin tones stay intact.
  const emojiText = '🦄✨👨‍👩‍👧‍👦🇨🇳e\u0301👋🏽你好';
  let cursor = emojiText;
  const parts = [];
  while (cursor.length > 0) {
    const { head, rest } = takeSafePrefix(cursor, 1);
    assert.ok(head.length > 0);
    /* Verify no lone surrogate code unit in any emitted slice. */
    assert.equal(/[\uD800-\uDFFF]/.test(head.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, '')), false);
    parts.push(head);
    cursor = rest;
  }
  assert.deepEqual(parts, ['🦄', '✨', '👨‍👩‍👧‍👦', '🇨🇳', 'e\u0301', '👋🏽', '你', '好']);
  assert.equal(parts.join(''), emojiText);

  // 2. Atomic Markdown / `||` delimiter pairs are not split across frames.
  assert.equal(takeSafePrefix('你好||世界', 3).head, '你好||');
  assert.equal(takeSafePrefix('这是**重点**', 3).head, '这是**');
  assert.equal(takeSafePrefix('前```js', 2).head, '前```');

  // 3. Adaptive catch-up scales proportionally for large bursts vs small queues.
  const smallRate = computeDrainTarget(6, 16.67);
  const largeRate = computeDrainTarget(240, 16.67);
  assert.ok(smallRate >= 2 && smallRate <= 3, `gentle baseline rate: ${smallRate}`);
  assert.ok(largeRate > smallRate * 5, `large backlog accelerates proportionally: ${largeRate}`);

  // 4. Multi-frame burst smoothing with deterministic rAF driver.
  let frameId = 0;
  const frames = new Map();
  const emitted = [];
  let reduced = false;
  const pacer = createStreamPacer({
    onEmit: (kind, chunk) => emitted.push([kind, chunk]),
    isReducedMotion: () => reduced,
    isDocumentHidden: () => false,
    requestFrame: (cb) => {
      const id = ++frameId;
      frames.set(id, cb);
      return id;
    },
    cancelFrame: (id) => frames.delete(id),
  });

  const runNextFrame = (ts) => {
    const first = frames.entries().next();
    if (first.done) return false;
    const [id, cb] = first.value;
    frames.delete(id);
    cb(ts);
    return true;
  };

  const burst = '这是一段来自网关的突发长文本，用于验证流式输出不会一次性整段跳出来而是平滑逐帧展示。';
  pacer.push('delta', burst);
  assert.equal(emitted.length, 0, 'waits for animation frame');
  assert.equal(pacer.hasPending(), true);

  let ticks = 0;
  let now = 0;
  while (runNextFrame(now) && ticks < 60) {
    ticks += 1;
    now += 16.67;
  }
  assert.ok(ticks > 3, `burst drains smoothly over multiple frames (got ${ticks})`);
  assert.equal(
    emitted.map(([, chunk]) => chunk).join(''),
    burst,
    'concatenated paced chunks match original text exactly',
  );
  assert.equal(pacer.hasPending(), false);

  // 5. Instant flush on done/tool/kind switch preserves strict ordering.
  emitted.length = 0;
  pacer.push('thinking', '先思考步骤一再思考步骤二');
  pacer.push('delta', '这是正文回复');
  assert.deepEqual(emitted, [['thinking', '先思考步骤一再思考步骤二']], 'kind switch flushes prior thinking first');
  pacer.flush();
  assert.deepEqual(emitted, [
    ['thinking', '先思考步骤一再思考步骤二'],
    ['delta', '这是正文回复'],
  ]);

  // 6. clear() drops queued text cleanly (used on reset/sync).
  emitted.length = 0;
  pacer.push('delta', '会被重置的残留文本');
  pacer.clear();
  assert.equal(pacer.hasPending(), false);
  assert.equal(frames.size, 0);
  assert.equal(emitted.length, 0);

  // 7. Reduced motion bypasses per-frame pacing and flushes whole burst at once.
  reduced = true;
  const timers = [];
  const reducedEmitted = [];
  const reducedPacer = createStreamPacer({
    onEmit: (kind, chunk) => reducedEmitted.push([kind, chunk]),
    isReducedMotion: () => true,
    isDocumentHidden: () => false,
    requestFrame: () => {
      throw new Error('reduced motion must not pace via rAF');
    },
    setTimer: (cb) => {
      timers.push(cb);
      return timers.length;
    },
    clearTimer: () => {},
  });
  reducedPacer.push('delta', burst);
  assert.equal(timers.length, 1);
  timers[0]();
  assert.deepEqual(reducedEmitted, [['delta', burst]], 'reduced motion delivers whole burst without pacing');
});

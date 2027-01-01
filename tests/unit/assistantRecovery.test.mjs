import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { requireTypeStripping } from '../../scripts/lib/tsResolve.mjs';
import { createStorage, deferred, installBrowserEnv, plain, readRepoFile } from '../helpers/env.mjs';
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
const deleteDto = (cid, revision, turnId, ids, extra = {}) => ({
  conversation_id: cid,
  revision,
  removed: ids.length,
  deleted_turn_id: turnId,
  deleted_message_ids: ids,
  cleared_compactions: 0,
  cancelled_turns: 0,
  ...extra,
});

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

test('a stop before dispatch keeps a write retryable, while a completed dispatch still records its result', async () => {
  const f = fixture();
  let stopped = false;
  f.deps.assertDispatchable = () => {
    if (stopped) throw new DOMException('Stopped', 'AbortError');
  };
  const claim = f.deps.claim;
  f.deps.claim = async () => {
    stopped = true;
    return claim();
  };
  await assert.rejects(f.runner.run(action(), T(10), true), { name: 'AbortError' });
  assert.equal(f.counts.dispatch, 0);
  assert.ok(!f.journal.get(T(10), 'call-1'), 'no started intent before dispatch');
  f.deps.claim = claim;
  const dispatch = f.deps.dispatch;
  f.deps.dispatch = async () => {
    stopped = true;
    return dispatch();
  };
  stopped = false;
  const result = await f.runner.run(action(), T(10), true);
  assert.equal(result.ok, true);
  assert.equal(f.journal.get(T(10), 'call-1').receipt.ok, true);
  await f.runner.run(action(), T(10), true);
  assert.equal(f.counts.dispatch, 1);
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
    '/api/v1/me',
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
    ['call_site_api', 'get_page_controls', 'interact_page', 'open_search', 'open_image'],
    'assistant_tools::ToolKind::ClientDispatch',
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
  const cancelMsgId = T(78);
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
  let deletedBody = null;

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
        messages: cancelled ? [{ id: cancelMsgId, sequence: 2, content: '已取消本次回复。', thinking: '' }] : [],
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
        messages: [{ id: cancelMsgId, sequence: 2, content: '已取消本次回复。', thinking: '' }],
        pending_confirmation: null,
        client_calls: [],
        notice: null,
      });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cid}/messages/${cancelMsgId}` && method === 'DELETE') {
      deletedBody = JSON.parse(String(init.body));
      return Response.json(deleteDto(cid, 6, taskId, [cancelMsgId]));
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
    assert.equal(
      final.status,
      '',
      'persisted cancelled message stays inside conversation without duplicating status above composer',
    );
    assert.equal(
      final.messages.filter((m) => m.id === cancelMsgId).length,
      1,
      'appends persisted cancelled message once with real UUID',
    );
    assert.deepEqual(final.messages.at(-1), {
      role: 'assistant',
      content: '已取消本次回复。',
      id: cancelMsgId,
      turnId: taskId,
    });

    await session.removeMessage(cancelMsgId);
    assert.deepEqual(
      deletedBody,
      { expected_revision: 5 },
      'cancelled message can be deleted immediately without reload',
    );
    assert.equal(
      session.getSnapshot().messages.length,
      0,
      'whole-turn delete also removes the live user prompt belonging to the cancelled turn',
    );
  } finally {
    session.dispose();
  }
});

test('all 14 backend tools, 8 reward tasks, and 22 call_site_api endpoints have clean Chinese labels with zero snake_case leaks', async () => {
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
    'open_search',
    'open_image',
    'lookup_tags',
    'search_by_image',
    'search_images',
  ];
  assert.equal(toolLabel('search_images', {}), '按标签搜图');
  assert.equal(toolLabel('open_search', { query: 'oc:黄昏夜雨' }), '打开搜索结果页 · oc:黄昏夜雨');
  assert.equal(toolLabel('open_image', { image_id: 2001 }), '打开图片 #2001');
  assert.equal(toolLabel('lookup_tags', { query: '紫悦' }), '查询标签 · 紫悦');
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
    assert.equal(session2.getSnapshot().task?.pending_id, pendingId2, 'restore hydrates the card directly');
    await session2.resume();
    assert.equal(session2.getSnapshot().task?.pending_id, pendingId2);
    await session2.decide('confirm');
    assert.equal(rewardPolls, 2);
    assert.equal(session2.getSnapshot().error, '', 'confirmed server write does not show empty-reply error');
    assert.equal(session2.getSnapshot().status, '', 'receipt moves into conversation instead of composer status bar');
    assert.equal(session2.getSnapshot().receipts.length, 0);
    assert.equal(session2.getSnapshot().messages.at(-1)?.receipts?.[0]?.summary, '已完成 领取任务奖励（每周上传）');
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
  let receiptAttempts = 0;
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
      receiptAttempts += 1;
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
    assert.equal(receiptAttempts, 0, 'a late claim cannot dispatch or submit a receipt after stop');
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

/** Follow a real restored session with controllable SSE frames and turn projections. */
async function restoredTurn(t, readTurn, calls = [], state = 'running') {
  const { writeUserInfo } = await import('@/lib/hooks.ts');
  const { createAssistantSession } = await import('@/lib/assistant/session.ts');
  writeUserInfo({ token: 'tok-restore', csrfToken: 'csrf-restore' });
  const cid = T(810);
  const task = T(811);
  const streams = [];
  const writes = [];
  let polls = 0;
  const quota = { enabled: true, user_enabled: true };
  env.setFetch(async (input, init = {}) => {
    const path = new URL(typeof input === 'string' ? input : input.url, 'http://localhost').pathname;
    if ((init.method ?? 'GET') !== 'GET') writes.push(path);
    if (path.endsWith('/runtime')) return Response.json({ model_configured: true, quota });
    if (path.endsWith('/quota')) return Response.json(quota);
    if (path.endsWith('/conversations')) {
      return Response.json({ conversations: [{ id: cid, client_key: 'account-cloud-v1', revision: 1 }] });
    }
    if (path.endsWith(`/${cid}/messages`)) {
      return Response.json({
        conversation: { id: cid, revision: 1 },
        active_turns: [{ id: task, state }],
        client_calls: calls,
      });
    }
    if (path.endsWith(`/${task}/events`)) {
      const stream = new ReadableStream({
        start(controller) {
          streams.push({
            signal: init.signal,
            emit(...events) {
              const data = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
              controller.enqueue(new TextEncoder().encode(data));
            },
            close: () => controller.close(),
          });
        },
      });
      return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
    }
    if (path.endsWith(`/turns/${task}`)) {
      const projection = await readTurn(++polls);
      return Response.json({ id: task, conversation_revision: 2, ...projection });
    }
    throw new Error(`Unexpected restored task request: ${path}`);
  });
  const session = createAssistantSession('tok-restore', '811', { active: () => true, navigate: async () => {} });
  t.after(() => session.dispose());
  session.setActive(true);
  await session.restore();
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  await tick();
  return { session, streams, writes, tick, polls: () => polls };
}

test('restored turn catches a pause during a stale poll, presents one card and ignores late events', async (t) => {
  const first = deferred();
  const pending = { id: T(812), operation: 'claim_task_reward', arguments: { task: 'login' } };
  const { session, streams, writes, tick, polls } = await restoredTurn(t, (n) =>
    n === 1 ? first.promise : { state: 'waiting_confirmation', pending_confirmation: pending },
  );
  assert.equal(polls(), 1);
  streams[0].emit({ type: 'paused' }, { type: 'delta', text: '过期内容' });
  await tick();
  assert.equal(polls(), 1, 'no parallel GET while the old projection is pending');
  first.resolve({ state: 'running' });
  await tick();
  const snap = session.getSnapshot();
  assert.equal(snap.task?.pending_id, pending.id);
  assert.equal(snap.busy, false);
  assert.equal(snap.streamingActive, false);
  assert.deepEqual(snap.live, []);
  assert.equal(polls(), 2);
  assert.equal(streams.length, 1, 'a pause should not reopen SSE from the stale running projection');
  assert.deepEqual(writes, []);
});

test(
  'a confirmation resolved in another tab releases restore while generation continues',
  { timeout: 3000 },
  async (t) => {
    const { session, streams, polls, writes } = await restoredTurn(
      t,
      () => ({ state: 'running' }),
      [],
      'waiting_confirmation',
    );
    const snap = session.getSnapshot();
    assert.equal(snap.loading, false);
    assert.equal(snap.task?.status, 'running');
    assert.equal(snap.streamingActive, true);
    assert.equal(streams.length, 1);
    assert.equal(polls(), 1);
    assert.deepEqual(writes, []);
  },
);

test('restored turn parks issued browser calls for explicit review and never dispatches on refresh', async (t) => {
  const calls = [{ task_id: T(811), id: T(812), operation: 'get_page_controls', risk: 'read' }];
  const { session, streams, writes } = await restoredTurn(t, () => ({ state: 'running', client_calls: calls }), calls);
  assert.equal(session.getSnapshot().task?.id, T(811));
  assert.equal(session.getSnapshot().busy, false);
  assert.equal(streams.length, 0);
  assert.deepEqual(writes, []);
});

test('restored turn releases SSE once its read retry budget is spent and allows manual review', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { session, streams, polls, tick, writes } = await restoredTurn(t, (n) => {
    if (n <= 3) throw new TypeError('offline');
    return { state: 'done', messages: [{ id: T(814), content: '恢复成功' }] };
  });
  for (const ms of [900, 1800, 5000]) {
    t.mock.timers.tick(ms);
    await tick();
  }
  assert.equal(polls(), 3);
  assert.equal(streams[0].signal.aborted, true);
  assert.equal(session.getSnapshot().streamingActive, false);
  assert.equal(session.getSnapshot().busy, false);
  assert.ok(session.getSnapshot().error);
  await session.resume();
  assert.equal(session.getSnapshot().messages.at(-1)?.id, T(814));
  assert.equal(session.getSnapshot().error, '');
  assert.deepEqual(writes, []);
});

test('restored turn reconnects after EOF, replaces stale replay and settles only the persisted answer', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let done = false;
  const { session, streams, tick } = await restoredTurn(t, (n) => {
    if (n === 1) throw new TypeError('offline');
    return done ? { state: 'done', messages: [{ id: T(813), content: '已保存' }] } : { state: 'running' };
  });
  const tool = { type: 'tool', id: 'c1', name: 'get_page_controls', arguments: {} };
  streams[0].emit({ type: 'delta', text: '旧内容' }, tool);
  streams[0].close();
  await tick();
  t.mock.timers.tick(1000);
  await tick();
  assert.equal(streams.length, 2);
  streams[1].emit(
    { type: 'sync' },
    { type: 'delta', text: '保留' },
    tool,
    { ...tool, type: 'tool_result', ok: true },
    { type: 'thinking', text: '丢弃' },
    { type: 'delta', text: '丢弃' },
    { type: 'reset' },
  );
  await tick();
  const snap = session.getSnapshot();
  assert.equal(snap.streaming, '保留');
  assert.deepEqual(
    snap.live.map((block) => block.type),
    ['text', 'tool'],
  );
  assert.equal(snap.tools[0]?.ok, true);
  done = true;
  streams[1].emit({ type: 'done', reply: '临时内容' });
  await tick();
  const final = session.getSnapshot();
  assert.equal(final.task, null);
  assert.equal(final.messages.length, 1);
  assert.equal(final.messages[0].content, '已保存');
  assert.deepEqual(final.messages[0].tools, snap.tools);
  assert.equal(final.error, '');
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

test('WYSIWYG context parity: failed, cancelled, rejected, and expired turns settle persisted UUID messages without duplication', async () => {
  const { writeUserInfo } = await import('@/lib/hooks.ts');
  const { createAssistantSession } = await import('@/lib/assistant/session.ts');
  writeUserInfo({ token: 'tok-parity', csrfToken: 'csrf-parity' });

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

  // 1. Failed turn with persisted assistant message UUID appends it directly (no duplicate error banner) and allows immediate deletion.
  const cidFail = T(700);
  const taskFail = T(701);
  const failMsgId = T(702);
  let deletedFailRevision = null;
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
          controller.enqueue(new TextEncoder().encode('data: {"type":"thinking","text":"先想一下"}\n\n'));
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
        code: 'MODEL_TIMEOUT',
        conversation_revision: 3,
        messages: [
          { id: failMsgId, sequence: 2, content: '等待模型响应超时，本次未扣额度，请稍后重试。', thinking: '' },
        ],
        pending_confirmation: null,
        client_calls: [],
        notice: '等待模型响应超时，本次未扣额度，请稍后重试。',
      });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cidFail}/messages/${failMsgId}` && method === 'DELETE') {
      deletedFailRevision = JSON.parse(String(init.body)).expected_revision;
      return Response.json(deleteDto(cidFail, 4, taskFail, [failMsgId]));
    }
    throw new Error(`Unexpected fetch in failed parity test: ${method} ${pathname}`);
  });

  const sFail = createAssistantSession('tok-parity', '701', { active: () => true, navigate: async () => {} });
  try {
    sFail.setActive(true);
    await sFail.restore();
    sFail.setDraft('触发超时');
    await sFail.send();
    const snap = sFail.getSnapshot();
    assert.equal(snap.error, '', 'persisted failed assistant message avoids duplicate ErrorRetry banner');
    assert.deepEqual(snap.messages.at(-1), {
      role: 'assistant',
      content: '等待模型响应超时，本次未扣额度，请稍后重试。',
      id: failMsgId,
      turnId: taskFail,
    });
    assert.equal(
      'thinking' in (snap.messages.at(-1) ?? {}),
      false,
      'unpersisted live thinking is not attached to failed notice',
    );
    await sFail.removeMessage(failMsgId);
    assert.equal(deletedFailRevision, 3, 'failed assistant message is immediately deletable with real UUID');
    assert.equal(
      sFail.getSnapshot().messages.length,
      0,
      'deleting failed assistant message removes the entire failed turn',
    );
  } finally {
    sFail.dispose();
  }

  // 2. Rejected waiting_confirmation turn fetches persisted cancelled UUID message, clears stale live blocks, and matches reload 1:1.
  const cidReject = T(710);
  const taskReject = T(711);
  const pendingReject = T(712);
  const rejectMsgId = T(713);
  let rejected = false;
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
        conversations: [{ id: cidReject, client_key: 'account-cloud-v1', title: '彩彩 AI', revision: 4 }],
      });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cidReject}/messages` && method === 'GET') {
      return Response.json({
        conversation: { id: cidReject, revision: rejected ? 6 : 4 },
        messages: rejected
          ? [{ id: rejectMsgId, turn_id: taskReject, role: 'assistant', content: '已取消本次操作。' }]
          : [],
        active_turns: [],
        client_calls: [],
      });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cidReject}/turns` && method === 'POST') {
      return Response.json(
        {
          id: taskReject,
          state: 'queued',
          code: null,
          conversation_revision: 5,
          messages: [],
          pending_confirmation: null,
          client_calls: [],
          notice: null,
        },
        { status: 202 },
      );
    }
    if (pathname === `/api/v1/me/assistant/tasks/${taskReject}/events`) {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              'data: {"type":"tool","id":"call-claim","name":"claim_task_reward","arguments":{"task":"login"}}\n\n',
            ),
          );
          controller.enqueue(new TextEncoder().encode('data: {"type":"paused"}\n\n'));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cidReject}/turns/${taskReject}` && method === 'GET') {
      if (!rejected) {
        return Response.json({
          id: taskReject,
          state: 'waiting_confirmation',
          code: null,
          conversation_revision: 5,
          messages: [],
          pending_confirmation: {
            id: pendingReject,
            operation: 'claim_task_reward',
            arguments: { task: 'login' },
            expires_at: '2099-01-01T00:00:00Z',
          },
          client_calls: [],
          notice: null,
        });
      }
      return Response.json({
        id: taskReject,
        state: 'cancelled',
        code: 'CONFIRMATION_REJECTED',
        conversation_revision: 6,
        messages: [{ id: rejectMsgId, sequence: 2, content: '已取消本次操作。', thinking: '' }],
        pending_confirmation: null,
        client_calls: [],
        notice: null,
      });
    }
    if (pathname === `/api/v1/me/assistant/action-requests/${pendingReject}/confirmations` && method === 'POST') {
      rejected = true;
      return Response.json({
        success: true,
        status: 'cancelled',
        message: '已取消这次操作',
        already_applied: false,
      });
    }
    throw new Error(`Unexpected fetch in reject parity test: ${method} ${pathname}`);
  });

  const sReject = createAssistantSession('tok-parity', '711', { active: () => true, navigate: async () => {} });
  try {
    sReject.setActive(true);
    await sReject.restore();
    sReject.setDraft('帮我领登录奖励');
    await sReject.send();
    assert.equal(sReject.getSnapshot().task?.pending_id, pendingReject);

    await sReject.decide('reject');
    const liveSnap = sReject.getSnapshot();
    assert.equal(liveSnap.task, null);
    assert.equal(liveSnap.live.length, 0, 'clears pre-confirmation live tool blocks on reject');
    assert.equal(liveSnap.tools.length, 0);
    assert.equal(liveSnap.error, '');
    assert.equal(
      liveSnap.status,
      '',
      'persisted rejection message lives inside conversation without duplicating status above composer',
    );
    assert.deepEqual(liveSnap.messages.at(-1), {
      role: 'assistant',
      content: '已取消本次操作。',
      id: rejectMsgId,
      turnId: taskReject,
    });
    assert.equal(liveSnap.messages.filter((m) => m.id === rejectMsgId).length, 1);

    await sReject.restore();
    assert.deepEqual(sReject.getSnapshot().messages, [
      { id: rejectMsgId, turnId: taskReject, role: 'assistant', content: '已取消本次操作。' },
    ]);
  } finally {
    sReject.dispose();
  }

  // 3. Expired waiting_confirmation turn (409 CONFIRMATION_EXPIRED on decide) settles persisted timeout message cleanly.
  const cidExp = T(720);
  const taskExp = T(721);
  const pendingExp = T(722);
  const expMsgId = T(723);
  let expired = false;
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
        conversations: [{ id: cidExp, client_key: 'account-cloud-v1', title: '彩彩 AI', revision: 2 }],
      });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cidExp}/messages` && method === 'GET') {
      return Response.json({
        conversation: { id: cidExp, revision: 2 },
        messages: [],
        active_turns: [{ id: taskExp, state: 'waiting_confirmation' }],
        client_calls: [],
      });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cidExp}/turns/${taskExp}` && method === 'GET') {
      if (!expired) {
        return Response.json({
          id: taskExp,
          state: 'waiting_confirmation',
          code: null,
          conversation_revision: 2,
          messages: [],
          pending_confirmation: {
            id: pendingExp,
            operation: 'claim_task_reward',
            arguments: { task: 'login' },
            expires_at: '2020-01-01T00:00:00Z',
          },
          client_calls: [],
          notice: null,
        });
      }
      return Response.json({
        id: taskExp,
        state: 'cancelled',
        code: 'CONFIRMATION_EXPIRED',
        conversation_revision: 3,
        messages: [{ id: expMsgId, sequence: 2, content: '确认已超时，本次操作未执行。', thinking: '' }],
        pending_confirmation: null,
        client_calls: [],
        notice: null,
      });
    }
    if (pathname === `/api/v1/me/assistant/action-requests/${pendingExp}/confirmations` && method === 'POST') {
      expired = true;
      return Response.json(
        { error: { code: 'CONFIRMATION_EXPIRED', message: '确认已超时，额度已释放；请重新发起这条指令' } },
        { status: 409 },
      );
    }
    throw new Error(`Unexpected fetch in expired parity test: ${method} ${pathname}`);
  });

  const sExp = createAssistantSession('tok-parity', '721', { active: () => true, navigate: async () => {} });
  try {
    sExp.setActive(true);
    await sExp.restore();
    await sExp.resume();
    assert.equal(sExp.getSnapshot().task?.pending_id, pendingExp);
    await sExp.decide('confirm');
    const expSnap = sExp.getSnapshot();
    assert.equal(expSnap.task, null, 'expired confirmation card dismisses cleanly');
    assert.equal(expSnap.error, '', 'persisted timeout message replaces redundant error banner');
    assert.deepEqual(expSnap.messages.at(-1), {
      role: 'assistant',
      content: '确认已超时，本次操作未执行。',
      id: expMsgId,
      turnId: taskExp,
    });
  } finally {
    sExp.dispose();
  }

  // 4. A late cancellation response must not settle the same turn again or clear a newer turn.
  const cidRace = T(730);
  const taskRace = T(731);
  const raceMsgId = T(732);
  let raceSseController = null;
  const raceSseReady = deferred();
  const raceCancelGate = deferred();
  const raceCancelStarted = deferred();
  let raceCancelled = false;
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
        conversations: [{ id: cidRace, client_key: 'account-cloud-v1', title: '彩彩 AI', revision: 1 }],
      });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cidRace}/messages` && method === 'GET') {
      return Response.json({
        conversation: { id: cidRace, revision: 1 },
        messages: [],
        active_turns: [{ id: taskRace, state: 'running' }],
        client_calls: [],
      });
    }
    if (pathname === `/api/v1/me/assistant/tasks/${taskRace}/events`) {
      const stream = new ReadableStream({
        start(controller) {
          raceSseController = controller;
          raceSseReady.resolve();
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cidRace}/turns` && method === 'POST') {
      return Response.json({ id: T(733), state: 'queued', conversation_revision: 3 });
    }
    if (pathname.endsWith(`/turns/${T(733)}`)) {
      return Response.json({
        id: T(733),
        state: 'waiting_confirmation',
        conversation_revision: 4,
        pending_confirmation: { id: T(734), operation: 'claim_task_reward', arguments: { task: 'login' } },
      });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cidRace}/turns/${taskRace}` && method === 'GET') {
      return Response.json({
        id: taskRace,
        state: raceCancelled ? 'cancelled' : 'running',
        code: raceCancelled ? 'USER_CANCELLED' : null,
        conversation_revision: raceCancelled ? 2 : 1,
        messages: raceCancelled ? [{ id: raceMsgId, sequence: 2, content: '已取消本次回复。', thinking: '' }] : [],
        pending_confirmation: null,
        client_calls: [],
        notice: null,
      });
    }
    if (
      pathname === `/api/v1/me/assistant/conversations/${cidRace}/turns/${taskRace}/cancellation` &&
      method === 'POST'
    ) {
      raceCancelled = true;
      raceCancelStarted.resolve();
      await raceCancelGate.promise;
      return Response.json({
        id: taskRace,
        state: 'cancelled',
        code: 'USER_CANCELLED',
        conversation_revision: 2,
        messages: [{ id: raceMsgId, sequence: 2, content: '已取消本次回复。', thinking: '' }],
        pending_confirmation: null,
        client_calls: [],
        notice: null,
      });
    }
    throw new Error(`Unexpected fetch in cancel-race parity test: ${method} ${pathname}`);
  });

  const sRace = createAssistantSession('tok-parity', '731', { active: () => true, navigate: async () => {} });
  try {
    sRace.setActive(true);
    await sRace.restore();
    await raceSseReady.promise;
    const cancelPromise = sRace.cancel();
    await raceCancelStarted.promise;
    // The poll can settle the cancelled turn before the POST returns.
    raceSseController.enqueue(new TextEncoder().encode('data: {"type":"failed"}\n\n'));
    raceSseController.close();
    for (let i = 0; i < 30; i += 1) {
      if (sRace.getSnapshot().messages.some((m) => m.id === raceMsgId)) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    sRace.setDraft('领取奖励');
    await sRace.send();
    assert.equal(sRace.getSnapshot().task?.pending_id, T(734));
    raceCancelGate.resolve();
    await cancelPromise;

    const raceSnap = sRace.getSnapshot();
    assert.equal(raceSnap.task?.pending_id, T(734), 'the stale response does not clear the next card');
    assert.equal(raceSnap.error, '');
    assert.equal(raceSnap.status, '', 'persisted cancelled message does not duplicate status text above composer');
    assert.equal(
      raceSnap.messages.filter((m) => m.id === raceMsgId).length,
      1,
      'the cancellation response never duplicates the message already returned by polling',
    );
  } finally {
    sRace.dispose();
  }
});

test('R2 attachment URLs parse safely, render thumbnails with graceful 404 fallback, and never revoke https URLs', async () => {
  const imgId1 = T(801);
  const imgId2 = T(802);
  const safeUrl1 = 'https://cdn.example.test/assistant/turn-1/img-1.webp';
  const safeUrl2 = 'https://cdn.example.test/assistant/turn-1/img-2.png';

  // 1. parseState accepts safe http/https URLs + UUIDs on both `images` and `attachments`, rejects unsafe schemes/credentials, and preserves evicted metadata.
  const parsed = parseState({
    conversation: { id: T(800), revision: 4 },
    messages: [
      {
        id: T(810),
        role: 'user',
        content: '帮我看看这两张图',
        images: [
          { id: imgId1, url: safeUrl1, mime_type: 'image/webp', width: 1280, height: 720 },
          { id: 'not-a-uuid', url: 'javascript:alert(1)', mime_type: 'image/png', width: 640, height: 480 },
          { url: 'https://user:pass@cdn.example.test/secret.png', mime_type: 'image/jpeg', width: 320, height: 240 },
          { url: 'data:image/png;base64,AAAA', mime_type: 'image/png', width: 100, height: 100 },
        ],
      },
      {
        id: T(811),
        role: 'user',
        content: '',
        attachments: [
          { id: imgId2, url: safeUrl2, mime_type: 'image/png', width: 800, height: 600 },
          { mime_type: 'image/jpeg', width: 1024, height: 768 },
        ],
      },
    ],
    active_turns: [],
    client_calls: [],
  });
  assert.deepEqual(parsed.messages[0].images, [
    { id: imgId1, url: safeUrl1, mime_type: 'image/webp', width: 1280, height: 720 },
    { mime_type: 'image/png', width: 640, height: 480 },
    { mime_type: 'image/jpeg', width: 320, height: 240 },
    { mime_type: 'image/png', width: 100, height: 100 },
  ]);
  assert.deepEqual(parsed.messages[1].images, [
    { id: imgId2, url: safeUrl2, mime_type: 'image/png', width: 800, height: 600 },
    { mime_type: 'image/jpeg', width: 1024, height: 768 },
  ]);

  // 2. MessageImageGrid renders R2 thumbnails across reloads (preferring previewUrl when present) and falls back to dimension pill on 404 error.
  const hooks = createReactHarness();
  const { MessageImageGrid, hasPreviewImages, imageDisplaySrc } = loadTsModule(
    'components/assistant/AssistantPanel.tsx',
    {
      fallbackProxy: true,
      overrides: {
        ...hooks.dependencies,
        '@/lib/utils': { cn: (...parts) => parts.filter(Boolean).join(' ') },
        '@/lib/icons': { ICON: { dense: 16, control: 20, standard: 24 } },
        '@/lib/assistant/protocol': { MAX_CHAT_IMAGES: 4, MAX_MESSAGE: 2000 },
      },
    },
  );
  assert.equal(imageDisplaySrc({ url: safeUrl1, previewUrl: 'blob:local-1' }), 'blob:local-1');
  assert.equal(imageDisplaySrc({ url: safeUrl1 }), safeUrl1);
  assert.equal(hasPreviewImages([{ url: safeUrl1 }]), true);
  assert.equal(hasPreviewImages([{ url: safeUrl1 }], [safeUrl1]), false);

  const findNode = (tree, predicate) => {
    if (!tree || typeof tree !== 'object') return null;
    if (predicate(tree)) return tree;
    const children = tree.props?.children;
    for (const child of Array.isArray(children) ? children : [children]) {
      const hit = findNode(child, predicate);
      if (hit) return hit;
    }
    return null;
  };
  const collectText = (tree) => {
    if (typeof tree === 'string' || typeof tree === 'number') return String(tree);
    if (!tree || typeof tree !== 'object') return '';
    const children = tree.props?.children;
    return (Array.isArray(children) ? children : [children]).map(collectText).join('');
  };

  let openedSlides = null;
  const reloadedImages = [{ id: imgId1, url: safeUrl1, mime_type: 'image/webp', width: 1280, height: 720 }];
  const tree1 = hooks.render(() =>
    MessageImageGrid({
      images: reloadedImages,
      insideBubble: true,
      onPreview: (slides, idx) => {
        openedSlides = { slides, idx };
      },
    }),
  );
  const imgNode = findNode(tree1, (node) => node.type === 'img');
  assert.ok(imgNode, 'reloaded message with R2 URL renders thumbnail <img>');
  assert.equal(imgNode.props.src, safeUrl1);
  assert.equal(imgNode.props.loading, 'lazy');
  assert.equal(imgNode.props.decoding, 'async');
  assert.equal(imgNode.props.referrerPolicy, 'no-referrer');
  tree1.props.onClick();
  assert.deepEqual(plain(openedSlides), {
    slides: [{ src: safeUrl1, alt: '已发送的图片 1', width: 1280, height: 720 }],
    idx: 0,
  });

  // Simulate evicted/expired R2 URL returning 404: triggers graceful fallback to dimension pill.
  imgNode.props.onError();
  const treeAfter404 = hooks.render(() =>
    MessageImageGrid({
      images: reloadedImages,
      insideBubble: true,
      onPreview: () => {},
    }),
  );
  assert.equal(
    findNode(treeAfter404, (node) => node.type === 'img'),
    null,
  );
  assert.match(collectText(treeAfter404), /已附带 1 张图片 · 1280×720/);

  // 3. Session restore / removeMessage / clear / dispose NEVER call URL.revokeObjectURL on https: URLs, while blob: previews ARE revoked.
  env.window.location = { origin: 'https://app.invalid', pathname: '/', search: '' };
  const { writeUserInfo } = await import('@/lib/hooks.ts');
  const { createAssistantSession } = await import('@/lib/assistant/session.ts');
  writeUserInfo({ token: 'tok-r2-url', csrfToken: 'csrf-r2-url' });

  const cid = T(820);
  const msgId = T(821);
  const quotaPayload = {
    enabled: true,
    user_enabled: true,
    revision: 1,
    config_revision: 1,
    daily_points: 10,
    points_per_coin: 1,
    daily_remaining: 10,
    purchased_remaining: 0,
    remaining: 10,
    reserved: 0,
    coins: 5,
  };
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
        conversations: [{ id: cid, client_key: 'account-cloud-v1', title: '彩彩 AI', revision: 2 }],
      });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cid}/messages` && method === 'GET') {
      return Response.json({
        conversation: { id: cid, revision: 2 },
        messages: [
          {
            id: msgId,
            role: 'user',
            content: '上次发的图',
            images: [{ id: imgId1, url: safeUrl1, mime_type: 'image/webp', width: 1280, height: 720 }],
          },
        ],
        active_turns: [],
        client_calls: [],
      });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cid}/messages/${msgId}` && method === 'DELETE') {
      return Response.json(deleteDto(cid, 3, T(822), [msgId]));
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cid}/messages` && method === 'DELETE') {
      return Response.json({ revision: 4 });
    }
    throw new Error(`Unexpected fetch in R2 session test: ${method} ${pathname}`);
  });

  const revoked = [];
  const origRevoke = URL.revokeObjectURL;
  URL.revokeObjectURL = (target) => {
    revoked.push(String(target));
  };
  const session = createAssistantSession('tok-r2-url', '820', { active: () => true, navigate: async () => {} });
  try {
    session.setActive(true);
    await session.restore();
    assert.equal(session.getSnapshot().messages[0].images[0].url, safeUrl1);

    const blobUrl = 'blob:https://app.invalid/local-attachment-1';
    session.addAttachments([
      {
        id: 'att-1',
        name: 'pony.webp',
        previewUrl: blobUrl,
        bytes: 1234,
        payload: { mime_type: 'image/webp', data: 'AAAA', width: 640, height: 480 },
      },
    ]);
    await session.removeMessage(msgId);
    await session.clear();
    session.dispose();

    assert.equal(
      revoked.some((u) => u.startsWith('http://') || u.startsWith('https://')),
      false,
      'https/http attachment URLs must never be passed to URL.revokeObjectURL',
    );
    assert.deepEqual(revoked, [blobUrl], 'local blob: preview URLs are still revoked cleanly');
  } finally {
    URL.revokeObjectURL = origRevoke;
  }
});

test('open_search and open_image navigate verbatim with raw=1 on CJK, and receipts attach to their settled turn message', async () => {
  const { writeUserInfo } = await import('@/lib/hooks.ts');
  const { dispatchAssistantAction } = await import('@/lib/assistant/siteActions.ts');
  writeUserInfo({ token: 'tok-nav', csrfToken: 'csrf-nav' });

  const cjkSearch = await dispatchAssistantAction(
    'tok-nav',
    'p_1',
    {
      name: 'open_search',
      arguments: { query: 'oc:黄昏夜雨', sort: 'score', direction: 'desc', page: 2 },
      call_id: 'c-1',
    },
    {
      request: {
        search: { query: 'oc:黄昏夜雨', sort: 'score', direction: 'desc', page: 2 },
      },
    },
  );
  assert.equal(cjkSearch.ok, true);
  assert.equal(
    cjkSearch.defer_navigation,
    '/search?q=oc%3A%E9%BB%84%E6%98%8F%E5%A4%9C%E9%9B%A8&sort=score&dir=desc&raw=1&page=2',
  );
  assert.equal(cjkSearch.summary, '已请求打开搜索结果页：oc:黄昏夜雨');

  // Every backend `OPEN_SEARCH_SORT_FIELDS` value must succeed; unsupported Derpibooru-only sorts must be rejected.
  for (const sort of ['created_at', 'updated_at', 'score', 'wilson_score', 'width', 'height', 'size', 'random']) {
    const res = await dispatchAssistantAction(
      'tok-nav',
      'p_1',
      { name: 'open_search', arguments: { query: 'safe', sort }, call_id: `c-sort-${sort}` },
      { request: { search: { query: 'safe', sort, direction: 'desc', page: 1 } } },
    );
    assert.equal(res.ok, true, `open_search sort=${sort} should succeed`);
  }
  for (const badSort of ['faves', 'upvotes', 'comment_count']) {
    await assert.rejects(
      () =>
        dispatchAssistantAction(
          'tok-nav',
          'p_1',
          { name: 'open_search', arguments: { query: 'safe', sort: badSort }, call_id: `c-bad-${badSort}` },
          { request: { search: { query: 'safe', sort: badSort, direction: 'desc', page: 1 } } },
        ),
      /暂不支持/,
      `open_search sort=${badSort} must reject`,
    );
  }

  const enSearch = await dispatchAssistantAction(
    'tok-nav',
    'p_1',
    { name: 'open_search', arguments: { query: 'twilight sparkle, safe' }, call_id: 'c-2' },
    { request: { search: { query: 'twilight sparkle, safe', sort: 'created_at', direction: 'desc', page: 1 } } },
  );
  assert.equal(enSearch.ok, true);
  assert.equal(enSearch.defer_navigation, '/search?q=twilight+sparkle%2C+safe&sort=created_at&dir=desc');

  const openedImg = await dispatchAssistantAction(
    'tok-nav',
    'p_1',
    { name: 'open_image', arguments: { image_id: 2001 }, call_id: 'c-3' },
    { request: { image_id: 2001 } },
  );
  assert.equal(openedImg.ok, true);
  assert.equal(openedImg.defer_navigation, '/pic/2001');
  assert.equal(openedImg.summary, '已请求打开图片 #2001');

  await assert.rejects(
    () =>
      dispatchAssistantAction(
        'tok-nav',
        'p_1',
        { name: 'open_search', arguments: { query: 'evil' }, call_id: 'c-4' },
        { request: { search: { query: 'twilight sparkle' } } },
      ),
    /不一致/,
  );

  // End-to-end session check: receipts attach inside the settled assistant message and `state.receipts` clears.
  const { createAssistantSession } = await import('@/lib/assistant/session.ts');
  env.window.location = { origin: 'https://app.invalid', pathname: '/', search: '' };
  const cid = T(910);
  const taskId = T(911);
  const callId = T(912);
  const msgId = T(913);
  const navigated = [];
  let receiptSaved = false;
  writeUserInfo({ token: 'tok-nav', csrfToken: 'csrf-nav', user: { id: 910, username: 'pony' } });
  const quotaPayload = {
    enabled: true,
    user_enabled: true,
    revision: 1,
    config_revision: 1,
    daily_points: 20,
    points_per_coin: 1,
    daily_remaining: 20,
    purchased_remaining: 0,
    remaining: 20,
    reserved: 0,
    coins: 50,
  };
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
        conversations: [{ id: cid, client_key: 'account-cloud-v1', title: '彩彩 AI', revision: 0 }],
      });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cid}/messages` && method === 'GET') {
      return Response.json({
        conversation: { id: cid, revision: 0 },
        messages: [],
        active_turns: [],
        client_calls: [],
      });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cid}/turns` && method === 'POST') {
      return Response.json(
        {
          id: taskId,
          state: 'running',
          code: null,
          conversation_revision: 1,
          messages: [],
          pending_confirmation: null,
          client_calls: [
            {
              id: callId,
              task_id: taskId,
              operation: 'open_search',
              arguments: { query: 'oc:黄昏夜雨', sort: 'score', direction: 'desc', page: 1 },
              request: { search: { query: 'oc:黄昏夜雨', sort: 'score', direction: 'desc', page: 1 } },
              risk: 'read',
            },
          ],
          notice: null,
        },
        { status: 202 },
      );
    }
    if (pathname === `/api/v1/me/assistant/tasks/${taskId}/events`) {
      const payload = receiptSaved
        ? 'data: {"type":"done","reply":"","thinking":""}\n\n'
        : 'data: {"type":"paused"}\n\n';
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(payload));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cid}/turns/${taskId}` && method === 'GET') {
      if (!receiptSaved) {
        return Response.json({
          id: taskId,
          state: 'running',
          code: null,
          conversation_revision: 1,
          messages: [],
          pending_confirmation: null,
          client_calls: [
            {
              id: callId,
              task_id: taskId,
              operation: 'open_search',
              arguments: { query: 'oc:黄昏夜雨', sort: 'score', direction: 'desc', page: 1 },
              request: { search: { query: 'oc:黄昏夜雨', sort: 'score', direction: 'desc', page: 1 } },
              risk: 'read',
            },
          ],
          notice: null,
        });
      }
      return Response.json({
        id: taskId,
        state: 'done',
        code: null,
        conversation_revision: 2,
        messages: [{ id: msgId, sequence: 2, content: '已为你打开搜索结果页。', thinking: '' }],
        pending_confirmation: null,
        client_calls: [],
        notice: null,
      });
    }
    if (pathname === '/api/v1/me/assistant/api-claims' && method === 'POST') {
      return Response.json({
        success: true,
        call_id: callId,
        request: { search: { query: 'oc:黄昏夜雨', sort: 'score', direction: 'desc', page: 1 } },
      });
    }
    if (pathname === '/api/v1/me/assistant/receipts' && method === 'POST') {
      receiptSaved = true;
      const body = JSON.parse(String(init.body));
      return Response.json({ success: true, result: body.result });
    }
    throw new Error(`unexpected fetch ${method} ${pathname}`);
  });
  const session = createAssistantSession('tok-nav', '910', {
    active: () => true,
    navigate: async (href) => {
      navigated.push(href);
    },
  });
  try {
    session.setActive(true);
    await session.restore();
    session.setDraft('帮我搜 oc:黄昏夜雨');
    await session.send();
    const snap = session.getSnapshot();
    assert.deepEqual(navigated, ['/search?q=oc%3A%E9%BB%84%E6%98%8F%E5%A4%9C%E9%9B%A8&sort=score&dir=desc&raw=1']);
    assert.deepEqual(snap.receipts, [], 'session.receipts clears on turn settlement so nothing lingers above composer');
    assert.equal(snap.status, '');
    const reply = snap.messages.find((m) => m.id === msgId);
    assert.ok(reply, 'settled assistant reply exists');
    assert.equal(reply.receipts?.length, 1);
    assert.equal(reply.receipts[0].summary, '已请求打开搜索结果页：oc:黄昏夜雨');
  } finally {
    session.dispose();
  }

  // Refused confirmation without persisted message clears any in-turn receipts cleanly (no orphan live group).
  const cid2 = T(920);
  const taskId2 = T(921);
  const callId2 = T(922);
  const pendingId2 = T(923);
  let receiptSaved2 = false;
  let refusedDecide = false;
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
        conversations: [{ id: cid2, client_key: 'account-cloud-v1', title: '彩彩 AI', revision: 0 }],
      });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cid2}/messages` && method === 'GET') {
      return Response.json({
        conversation: { id: cid2, revision: 0 },
        messages: [],
        active_turns: [],
        client_calls: [],
      });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cid2}/turns` && method === 'POST') {
      return Response.json(
        {
          id: taskId2,
          state: 'running',
          code: null,
          conversation_revision: 1,
          messages: [],
          pending_confirmation: null,
          client_calls: [
            {
              id: callId2,
              task_id: taskId2,
              operation: 'get_page_controls',
              arguments: {},
              request: {},
              risk: 'read',
            },
          ],
          notice: null,
        },
        { status: 202 },
      );
    }
    if (pathname === `/api/v1/me/assistant/tasks/${taskId2}/events`) {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: {"type":"paused"}\n\n'));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cid2}/turns/${taskId2}` && method === 'GET') {
      if (!receiptSaved2) {
        return Response.json({
          id: taskId2,
          state: 'running',
          code: null,
          conversation_revision: 1,
          messages: [],
          pending_confirmation: null,
          client_calls: [
            {
              id: callId2,
              task_id: taskId2,
              operation: 'get_page_controls',
              arguments: {},
              request: {},
              risk: 'read',
            },
          ],
          notice: null,
        });
      }
      if (!refusedDecide) {
        return Response.json({
          id: taskId2,
          state: 'waiting_confirmation',
          code: null,
          conversation_revision: 1,
          messages: [],
          pending_confirmation: {
            id: pendingId2,
            operation: 'claim_task_reward',
            arguments: { task: 'login' },
            expires_at: '2099-01-01T00:00:00Z',
          },
          client_calls: [],
          notice: null,
        });
      }
      return Response.json({
        id: taskId2,
        state: 'cancelled',
        code: 'CONFIRMATION_EXPIRED',
        conversation_revision: 2,
        messages: [],
        pending_confirmation: null,
        client_calls: [],
        notice: null,
      });
    }
    if (pathname === '/api/v1/me/assistant/api-claims' && method === 'POST') {
      return Response.json({ success: true, call_id: callId2, request: {} });
    }
    if (pathname === '/api/v1/me/assistant/receipts' && method === 'POST') {
      receiptSaved2 = true;
      const body = JSON.parse(String(init.body));
      return Response.json({ success: true, result: body.result });
    }
    if (pathname === `/api/v1/me/assistant/action-requests/${pendingId2}/confirmations` && method === 'POST') {
      refusedDecide = true;
      return Response.json(
        { error: { code: 'CONFIRMATION_EXPIRED', message: '确认已超时，请重新发起' } },
        { status: 409 },
      );
    }
    throw new Error(`unexpected fetch ${method} ${pathname}`);
  });
  const session2 = createAssistantSession('tok-nav', '910', { active: () => true });
  try {
    session2.setActive(true);
    await session2.restore();
    session2.setDraft('领签到');
    await session2.send();
    assert.equal(session2.getSnapshot().receipts.length, 1, 'in-turn receipt collected prior to confirmation');
    assert.equal(session2.getSnapshot().status, '', 'confirmation card does not duplicate status above composer');
    await session2.decide('confirm');
    const afterRefusal = session2.getSnapshot();
    assert.deepEqual(afterRefusal.receipts, [], 'refused confirmation clears stale in-turn receipts');
    assert.equal(afterRefusal.task, null);
  } finally {
    session2.dispose();
  }
});

test('whole-turn deletion parses turn_id/user_message_id, deletes full turns from user or assistant side, revokes partner blob URLs, resyncs on 409 conflict, and guards active/pending turns', async () => {
  const { writeUserInfo } = await import('@/lib/hooks.ts');
  const { parseState, parseTurnProjection } = await import('@/lib/assistant/protocol.ts');
  const { AssistantRefusal, deleteAssistantMessage } = await import('@/lib/api/assistant.ts');
  const { createAssistantSession } = await import('@/lib/assistant/session.ts');
  writeUserInfo({ token: 'tok-turn-del', csrfToken: 'csrf-turn-del' });

  const quotaPayload = {
    enabled: true,
    user_enabled: true,
    revision: 1,
    config_revision: 1,
    daily_points: 10,
    points_per_coin: 1,
    daily_remaining: 10,
    purchased_remaining: 0,
    remaining: 10,
    reserved: 0,
    coins: 5,
  };
  const baseResponse = (pathname, method, cid, revision) => {
    if (pathname === '/api/v1/me/assistant/runtime') {
      return Response.json({ model_configured: true, quota: quotaPayload });
    }
    if (pathname === '/api/v1/me/assistant/quota') return Response.json(quotaPayload);
    if (pathname === '/api/v1/me/assistant/conversations' && method === 'GET') {
      return Response.json({
        conversations: [{ id: cid, client_key: 'account-cloud-v1', title: '彩彩 AI', revision }],
      });
    }
    return null;
  };
  const makeAttachment = (id, previewUrl) => ({
    id,
    name: `${id}.webp`,
    previewUrl,
    bytes: 100,
    payload: { mime_type: 'image/webp', data: 'AAAA', width: 320, height: 240 },
  });

  // 1. Protocol parsing: `turn_id` on messages, `user_message_id` and per-message `turn_id` on turn projections.
  const tParse = T(920);
  const uParse = T(921);
  const aParse = T(922);
  const parsedState = parseState({
    conversation: { id: T(919), revision: 3 },
    messages: [
      { id: uParse, turn_id: tParse, role: 'user', content: '你好' },
      { id: aParse, role: 'assistant', content: '旧消息没有 turn_id' },
    ],
    active_turns: [],
    client_calls: [],
  });
  assert.equal(parsedState.messages[0].turnId, tParse);
  assert.equal('turnId' in parsedState.messages[1], false);

  const parsedTurn = parseTurnProjection({
    id: tParse,
    state: 'done',
    conversation_revision: 4,
    user_message_id: uParse,
    messages: [{ id: aParse, turn_id: tParse, content: '回复', thinking: '' }],
    pending_confirmation: null,
    client_calls: [],
    notice: null,
  });
  assert.equal(parsedTurn.userMessageId, uParse);
  assert.equal(parsedTurn.messages[0].turnId, tParse);

  // 2. `deleteAssistantMessage` parses full DTO, `current_revision` replay, not-found no-op, incomplete response rejection, and 409 AssistantRefusal.
  env.setFetch(async () =>
    Response.json(deleteDto(T(919), 5, tParse, [uParse, aParse], { current_revision: 7, already_applied: true })),
  );
  assert.deepEqual(await deleteAssistantMessage('tok-turn-del', T(919), 4, aParse), {
    revision: 7,
    removed: 2,
    deletedMessageIds: [uParse, aParse],
    deletedTurnId: tParse,
  });

  env.setFetch(async () => Response.json(deleteDto(T(919), 7, null, [])));
  assert.deepEqual(await deleteAssistantMessage('tok-turn-del', T(919), 7, aParse), {
    revision: 7,
    removed: 0,
    deletedMessageIds: [],
    deletedTurnId: null,
  });

  for (const incomplete of [{ revision: 8 }, deleteDto(T(919), 8, tParse, [uParse])]) {
    env.setFetch(async () => Response.json(incomplete));
    await assert.rejects(
      deleteAssistantMessage('tok-turn-del', T(919), 7, aParse),
      (error) => error.kind === 'invalid',
    );
  }

  env.setFetch(async () =>
    Response.json({ error: { code: 'HISTORY_CONFLICT', message: '聊天记录已更新' } }, { status: 409 }),
  );
  await assert.rejects(
    deleteAssistantMessage('tok-turn-del', T(919), 7, aParse),
    (err) => err instanceof AssistantRefusal && err.status === 409 && err.code === 'HISTORY_CONFLICT',
  );

  // 3. Session whole-turn deletion: user side, assistant side, multi-assistant turn, and legacy unpaired message.
  const cid = T(930);
  const [t1, u1, a1, t2, u2, a2, t3, u3, a3a, a3b, legacySolo, tLegacy] = Array.from({ length: 12 }, (_, i) =>
    T(931 + i),
  );
  const r2Url = 'https://img.picpony.invalid/assistant/t2.webp';
  const deletePlans = new Map([
    [u1, { expected: 10, next: 11, turnId: t1, ids: [u1, a1] }],
    [a2, { expected: 11, next: 12, turnId: t2, ids: [u2, a2] }],
    [a3a, { expected: 12, next: 13, turnId: t3, ids: [u3, a3a, a3b] }],
    [legacySolo, { expected: 13, next: 14, turnId: tLegacy, ids: [legacySolo] }],
  ]);
  let serverRev = 10;

  env.setFetch(async (input, init = {}) => {
    const pathname = new URL(typeof input === 'string' ? input : input.url, 'http://localhost').pathname;
    const method = (init.method ?? 'GET').toUpperCase();
    const base = baseResponse(pathname, method, cid, serverRev);
    if (base) return base;
    if (pathname === `/api/v1/me/assistant/conversations/${cid}/messages` && method === 'GET') {
      return Response.json({
        conversation: { id: cid, revision: serverRev },
        messages: [
          { id: u1, turn_id: t1, role: 'user', content: '第一轮提问' },
          { id: a1, turn_id: t1, role: 'assistant', content: '第一轮回复' },
          {
            id: u2,
            turn_id: t2,
            role: 'user',
            content: '第二轮带图提问',
            images: [{ id: T(943), url: r2Url, mime_type: 'image/webp', width: 640, height: 480 }],
          },
          { id: a2, turn_id: t2, role: 'assistant', content: '第二轮回复' },
          { id: u3, turn_id: t3, role: 'user', content: '第三轮多段提问' },
          { id: a3a, turn_id: t3, role: 'assistant', content: '第三轮第一段' },
          { id: a3b, turn_id: t3, role: 'assistant', content: '第三轮第二段' },
          { id: legacySolo, role: 'assistant', content: '历史孤立消息' },
        ],
        active_turns: [],
        client_calls: [],
      });
    }
    if (method === 'DELETE' && pathname.startsWith(`/api/v1/me/assistant/conversations/${cid}/messages/`)) {
      const targetId = pathname.slice(pathname.lastIndexOf('/') + 1);
      const plan = deletePlans.get(targetId);
      if (plan) {
        assert.equal(JSON.parse(String(init.body)).expected_revision, plan.expected);
        serverRev = plan.next;
        return Response.json(deleteDto(cid, serverRev, plan.turnId, plan.ids));
      }
    }
    throw new Error(`unexpected fetch in whole-turn session test: ${method} ${pathname}`);
  });

  const revokedUrls = [];
  const origRevoke = URL.revokeObjectURL;
  URL.revokeObjectURL = (target) => {
    revokedUrls.push(String(target));
  };
  const sWhole = createAssistantSession('tok-turn-del', '930', { active: () => true, navigate: async () => {} });
  try {
    sWhole.setActive(true);
    await sWhole.restore();
    assert.equal(sWhole.getSnapshot().messages.length, 8);

    await sWhole.removeMessage(u1);
    assert.deepEqual(
      sWhole.getSnapshot().messages.map((m) => m.id),
      [u2, a2, u3, a3a, a3b, legacySolo],
    );

    await sWhole.removeMessage(a2);
    assert.deepEqual(
      sWhole.getSnapshot().messages.map((m) => m.id),
      [u3, a3a, a3b, legacySolo],
    );
    assert.equal(revokedUrls.includes(r2Url), false);

    await sWhole.removeMessage(a3a);
    assert.deepEqual(
      sWhole.getSnapshot().messages.map((m) => m.id),
      [legacySolo],
    );

    await sWhole.removeMessage(legacySolo);
    assert.deepEqual(sWhole.getSnapshot().messages, []);
  } finally {
    sWhole.dispose();
    URL.revokeObjectURL = origRevoke;
  }

  // 4. Pre-reload live turn: `user_message_id` makes freshly sent user bubble immediately deletable,
  // and deleting via assistant bubble revokes partner user bubble's local `blob:` preview URL.
  const [cidLive, liveTurn1, liveUser1, liveAsst1, liveTurn2, liveUser2, liveAsst2] = Array.from(
    { length: 7 },
    (_, i) => T(950 + i),
  );
  let turnIndex = 0;

  env.setFetch(async (input, init = {}) => {
    const pathname = new URL(typeof input === 'string' ? input : input.url, 'http://localhost').pathname;
    const method = (init.method ?? 'GET').toUpperCase();
    const base = baseResponse(pathname, method, cidLive, 1);
    if (base) return base;
    if (pathname === `/api/v1/me/assistant/conversations/${cidLive}/messages` && method === 'GET') {
      return Response.json({
        conversation: { id: cidLive, revision: 1 },
        messages: [],
        active_turns: [],
        client_calls: [],
      });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cidLive}/turns` && method === 'POST') {
      turnIndex += 1;
      const body =
        turnIndex === 1
          ? {
              id: liveTurn1,
              state: 'done',
              code: null,
              conversation_revision: 2,
              user_message_id: liveUser1,
              messages: [{ id: liveAsst1, turn_id: liveTurn1, content: '已看图回复', thinking: '' }],
              pending_confirmation: null,
              client_calls: [],
              notice: null,
            }
          : {
              id: liveTurn2,
              state: 'done',
              code: null,
              conversation_revision: 4,
              user_message_id: liveUser2,
              messages: [{ id: liveAsst2, turn_id: liveTurn2, content: '再看一张', thinking: '' }],
              pending_confirmation: null,
              client_calls: [],
              notice: null,
            };
      return Response.json(body, { status: 202 });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cidLive}/messages/${liveAsst1}` && method === 'DELETE') {
      return Response.json(deleteDto(cidLive, 3, liveTurn1, [liveUser1, liveAsst1]));
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cidLive}/messages/${liveAsst2}` && method === 'DELETE') {
      return Response.json(deleteDto(cidLive, 5, liveTurn2, [liveUser2, liveAsst2]));
    }
    throw new Error(`unexpected fetch in live turn delete test: ${method} ${pathname}`);
  });

  const liveRevoked = [];
  URL.revokeObjectURL = (target) => {
    liveRevoked.push(String(target));
  };
  const sLive = createAssistantSession('tok-turn-del', '950', { active: () => true, navigate: async () => {} });
  try {
    sLive.setActive(true);
    await sLive.restore();
    const blob1 = 'blob:https://app.invalid/turn1-preview';
    sLive.addAttachments([makeAttachment('live-att-1', blob1)]);
    sLive.setDraft('看看这张图');
    await sLive.send();
    assert.equal(sLive.getSnapshot().messages[0].id, liveUser1, 'live user bubble immediately gets user_message_id');
    assert.equal(sLive.getSnapshot().messages[0].turnId, liveTurn1);
    assert.equal(sLive.getSnapshot().messages[1].id, liveAsst1);
    assert.equal(sLive.getSnapshot().messages[1].turnId, liveTurn1);

    await sLive.removeMessage(liveAsst1);
    assert.deepEqual(sLive.getSnapshot().messages, []);
    assert.deepEqual(liveRevoked, [blob1]);

    const blob2 = 'blob:https://app.invalid/turn2-preview';
    sLive.addAttachments([makeAttachment('live-att-2', blob2)]);
    sLive.setDraft('第二张图');
    await sLive.send();
    assert.equal(sLive.getSnapshot().messages[0].id, liveUser2);
    assert.equal(sLive.getSnapshot().messages[0].turnId, liveTurn2);
    await sLive.removeMessage(liveAsst2);
    assert.deepEqual(sLive.getSnapshot().messages, []);
    assert.deepEqual(liveRevoked, [blob1, blob2]);
  } finally {
    sLive.dispose();
    URL.revokeObjectURL = origRevoke;
  }

  // 5. 409 HISTORY_CONFLICT resync: (a) retry once when still present, (b) clean finish when already deleted, (c) block retry when another tab has an active turn.
  const [cidConflict, cTurn1, cU1, cA1, cTurn2, cU2, cA2, cTurn3, cU3, cA3, cActiveTurn] = Array.from(
    { length: 11 },
    (_, i) => T(960 + i),
  );
  const allConflictMessages = [
    { id: cU1, turn_id: cTurn1, role: 'user', content: 'Q1' },
    { id: cA1, turn_id: cTurn1, role: 'assistant', content: 'A1' },
    { id: cU2, turn_id: cTurn2, role: 'user', content: 'Q2' },
    { id: cA2, turn_id: cTurn2, role: 'assistant', content: 'A2' },
    { id: cU3, turn_id: cTurn3, role: 'user', content: 'Q3' },
    { id: cA3, turn_id: cTurn3, role: 'assistant', content: 'A3' },
  ];
  let conflictStage = 0;
  let deleteAttempts = 0;

  env.setFetch(async (input, init = {}) => {
    const pathname = new URL(typeof input === 'string' ? input : input.url, 'http://localhost').pathname;
    const method = (init.method ?? 'GET').toUpperCase();
    const base = baseResponse(pathname, method, cidConflict, 1);
    if (base) return base;
    if (pathname === `/api/v1/me/assistant/conversations/${cidConflict}/messages` && method === 'GET') {
      if (conflictStage === 0) {
        return Response.json({
          conversation: { id: cidConflict, revision: 1 },
          messages: allConflictMessages,
          active_turns: [],
          client_calls: [],
        });
      }
      if (conflictStage === 1) {
        return Response.json({
          conversation: { id: cidConflict, revision: 2 },
          messages: allConflictMessages,
          active_turns: [],
          client_calls: [],
        });
      }
      if (conflictStage === 2) {
        return Response.json({
          conversation: { id: cidConflict, revision: 4 },
          messages: allConflictMessages.slice(4),
          active_turns: [],
          client_calls: [],
        });
      }
      return Response.json({
        conversation: { id: cidConflict, revision: 5 },
        messages: allConflictMessages.slice(4),
        active_turns: [{ id: cActiveTurn, state: 'running' }],
        client_calls: [],
      });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cidConflict}/messages/${cA1}` && method === 'DELETE') {
      deleteAttempts += 1;
      const body = JSON.parse(String(init.body));
      if (body.expected_revision === 1) {
        conflictStage = 1;
        return Response.json(
          { error: { code: 'HISTORY_CONFLICT', message: '聊天记录已更新，请重试' } },
          { status: 409 },
        );
      }
      assert.equal(body.expected_revision, 2);
      return Response.json(deleteDto(cidConflict, 3, cTurn1, [cU1, cA1]));
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cidConflict}/messages/${cA2}` && method === 'DELETE') {
      deleteAttempts += 1;
      conflictStage = 2;
      return Response.json({ error: { code: 'HISTORY_CONFLICT', message: '聊天记录已更新' } }, { status: 409 });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cidConflict}/messages/${cA3}` && method === 'DELETE') {
      deleteAttempts += 1;
      conflictStage = 3;
      return Response.json(
        { error: { code: 'HISTORY_CONFLICT', message: '聊天记录已更新，当前有进行中的回复' } },
        { status: 409 },
      );
    }
    throw new Error(`unexpected fetch in conflict test: ${method} ${pathname}`);
  });

  const sConflict = createAssistantSession('tok-turn-del', '960', { active: () => true, navigate: async () => {} });
  try {
    sConflict.setActive(true);
    await sConflict.restore();

    await sConflict.removeMessage(cA1);
    assert.equal(deleteAttempts, 2);
    assert.equal(sConflict.getSnapshot().error, '');
    assert.deepEqual(
      sConflict.getSnapshot().messages.map((m) => m.id),
      [cU2, cA2, cU3, cA3],
    );

    deleteAttempts = 0;
    await sConflict.removeMessage(cA2);
    assert.equal(deleteAttempts, 1);
    assert.equal(sConflict.getSnapshot().error, '');
    assert.deepEqual(
      sConflict.getSnapshot().messages.map((m) => m.id),
      [cU3, cA3],
    );

    deleteAttempts = 0;
    await sConflict.removeMessage(cA3);
    assert.equal(deleteAttempts, 1);
    assert.equal(sConflict.getSnapshot().task?.id, cActiveTurn);
    assert.match(sConflict.getSnapshot().error, /聊天记录已更新/);

    // 6. Active-turn guard: calling removeMessage while a turn is active/parked sends zero DELETE requests.
    deleteAttempts = 0;
    await sConflict.removeMessage(cA3);
    assert.equal(deleteAttempts, 0, 'removeMessage is blocked while an active/parked turn exists');
  } finally {
    sConflict.dispose();
  }

  // 7. Pending-send guard: calling removeMessage while an unconfirmed `pending` send exists sends zero DELETE requests.
  const [cidPending, pMsgId] = [T(980), T(981)];
  let pendingDeleteCalled = false;
  env.setFetch(async (input, init = {}) => {
    const pathname = new URL(typeof input === 'string' ? input : input.url, 'http://localhost').pathname;
    const method = (init.method ?? 'GET').toUpperCase();
    const base = baseResponse(pathname, method, cidPending, 1);
    if (base) return base;
    if (pathname === `/api/v1/me/assistant/conversations/${cidPending}/messages` && method === 'GET') {
      return Response.json({
        conversation: { id: cidPending, revision: 1 },
        messages: [{ id: pMsgId, turn_id: T(982), role: 'user', content: '旧消息' }],
        active_turns: [],
        client_calls: [],
      });
    }
    if (pathname === `/api/v1/me/assistant/conversations/${cidPending}/turns` && method === 'POST') {
      throw new TypeError('network down');
    }
    if (method === 'DELETE') {
      pendingDeleteCalled = true;
      return Response.json({ revision: 2 });
    }
    throw new Error(`unexpected fetch in pending guard test: ${method} ${pathname}`);
  });
  const sPending = createAssistantSession('tok-turn-del', '980', { active: () => true, navigate: async () => {} });
  try {
    sPending.setActive(true);
    await sPending.restore();
    sPending.setDraft('未确认发送');
    await sPending.send();
    assert.ok(sPending.getSnapshot().pending, 'network failure leaves unconfirmed pending send');
    await sPending.removeMessage(pMsgId);
    assert.equal(pendingDeleteCalled, false, 'removeMessage is blocked while pending send is unresolved');
  } finally {
    sPending.dispose();
  }

  // 8. AssistantPanel UI contract: delete button renders on user messages only (never on assistant messages),
  // whole-turn copy, active/pending/cancelling disable guard, and history chrome reset.
  const panelSource = readRepoFile('components/assistant/AssistantPanel.tsx');
  assert.match(panelSource, /aria-label="删除该轮对话"/);
  assert.match(panelSource, /确定要删除该轮对话吗？将同时删除此轮提问与回复，此操作无法恢复。/);
  assert.match(panelSource, /showToast\('已删除该轮对话', 'success'\)/);
  assert.match(
    panelSource,
    /const deleteDisabled = state\.busy \|\| state\.cancelling \|\| Boolean\(state\.task\) \|\| Boolean\(state\.pending\)/,
  );
  assert.match(panelSource, /const showHistoryToggle = state\.available && hasOlderHistory;/);

  const rowHooks = createReactHarness();
  const { MemoizedMessageRow } = loadTsModule('components/assistant/AssistantPanel.tsx', {
    fallbackProxy: true,
    overrides: {
      ...rowHooks.dependencies,
      react: { ...rowHooks.dependencies.react, memo: (fn) => fn },
      '@/lib/utils': { cn: (...parts) => parts.filter(Boolean).join(' ') },
      '@/lib/icons': { ICON: { dense: 16, control: 20, standard: 24 } },
      '@/lib/assistant/protocol': { MAX_CHAT_IMAGES: 4, MAX_MESSAGE: 2000 },
      '@/lib/assistant/format': {
        formatAssistantMarkdown: (text) => text,
        splitStreamingMarkdown: (text) => ({ settled: [], active: text }),
      },
      '@/components/IconButton': { default: 'IconButton' },
      '@/components/ChatBubble': { default: 'ChatBubble' },
      '@/components/MarkdownRenderer': { default: 'MarkdownRenderer', warmMarkdownDocument: () => Promise.resolve() },
    },
  });
  const renderRow = typeof MemoizedMessageRow === 'function' ? MemoizedMessageRow : MemoizedMessageRow.type;
  const renderMessageRow = (message, overrides = {}) =>
    rowHooks.render(() =>
      renderRow({
        message,
        index: message.role === 'user' ? 0 : 1,
        startOfRun: true,
        endOfRun: true,
        deleteDisabled: false,
        isOpen: true,
        onPreview: () => {},
        onDelete: () => {},
        ...overrides,
      }),
    );
  const findAllNodes = (tree, predicate, out = []) => {
    if (!tree || typeof tree !== 'object') return out;
    if (predicate(tree)) out.push(tree);
    if (tree.props) {
      for (const value of Object.values(tree.props)) {
        for (const child of Array.isArray(value) ? value : [value]) {
          findAllNodes(child, predicate, out);
        }
      }
    }
    return out;
  };
  const findDeleteButtons = (tree) =>
    findAllNodes(tree, (node) => node.type === 'IconButton' && node.props?.['aria-label'] === '删除该轮对话');
  const findCopyButtons = (tree) =>
    findAllNodes(tree, (node) => typeof node.type === 'function' && node.type.name === 'CopyReplyButton');

  let clickedDeleteId = '';
  const userDeleteButtons = findDeleteButtons(
    renderMessageRow(
      { id: liveUser1, turnId: liveTurn1, role: 'user', content: '你好' },
      {
        onDelete: (id) => {
          clickedDeleteId = id;
        },
      },
    ),
  );
  assert.equal(userDeleteButtons.length, 1, 'user message with persisted id renders one whole-turn delete button');
  assert.equal(userDeleteButtons[0].props.disabled, false);
  userDeleteButtons[0].props.onClick();
  assert.equal(clickedDeleteId, liveUser1, 'clicking user delete button invokes onDelete with user message id');

  assert.equal(
    findDeleteButtons(
      renderMessageRow({ id: liveUser1, turnId: liveTurn1, role: 'user', content: '你好' }, { deleteDisabled: true }),
    )[0]?.props.disabled,
    true,
    'user message delete button respects deleteDisabled',
  );

  assert.equal(
    findDeleteButtons(renderMessageRow({ id: '', turnId: liveTurn1, role: 'user', content: '无 ID 用户消息' })).length,
    0,
    'user message without id hides delete button',
  );

  const assistantRowTree = renderMessageRow({
    id: liveAsst1,
    turnId: liveTurn1,
    role: 'assistant',
    content: '你好，有什么可以帮你？',
  });
  assert.equal(findDeleteButtons(assistantRowTree).length, 0, 'assistant message never renders a delete button');
  assert.equal(findCopyButtons(assistantRowTree).length, 1, 'assistant message still renders CopyReplyButton');

  const toolOnlyAssistantRowTree = renderMessageRow({
    id: liveAsst1,
    turnId: liveTurn1,
    role: 'assistant',
    content: '',
    tools: [{ id: 'tool-1', name: 'account_summary', arguments: {}, ok: true }],
  });
  assert.equal(findDeleteButtons(toolOnlyAssistantRowTree).length, 0, 'tool-only assistant message has no delete');
  assert.equal(findCopyButtons(toolOnlyAssistantRowTree).length, 0, 'tool-only assistant omits the empty action bar');
});

'use client';

import {
  AssistantRefusal,
  assertAssistantAccount,
  cancelAssistantTurn,
  claimAssistantAction,
  clearAssistantHistory,
  createAssistantTurn,
  decideAssistantAction,
  deleteAssistantMessage,
  ensureAssistantConversation,
  getAssistantConversationState,
  getAssistantPermission,
  getAssistantRuntime,
  getAssistantTurn,
  saveAssistantReceipt,
  type AssistantDeleteResult,
} from '@/lib/api/assistant';
import { ApiError, apiErrorMessage, isAborted } from '@/lib/api/errors';
import { tasks as taskResource, coinTransactions, sessionUser } from '@/lib/resources';
import { assistantPermission, assistantQuota, assistantRuntime } from './queries';
import { assistantPageContext, dispatchAssistantAction } from './siteActions';
import { ActionRejected, actionLabel, actionSupported } from './actions';
import { approvalFor, parseApprovals, taskRejected, type TaskApproval } from './approval';
import { createActionRunner } from './runner';
import {
  browserJournalStorage,
  createReceiptJournal,
  newRequestId,
  parsePendingChat,
  readJournalText,
  writeJournalText,
  type PendingChat,
} from './journal';
import {
  ACTIVE_STATES,
  MAX_CHAT_IMAGES,
  MAX_HISTORY,
  MAX_MESSAGE,
  clientCallAction,
  obj,
  parseTurnMessages,
  pendingAction,
  str,
  uuid,
  type AssistantStreamEvent,
  type AssistantAction,
  type AssistantCompactingState,
  type AssistantLiveTool,
  type AssistantMessage,
  type AssistantMessageImage,
  type AssistantReceipt,
  type AssistantTask,
  type AssistantTaskPoll,
  type JsonObject,
} from './protocol';
import { validateChatImages, type CompressedAssistantImage } from './imageCompress';
import { createStreamPacer, type StreamChunkKind } from './streamPacer';
import { createTurnMonitor } from './turnMonitor';

/** One piece of the live reply, in the order the turn produced it. */
export type AssistantLiveBlock =
  | { type: 'thinking'; id: number; text: string }
  | { type: 'text'; text: string }
  | { type: 'tool'; tool: AssistantLiveTool };

export interface AssistantSnapshot {
  ready: boolean;
  available: boolean;
  loading: boolean;
  busy: boolean;
  /** True while a user-initiated stop/cancel request for the active turn is in flight. */
  cancelling: boolean;
  /** True while an SSE connection is actively tailing a running turn (including after page reload). */
  streamingActive: boolean;
  messages: AssistantMessage[];
  draft: string;
  /** In-memory compressed images queued in the composer (never persisted to localStorage). */
  attachments: CompressedAssistantImage[];
  pending: PendingChat | null;
  /** In-memory image previews belonging to an in-flight / unconfirmed `pending` send. */
  pendingImages: AssistantMessageImage[];
  task: AssistantTask | null;
  receipts: AssistantReceipt[];
  error: string;
  status: string;
  /** Live context-compaction status before model generation begins, or `null` when idle. */
  compacting: AssistantCompactingState | null;
  /** The reply as it is being written; the persisted message replaces it when the turn ends. */
  streaming: string;
  /** Tools this turn has asked for, newest last. Cleared when the turn ends or parks. */
  tools: AssistantLiveTool[];
  /**
   * Text and tool calls interleaved exactly as the server emitted them — what the panel draws
   * inside the reply stream. `streaming`/`tools` remain for the status line and older callers.
   */
  live: AssistantLiveBlock[];
}
const IDLE_TURN = {
  cancelling: false,
  streamingActive: false,
  task: null,
  receipts: [],
  compacting: null,
  streaming: '',
  tools: [],
  live: [],
  status: '',
};
const INITIAL: AssistantSnapshot = {
  ready: false,
  available: false,
  loading: false,
  busy: false,
  ...IDLE_TURN,
  messages: [],
  draft: '',
  attachments: [],
  pending: null,
  pendingImages: [],
  error: '',
};

/** Past the backend's own budget (up to 180s per model call / 360s turn) the panel stops waiting and offers 核对任务. */
const POLL_LIMIT_MS = 360_000;
const ENDED: Record<string, string> = {
  failed: '彩彩 AI 未能完成此次请求，请稍后再试',
  cancelled: '已取消此操作',
  interrupted: '对话已中断，可重新发送',
};
/** The status while a turn is reasoning or waiting for the first reply token. */
export const THINKING_STATUS = '彩彩 AI 正在思考…';
/** The status once visible answer text has started streaming. */
export const REPLYING_STATUS = '彩彩 AI 正在回复…';
/** Live status text while the compaction provider compresses prior conversation turns. */
export function compactingStatusText(compacting: AssistantCompactingState): string {
  return compacting.attempt > 1
    ? `正在压缩历史上下文（第 ${compacting.attempt}/${compacting.maxAttempts} 次重试）…`
    : '正在压缩历史上下文…';
}

/**
 * A reply worth putting in the thread. Blank output, or output with no letter, digit, Han
 * character, or emoji, is a failed answer — a stray `.` or `—` is not something the visitor can read.
 */
export function usableReply(raw: string): string {
  const text = raw.trim();
  if (!text) return '';
  return /[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(text) ? text : '';
}

function hasVisibleText(blocks: readonly AssistantLiveBlock[]): boolean {
  return blocks.some((block) => block.type === 'text' && block.text.length > 0);
}

/**
 * The panel's conversation with the Rust backend's native `/me/assistant/conversations` API. A sent
 * message queues a turn (`POST /conversations/{id}/turns`); the turn runs on the server and is
 * followed via SSE + polling (`GET /conversations/{id}/turns/{turn_id}`). When it parks on a write
 * the user must decide (`waiting_confirmation`), the turn projection itself returns
 * `pending_confirmation`; the decision goes to `/action-requests/{id}/confirmations`. Every call
 * the server issues to this page — a page observation or click, a site read, a confirmed or fully
 * granted write — is listed on the poll (`client_calls`) and executed once (claim → dispatch →
 * receipt); the last receipt resumes the model and the turn is followed on. Receipts settle no
 * quota: the turn settles once when it ends, and the panel re-reads the quota then.
 */
export function createAssistantSession(
  token: string,
  accountId: string,
  env: { active(): boolean; navigate(href: string): Promise<void> },
) {
  let snapshot = INITIAL;
  let conversationId = '';
  let conversationRevision = 0;
  let disposed = false;
  let active = false;
  let continuingNavigation = false;
  let restoring: Promise<void> | null = null;
  const syncConversationRevision = (revision: number) => {
    if (Number.isSafeInteger(revision) && revision >= 0) conversationRevision = revision;
  };
  const ensureConversation = async (signal?: AbortSignal) => {
    if (conversationId) return conversationId;
    const conv = await ensureAssistantConversation(token, signal);
    assertCurrent();
    conversationId = conv.id;
    syncConversationRevision(conv.revision);
    return conversationId;
  };
  const listeners = new Set<() => void>();
  const controller = new AbortController();
  const pageInstance = `p_${newRequestId()}`;
  let approvals: TaskApproval[] = [];
  /** Issued client calls this document has already taken up (the runner dedupes in-flight ones too). */
  const handled = new Set<string>();
  let currentMonitor: ReturnType<typeof createTurnMonitor> | null = null;
  /** In-memory compressed images held for an in-flight / unconfirmed `pending` send (never written to localStorage). */
  let pendingAttachmentItems: CompressedAssistantImage[] = [];
  /** Object URLs created for this session's attachments/messages, revoked cleanly on removal/clear/dispose. */
  const ownedPreviewUrls = new Set<string>();
  const trackUrl = (url?: string) => {
    if (url && url.startsWith('blob:')) ownedPreviewUrls.add(url);
  };
  const revokeUrl = (url?: string) => {
    if (!url || !url.startsWith('blob:') || !ownedPreviewUrls.has(url)) return;
    ownedPreviewUrls.delete(url);
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url);
  };
  const revokeAllUrls = () => {
    for (const url of [...ownedPreviewUrls]) revokeUrl(url);
  };
  const revokeMessageUrls = (message: AssistantMessage, keep?: ReadonlySet<string>) => {
    if (!message.images) return;
    for (const image of message.images) {
      if (image.previewUrl && !keep?.has(image.previewUrl)) revokeUrl(image.previewUrl);
    }
  };
  const revokeUnreferencedMessageUrls = (messages: readonly AssistantMessage[]) => {
    const stillReferenced = new Set<string>();
    for (const item of snapshot.attachments) stillReferenced.add(item.previewUrl);
    for (const item of pendingAttachmentItems) stillReferenced.add(item.previewUrl);
    for (const image of snapshot.pendingImages) {
      if (image.previewUrl) stillReferenced.add(image.previewUrl);
    }
    for (const old of messages) revokeMessageUrls(old, stillReferenced);
  };
  const isHistoryConflict = (error: unknown) =>
    error instanceof AssistantRefusal && error.status === 409 && error.code === 'HISTORY_CONFLICT';
  const toMessageImages = (items: readonly CompressedAssistantImage[]): AssistantMessageImage[] =>
    items.map((item) => ({
      mime_type: item.payload.mime_type,
      width: item.payload.width,
      height: item.payload.height,
      previewUrl: item.previewUrl,
      bytes: item.bytes,
    }));
  let nextThinkingId = 1;
  const emitPacedChunk = (kind: StreamChunkKind, chunk: string) => {
    if (!chunk || disposed) return;
    let nextLive = snapshot.live;
    if (kind === 'thinking') {
      nextLive = appendThinking(nextLive, chunk);
    } else {
      nextLive = appendText(nextLive, chunk);
    }
    const textAppended = kind === 'delta' && nextLive !== snapshot.live;
    if (nextLive === snapshot.live && !snapshot.compacting) return;
    const patch: Partial<AssistantSnapshot> = { live: nextLive };
    if (snapshot.compacting) patch.compacting = null;
    if (textAppended) patch.streaming = snapshot.streaming + chunk;
    if (hasVisibleText(nextLive) && (snapshot.status === THINKING_STATUS || snapshot.compacting)) {
      patch.status = REPLYING_STATUS;
    } else if (snapshot.compacting) {
      patch.status = THINKING_STATUS;
    }
    publish(patch);
  };
  const streamPacer = createStreamPacer({ onEmit: emitPacedChunk });
  const isActive = () => (active || continuingNavigation) && env.active();
  const journal = createReceiptJournal(browserJournalStorage(), accountId);
  const assertCurrent = () => {
    assertAssistantAccount(token);
    if (disposed) throw new DOMException('Session closed', 'AbortError');
  };
  const publish = (next: Partial<AssistantSnapshot>) => {
    if (disposed) return;
    snapshot = { ...snapshot, ...next };
    listeners.forEach((listener) => listener());
  };
  const add = (
    role: AssistantMessage['role'],
    content: string,
    id = '',
    extra: {
      turnId?: string;
      thinking?: string;
      tools?: AssistantLiveTool[];
      receipts?: AssistantReceipt[];
      images?: AssistantMessageImage[];
    } = {},
  ) => {
    const { turnId, thinking, tools, receipts, images } = extra;
    if (
      (!content && !tools?.length && !images?.length && !receipts?.length) ||
      (id && snapshot.messages.some((message) => message.id === id))
    )
      return;
    const message: AssistantMessage = { role, content, id };
    if (turnId) message.turnId = turnId;
    if (thinking?.trim()) message.thinking = thinking.trim();
    if (tools?.length) message.tools = tools;
    if (receipts?.length) message.receipts = receipts;
    if (images?.length) message.images = images;
    const nextMessages = [...snapshot.messages, message];
    if (nextMessages.length > MAX_HISTORY) {
      for (const evicted of nextMessages.slice(0, nextMessages.length - MAX_HISTORY)) {
        revokeMessageUrls(evicted);
      }
    }
    publish({ messages: nextMessages.slice(-MAX_HISTORY) });
  };
  const runner = createActionRunner({
    assertCurrent,
    assertDispatchable(taskId) {
      if (snapshot.task?.id !== taskId || snapshot.cancelling) throw new DOMException('Turn stopped', 'AbortError');
      if (!isActive()) throw new Error('会话已暂停，请返回彩彩 AI 核对任务');
    },
    permission: async () => {
      const mode = await getAssistantPermission(token);
      assertCurrent();
      assistantPermission.write({ token }, mode);
      return mode;
    },
    claim: (task, call) => claimAssistantAction(token, task, call),
    save: (receipt) => saveAssistantReceipt(token, receipt),
    dispatch: (action, claim) => dispatchAssistantAction(token, pageInstance, action, claim),
    failure: apiErrorMessage,
    definitive: (error) =>
      error instanceof ActionRejected ||
      (error instanceof ApiError && (error.kind === 'envelope' || error.status === 400 || error.status === 403)),
    journal,
  });
  const following = (id: string, status: string): AssistantTask => ({
    id,
    status,
    pending_id: null,
    actions: [],
    confirmed: false,
  });

  /** Append a thinking delta to the trailing thinking block, starting a new block after text or tools. */
  function appendThinking(blocks: AssistantLiveBlock[], text: string): AssistantLiveBlock[] {
    if (!text) return blocks;
    const last = blocks[blocks.length - 1];
    if (last?.type === 'thinking') {
      return [...blocks.slice(0, -1), { ...last, text: last.text + text }];
    }
    return [...blocks, { type: 'thinking', id: nextThinkingId++, text }];
  }

  /**
   * Append a delta to the text run it belongs to, starting a new run after a thinking block or tool call.
   * Leading whitespace-only deltas before any visible character are ignored so a newline emitted
   * immediately after reasoning does not prematurely collapse the live thinking disclosure.
   */
  function appendText(blocks: AssistantLiveBlock[], text: string): AssistantLiveBlock[] {
    if (!text) return blocks;
    const last = blocks[blocks.length - 1];
    if (last?.type === 'text') {
      return [...blocks.slice(0, -1), { type: 'text', text: last.text + text }];
    }
    const stripped = text.replace(/^\s+/, '');
    if (!stripped) return blocks;
    return [...blocks, { type: 'text', text: stripped }];
  }

  /** The first fragment and the completed call are one block, at the point the call began. */
  function mergeLiveTool(blocks: AssistantLiveBlock[], tool: AssistantLiveTool): AssistantLiveBlock[] {
    const index = blocks.findIndex((block) => block.type === 'tool' && block.tool.id === tool.id);
    if (index < 0) return [...blocks, { type: 'tool', tool }];
    return blocks.map((block, at) =>
      at === index && block.type === 'tool'
        ? { type: 'tool', tool: { ...block.tool, ...tool, ok: tool.ok ?? block.tool.ok } }
        : block,
    );
  }

  /** Filter persisted assistant messages from a turn projection to readable entries with their UUIDs. */
  function usableTurnMessages(messages: AssistantTaskPoll['messages']) {
    return messages
      .map((message) => ({
        id: message.id,
        turnId: message.turnId,
        content: usableReply(message.content),
        thinking: message.thinking.trim(),
      }))
      .filter((message) => message.content.length > 0);
  }

  /** Extract persisted assistant messages carried directly on a confirmation decision payload, if any. */
  function parseDecisionMessages(result: JsonObject) {
    const fromArray = usableTurnMessages(parseTurnMessages(result.messages));
    if (fromArray.length > 0) return fromArray;
    const messageId = uuid(result.message_id);
    const reply = usableReply(str(result.reply) || str(result.message));
    const turnId = uuid(result.turn_id) || undefined;
    return messageId && reply ? [{ id: messageId, turnId, content: reply, thinking: '' }] : [];
  }

  function finishTurn(patch: Partial<AssistantSnapshot> = {}) {
    currentMonitor?.stop();
    streamPacer.clear();
    handled.clear();
    publish({ ...IDLE_TURN, ...patch });
  }

  function settleTurn(turn: AssistantTaskPoll) {
    streamPacer.flush();
    syncConversationRevision(turn.conversation_revision);
    const finished = turn.status === 'done';
    const cancelled = turn.status === 'cancelled';
    const userStopped = cancelled && snapshot.cancelling;
    const liveThinking = snapshot.live
      .flatMap((block) => (block.type === 'thinking' ? [block.text] : []))
      .join('\n\n')
      .trim();
    const liveTools = snapshot.live.flatMap((block) => (block.type === 'tool' ? [block.tool] : []));
    const tools = finished ? liveTools : cancelled ? [] : liveTools.filter((tool) => tool.ok !== undefined);
    const turnReceipts = userStopped ? [] : snapshot.receipts.filter((r) => r.task_id === turn.id);
    const completedReceipt = turnReceipts.some((r) => r.ok);
    const usableMessages = usableTurnMessages(turn.messages);
    const fallbackText = !usableMessages.length ? usableReply(turn.reply) : '';
    const hasUsableText = usableMessages.length > 0 || fallbackText.length > 0;
    if (usableMessages.length > 0) {
      usableMessages.forEach((message, index) => {
        const isLast = index === usableMessages.length - 1;
        const thinking = isLast
          ? message.thinking || (finished ? turn.thinking.trim() || liveThinking : '')
          : message.thinking;
        add('assistant', message.content, message.id, {
          tools: isLast && tools.length ? tools : undefined,
          thinking: thinking || undefined,
          receipts: isLast && turnReceipts.length ? turnReceipts : undefined,
          turnId: message.turnId || turn.id || undefined,
        });
      });
    } else if (fallbackText || tools.length || turnReceipts.length) {
      const thinking = finished ? turn.thinking.trim() || liveThinking : turn.thinking.trim();
      add('assistant', fallbackText, fallbackText ? turn.message_id : '', {
        tools: tools.length ? tools : undefined,
        thinking: thinking || undefined,
        receipts: turnReceipts.length ? turnReceipts : undefined,
        turnId: turn.id || undefined,
      });
    }
    const failureNotice = turn.notice.trim() || ENDED[turn.status] || '彩彩 AI 未能完成此次请求，请稍后再试';
    finishTurn({
      status: userStopped && !hasUsableText ? '已停止生成' : '',
      /* A turn that ends without readable words is a failure, not an empty bubble. When a failed,
         interrupted, or cancelled turn persisted its own assistant message, that message is the
         visible record (matching page reload 1:1); only fall back to `turn.notice` / `ENDED` when
         no persisted message was returned. */
      error: userStopped
        ? ''
        : finished
          ? hasUsableText || tools.length || completedReceipt
            ? ''
            : '彩彩 AI 未返回有效回复，请重新发送'
          : hasUsableText
            ? ''
            : failureNotice,
    });
  }

  function streamStatus(live = snapshot.live) {
    return hasVisibleText(live) ? REPLYING_STATUS : THINKING_STATUS;
  }

  /** The ordered live blocks own the tools; keep only the latest eight for the status line. */
  function updateTools(live: AssistantLiveBlock[], patch: Partial<AssistantSnapshot> = {}) {
    const tools = live.flatMap((block) => (block.type === 'tool' ? [block.tool] : [])).slice(-8);
    publish({ live, tools, ...patch });
  }

  function handleStreamEvent(event: AssistantStreamEvent) {
    if (event.type === 'thinking' || event.type === 'delta') {
      if (snapshot.compacting) {
        publish({
          compacting: null,
          status: event.type === 'delta' && event.text.trim() ? REPLYING_STATUS : THINKING_STATUS,
        });
      }
      streamPacer.push(event.type, event.text);
      return;
    }
    if (event.type === 'sync') {
      // Replay replaces the whole in-memory view, including characters still queued by the pacer.
      streamPacer.clear();
      const compacting = event.compacting ?? null;
      publish({
        streaming: '',
        tools: [],
        live: [],
        compacting,
        status: compacting ? compactingStatusText(compacting) : THINKING_STATUS,
      });
      return;
    }
    if (event.type === 'reset') {
      // Roll back the failed provider attempt, retaining earlier completed tool rounds.
      streamPacer.clear();
      let end = snapshot.live.length;
      while (end > 0) {
        const tail = snapshot.live[end - 1];
        if (tail.type === 'tool' && tail.tool.ok !== undefined) break;
        end -= 1;
      }
      const nextLive = end === snapshot.live.length ? snapshot.live : snapshot.live.slice(0, end);
      updateTools(nextLive, {
        compacting: null,
        streaming: nextLive.map((block) => (block.type === 'text' ? block.text : '')).join(''),
        status: streamStatus(nextLive),
      });
      return;
    }
    streamPacer.flush();
    switch (event.type) {
      case 'compacting': {
        const compacting = event.active ? { attempt: event.attempt, maxAttempts: event.max_attempts } : null;
        publish({ compacting, status: compacting ? compactingStatusText(compacting) : streamStatus() });
        break;
      }
      case 'tool': {
        const tool = { id: event.id, name: event.name, arguments: event.arguments };
        updateTools(mergeLiveTool(snapshot.live, tool), { compacting: null, status: streamStatus() });
        break;
      }
      case 'tool_result':
        updateTools(
          snapshot.live.map((block) =>
            block.type === 'tool' && block.tool.id === event.id
              ? { type: 'tool', tool: { ...block.tool, ok: event.ok } }
              : block,
          ),
        );
        break;
      case 'done': {
        /* Surface non-streamed fallback reply/thinking immediately before `follow` settles. */
        let nextLive = snapshot.live;
        if (event.thinking?.trim() && !nextLive.some((block) => block.type === 'thinking')) {
          nextLive = appendThinking(nextLive, event.thinking);
        }
        if (event.reply?.trim() && !nextLive.some((block) => block.type === 'text')) {
          nextLive = appendText(nextLive, event.reply);
        }
        publish({ live: nextLive, streaming: event.reply, compacting: null, status: streamStatus(nextLive) });
        break;
      }
      case 'paused':
      case 'failed':
        publish({ compacting: null, streaming: '', status: '' });
        break;
    }
  }

  /** A restored turn follows the same read path, but only explicit user actions can run browser calls. */
  async function follow(taskId: string, restored?: { ready(): void }) {
    const monitor = createTurnMonitor(token, conversationId, taskId, handleStreamEvent, (streamingActive) => {
      if (!streamingActive) streamPacer.flush();
      publish({ streamingActive });
    });
    currentMonitor = monitor;
    const started = Date.now();
    try {
      if (snapshot.task?.status !== 'waiting_confirmation') {
        monitor.connect();
        restored?.ready();
      }
      for (;;) {
        const turn = await monitor.read();
        assertCurrent();
        if (snapshot.task?.id !== taskId) return;
        syncConversationRevision(turn.conversation_revision);
        if (!ACTIVE_STATES.includes(turn.status)) return settleTurn(turn);
        if (snapshot.cancelling) {
          await monitor.wait();
          continue;
        }
        if (turn.status === 'waiting_confirmation') {
          monitor.closeStream();
          return presentPending(turn);
        }
        const calls = turn.client_calls.filter((call) => call.task_id === taskId && !handled.has(call.id));
        if (calls.length) {
          monitor.closeStream();
          if (restored) {
            publish({ task: following(taskId, turn.status), status: '' });
            return;
          }
          publish({ task: following(taskId, turn.status), status: '彩彩 AI 正在操作页面…' });
          if (!(await runActions(taskId, calls.map(clientCallAction)))) return;
          monitor.restart();
        } else {
          restored?.ready();
          if (Date.now() - started > POLL_LIMIT_MS) {
            publish({ task: following(taskId, turn.status), status: '' });
            return;
          }
          monitor.connect();
          const status = snapshot.compacting ? compactingStatusText(snapshot.compacting) : streamStatus();
          if (snapshot.task.status !== turn.status || snapshot.status !== status) {
            publish({ task: following(taskId, turn.status), status });
          }
        }
        await monitor.wait();
      }
    } finally {
      monitor.stop();
      currentMonitor = null;
      if (snapshot.compacting) publish({ compacting: null, status: '' });
    }
  }
  /** Present a turn's pending action as a confirmation card without an extra round-trip. */
  function presentPending(turn: AssistantTaskPoll) {
    const { id: taskId, pending_confirmation: pending } = turn;
    if (!pending) {
      publish({ task: following(taskId, turn.status), status: '待确认的操作已失效，可核对任务' });
      return;
    }
    if (taskRejected(approvals, taskId)) return finishTurn({ status: '此操作已取消' });
    publish({
      task: {
        id: taskId,
        status: 'waiting_confirmation',
        pending_id: pending.id,
        actions: [pendingAction(pending)],
        confirmed: false,
      },
      status: '',
    });
  }
  /** Execute client actions the server issued for this turn, receipting each. */
  async function runActions(taskId: string, actions: AssistantAction[]) {
    for (const action of actions) {
      assertCurrent();
      if (snapshot.task?.id !== taskId || snapshot.cancelling) return false;
      if (handled.has(action.call_id)) continue;
      if (!isActive()) {
        publish({ status: '任务已暂停，返回后可核对结果' });
        return false;
      }
      const result = await runner.run(action, taskId, action.approval_granted).catch((error: unknown) => {
        if (snapshot.task?.id !== taskId || snapshot.cancelling) return null;
        throw error;
      });
      if (!result) return false;
      assertCurrent();
      if (snapshot.task?.id !== taskId || snapshot.cancelling) return false;
      handled.add(action.call_id);
      publish({ receipts: [...snapshot.receipts, result].slice(-24) });
      if (result.defer_navigation) {
        // The same explicitly requested task can continue on its own destination after the
        // modal's history layer closes. A user closing chat before navigation still pauses it.
        continuingNavigation = true;
        try {
          await env.navigate(result.defer_navigation);
        } catch (navError) {
          if (!disposed) {
            publish({
              receipts: snapshot.receipts.map((item) =>
                item.task_id === result.task_id && item.call_id === result.call_id
                  ? { ...item, ok: false, summary: apiErrorMessage(navError) }
                  : item,
              ),
            });
          }
          throw navError;
        }
        assertCurrent();
      }
    }
    return snapshot.task?.id === taskId && !snapshot.cancelling;
  }
  /**
   * Settle a confirmation rejection or domain refusal into the live thread, preferring the
   * backend's persisted assistant message UUID (either inline on `result` or from the turn
   * projection) so live UI matches page reload 1:1 without duplicate bubbles.
   */
  async function settleDecisionTermination(taskId: string, result: JsonObject, fallbackStatus: string) {
    let messages = parseDecisionMessages(result);
    if (!messages.length) {
      const turn = await decisionProjection(taskId);
      if (turn) messages = usableTurnMessages(turn.messages);
    }
    if (snapshot.task?.id !== taskId) return;
    for (const message of messages) {
      add('assistant', message.content, message.id, {
        thinking: message.thinking || undefined,
        turnId: message.turnId || taskId || undefined,
      });
    }
    finishTurn({ status: messages.length ? '' : fallbackStatus, error: '' });
  }

  /** A decision can already have settled the turn even if the confirmation endpoint returned a refusal. */
  async function decisionProjection(taskId: string) {
    try {
      const turn = await getAssistantTurn(token, conversationId, taskId, controller.signal);
      assertCurrent();
      if (snapshot.task?.id !== taskId) return null;
      syncConversationRevision(turn.conversation_revision);
      return turn;
    } catch (error) {
      if (isAborted(error)) throw error;
      assertCurrent();
      return null;
    }
  }

  /**
   * What a confirmation answered. A confirmed site call is `{dispatched, call_id, request}` (or,
   * replayed after the pending row closed, `{status:'completed', results:[{dispatched, call_id}]}`);
   * a confirmed server write is `{status:'completed', results:[receipt]}`; a refused one is HTTP 200
   * `{success:false, code, message}`; a rejection is `{status:'cancelled'}`.
   */
  async function applyDecision(taskId: string, action: AssistantAction, result: JsonObject) {
    if (snapshot.task?.id !== taskId || snapshot.cancelling) return;
    if (typeof result.conversation_revision === 'number') syncConversationRevision(result.conversation_revision);
    if (result.success === false || result.status === 'cancelled') {
      const fallback = result.success === false ? str(result.message, 300) || '操作未执行' : '已取消此操作';
      return settleDecisionTermination(taskId, result, fallback);
    }
    const first = obj(Array.isArray(result.results) ? result.results[0] : undefined);
    const dispatched = result.dispatched === true ? result : first.dispatched === true ? first : null;
    if (dispatched) {
      const callId = uuid(dispatched.call_id);
      if (!callId) throw new Error('服务器未返回确认凭证，未执行');
      publish({ task: following(taskId, 'running'), status: '彩彩 AI 正在执行操作…' });
      const ran = await runActions(taskId, [
        { ...action, call_id: callId, risk: 'write_confirm', approval_granted: true },
      ]);
      if (!ran) return;
    } else if (result.status === 'completed') {
      const ok = first.ok === true;
      const summary = ok ? `已完成 ${actionLabel(action)}` : str(first.message, 300) || `未完成 ${actionLabel(action)}`;
      const receipt: AssistantReceipt = {
        task_id: taskId,
        call_id: action.call_id,
        name: action.name,
        action: action.name,
        ok,
        summary,
        data: {},
      };
      journal.save(receipt);
      journal.acknowledge(taskId, action.call_id);
      updateTools(
        snapshot.live.map((block) =>
          block.type === 'tool' && block.tool.name === action.name && block.tool.ok === undefined
            ? { type: 'tool', tool: { ...block.tool, ok } }
            : block,
        ),
        { receipts: [...snapshot.receipts, receipt].slice(-24) },
      );
      taskResource.expire({ token });
      coinTransactions.expire();
      sessionUser.expire({ token });
    }
    if (snapshot.task?.id !== taskId || snapshot.cancelling) return;
    publish({ task: following(taskId, 'running'), status: THINKING_STATUS });
    await follow(taskId);
  }
  /** The reviewed action a stored approval was made for (its signature is `[name, arguments]`). */
  function approvedActionOf(record: TaskApproval): AssistantAction | null {
    const call = record.calls[0];
    if (!call) return null;
    try {
      const [name, args] = JSON.parse(call.signature) as [unknown, unknown];
      return typeof name === 'string'
        ? {
            name,
            arguments: obj(args),
            call_id: call.id,
            risk: 'write_confirm',
            approval_granted: false,
          }
        : null;
    } catch {
      return null;
    }
  }
  async function run(operation: () => Promise<void>) {
    if (snapshot.busy || snapshot.cancelling || disposed) return;
    try {
      assertCurrent();
      publish({ busy: true, error: '' });
      await operation();
    } catch (error) {
      if (!disposed && !isAborted(error) && !snapshot.cancelling) {
        try {
          assertCurrent();
          publish({ error: apiErrorMessage(error), status: '' });
        } catch {
          /* Another account owns the screen now. */
        }
      }
    } finally {
      continuingNavigation = false;
      if (!disposed) publish({ busy: false });
      if (!disposed) {
        try {
          assertCurrent();
          assistantQuota.expire({ token });
        } catch {
          /* Never refresh the previous account. */
        }
      }
    }
  }

  return {
    setActive(value: boolean) {
      active = value;
    },
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    restore() {
      if (restoring || disposed || snapshot.busy || snapshot.cancelling) return restoring ?? Promise.resolve();
      restoring = (async () => {
        publish({ loading: true, error: '' });
        try {
          assertCurrent();
          approvals = parseApprovals(readJournalText(accountId, 'approved-tasks'));
          publish({
            draft: (readJournalText(accountId, 'draft') ?? '').slice(0, MAX_MESSAGE),
            pending: parsePendingChat(readJournalText(accountId, 'pending-chat')),
          });
          const runtime = await getAssistantRuntime(token, controller.signal);
          assertCurrent();
          assistantRuntime.write({ token }, runtime, { fresh: true });
          assistantQuota.write({ token }, runtime.quota, { fresh: true });
          if (!runtime.enabled) {
            publish({
              ready: true,
              available: false,
              status: runtime.message || '彩彩 AI 暂未开放',
            });
            return;
          }
          const conv = await ensureAssistantConversation(token, controller.signal);
          assertCurrent();
          conversationId = conv.id;
          syncConversationRevision(conv.revision);
          const state = await getAssistantConversationState(token, conversationId, controller.signal);
          assertCurrent();
          syncConversationRevision(state.revision);
          /* Active tasks come newest first. */
          const activeTask = state.tasks.find((task) => ACTIVE_STATES.includes(task.status));
          revokeUnreferencedMessageUrls(snapshot.messages);
          publish({
            ...IDLE_TURN,
            ready: true,
            available: true,
            messages: state.messages,
            task: activeTask ? following(activeTask.id, activeTask.status) : null,
          });
          if (!activeTask) return;
          if (
            activeTask.status !== 'waiting_confirmation' &&
            state.client_calls.some((call) => call.task_id === activeTask.id)
          )
            return;
          // Resolve once the preview takes over or a card/terminal state has been rendered. Another
          // tab can already have confirmed the action between history and the first projection.
          await new Promise<void>((ready) => {
            void run(() => follow(activeTask.id, { ready })).finally(ready);
          });
        } catch (error) {
          if (!disposed && !isAborted(error)) publish({ error: apiErrorMessage(error), ready: true });
        } finally {
          restoring = null;
          if (!disposed) publish({ loading: false });
        }
      })();
      return restoring;
    },
    setDraft(value: string) {
      if (snapshot.pending || snapshot.busy) return;
      const draft = value.slice(0, MAX_MESSAGE);
      publish({ draft });
      try {
        writeJournalText(accountId, 'draft', draft || null);
      } catch {
        publish({ error: '草稿未能保存，请勿在发送前关闭页面' });
      }
    },
    addAttachments(items: CompressedAssistantImage[]) {
      if (!items.length) return;
      if (disposed || snapshot.pending || snapshot.busy) {
        for (const item of items) {
          if (item.previewUrl.startsWith('blob:') && typeof URL !== 'undefined') URL.revokeObjectURL(item.previewUrl);
        }
        return;
      }
      const room = Math.max(0, MAX_CHAT_IMAGES - snapshot.attachments.length);
      const accepted = items.slice(0, room);
      const dropped = items.slice(room);
      for (const item of dropped) {
        if (item.previewUrl.startsWith('blob:') && typeof URL !== 'undefined') URL.revokeObjectURL(item.previewUrl);
      }
      if (!accepted.length) return;
      for (const item of accepted) trackUrl(item.previewUrl);
      publish({ attachments: [...snapshot.attachments, ...accepted] });
    },
    removeAttachment(id: string) {
      if (snapshot.pending || snapshot.busy) return;
      const target = snapshot.attachments.find((item) => item.id === id);
      if (!target) return;
      revokeUrl(target.previewUrl);
      publish({ attachments: snapshot.attachments.filter((item) => item.id !== id) });
    },
    clearAttachments() {
      if (snapshot.pending || snapshot.busy || !snapshot.attachments.length) return;
      for (const item of snapshot.attachments) revokeUrl(item.previewUrl);
      publish({ attachments: [] });
    },
    send() {
      return run(async () => {
        if (!snapshot.available || snapshot.task || !isActive()) return;
        if (snapshot.pending?.imageCount && !pendingAttachmentItems.length) {
          throw new Error('刷新页面后原图片附件已失效，请核对记录或保留草稿后重新添加图片');
        }
        const message = snapshot.pending?.message ?? snapshot.draft.trim();
        const outgoingAttachments = snapshot.pending ? pendingAttachmentItems : snapshot.attachments;
        if (!message && !outgoingAttachments.length) return;
        const outgoingPayloads = outgoingAttachments.map((item) => item.payload);
        if (outgoingPayloads.length) validateChatImages(outgoingPayloads);
        const pending: PendingChat = snapshot.pending ?? {
          requestId: newRequestId(),
          message,
          ...(outgoingPayloads.length ? { imageCount: outgoingPayloads.length } : {}),
        };
        pendingAttachmentItems = outgoingAttachments;
        // The id must survive before a request can be sent; a blocked store stops here.
        // Only text + requestId + imageCount are stored in localStorage — base64 image payloads stay in memory.
        writeJournalText(accountId, 'pending-chat', JSON.stringify(pending));
        publish({
          attachments: [],
          pending,
          pendingImages: toMessageImages(outgoingAttachments),
          status: THINKING_STATUS,
        });
        const cid = await ensureConversation(controller.signal);
        const submitTurn = (expectedRevision: number) =>
          createAssistantTurn(token, cid, {
            prompt: message,
            ...(outgoingPayloads.length ? { images: outgoingPayloads } : {}),
            request_id: pending.requestId,
            expected_revision: expectedRevision,
            page_context: assistantPageContext(pageInstance),
          });
        let turn: AssistantTaskPoll;
        try {
          try {
            turn = await submitTurn(conversationRevision);
          } catch (error) {
            /* Another tab or a prior rejection advanced the conversation revision: refresh once
               and replay with the same idempotent `request_id`. */
            if (isHistoryConflict(error)) {
              assertCurrent();
              const latest = await getAssistantConversationState(token, cid, controller.signal);
              assertCurrent();
              syncConversationRevision(latest.revision);
              revokeUnreferencedMessageUrls(snapshot.messages);
              publish({ messages: latest.messages });
              turn = await submitTurn(conversationRevision);
            } else {
              throw error;
            }
          }
        } catch (error) {
          if (error instanceof AssistantRefusal) {
            assertCurrent();
            const restoredAttachments = pendingAttachmentItems.length ? pendingAttachmentItems : snapshot.attachments;
            pendingAttachmentItems = [];
            try {
              writeJournalText(accountId, 'pending-chat', null);
            } catch {
              /* Local storage refusal should not obscure the backend's definitive refusal message. */
            }
            publish({
              pending: null,
              pendingImages: [],
              attachments: restoredAttachments,
              draft: snapshot.draft || pending.message,
            });
          }
          throw error;
        }
        assertCurrent();
        syncConversationRevision(turn.conversation_revision);
        const sentImages = outgoingAttachments.length ? toMessageImages(outgoingAttachments) : undefined;
        add('user', message, turn.userMessageId ?? '', { images: sentImages, turnId: turn.id || undefined });
        writeJournalText(accountId, 'pending-chat', null);
        writeJournalText(accountId, 'draft', null);
        pendingAttachmentItems = [];
        publish({
          draft: '',
          attachments: [],
          pending: null,
          pendingImages: [],
          task: following(turn.id, turn.status),
        });
        if (turn.status === 'waiting_confirmation' && turn.pending_confirmation) return presentPending(turn);
        if (!ACTIVE_STATES.includes(turn.status)) {
          settleTurn(turn);
          return;
        }
        await follow(turn.id);
      });
    },
    /**
     * Stop the currently running/queued turn (`POST /me/assistant/conversations/{cid}/turns/{tid}/cancellation`).
     * Runs outside `run()` because `send()` holds `snapshot.busy = true` while `follow()` is active.
     */
    async cancel() {
      const task = snapshot.task;
      if (disposed || snapshot.cancelling || !task || task.pending_id) return;
      const taskId = task.id;
      const ownsTurn = () => !disposed && snapshot.cancelling && snapshot.task?.id === taskId;
      publish({ cancelling: true, error: '' });
      try {
        assertCurrent();
        const cid = conversationId;
        let result: AssistantTaskPoll;
        try {
          result = await cancelAssistantTurn(token, cid, taskId, conversationRevision);
        } catch (error) {
          if (isHistoryConflict(error)) {
            assertCurrent();
            if (!ownsTurn()) return;
            const latest = await getAssistantTurn(token, cid, taskId, controller.signal);
            assertCurrent();
            if (!ownsTurn()) return;
            syncConversationRevision(latest.conversation_revision);
            result = ACTIVE_STATES.includes(latest.status)
              ? await cancelAssistantTurn(token, cid, taskId, conversationRevision)
              : latest;
          } else {
            throw error;
          }
        }
        assertCurrent();
        // A concurrent poll can already have settled this turn and unlocked the next one.
        if (!ownsTurn()) return;
        if (ACTIVE_STATES.includes(result.status)) {
          syncConversationRevision(result.conversation_revision);
          publish({ cancelling: false });
          return;
        }
        const followingTurn = snapshot.busy;
        settleTurn(result);
        if (!followingTurn) assistantQuota.expire({ token });
      } catch (error) {
        if (!ownsTurn() || isAborted(error)) return;
        try {
          assertCurrent();
          publish({ error: apiErrorMessage(error) });
        } catch {
          // Another account owns the screen now.
        }
      } finally {
        if (ownsTurn()) publish({ cancelling: false });
      }
    },
    decide(decision: 'confirm' | 'reject') {
      const task = snapshot.task;
      if (!task?.pending_id) return Promise.resolve();
      const pendingId = task.pending_id;
      return run(async () => {
        if (decision === 'confirm' && task.actions.some((action) => !actionSupported(action)))
          throw new Error('此操作需前往对应页面手动完成，未提交确认');
        // Persist the human's exact reviewed plan before the confirmation response can be lost.
        /* Merged with what storage holds now (review P5-O3): another tab's confirmation written
           since this one last read would otherwise be overwritten by this tab's older copy. */
        approvals = parseApprovals(readJournalText(accountId, 'approved-tasks')).filter(
          (record) => record.taskId !== task.id,
        );
        approvals.push(approvalFor(task.id, task.actions, decision));
        approvals = approvals.slice(-64);
        writeJournalText(accountId, 'approved-tasks', JSON.stringify(approvals));
        let result: JsonObject;
        try {
          result = await decideAssistantAction(token, pendingId, decision);
        } catch (error) {
          if (error instanceof AssistantRefusal) {
            const turn = await decisionProjection(task.id);
            if (turn && !ACTIVE_STATES.includes(turn.status)) {
              if (usableTurnMessages(turn.messages).length || usableReply(turn.reply)) return settleTurn(turn);
              finishTurn();
            }
          }
          throw error;
        }
        assertCurrent();
        await applyDecision(task.id, task.actions[0], result);
      });
    },
    /**
     * 核对任务: pick a paused or reloaded turn back up. A confirmation this device already sent is
     * sent again under the same idempotency key, which replays its outcome (a site call's id) so the
     * issued call can still be executed or receipted; otherwise the turn is simply followed.
     */
    resume() {
      const task = snapshot.task;
      if (!task || task.pending_id) return Promise.resolve();
      return run(async () => {
        const record = approvals.find((item) => item.taskId === task.id && item.decision === 'confirm');
        const action = record && approvedActionOf(record);
        if (record && action && task.status === 'running') {
          const result = await decideAssistantAction(token, action.call_id, 'confirm');
          assertCurrent();
          await applyDecision(task.id, action, result);
          return;
        }
        await follow(task.id);
      });
    },
    removeMessage(id: string) {
      if (!id || snapshot.task || snapshot.pending) return Promise.resolve();
      return run(async () => {
        const cid = await ensureConversation(controller.signal);
        const deleteTurn = () => deleteAssistantMessage(token, cid, conversationRevision, id);
        let saved: AssistantDeleteResult;
        try {
          saved = await deleteTurn();
        } catch (error) {
          if (!isHistoryConflict(error)) throw error;
          assertCurrent();
          const latest = await getAssistantConversationState(token, cid, controller.signal);
          assertCurrent();
          syncConversationRevision(latest.revision);
          const activeTask = latest.tasks.find((task) => ACTIVE_STATES.includes(task.status));
          revokeUnreferencedMessageUrls(snapshot.messages);
          publish({
            messages: latest.messages,
            ...(activeTask ? { task: following(activeTask.id, activeTask.status) } : {}),
          });
          if (activeTask) throw error;
          if (!latest.messages.some((message) => message.id === id)) {
            publish({ status: '' });
            return;
          }
          saved = await deleteTurn();
        }
        assertCurrent();
        syncConversationRevision(saved.revision);
        const target = snapshot.messages.find((message) => message.id === id);
        const effectiveTurnId = saved.deletedTurnId ?? target?.turnId ?? null;
        const deletedIds = new Set(saved.deletedMessageIds);
        if (saved.removed === 0 && deletedIds.size === 0) deletedIds.add(id);
        const remaining: AssistantMessage[] = [];
        for (const message of snapshot.messages) {
          const matched =
            (Boolean(message.id) && deletedIds.has(message.id)) ||
            (effectiveTurnId !== null && message.turnId === effectiveTurnId);
          if (matched) revokeMessageUrls(message);
          else remaining.push(message);
        }
        publish({ messages: remaining, status: '' });
      });
    },
    clear() {
      return run(async () => {
        const cid = await ensureConversation(controller.signal);
        const saved = await clearAssistantHistory(token, cid, conversationRevision);
        assertCurrent();
        syncConversationRevision(saved.revision);
        writeJournalText(accountId, 'pending-chat', null);
        pendingAttachmentItems = [];
        revokeAllUrls();
        finishTurn({ messages: [], attachments: [], pending: null, pendingImages: [] });
      });
    },
    /* Not through `run()` (it is not a request and must not show busy), so it catches for itself:
       the journal write throws on a browser that refuses storage — the very case the journal
       protects — and a throw here was an unhandled rejection out of a click handler. */
    discardPending() {
      try {
        assertCurrent();
        const savedDraft = snapshot.draft || snapshot.pending?.message || '';
        writeJournalText(accountId, 'pending-chat', null);
        const restored = pendingAttachmentItems.length ? pendingAttachmentItems : snapshot.attachments;
        pendingAttachmentItems = [];
        publish({
          draft: savedDraft,
          pending: null,
          pendingImages: [],
          attachments: restored,
          error: '',
          status: '已保留草稿，可修改后发送；此前提交的请求仍以站内记录为准',
        });
      } catch (error) {
        try {
          assertCurrent();
          publish({ error: apiErrorMessage(error), status: '' });
        } catch {
          /* Another account owns the screen now. */
        }
      }
    },
    dispose() {
      disposed = true;
      currentMonitor?.stop();
      streamPacer.clear();
      pendingAttachmentItems = [];
      revokeAllUrls();
      controller.abort();
      listeners.clear();
    },
  };
}
export type AssistantSession = ReturnType<typeof createAssistantSession>;

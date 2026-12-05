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
  streamAssistantTask,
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
  type AssistantAction,
  type AssistantCompactingState,
  type AssistantLiveTool,
  type AssistantMessage,
  type AssistantMessageImage,
  type AssistantPending,
  type AssistantReceipt,
  type AssistantTask,
  type AssistantTaskPoll,
  type JsonObject,
} from './protocol';
import { validateChatImages, type CompressedAssistantImage } from './imageCompress';
import { createStreamPacer, type StreamChunkKind } from './streamPacer';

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
const INITIAL: AssistantSnapshot = {
  ready: false,
  available: false,
  loading: false,
  busy: false,
  cancelling: false,
  streamingActive: false,
  messages: [],
  draft: '',
  attachments: [],
  pending: null,
  pendingImages: [],
  task: null,
  receipts: [],
  error: '',
  status: '',
  compacting: null,
  streaming: '',
  tools: [],
  live: [],
};

/** One status request at a time, no faster than the backend asks (≥ 500ms). */
const POLL_MS = 900;
/** Past the backend's own budget (up to 180s per model call / 360s turn) the panel stops waiting and offers 核对任务. */
const POLL_LIMIT_MS = 360_000;
/** Maximum automatic SSE reconnect attempts per model round after unexpected mid-turn drops. */
const MAX_STREAM_RECONNECTS = 5;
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
  /** Task ids the visitor explicitly stopped via `cancel()` so settlement shows a calm notice instead of an error. */
  const cancelledTasks = new Set<string>();
  let cancelInFlight = false;
  let followAbort: AbortController | null = null;
  let activeRunTaskId = '';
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
  const toMessageImages = (items: readonly CompressedAssistantImage[]): AssistantMessageImage[] =>
    items.map((item) => ({
      mime_type: item.payload.mime_type,
      width: item.payload.width,
      height: item.payload.height,
      previewUrl: item.previewUrl,
      bytes: item.bytes,
    }));
  /** The live reply stream for the turn being followed; the poll below remains authoritative. */
  let live: AbortController | null = null;
  let liveTaskId = '';
  let nextThinkingId = 1;
  let pollWake: (() => void) | null = null;
  const wakePoll = () => {
    const wake = pollWake;
    pollWake = null;
    wake?.();
  };
  const sleepPoll = (ms: number, signal: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      if (signal.aborted) {
        reject(new DOMException('Session closed', 'AbortError'));
        return;
      }
      let settled = false;
      const finish = (cb: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        if (pollWake === onWake) pollWake = null;
        cb();
      };
      const onWake = () => finish(resolve);
      const onAbort = () => finish(() => reject(new DOMException('Session closed', 'AbortError')));
      const timer = setTimeout(() => finish(resolve), ms);
      pollWake = onWake;
      signal.addEventListener('abort', onAbort, { once: true });
    });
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
    tools?: AssistantLiveTool[],
    thinking?: string,
    images?: AssistantMessageImage[],
    receipts?: AssistantReceipt[],
  ) => {
    if (
      (!content && !tools?.length && !images?.length && !receipts?.length) ||
      (id && snapshot.messages.some((message) => message.id === id))
    )
      return;
    const message: AssistantMessage = { role, content, id };
    if (thinking?.trim()) message.thinking = thinking.trim();
    if (tools?.length) message.tools = tools;
    if (receipts?.length) message.receipts = receipts;
    if (images?.length) message.images = images;
    const nextMessages = [...snapshot.messages, message];
    if (nextMessages.length > MAX_HISTORY) {
      for (const evicted of nextMessages.slice(0, nextMessages.length - MAX_HISTORY)) {
        if (evicted.images) {
          for (const image of evicted.images) revokeUrl(image.previewUrl);
        }
      }
    }
    publish({ messages: nextMessages.slice(-MAX_HISTORY) });
  };
  const runner = createActionRunner({
    assertCurrent,
    permission: async () => {
      const mode = await getAssistantPermission(token);
      assertCurrent();
      assistantPermission.write({ token }, mode);
      return mode;
    },
    claim: (task, call) => claimAssistantAction(token, task, call),
    save: (receipt) => saveAssistantReceipt(token, receipt),
    dispatch: async (action, claim) => {
      assertCurrent();
      if (!isActive()) throw new Error('会话已暂停，请返回彩彩 AI 核对任务');
      return dispatchAssistantAction(token, pageInstance, action, claim);
    },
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

  /**
   * One live tool event folded into the list the panel shows, keyed by the server's call id so
   * the first fragment (name only) and the completed call are one row.
   */
  function mergeTool(tools: AssistantLiveTool[], event: AssistantLiveTool): AssistantLiveTool[] {
    const index = tools.findIndex((tool) => tool.id === event.id);
    if (index < 0) return [...tools, event].slice(-8);
    return tools.map((tool, at) => (at === index ? { ...tool, ...event, ok: event.ok ?? tool.ok } : tool));
  }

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
  function usableTurnMessages(turn: AssistantTaskPoll) {
    return turn.messages
      .map((message) => ({
        id: message.id,
        content: usableReply(message.content),
        thinking: message.thinking.trim(),
      }))
      .filter((message) => message.content.length > 0);
  }

  /**
   * Append persisted assistant messages from a terminal turn (deduplicating by UUID inside `add`).
   * Returns `true` when at least one readable persisted message was present.
   */
  function appendPersistedTurnMessages(turn: AssistantTaskPoll): boolean {
    const usableMessages = usableTurnMessages(turn);
    if (usableMessages.length > 0) {
      for (const message of usableMessages) {
        add('assistant', message.content, message.id, undefined, message.thinking || undefined);
      }
      return true;
    }
    const fallbackText = usableReply(turn.reply);
    if (fallbackText) {
      add('assistant', fallbackText, turn.message_id, undefined, turn.thinking.trim() || undefined);
      return true;
    }
    return false;
  }

  /** Extract persisted assistant messages carried directly on a confirmation decision payload, if any. */
  function parseDecisionMessages(result: JsonObject) {
    const fromArray = parseTurnMessages(result.messages)
      .map((message) => ({
        id: message.id,
        content: usableReply(message.content),
        thinking: message.thinking.trim(),
      }))
      .filter((message) => message.content.length > 0);
    if (fromArray.length > 0) return fromArray;
    const messageId = uuid(result.message_id);
    const reply = usableReply(str(result.reply) || str(result.message));
    return messageId && reply ? [{ id: messageId, content: reply, thinking: '' }] : [];
  }

  function settleTurn(turn: AssistantTaskPoll) {
    streamPacer.flush();
    syncConversationRevision(turn.conversation_revision);
    const userStopped = turn.status === 'cancelled' && cancelledTasks.has(turn.id);
    cancelledTasks.delete(turn.id);
    const finished = turn.status === 'done';
    const cancelled = turn.status === 'cancelled';
    const liveThinking = snapshot.live
      .flatMap((block) => (block.type === 'thinking' ? [block.text] : []))
      .join('\n\n')
      .trim();
    const liveTools = snapshot.live.flatMap((block) => (block.type === 'tool' ? [block.tool] : []));
    const tools = finished ? liveTools : cancelled ? [] : liveTools.filter((tool) => tool.ok !== undefined);
    const turnReceipts = snapshot.receipts.filter((r) => r.task_id === turn.id);
    const completedReceipt = [...turnReceipts].reverse().find((r) => r.ok);
    const usableMessages = usableTurnMessages(turn);
    const fallbackText = !usableMessages.length ? usableReply(turn.reply) : '';
    const hasUsableText = usableMessages.length > 0 || fallbackText.length > 0;
    if (usableMessages.length > 0) {
      usableMessages.forEach((message, index) => {
        const isLast = index === usableMessages.length - 1;
        const thinking = isLast
          ? message.thinking || (finished ? turn.thinking.trim() || liveThinking : '')
          : message.thinking;
        add(
          'assistant',
          message.content,
          message.id,
          isLast && tools.length ? tools : undefined,
          thinking || undefined,
          undefined,
          isLast && turnReceipts.length ? turnReceipts : undefined,
        );
      });
    } else if (fallbackText || tools.length || turnReceipts.length) {
      const thinking = finished ? turn.thinking.trim() || liveThinking : turn.thinking.trim();
      add(
        'assistant',
        fallbackText,
        fallbackText ? turn.message_id : '',
        tools.length ? tools : undefined,
        thinking || undefined,
        undefined,
        turnReceipts.length ? turnReceipts : undefined,
      );
    }
    const failureNotice = turn.notice.trim() || ENDED[turn.status] || '彩彩 AI 未能完成此次请求，请稍后再试';
    abortStream();
    publish({
      task: null,
      cancelling: false,
      compacting: null,
      streaming: '',
      streamingActive: false,
      tools: [],
      live: [],
      receipts: [],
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

  /** Settle a turn that finished while tailed passively after `restore()` (outside `follow()`). */
  async function settleRestoredTurn(taskId: string) {
    if (disposed || snapshot.busy || snapshot.task?.id !== taskId || !conversationId) return;
    try {
      assertCurrent();
      const turn = await getAssistantTurn(token, conversationId, taskId, controller.signal);
      assertCurrent();
      if (disposed || snapshot.busy || snapshot.task?.id !== taskId) return;
      syncConversationRevision(turn.conversation_revision);
      if (!ACTIVE_STATES.includes(turn.status)) {
        settleTurn(turn);
        assistantQuota.expire({ token });
      }
    } catch {
      /* User can still click 核对任务 if the settle poll fails transiently. */
    }
  }

  /** Tail the turn's events. A stream failure costs the live view only; `follow` keeps polling and reconnecting. */
  function startStream(taskId: string, options: { preserveIfOpen?: boolean } = {}) {
    if (options.preserveIfOpen && live && liveTaskId === taskId && !live.signal.aborted) {
      return;
    }
    abortStream();
    const stream = new AbortController();
    live = stream;
    liveTaskId = taskId;
    publish({ streamingActive: true });
    void streamAssistantTask(
      token,
      taskId,
      (event) => {
        if (stream.signal.aborted || disposed) return;
        if (event.type === 'thinking') {
          if (snapshot.compacting) publish({ compacting: null, status: THINKING_STATUS });
          streamPacer.push('thinking', event.text);
          return;
        }
        if (event.type === 'delta') {
          if (snapshot.compacting) {
            publish({ compacting: null, status: event.text.trim() ? REPLYING_STATUS : THINKING_STATUS });
          }
          streamPacer.push('delta', event.text);
          return;
        }
        if (event.type === 'sync') {
          /* Authoritative replay from server history (on reconnect or lag recovery): drop any
             stale queued characters and replace local live state cleanly so replayed thinking/text/
             tools never duplicate, and hydrate active compaction progress when refreshing mid-compaction. */
          streamPacer.clear();
          const nextCompacting = event.compacting ?? null;
          publish({
            streaming: '',
            tools: [],
            live: [],
            compacting: nextCompacting,
            ...(nextCompacting
              ? { status: compactingStatusText(nextCompacting) }
              : snapshot.compacting
                ? { status: THINKING_STATUS }
                : {}),
          });
          return;
        }
        if (event.type === 'reset') {
          /* A fallback attempt starts after a failed provider call: drop queued partial characters
             and trim trailing partial thinking, text, and uncompleted tool calls (`ok === undefined`)
             emitted by that attempt while keeping earlier completed tool rounds intact. */
          streamPacer.clear();
          let end = snapshot.live.length;
          while (end > 0) {
            const tail = snapshot.live[end - 1];
            if (tail.type === 'tool' && tail.tool.ok !== undefined) break;
            end -= 1;
          }
          const nextLive = end === snapshot.live.length ? snapshot.live : snapshot.live.slice(0, end);
          const keptTools = nextLive.flatMap((block) => (block.type === 'tool' ? [block.tool] : []));
          publish({
            compacting: null,
            streaming: '',
            tools: keptTools,
            live: nextLive,
            ...(snapshot.compacting || (!hasVisibleText(nextLive) && snapshot.status === REPLYING_STATUS)
              ? { status: THINKING_STATUS }
              : {}),
          });
          return;
        }
        /* Flush queued thinking/text tokens immediately before any structural or terminal event
           so final text and tool transitions never lag behind paced characters. */
        streamPacer.flush();
        if (event.type === 'compacting') {
          if (event.active) {
            const nextCompacting: AssistantCompactingState = {
              attempt: event.attempt,
              maxAttempts: event.max_attempts,
            };
            publish({
              compacting: nextCompacting,
              status: compactingStatusText(nextCompacting),
            });
          } else {
            publish({
              compacting: null,
              ...(snapshot.compacting
                ? { status: hasVisibleText(snapshot.live) ? REPLYING_STATUS : THINKING_STATUS }
                : {}),
            });
          }
        } else if (event.type === 'tool') {
          const tool = { id: event.id, name: event.name, arguments: event.arguments };
          publish({
            compacting: null,
            tools: mergeTool(snapshot.tools, tool),
            live: mergeLiveTool(snapshot.live, tool),
            ...(snapshot.compacting
              ? { status: hasVisibleText(snapshot.live) ? REPLYING_STATUS : THINKING_STATUS }
              : {}),
          });
        } else if (event.type === 'tool_result') {
          publish({
            tools: snapshot.tools.map((tool) => (tool.id === event.id ? { ...tool, ok: event.ok } : tool)),
            live: snapshot.live.map((block) =>
              block.type === 'tool' && block.tool.id === event.id
                ? { type: 'tool', tool: { ...block.tool, ok: event.ok } }
                : block,
            ),
          });
        } else if (event.type === 'done') {
          /* Surface non-streamed fallback reply/thinking immediately before `follow` settles. */
          let nextLive = snapshot.live;
          if (event.thinking?.trim() && !nextLive.some((block) => block.type === 'thinking')) {
            nextLive = appendThinking(nextLive, event.thinking);
          }
          if (event.reply?.trim() && !nextLive.some((block) => block.type === 'text')) {
            nextLive = appendText(nextLive, event.reply);
          }
          if (nextLive !== snapshot.live || snapshot.compacting) {
            publish({ live: nextLive, streaming: event.reply, compacting: null });
          }
          stream.abort();
          wakePoll();
          if (!snapshot.busy) void settleRestoredTurn(taskId);
        } else if (event.type === 'paused') {
          /* Parked for client tool or confirmation: stop the stream, keep prior blocks visible. */
          publish({
            compacting: null,
            streaming: '',
            streamingActive: false,
            ...(snapshot.compacting ? { status: '' } : {}),
          });
          stream.abort();
          wakePoll();
        } else if (event.type === 'failed') {
          publish({
            compacting: null,
            streaming: '',
            streamingActive: false,
            ...(snapshot.compacting ? { status: '' } : {}),
          });
          stream.abort();
          wakePoll();
          if (!snapshot.busy) void settleRestoredTurn(taskId);
        }
      },
      stream.signal,
    )
      .catch(() => {
        /* polling is the source of truth; `follow` reconnects while the turn remains active */
      })
      .finally(() => {
        if (live === stream) {
          streamPacer.flush();
          live = null;
          liveTaskId = '';
          if (!disposed) publish({ streamingActive: false });
        }
      });
  }
  function abortStream() {
    streamPacer.clear();
    const prev = live;
    live = null;
    liveTaskId = '';
    prev?.abort();
  }
  function stopStream() {
    abortStream();
    publish({
      compacting: null,
      streaming: '',
      streamingActive: false,
      ...(snapshot.compacting ? { status: '' } : {}),
    });
  }

  /** Poll one turn until it ends, parks on a confirmation, or outlives the backend's budget. */
  async function follow(taskId: string) {
    followAbort?.abort();
    const turnAbort = new AbortController();
    const onSessionAbort = () => turnAbort.abort();
    if (controller.signal.aborted) turnAbort.abort();
    else controller.signal.addEventListener('abort', onSessionAbort, { once: true });
    followAbort = turnAbort;
    activeRunTaskId = taskId;
    try {
      const cid = await ensureConversation(turnAbort.signal);
      startStream(taskId, { preserveIfOpen: true });
      const started = Date.now();
      let streamReconnects = 0;
      let nextReconnectAt = 0;
      for (;;) {
        assertCurrent();
        if (turnAbort.signal.aborted || (cancelledTasks.has(taskId) && snapshot.task?.id !== taskId)) return;
        const turn = await getAssistantTurn(token, cid, taskId, turnAbort.signal);
        assertCurrent();
        syncConversationRevision(turn.conversation_revision);
        if (turnAbort.signal.aborted || (cancelledTasks.has(taskId) && snapshot.task?.id !== taskId)) return;
        if (turn.status === 'waiting_confirmation') {
          stopStream();
          presentPending(taskId, turn.status, turn.pending_confirmation);
          return;
        }
        /* Calls the server issued to this page while the turn runs (page observations, clicks, reads
           and confirmed / fully granted writes). Each is executed once: the runner claims it (a call
           already answered comes back `cached`) and its receipt resumes the model. */
        const calls = turn.client_calls.filter((call) => call.task_id === taskId && !handled.has(call.id));
        if (calls.length) {
          publish({ task: following(taskId, turn.status), status: '彩彩 AI 正在操作页面…' });
          calls.forEach((call) => handled.add(call.id));
          /* A paused or failed run releases its calls for 核对任务; the runner's journal still keeps a
             write that may have reached the backend from being sent twice. */
          const release = () => calls.forEach((call) => handled.delete(call.id));
          const ran = await runActions(taskId, calls.map(clientCallAction)).catch((error: unknown) => {
            release();
            throw error;
          });
          if (!ran) {
            release();
            return;
          }
          if (turnAbort.signal.aborted || cancelledTasks.has(taskId)) return;
          /* The final receipt reopened the turn on the backend: reconnect SSE immediately so the
             resumed model generation streams live instead of waiting for the final poll. */
          streamReconnects = 0;
          nextReconnectAt = 0;
          startStream(taskId);
          await sleepPoll(POLL_MS, turnAbort.signal);
          continue;
        }
        if (ACTIVE_STATES.includes(turn.status)) {
          if (Date.now() - started > POLL_LIMIT_MS) {
            stopStream();
            publish({
              task: following(taskId, turn.status),
              status: '',
            });
            return;
          }
          /* Reconnect SSE with bounded backoff if a proxy idle timeout or transient network drop
             closed the stream while the turn is still running on the server. */
          if (
            turn.status !== 'waiting_confirmation' &&
            !live &&
            streamReconnects < MAX_STREAM_RECONNECTS &&
            Date.now() >= nextReconnectAt
          ) {
            streamReconnects += 1;
            nextReconnectAt = Date.now() + Math.min(4000, 500 * 2 ** (streamReconnects - 1));
            startStream(taskId);
          }
          const nextStatus = snapshot.compacting
            ? compactingStatusText(snapshot.compacting)
            : hasVisibleText(snapshot.live)
              ? REPLYING_STATUS
              : THINKING_STATUS;
          if (snapshot.task?.id !== taskId || snapshot.task?.status !== turn.status || snapshot.status !== nextStatus) {
            publish({ task: following(taskId, turn.status), status: nextStatus });
          }
          await sleepPoll(POLL_MS, turnAbort.signal);
          continue;
        }
        settleTurn(turn);
        return;
      }
    } finally {
      controller.signal.removeEventListener('abort', onSessionAbort);
      if (followAbort === turnAbort) followAbort = null;
    }
  }
  /** Present a turn's pending action as a confirmation card without an extra round-trip. */
  function presentPending(taskId: string, status: string, pending: AssistantPending | null) {
    if (cancelledTasks.has(taskId)) return;
    if (!pending) {
      publish({
        task: ACTIVE_STATES.includes(status) ? following(taskId, status) : null,
        status: ACTIVE_STATES.includes(status) ? '待确认的操作已失效，可核对任务' : '',
      });
      return;
    }
    if (taskRejected(approvals, taskId)) {
      publish({ task: null, status: '此操作已取消' });
      return;
    }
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
      if (cancelledTasks.has(taskId)) return false;
      if (!isActive()) {
        publish({ status: '任务已暂停，返回后可核对结果' });
        return false;
      }
      const result = await runner.run(action, taskId, action.approval_granted);
      publish({ receipts: [...snapshot.receipts, result].slice(-24) });
      if (cancelledTasks.has(taskId)) return false;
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
    return true;
  }
  /**
   * Settle a confirmation rejection or domain refusal into the live thread, preferring the
   * backend's persisted assistant message UUID (either inline on `result` or from the turn
   * projection) so live UI matches page reload 1:1 without duplicate bubbles.
   */
  async function settleDecisionTermination(
    taskId: string,
    result: JsonObject,
    fallbackStatus: string,
    keepStatusWhenPersisted: boolean,
  ) {
    const directMessages = parseDecisionMessages(result);
    let persisted = false;
    if (directMessages.length > 0) {
      for (const message of directMessages) {
        add('assistant', message.content, message.id, undefined, message.thinking || undefined);
      }
      persisted = true;
    } else {
      try {
        const cid = await ensureConversation(controller.signal);
        const turn = await getAssistantTurn(token, cid, taskId, controller.signal);
        assertCurrent();
        syncConversationRevision(turn.conversation_revision);
        persisted = appendPersistedTurnMessages(turn);
      } catch (error) {
        if (isAborted(error) || disposed) throw error;
        try {
          assertCurrent();
        } catch {
          throw error;
        }
      }
    }
    abortStream();
    publish({
      task: null,
      cancelling: false,
      compacting: null,
      streaming: '',
      streamingActive: false,
      tools: [],
      live: [],
      receipts: [],
      status: persisted && !keepStatusWhenPersisted ? '' : fallbackStatus,
      error: '',
    });
  }

  /**
   * What a confirmation answered. A confirmed site call is `{dispatched, call_id, request}` (or,
   * replayed after the pending row closed, `{status:'completed', results:[{dispatched, call_id}]}`);
   * a confirmed server write is `{status:'completed', results:[receipt]}`; a refused one is HTTP 200
   * `{success:false, code, message}`; a rejection is `{status:'cancelled'}`.
   */
  async function applyDecision(taskId: string, action: AssistantAction, result: JsonObject) {
    activeRunTaskId = taskId;
    if (typeof result.conversation_revision === 'number') syncConversationRevision(result.conversation_revision);
    if (result.success === false) {
      await settleDecisionTermination(taskId, result, str(result.message, 300) || '操作未执行', false);
      return;
    }
    if (result.status === 'cancelled') {
      await settleDecisionTermination(taskId, result, '已取消此操作', false);
      return;
    }
    const first = obj(Array.isArray(result.results) ? result.results[0] : undefined);
    const dispatched = result.dispatched === true ? result : first.dispatched === true ? first : null;
    if (dispatched) {
      const callId = uuid(dispatched.call_id);
      if (!callId) throw new Error('服务器未返回确认凭证，未执行');
      publish({ task: following(taskId, 'running'), status: '彩彩 AI 正在执行操作…' });
      handled.add(callId);
      const release = () => handled.delete(callId);
      const ran = await runActions(taskId, [
        {
          name: action.name,
          arguments: action.arguments,
          call_id: callId,
          risk: 'write_confirm',
          approval_granted: true,
        },
      ]).catch((error: unknown) => {
        release();
        throw error;
      });
      if (!ran) {
        release();
        return;
      }
      if (cancelledTasks.has(taskId)) return;
      await follow(taskId);
      return;
    }
    if (result.status === 'completed') {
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
      publish({
        receipts: [...snapshot.receipts, receipt].slice(-24),
        live: snapshot.live.map((block) =>
          block.type === 'tool' && block.tool.name === action.name
            ? { type: 'tool' as const, tool: { ...block.tool, ok } }
            : block,
        ),
        tools: snapshot.tools.map((tool) => (tool.name === action.name ? { ...tool, ok } : tool)),
      });
      taskResource.expire({ token });
      coinTransactions.expire();
      sessionUser.expire({ token });
      await follow(taskId);
      return;
    }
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
    if (snapshot.busy || disposed) return;
    activeRunTaskId = '';
    try {
      assertCurrent();
      publish({ busy: true, error: '' });
      await operation();
    } catch (error) {
      const cancelledCurrent = activeRunTaskId !== '' && cancelledTasks.has(activeRunTaskId);
      if (!disposed && !isAborted(error) && !cancelledCurrent) {
        try {
          assertCurrent();
          publish({ error: apiErrorMessage(error), status: '' });
        } catch {
          /* Another account owns the screen now. */
        }
      }
    } finally {
      if (activeRunTaskId) cancelledTasks.delete(activeRunTaskId);
      activeRunTaskId = '';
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
      if (restoring || disposed || snapshot.busy) return restoring ?? Promise.resolve();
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
          const stillReferenced = new Set<string>();
          for (const item of snapshot.attachments) stillReferenced.add(item.previewUrl);
          for (const item of pendingAttachmentItems) stillReferenced.add(item.previewUrl);
          for (const image of snapshot.pendingImages) {
            if (image.previewUrl) stillReferenced.add(image.previewUrl);
          }
          for (const old of snapshot.messages) {
            if (old.images) {
              for (const image of old.images) {
                if (image.previewUrl && !stillReferenced.has(image.previewUrl)) revokeUrl(image.previewUrl);
              }
            }
          }
          publish({
            ready: true,
            available: true,
            messages: state.messages,
            receipts: [],
            task: activeTask ? following(activeTask.id, activeTask.status) : null,
            status: '',
          });
          /* A turn still running here lost its page's stream on reload; tail it again. A parked
             confirmation is not streamed — the card is the whole of that state. */
          if (activeTask && activeTask.status !== 'waiting_confirmation') startStream(activeTask.id);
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
        if (!snapshot.available || !isActive()) return;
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
            if (error instanceof AssistantRefusal && error.status === 409 && error.code === 'HISTORY_CONFLICT') {
              assertCurrent();
              const latest = await getAssistantConversationState(token, cid, controller.signal);
              assertCurrent();
              syncConversationRevision(latest.revision);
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
        add('user', message, '', undefined, undefined, sentImages);
        writeJournalText(accountId, 'pending-chat', null);
        writeJournalText(accountId, 'draft', null);
        pendingAttachmentItems = [];
        publish({
          draft: '',
          attachments: [],
          pending: null,
          pendingImages: [],
          task: following(turn.id, turn.status),
          compacting: null,
          streaming: '',
          tools: [],
          live: [],
          receipts: [],
        });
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
      if (disposed || cancelInFlight || !task || task.pending_id) return;
      const taskId = task.id;
      cancelInFlight = true;
      cancelledTasks.add(taskId);
      publish({ cancelling: true, error: '' });
      try {
        assertCurrent();
        const cid = await ensureConversation(controller.signal);
        let result: AssistantTaskPoll;
        try {
          result = await cancelAssistantTurn(token, cid, taskId, conversationRevision);
        } catch (error) {
          if (error instanceof AssistantRefusal && error.status === 409 && error.code === 'HISTORY_CONFLICT') {
            assertCurrent();
            const latest = await getAssistantTurn(token, cid, taskId, controller.signal);
            assertCurrent();
            syncConversationRevision(latest.conversation_revision);
            result = ACTIVE_STATES.includes(latest.status)
              ? await cancelAssistantTurn(token, cid, taskId, conversationRevision)
              : latest;
          } else {
            throw error;
          }
        }
        assertCurrent();
        syncConversationRevision(result.conversation_revision);
        assistantQuota.expire({ token });
        if (result.status === 'cancelled') {
          followAbort?.abort();
          abortStream();
          const persisted = appendPersistedTurnMessages(result);
          publish({
            task: null,
            cancelling: false,
            compacting: null,
            streaming: '',
            streamingActive: false,
            tools: [],
            live: [],
            receipts: [],
            status: persisted ? '' : '已停止生成',
            error: '',
          });
          wakePoll();
          if (!snapshot.busy) cancelledTasks.delete(taskId);
        } else {
          /* The turn already completed right before cancel landed; let poll/settle deliver it cleanly. */
          cancelledTasks.delete(taskId);
          publish({ cancelling: false });
          wakePoll();
          if (!snapshot.busy && snapshot.task?.id === taskId) settleTurn(result);
        }
      } catch (error) {
        cancelledTasks.delete(taskId);
        if (!disposed && !isAborted(error)) {
          try {
            assertCurrent();
            publish({ cancelling: false, error: apiErrorMessage(error) });
          } catch {
            /* Another account owns the screen now. */
          }
        }
      } finally {
        cancelInFlight = false;
        if (!disposed && snapshot.cancelling) publish({ cancelling: false });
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
            assertCurrent();
            let settledTurn: AssistantTaskPoll | null = null;
            try {
              const cid = await ensureConversation(controller.signal);
              const turn = await getAssistantTurn(token, cid, task.id, controller.signal);
              assertCurrent();
              syncConversationRevision(turn.conversation_revision);
              if (!ACTIVE_STATES.includes(turn.status)) settledTurn = turn;
            } catch (pollError) {
              if (isAborted(pollError) || disposed) throw pollError;
              try {
                assertCurrent();
              } catch {
                throw pollError;
              }
            }
            if (settledTurn) {
              if (usableTurnMessages(settledTurn).length > 0 || usableReply(settledTurn.reply)) {
                settleTurn(settledTurn);
                return;
              }
              abortStream();
              publish({
                task: null,
                cancelling: false,
                compacting: null,
                streaming: '',
                streamingActive: false,
                tools: [],
                live: [],
                receipts: [],
              });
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
      if (!task) return Promise.resolve();
      return run(async () => {
        if (task.status === 'waiting_confirmation' && !task.pending_id) {
          const cid = await ensureConversation(controller.signal);
          const turn = await getAssistantTurn(token, cid, task.id, controller.signal);
          assertCurrent();
          syncConversationRevision(turn.conversation_revision);
          if (turn.status === 'waiting_confirmation') {
            presentPending(task.id, turn.status, turn.pending_confirmation);
            return;
          }
          if (!ACTIVE_STATES.includes(turn.status)) {
            settleTurn(turn);
            return;
          }
        }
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
      return run(async () => {
        const cid = await ensureConversation(controller.signal);
        const saved = await deleteAssistantMessage(token, cid, conversationRevision, id);
        assertCurrent();
        syncConversationRevision(saved.revision);
        const removed = snapshot.messages.find((m) => m.id === id);
        if (removed?.images) {
          for (const image of removed.images) revokeUrl(image.previewUrl);
        }
        publish({ messages: snapshot.messages.filter((m) => m.id !== id), status: '' });
      });
    },
    clear() {
      return run(async () => {
        const cid = await ensureConversation(controller.signal);
        const saved = await clearAssistantHistory(token, cid, conversationRevision);
        assertCurrent();
        syncConversationRevision(saved.revision);
        writeJournalText(accountId, 'pending-chat', null);
        abortStream();
        pendingAttachmentItems = [];
        revokeAllUrls();
        publish({
          messages: [],
          attachments: [],
          receipts: [],
          task: null,
          pending: null,
          pendingImages: [],
          compacting: null,
          streaming: '',
          streamingActive: false,
          status: '',
          tools: [],
          live: [],
        });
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
      abortStream();
      followAbort?.abort();
      followAbort = null;
      activeRunTaskId = '';
      cancelledTasks.clear();
      wakePoll();
      pendingAttachmentItems = [];
      revokeAllUrls();
      controller.abort();
      listeners.clear();
    },
  };
}
export type AssistantSession = ReturnType<typeof createAssistantSession>;

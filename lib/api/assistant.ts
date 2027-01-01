import { readToken } from '@/lib/hooks';
import { randomId } from '@/lib/utils';
import { ApiError } from './errors';
import { api, apiRequest, seg, type ApiOptions } from './http';
import {
  obj,
  parseState,
  parseTurnProjection,
  positiveId,
  uuid,
  type AssistantClientCall,
  type AssistantCompactingState,
  type AssistantImageInput,
  type AssistantQuota,
  type AssistantReceipt,
  type AssistantState,
  type AssistantStreamEvent,
  type AssistantTaskPoll,
  type JsonObject,
  type PermissionMode,
} from '@/lib/assistant/protocol';
import { READ_ENDPOINTS } from '@/lib/assistant/actions';

export type { AssistantClientCall };

/*
 * 彩彩 on the Rust backend (`/api/v1/me/assistant`):
 *
 * - native resources: runtime, quota, preferences, permissions, conversations, messages, turns,
 *   turn cancellation, SSE task events, and per-action confirmations (`action-requests/{id}/confirmations`);
 * - client-call endpoints (`pg::assistant_client_calls`): `api-claims` and `receipts`.
 *
 * A turn runs on the server. `POST /conversations/{id}/turns` queues it (`202 Accepted`); the client
 * streams live events via SSE and polls `GET /conversations/{id}/turns/{turn_id}` until terminal or
 * waiting for a confirmation.
 */

export function assertAssistantAccount(token: string) {
  if (!token || readToken() !== token)
    throw new ApiError('envelope', { serverMessage: '账号已切换，请重新打开彩彩 AI' });
}

/** One request on behalf of `token`, refused before and after if another account took the screen. */
async function call<T>(
  method: string,
  path: string,
  token: string,
  options: Omit<ApiOptions, 'token'> = {},
): Promise<T> {
  assertAssistantAccount(token);
  const data = await api<T>(method, path, { ...options, token });
  assertAssistantAccount(token);
  return data;
}

/**
 * A definitive refusal: the backend answered and nothing happened (a 4xx other than an expired
 * session or a rate limit), or turn creation reported the model not ready (`503 MODEL_NOT_CONFIGURED`).
 * Callers drop their retry journal on it; anything else may have reached the backend.
 */
export class AssistantRefusal extends ApiError {
  constructor(message?: string, init: { status?: number; code?: string } = {}) {
    super('envelope', { serverMessage: message, ...init });
  }
}
function refusal(error: unknown): never {
  if (error instanceof ApiError && error.kind === 'http' && error.status) {
    if (error.status >= 400 && error.status < 500 && ![401, 408, 429].includes(error.status)) {
      throw new AssistantRefusal(error.serverMessage, { status: error.status, code: error.code });
    }
    if (error.status === 503 && error.code === 'MODEL_NOT_CONFIGURED') {
      throw new AssistantRefusal(error.serverMessage || '彩彩 AI 暂未就绪，请稍后再试', {
        status: error.status,
        code: error.code,
      });
    }
  }
  throw error;
}

/** `assistant_quota::snapshot` — every count is a bigint the backend computes; `revision`s guard writes. */
interface QuotaWire {
  enabled: boolean;
  user_enabled: boolean;
  revision: number;
  config_revision: number;
  daily_points: number;
  points_per_coin: number;
  daily_remaining: number;
  purchased_remaining: number;
  remaining: number;
  reserved: number;
  coins: number;
}
export function parseQuota(raw: QuotaWire): AssistantQuota {
  return {
    enabled: raw.enabled,
    user_enabled: raw.user_enabled,
    revision: raw.revision,
    config_revision: raw.config_revision,
    remaining: raw.remaining,
    daily_remaining: raw.daily_remaining,
    purchased_remaining: raw.purchased_remaining,
    reserved: raw.reserved,
    daily_points: raw.daily_points,
    points_per_coin: raw.points_per_coin,
    coins: raw.coins,
  };
}

export interface AssistantRuntime {
  enabled: boolean;
  modelConfigured: boolean;
  message: string;
  quota: AssistantQuota;
}

/** `GET /me/assistant/runtime` — whether a model is configured, the site switch, and the account's quota. */
export async function getAssistantRuntime(token: string, signal?: AbortSignal): Promise<AssistantRuntime> {
  const raw = await call<{ model_configured: boolean; quota: QuotaWire }>('GET', '/me/assistant/runtime', token, {
    signal,
  });
  const quota = parseQuota(raw.quota);
  const enabled = raw.model_configured && quota.enabled;
  return {
    enabled,
    modelConfigured: raw.model_configured,
    message: !quota.enabled ? '彩彩 AI 已暂停' : raw.model_configured ? '' : '彩彩 AI 暂未开放',
    quota,
  };
}

/** The account's single cloud conversation key (preserving existing cloud history across clients). */
export const CLOUD_CONVERSATION_KEY = 'account-cloud-v1';
const CLOUD_CONVERSATION_TITLE = '彩彩 AI';

/**
 * `GET /me/assistant/conversations` → find `account-cloud-v1`, or create it once via
 * `POST /me/assistant/conversations`. Returns `{ id, revision }`.
 */
export async function ensureAssistantConversation(
  token: string,
  signal?: AbortSignal,
): Promise<{ id: string; revision: number }> {
  const data = await call<{
    conversations: { id: string; client_key: string; revision: number }[];
  }>('GET', '/me/assistant/conversations', token, { signal, cache: 'no-store' });
  const found = data.conversations.find((row) => row.client_key === CLOUD_CONVERSATION_KEY);
  if (found) return { id: found.id, revision: found.revision };
  const created = await call<{ id: string; revision: number }>('POST', '/me/assistant/conversations', token, {
    json: { client_key: CLOUD_CONVERSATION_KEY, title: CLOUD_CONVERSATION_TITLE },
    idempotencyKey: randomId(),
    signal,
  });
  const id = uuid(created.id);
  if (!id) throw new ApiError('invalid');
  return { id, revision: created.revision };
}

/**
 * `GET /me/assistant/conversations/{id}/messages` — the account's cloud conversation: revision,
 * visible messages, active turns, and issued `client_calls`.
 */
export async function getAssistantConversationState(
  token: string,
  conversationId: string,
  signal?: AbortSignal,
): Promise<AssistantState> {
  return parseState(
    await call<JsonObject>('GET', `/me/assistant/conversations/${seg(conversationId)}/messages`, token, {
      signal,
      timeoutMs: 15_000,
      cache: 'no-store',
    }),
  );
}

/**
 * `GET /me/assistant/conversations/{cid}/turns/{tid}` — one turn's state, persisted messages,
 * pending confirmation, issued `client_calls`, and failure/interruption notice.
 */
export async function getAssistantTurn(
  token: string,
  conversationId: string,
  turnId: string,
  signal?: AbortSignal,
): Promise<AssistantTaskPoll> {
  const data = await call<JsonObject>(
    'GET',
    `/me/assistant/conversations/${seg(conversationId)}/turns/${seg(turnId)}`,
    token,
    { signal, timeoutMs: 15_000, cache: 'no-store' },
  );
  const turn = parseTurnProjection(data);
  if (!turn.id) throw new ApiError('invalid');
  return turn;
}

export async function getAssistantQuota(token: string, signal?: AbortSignal) {
  return parseQuota(await call<QuotaWire>('GET', '/me/assistant/quota', token, { signal }));
}

async function readPermission(token: string, signal?: AbortSignal) {
  return call<{ mode: PermissionMode; revision: number }>('GET', '/me/assistant/permissions', token, { signal });
}
export async function getAssistantPermission(token: string, signal?: AbortSignal): Promise<PermissionMode> {
  return (await readPermission(token, signal)).mode;
}
/** `PUT /me/assistant/permissions` — CAS on the grant's revision, read just before. */
export async function setAssistantPermission(token: string, mode: PermissionMode): Promise<PermissionMode> {
  const { revision } = await readPermission(token);
  const saved = await call<{ mode: PermissionMode }>('PUT', '/me/assistant/permissions', token, {
    json: {
      expected_revision: revision,
      mode,
      ...(mode === 'full' ? { acknowledgement: 'full-account-v1' } : {}),
    },
    idempotencyKey: randomId(),
  }).catch(refusal);
  return saved.mode;
}
/** `PATCH /me/assistant/preferences {expected_revision, enabled}` — answers the new quota snapshot. */
export async function setAssistantEnabled(token: string, enabled: boolean) {
  const { revision } = await call<QuotaWire>('GET', '/me/assistant/quota', token);
  return parseQuota(
    await call<QuotaWire>('PATCH', '/me/assistant/preferences', token, {
      json: { expected_revision: revision, enabled },
      idempotencyKey: randomId(),
    }).catch(refusal),
  );
}
/**
 * `POST /me/assistant/quota-exchanges` — the revisions are the ones the user saw, kept in the
 * retry journal with the request id: a replay with the same key and body answers the stored
 * receipt instead of exchanging twice.
 */
export async function exchangeAssistantQuota(
  token: string,
  pending: { coins: number; requestId: string; revision: number; configRevision: number },
) {
  const { coins, requestId, revision, configRevision } = pending;
  if (!Number.isSafeInteger(coins) || coins < 1 || coins > 100000 || !requestId) throw new ApiError('invalid');
  const data = await call<{ quota: QuotaWire }>('POST', '/me/assistant/quota-exchanges', token, {
    json: { expected_revision: revision, expected_config_revision: configRevision, coins },
    idempotencyKey: requestId,
  }).catch(refusal);
  return parseQuota(data.quota);
}

/**
 * `POST /me/assistant/conversations/{cid}/turns` — queues one native turn. `request_id` must be a
 * UUID and stays the same on a retry (the backend's quota hold and turn record are idempotent on
 * it). `prompt` may be empty when `images` is non-empty (up to 4 compressed images).
 */
export async function createAssistantTurn(
  token: string,
  conversationId: string,
  body: {
    prompt: string;
    images?: AssistantImageInput[];
    request_id: string;
    expected_revision: number;
    page_context: JsonObject;
  },
): Promise<AssistantTaskPoll> {
  const payload = body.images?.length ? body : { ...body, images: undefined };
  const data = await call<JsonObject>('POST', `/me/assistant/conversations/${seg(conversationId)}/turns`, token, {
    json: payload,
  }).catch(refusal);
  const turn = parseTurnProjection(data);
  if (!turn.id) throw new ApiError('invalid');
  return turn;
}

/**
 * `POST /me/assistant/conversations/{cid}/turns/{tid}/cancellation` — cancels a queued, running,
 * or parked turn under CAS `expected_revision` and an `Idempotency-Key`. Releases the quota hold
 * at zero cost, scrubs any active turn images, and closes the live stream.
 */
export async function cancelAssistantTurn(
  token: string,
  conversationId: string,
  turnId: string,
  expectedRevision: number,
): Promise<AssistantTaskPoll> {
  const data = await call<JsonObject>(
    'POST',
    `/me/assistant/conversations/${seg(conversationId)}/turns/${seg(turnId)}/cancellation`,
    token,
    {
      json: { expected_revision: expectedRevision },
      idempotencyKey: randomId(),
    },
  ).catch(refusal);
  const turn = parseTurnProjection(data);
  if (!turn.id) throw new ApiError('invalid');
  return turn;
}

function parseCompactingState(raw: unknown): AssistantCompactingState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  if (rec.active !== true) return null;
  const attempt = positiveId(rec.attempt) || 1;
  const maxAttempts = Math.max(attempt, positiveId(rec.max_attempts) || 1);
  return { attempt, maxAttempts };
}

/** Validate one `data:` frame. An unknown type is ignored so the browser can outlive the server. */
export function parseStreamEvent(raw: unknown): AssistantStreamEvent | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const event = raw as Record<string, unknown>;
  const id = typeof event.id === 'string' ? event.id.slice(0, 128) : '';
  const name = typeof event.name === 'string' ? event.name.slice(0, 64) : '';
  switch (event.type) {
    case 'sync':
      if ('compacting' in event) {
        return { type: 'sync', compacting: parseCompactingState(event.compacting) };
      }
      return { type: 'sync' };
    case 'compacting':
      if (event.active === true) {
        const state = parseCompactingState(event);
        return state
          ? { type: 'compacting', active: true, attempt: state.attempt, max_attempts: state.maxAttempts }
          : null;
      }
      if (event.active === false) {
        return { type: 'compacting', active: false };
      }
      return null;
    case 'reset':
      return { type: 'reset' };
    case 'thinking':
      return typeof event.text === 'string' ? { type: 'thinking', text: event.text } : null;
    case 'delta':
      return typeof event.text === 'string' ? { type: 'delta', text: event.text } : null;
    case 'tool':
      return id && name ? { type: 'tool', id, name, arguments: obj(event.arguments) } : null;
    case 'tool_result':
      return id && name ? { type: 'tool_result', id, name, ok: event.ok === true } : null;
    case 'paused':
      return { type: 'paused' };
    case 'done':
      return {
        type: 'done',
        reply: typeof event.reply === 'string' ? event.reply : '',
        thinking: typeof event.thinking === 'string' ? event.thinking : '',
      };
    case 'failed':
      return { type: 'failed' };
    default:
      return null;
  }
}

/**
 * Stateful WHATWG SSE frame reader supporting multi-line `data:` payloads, `\r\n` endings,
 * comments (`:`), and final EOF flushing without dropping trailing bytes.
 */
export function createSseParser(onEvent: (event: AssistantStreamEvent) => void) {
  let buffer = '';
  let dataLines: string[] = [];

  const dispatch = () => {
    if (!dataLines.length) return;
    const payload = dataLines.join('\n').trim();
    dataLines = [];
    if (!payload) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch {
      return;
    }
    const event = parseStreamEvent(parsed);
    if (event) onEvent(event);
  };

  const processLine = (rawLine: string) => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line === '') {
      dispatch();
      return;
    }
    if (line.startsWith(':')) return;
    if (line.startsWith('data:')) {
      const value = line.slice(5);
      dataLines.push(value.startsWith(' ') ? value.slice(1) : value);
    }
  };

  return {
    push(chunk: string) {
      buffer += chunk;
      for (let newline = buffer.indexOf('\n'); newline >= 0; newline = buffer.indexOf('\n')) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        processLine(line);
      }
    },
    finish() {
      if (buffer.length > 0) {
        processLine(buffer);
        buffer = '';
      }
      dispatch();
    },
  };
}

/**
 * `GET /me/assistant/tasks/{task_id}/events` — the turn's live text and tool calls. The turn
 * still persists its answer and the panel still polls the turn projection; this only removes the
 * wait from what the user sees. Reading stops when the server closes the stream, the signal
 * aborts, or the connection drops — the caller treats all three the same and keeps polling /
 * reconnecting.
 */
export async function streamAssistantTask(
  token: string,
  taskId: string,
  onEvent: (event: AssistantStreamEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  assertAssistantAccount(token);
  const response = await apiRequest('GET', `/me/assistant/tasks/${seg(taskId)}/events`, {
    token,
    signal,
    timeoutMs: false,
    cache: 'no-store',
    headers: { Accept: 'text/event-stream' },
  });
  const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
  if (!response.ok || !response.body || !contentType.includes('text/event-stream')) {
    void response.body?.cancel().catch(() => {});
    throw new ApiError('http', { status: response.status, serverMessage: '实时回复暂不可用' });
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const parser = createSseParser(onEvent);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        const tail = decoder.decode();
        if (tail) parser.push(tail);
        parser.finish();
        break;
      }
      parser.push(decoder.decode(value, { stream: true }));
    }
  } finally {
    void reader.cancel().catch(() => {});
    assertAssistantAccount(token);
  }
}

/**
 * `POST /me/assistant/action-requests/{id}/confirmations {decision}` — the per-action decision.
 * The idempotency key is the pending id and the decision, so re-sending after a lost answer
 * replays the stored outcome (for a site call: its `call_id` and `request`) instead of failing.
 */
export async function decideAssistantAction(
  token: string,
  pendingId: string,
  decision: 'confirm' | 'reject',
): Promise<JsonObject> {
  return call<JsonObject>('POST', `/me/assistant/action-requests/${seg(pendingId)}/confirmations`, token, {
    json: { decision },
    idempotencyKey: `${pendingId}-${decision}`,
  }).catch(refusal);
}

/** `POST /me/assistant/api-claims {task_id, call_id}` — `{request}` while issued, `{cached, result}` once answered. */
export const claimAssistantAction = (token: string, taskId: string, callId: string) =>
  call<JsonObject>('POST', '/me/assistant/api-claims', token, {
    json: { task_id: taskId, call_id: callId },
  });
/**
 * `POST /me/assistant/receipts {task_id, call_id, result}` — the client's real outcome for one
 * issued call; `result.ok` is required. When it is the turn's last open call the model resumes.
 * A receipt settles no quota (client-reported success is never charged as a task): the turn
 * settles once, when the resumed run finishes, so the panel refreshes its quota after the turn.
 */
export const saveAssistantReceipt = (token: string, receipt: AssistantReceipt) =>
  call<JsonObject>('POST', '/me/assistant/receipts', token, {
    json: { task_id: receipt.task_id, call_id: receipt.call_id, result: receipt },
  });

export interface AssistantDeleteResult {
  revision: number;
  removed: number;
  deletedMessageIds: string[];
  deletedTurnId: string | null;
}

const nonNegativeInt = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

/**
 * `DELETE /me/assistant/conversations/{id}/messages/{message}` — CAS on the conversation revision.
 * Resolves and atomically removes the whole turn containing `messageId`, returning the updated
 * revision, deleted turn UUID, and visible deleted message UUIDs.
 */
export async function deleteAssistantMessage(
  token: string,
  conversationId: string,
  expectedRevision: number,
  messageId: string,
): Promise<AssistantDeleteResult> {
  const data = await call<{
    revision?: unknown;
    current_revision?: unknown;
    removed?: unknown;
    deleted_turn_id?: unknown;
    deleted_message_ids?: unknown;
  }>('DELETE', `/me/assistant/conversations/${seg(conversationId)}/messages/${seg(messageId)}`, token, {
    json: { expected_revision: expectedRevision },
    idempotencyKey: randomId(),
  }).catch(refusal);
  const revision = nonNegativeInt(data.current_revision ?? data.revision);
  const removed = nonNegativeInt(data.removed);
  if (revision === null || removed === null || !Array.isArray(data.deleted_message_ids)) throw new ApiError('invalid');
  const deletedMessageIds = data.deleted_message_ids.map(uuid);
  const deletedTurnId = data.deleted_turn_id === null ? null : uuid(data.deleted_turn_id);
  if (
    deletedMessageIds.length !== removed ||
    deletedMessageIds.some((id) => !id) ||
    new Set(deletedMessageIds).size !== removed ||
    (removed ? !deletedTurnId || !deletedMessageIds.includes(uuid(messageId)) : deletedTurnId !== null)
  ) {
    throw new ApiError('invalid');
  }
  return { revision, removed, deletedMessageIds, deletedTurnId };
}
/** `DELETE /me/assistant/conversations/{id}/messages` — clears the history and cancels an active turn. */
export async function clearAssistantHistory(
  token: string,
  conversationId: string,
  expectedRevision: number,
): Promise<{ revision: number }> {
  const data = await call<{ revision?: number }>(
    'DELETE',
    `/me/assistant/conversations/${seg(conversationId)}/messages`,
    token,
    {
      json: { expected_revision: expectedRevision },
      idempotencyKey: randomId(),
    },
  );
  return { revision: typeof data.revision === 'number' ? data.revision : expectedRevision };
}

/**
 * The 12 read-only catalogue endpoints the client executes for `call_site_api` (`READ_ENDPOINTS`,
 * mirroring the backend's `assistant_site_api` allowlist), each mapped 1:1 to its `/api/v1`
 * resource with bounded page sizes so receipts always fit under `receiptData`'s 12 KB cap.
 */
const SITE_READS: Record<string, (token: string, query: Record<string, number>) => Promise<unknown>> = {
  get_faves: (token, query) =>
    call('GET', '/me/favorites', token, {
      cache: 'no-store',
      query: { per_page: 30, ...(query.folder_id ? { folder_id: query.folder_id } : {}) },
    }),
  get_recent_contacts: (token) => call('GET', '/me/contacts', token, { cache: 'no-store', query: { limit: 20 } }),
  get_tag_subscriptions: (token) => call('GET', '/me/tag-subscriptions', token, { cache: 'no-store' }),
  get_my_ponies: (token) => call('GET', '/me/ponies', token, { cache: 'no-store' }),
  get_available_ponies: (token) => call('GET', '/ponies', token, { cache: 'no-store' }),
  get_shop_items: (token) => call('GET', '/shop/items', token, { cache: 'no-store', query: { limit: 20 } }),
  get_coin_transactions: (token) =>
    call('GET', '/me/coins/transactions', token, { cache: 'no-store', query: { limit: 20 } }),
  get_my_badges: (token) => call('GET', '/me/badges', token, { cache: 'no-store' }),
  get_unread_counts: (token) => call('GET', '/me/unread-counts', token, { cache: 'no-store' }),
  get_announcement: (token) => call('GET', '/announcements/latest', token, { cache: 'no-store' }),
  get_tag_groups: (token) => call('GET', '/me/tag-groups', token, { cache: 'no-store' }),
  get_block_groups: (token) => call('GET', '/me/block-groups', token, { cache: 'no-store' }),
};
/** Named read-only capability; neither a URL nor an arbitrary model endpoint can enter. */
export async function readAssistantSiteInfo(
  token: string,
  endpoint: string,
  query: Record<string, number> = {},
): Promise<unknown> {
  const read = SITE_READS[endpoint];
  if (!READ_ENDPOINTS.has(endpoint) || !read) throw new ApiError('envelope', { serverMessage: '此读取操作不受支持' });
  return read(token, query);
}

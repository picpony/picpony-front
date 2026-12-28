export type JsonObject = Record<string, unknown>;
export type PermissionMode = 'default' | 'full';
export type AssistantImageMime = 'image/jpeg' | 'image/png' | 'image/webp';
/** One compressed image attached to `POST /me/assistant/conversations/{id}/turns`. */
export interface AssistantImageInput {
  mime_type: AssistantImageMime;
  /** Pure base64 without any `data:<mime>;base64,` prefix. */
  data: string;
  width: number;
  height: number;
}
/** An image attachment rendered on a conversation message (in-memory preview, R2 URL, or history metadata). */
export interface AssistantMessageImage {
  /** Backend stored attachment UUID when persisted in object storage (R2). */
  id?: string;
  /** Safe `http:`/`https:` public image URL when persisted in object storage (omitted once evicted/compacted). */
  url?: string;
  mime_type?: AssistantImageMime;
  width?: number;
  height?: number;
  /** Ephemeral preview URL for the current browser session (never persisted to localStorage). */
  previewUrl?: string;
  /** Optional compressed byte size. */
  bytes?: number;
}
export interface AssistantQuota {
  enabled: boolean;
  user_enabled: boolean;
  /** The wallet's and the quota configuration's revisions: the CAS a preference or exchange sends. */
  revision: number;
  config_revision: number;
  remaining: number;
  daily_remaining: number;
  purchased_remaining: number;
  reserved: number;
  daily_points: number;
  points_per_coin: number;
  coins: number;
}
/**
 * One action the client carries out for a turn. On the Rust backend that is a site call the user
 * confirmed (`call_site_api`, `call_id` = the server's issued call UUID), a server-side write
 * awaiting confirmation (`claim_task_reward`, `call_id` = the pending action's UUID), or a page
 * action (`get_page_controls` / `interact_page` / `open_search` / `open_image`).
 */
export interface AssistantAction {
  name: string;
  arguments: JsonObject;
  call_id: string;
  risk: string;
  approval_granted: boolean;
}
export interface AssistantReceipt {
  task_id: string;
  call_id: string;
  name: string;
  action: string;
  ok: boolean;
  summary: string;
  data: JsonObject;
  error?: string;
  page_effect?: JsonObject;
  defer_navigation?: string;
}
/** `id` is the backend's message UUID; `''` for a bubble only this page has seen. */
export interface AssistantMessage {
  id: string;
  /** Backend turn UUID tying a user prompt and its assistant reply(s) together. */
  turnId?: string;
  role: 'user' | 'assistant';
  content: string;
  /** Optional model reasoning/thinking trace shown in a collapsible disclosure above the reply. */
  thinking?: string;
  /** Tool calls this page saw for the reply; the persisted history does not carry them. */
  tools?: AssistantLiveTool[];
  /** Client-executed action receipts belonging to this turn (rendered inside the turn, never pinned over the composer). */
  receipts?: AssistantReceipt[];
  /** Attached images (live session previews or lightweight metadata returned by conversation messages). */
  images?: AssistantMessageImage[];
}
/** `assistant_pending_actions` as the native turn projection returns it: one write waiting for the user's decision. */
export interface AssistantPending {
  id: string;
  operation: string;
  arguments: JsonObject;
  expires_at: string;
}
/**
 * One call the server issued for this client and that still waits for its receipt
 * (`assistant_actions::issued_calls`): listed on conversation messages and on the native turn
 * projection. `arguments` are the model's already server-validated arguments; `request` is the
 * envelope `api-claims` answers too.
 */
export interface AssistantClientCall {
  id: string;
  task_id: string;
  operation: string;
  arguments: JsonObject;
  request: JsonObject;
  risk: string;
  created_at: string;
}
/** One persisted assistant message returned on a native turn projection. */
export interface AssistantTurnMessage {
  id: string;
  turnId?: string;
  content: string;
  thinking: string;
}
/** One turn, as `GET /me/assistant/conversations/{cid}/turns/{tid}` reports it. */
export interface AssistantTaskPoll {
  id: string;
  status: string;
  code: string;
  conversation_revision: number;
  /** Persisted UUID of this turn's user message when returned by the backend. */
  userMessageId?: string;
  reply: string;
  message_id: string;
  thinking: string;
  messages: AssistantTurnMessage[];
  ok: boolean;
  notice: string;
  pending_confirmation: AssistantPending | null;
  client_calls: AssistantClientCall[];
}
/** One tool the model asked for, as the live turn stream reports it. */
export interface AssistantLiveTool {
  id: string;
  name: string;
  arguments: JsonObject;
  ok?: boolean;
}
/** Live context-compaction progress reported on the turn's SSE stream. */
export interface AssistantCompactingState {
  attempt: number;
  maxAttempts: number;
}
/**
 * One event on `GET /me/assistant/tasks/{id}/events`. The stream is cosmetic: the persisted
 * reply still arrives through the turn projection, so a dropped connection only costs the live view.
 * `reset` starts a provider attempt or a tool round; `paused` parks the stream for a decision;
 * `compacting` tracks live context compaction before model generation begins.
 */
export type AssistantStreamEvent =
  | { type: 'sync'; compacting?: AssistantCompactingState | null }
  | { type: 'compacting'; active: true; attempt: number; max_attempts: number }
  | { type: 'compacting'; active: false }
  | { type: 'reset' }
  | { type: 'thinking'; text: string }
  | { type: 'delta'; text: string }
  | { type: 'tool'; id: string; name: string; arguments: JsonObject }
  | { type: 'tool_result'; id: string; name: string; ok: boolean }
  | { type: 'paused' }
  | { type: 'done'; reply: string; thinking?: string }
  | { type: 'failed' };
/** The turn the panel is following. `pending_id` names the confirmation the card decides. */
export interface AssistantTask {
  id: string;
  status: string;
  pending_id: string | null;
  actions: AssistantAction[];
  confirmed: boolean;
}
export interface AssistantState {
  conversation_id: string;
  revision: number;
  messages: AssistantMessage[];
  tasks: { id: string; status: string }[];
  client_calls: AssistantClientCall[];
}

/** Composer character limit (well within the backend's 4000-character prompt cap). */
export const MAX_MESSAGE = 2000;
export const MAX_CHAT_IMAGES = 4;
/** Hard raw decoded ceiling per client-compressed image (comfortably under backend's 1 MiB cap). */
export const MAX_CHAT_IMAGE_BYTES = 512 * 1024;
export const ALLOWED_CHAT_IMAGE_MIMES: readonly AssistantImageMime[] = ['image/jpeg', 'image/png', 'image/webp'];
export const MAX_REPLY = 131_072;
export const MAX_THINKING = 131_072;
export const MAX_HISTORY = 40;
/** Turn states that are still moving on the server. */
export const ACTIVE_STATES: readonly string[] = ['queued', 'running', 'waiting_confirmation'];
export const obj = (value: unknown): JsonObject =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : {};
export const str = (value: unknown, max = MAX_REPLY): string => (typeof value === 'string' ? value.slice(0, max) : '');
/** A business id the model or the user supplied (folder, image, user) — still checked. */
export const positiveId = (value: unknown): number => {
  const n = typeof value === 'number' || (typeof value === 'string' && value.trim()) ? Number(value) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A backend task / call / message id, or `''`. */
export const uuid = (value: unknown): string =>
  typeof value === 'string' && UUID.test(value) ? value.toLowerCase() : '';

/**
 * The action a pending confirmation stands for. `call_site_api` keeps the catalogue
 * `{endpoint, parameters}` the server validated; anything else (`claim_task_reward {task}`) is a
 * server-side write the confirmation itself executes.
 */
export function pendingAction(pending: AssistantPending): AssistantAction {
  return {
    name: pending.operation,
    arguments: pending.arguments,
    call_id: pending.id,
    risk: 'write_confirm',
    approval_granted: false,
  };
}

/**
 * The action an issued client call stands for. The server issues a `write_confirm` call only after
 * the user confirmed it or under a current full grant (`client_dispatch` / `decide_pending`), so
 * such a call carries `approval_granted`; the runner still claims it before executing.
 */
export function clientCallAction(call: AssistantClientCall): AssistantAction {
  return {
    name: call.operation,
    arguments: obj(call.arguments),
    call_id: call.id,
    risk: call.risk,
    approval_granted: call.risk === 'write_confirm',
  };
}

function safeImageUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048) return undefined;
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || !parsed.hostname) return undefined;
    if (parsed.username || parsed.password) return undefined;
    return trimmed;
  } catch {
    return undefined;
  }
}

function parseMessageImages(raw: unknown): AssistantMessageImage[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: AssistantMessageImage[] = [];
  for (const item of raw.slice(0, MAX_CHAT_IMAGES)) {
    const rec = obj(item);
    const id = uuid(rec.id) || undefined;
    const url = safeImageUrl(rec.url);
    const mime =
      typeof rec.mime_type === 'string' && (ALLOWED_CHAT_IMAGE_MIMES as readonly string[]).includes(rec.mime_type)
        ? (rec.mime_type as AssistantImageMime)
        : undefined;
    const width = positiveId(rec.width) || undefined;
    const height = positiveId(rec.height) || undefined;
    if (url || mime || (width && height)) {
      out.push({
        ...(id ? { id } : {}),
        ...(url ? { url } : {}),
        ...(mime ? { mime_type: mime } : {}),
        ...(width ? { width } : {}),
        ...(height ? { height } : {}),
      });
    }
  }
  return out.length ? out : undefined;
}

function parsePendingConfirmation(raw: unknown): AssistantPending | null {
  const rec = obj(raw);
  const id = uuid(rec.id);
  const operation = str(rec.operation, 80);
  if (!id || !operation) return null;
  return {
    id,
    operation,
    arguments: obj(rec.arguments),
    expires_at: str(rec.expires_at, 64),
  };
}

/** Parse persisted assistant messages returned on a turn projection or decision outcome. */
export function parseTurnMessages(raw: unknown): AssistantTurnMessage[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const rec = obj(item);
    const content = str(rec.content);
    const thinking = str(rec.thinking, MAX_THINKING);
    if (!content && !thinking) return [];
    const turnId = uuid(rec.turn_id) || undefined;
    return [
      {
        id: uuid(rec.id) || str(rec.id, 128),
        ...(turnId ? { turnId } : {}),
        content,
        thinking,
      },
    ];
  });
}

/** `GET /me/assistant/conversations/{cid}/turns/{tid}` projection. */
export function parseTurnProjection(raw: JsonObject): AssistantTaskPoll {
  const id = uuid(raw.id);
  const status = str(raw.state, 64);
  const code = str(raw.code, 128);
  const revision =
    typeof raw.conversation_revision === 'number' && Number.isSafeInteger(raw.conversation_revision)
      ? raw.conversation_revision
      : 0;
  const userMessageId = uuid(raw.user_message_id) || undefined;
  const messages = parseTurnMessages(raw.messages);
  const last = messages[messages.length - 1];
  const combinedThinking = messages
    .map((m) => m.thinking.trim())
    .filter(Boolean)
    .join('\n\n')
    .slice(0, MAX_THINKING);
  const clientCalls = Array.isArray(raw.client_calls) ? (raw.client_calls as AssistantClientCall[]) : [];
  return {
    id,
    status,
    code,
    conversation_revision: revision,
    ...(userMessageId ? { userMessageId } : {}),
    reply: last?.content ?? '',
    message_id: last?.id ?? '',
    thinking: combinedThinking,
    messages,
    ok: status === 'done',
    notice: str(raw.notice, 1000),
    pending_confirmation: parsePendingConfirmation(raw.pending_confirmation),
    client_calls: clientCalls,
  };
}

/** `GET /me/assistant/conversations/{cid}/messages`: `{conversation, messages, active_turns, client_calls}`. */
export function parseState(raw: JsonObject): AssistantState {
  const conversation = obj(raw.conversation);
  const conversation_id = uuid(conversation.id);
  const revision =
    typeof conversation.revision === 'number' && Number.isSafeInteger(conversation.revision)
      ? conversation.revision
      : 0;
  const rawMessages = Array.isArray(raw.messages) ? raw.messages : [];
  const messages = (
    rawMessages as {
      id: string;
      turn_id?: unknown;
      role: string;
      content: string;
      thinking?: unknown;
      images?: unknown;
      attachments?: unknown;
    }[]
  )
    .slice(-MAX_HISTORY)
    .flatMap((m) => {
      if (m.role !== 'user' && m.role !== 'assistant') return [];
      const turnId = uuid(m.turn_id) || undefined;
      const thinking = typeof m.thinking === 'string' && m.thinking.trim() ? m.thinking.slice(0, MAX_THINKING) : '';
      const images = parseMessageImages(m.images ?? m.attachments);
      const entry: AssistantMessage = {
        id: m.id,
        role: m.role,
        content: typeof m.content === 'string' ? m.content : '',
      };
      if (turnId) entry.turnId = turnId;
      if (thinking) entry.thinking = thinking;
      if (images) entry.images = images;
      return [entry];
    });
  const rawActiveTurns = Array.isArray(raw.active_turns) ? raw.active_turns : [];
  const tasks = (rawActiveTurns as { id: string; state: string }[]).flatMap((t) => {
    const id = uuid(t.id) || str(t.id, 128);
    const status = str(t.state, 64);
    return id && status ? [{ id, status }] : [];
  });
  const client_calls = Array.isArray(raw.client_calls) ? (raw.client_calls as AssistantClientCall[]) : [];
  return { conversation_id, revision, messages, tasks, client_calls };
}

/**
 * Never send credentials, personal contact details or file bodies back to the model, and keep a
 * receipt small enough for the device's journal (`journal.ts`) and the backend's 64000-byte
 * receipt limit. The backend redacts again (`assistant_site_api::redact`) before the model reads it.
 */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[内容已截断]';
  if (Array.isArray(value)) return value.slice(0, 30).map((v) => redact(v, depth + 1));
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .slice(0, 40)
        .filter(
          ([k]) =>
            !/password|passphrase|api_?key|secret|token|captcha|session|cookie|authorization|credential|encryption|csrf|email|(^|_)ip($|_)|image_data|__proto__|constructor|prototype/i.test(
              k,
            ),
        )
        .map(([k, v]) => [k, redact(v, depth + 1)]),
    );
  if (typeof value === 'string') return /^(data:|blob:)/i.test(value) ? '[文件内容未提供]' : value.slice(0, 800);
  return value;
}
export function receiptData(value: unknown): JsonObject {
  const safe = obj(redact(value));
  return JSON.stringify(safe).length <= 12000 ? safe : { truncated: true };
}

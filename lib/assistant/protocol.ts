export type JsonObject = Record<string, unknown>;
export type PermissionMode = 'default' | 'full';
export type AssistantImageMime = 'image/jpeg' | 'image/png' | 'image/webp';
/** One compressed image attached to `POST /me/assistant/chat`. */
export interface AssistantImageInput {
  mime_type: AssistantImageMime;
  /** Pure base64 without any `data:<mime>;base64,` prefix. */
  data: string;
  width: number;
  height: number;
}
/** An image attachment rendered on a conversation message (in-memory preview or history metadata). */
export interface AssistantMessageImage {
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
 * action (`get_page_controls` / `interact_page`).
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
  role: 'user' | 'assistant';
  content: string;
  /** Optional model reasoning/thinking trace shown in a collapsible disclosure above the reply. */
  thinking?: string;
  /** Tool calls this page saw for the reply; the persisted history does not carry them. */
  tools?: AssistantLiveTool[];
  /** Attached images (live session previews or lightweight metadata returned by `state`). */
  images?: AssistantMessageImage[];
}
/** `assistant_pending_actions` as `run-task` returns it: one write waiting for the user's decision. */
export interface AssistantPending {
  id: string;
  operation: string;
  arguments: JsonObject;
  expires_at: string;
}
/**
 * One call the server issued for this client and that still waits for its receipt
 * (`assistant_actions::issued_calls`): listed by `state` (in `task.client_calls` with a task id,
 * top-level `client_calls` without) and by the native turn projection. `arguments` are the model's
 * already server-validated arguments; `request` is the envelope `api-claims` answers too.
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
/** One turn, as `state {task_id}` reports it. */
export interface AssistantTaskPoll {
  id: string;
  status: string;
  reply: string;
  thinking: string;
  ok: boolean;
  client_calls: AssistantClientCall[];
}
/** One tool the model asked for, as the live turn stream reports it. */
export interface AssistantLiveTool {
  id: string;
  name: string;
  arguments: JsonObject;
  ok?: boolean;
}
/**
 * One event on `GET /me/assistant/tasks/{id}/events`. The stream is cosmetic: the persisted
 * reply still arrives through `state`, so a dropped connection only costs the live view.
 * `reset` starts a provider attempt or a tool round; `paused` parks the stream for a decision.
 */
export type AssistantStreamEvent =
  | { type: 'sync' }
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
  messages: AssistantMessage[];
  tasks: { id: string; status: string }[];
  client_calls: AssistantClientCall[];
}

/** The legacy chat bridge's limit (`assistant_legacy::chat`). */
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

function parseMessageImages(raw: unknown): AssistantMessageImage[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: AssistantMessageImage[] = [];
  for (const item of raw.slice(0, MAX_CHAT_IMAGES)) {
    const rec = obj(item);
    const mime =
      typeof rec.mime_type === 'string' && (ALLOWED_CHAT_IMAGE_MIMES as readonly string[]).includes(rec.mime_type)
        ? (rec.mime_type as AssistantImageMime)
        : undefined;
    const width = positiveId(rec.width) || undefined;
    const height = positiveId(rec.height) || undefined;
    if (mime || (width && height)) {
      out.push({
        ...(mime ? { mime_type: mime } : {}),
        ...(width ? { width } : {}),
        ...(height ? { height } : {}),
      });
    }
  }
  return out.length ? out : undefined;
}

/** `state {}`: `{messages:[{id,role,content,thinking,images,created_at}], tasks:[{id,status}], client_calls}` — ordered by the backend. */
export function parseState(raw: JsonObject): AssistantState {
  const messages = (
    raw.messages as { id: string; role: string; content: string; thinking?: unknown; images?: unknown }[]
  )
    .slice(-MAX_HISTORY)
    .flatMap((m) => {
      if (m.role !== 'user' && m.role !== 'assistant') return [];
      const thinking = typeof m.thinking === 'string' && m.thinking.trim() ? m.thinking.slice(0, MAX_THINKING) : '';
      const images = parseMessageImages(m.images);
      const entry: AssistantMessage = {
        id: m.id,
        role: m.role,
        content: typeof m.content === 'string' ? m.content : '',
      };
      if (thinking) entry.thinking = thinking;
      if (images) entry.images = images;
      return [entry];
    });
  const tasks = (raw.tasks as { id: string; status: string }[]).map((t) => ({
    id: t.id,
    status: t.status,
  }));
  return { messages, tasks, client_calls: raw.client_calls as AssistantClientCall[] };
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

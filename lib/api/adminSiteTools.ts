import { guardGallery, guardRelay, restricted } from './galleryScheduler';
import { api, deadlineSignal, readObject, seg, waitForShared } from './http';
import type { MediaControl } from '@/lib/mediaControl';
import type { Dashboard } from '@/lib/routeDashboard';
import type { Plan, Schedule } from '@/lib/routePlan';
import { ApiError, isAborted, toApiError } from './errors';
import { catalogWrite } from './adminCatalogTools';
import { readAnnouncementHistory } from './messages';
import { adminWrite, requestUuid } from '@/lib/adminMutations';
import { readToken } from '@/lib/hooks';
import {
  apiPolicy,
  buildApiLineUrl,
  ensureRoutePolicy,
  probeImage,
  refreshRoutePolicy,
  resolveApiLine,
} from '@/lib/route';
import { DERPIBOORU_API_BASE, IMAGE_PROBE_URL, SITE_ORIGIN } from '@/lib/constants';
import { modelClientTimeoutMs } from '@/lib/modelTimeout';
import {
  record,
  rows,
  strings,
  text,
  count,
  measurement,
  id,
  integer,
  dateValue,
  fieldsPayload,
  modeFields,
  routePayload,
  mediaControlPatch,
  relayFields,
  quotaFields,
  lensPayload,
  textTranslationPayload,
  ratePayload,
  optionalCount,
  epochStamp,
  IMAGE_RETAIN_TURNS_DEFAULT,
  FormProblem,
  bindingPrompt,
  modelBindingProblem,
  chatRoutingProblem,
  normalizeBoundModelStatus,
  normalizeModelStatus,
  normalizeProviderType,
  normalizeStorageStatus,
  normalizeThinking,
  harnessPayload,
  harnessValues,
  storagePayload,
  storageValues,
  type Row,
  type Values,
  type RateRule,
  type ProviderType,
  type ThinkingLevel,
  type ModelStatus,
  type AssistantConfig,
  type ChatRouting,
  type ModelChoice,
  type BoundModelStatus,
  type StorageStatus,
  type ProviderDraft,
  type ModelDraft,
} from '@/lib/adminSiteTools/model';

/*
 * 站点工具 against `/api/v1` (`src/pg/relay_admin.rs`, `metrics.rs`, `assistant_*.rs`,
 * `semantic_search.rs`, `text_translation.rs`, `dictionary_feedback.rs`).
 *
 * Every write goes through `catalogWrite`: **a lost acknowledgement is not a refusal** (G2-009) — no
 * answer, our own deadline, or a 5xx other than 501 is held as 操作结果待确认 rather than offered
 * again. Every write carries an `Idempotency-Key` (`adminWrite`), which the receipt-guarded handlers
 * require.
 */
const READ = { cache: 'no-store' as const };
function write<T extends object = Row>(token: string, method: string, path: string, json?: unknown): Promise<T> {
  return catalogWrite(() => adminWrite<T>(method, path, json === undefined ? { token } : { token, json }));
}

export { readAnnouncementHistory };

// ---- 智能搜索 ----------------------------------------------------------------

/** The search panel edits only the parsing mode. Model bindings belong to the shared assistant snapshot. */
export async function readSemanticMode(token: string, signal?: AbortSignal): Promise<Values> {
  const mode = await api<{ semantic_search_mode: string }>('GET', '/admin/semantic-search', { token, signal, ...READ });
  return { semantic_search_mode: mode.semantic_search_mode };
}
/** Answers `{ semantic_search_enabled, semantic_search_mode }`. */
export const saveSemanticMode = (token: string, values: Values) =>
  write(token, 'PUT', '/admin/semantic-search', fieldsPayload(modeFields, values));

// ---- 搜索反馈 ----------------------------------------------------------------

export const FEEDBACK_PAGE = 20;
export interface Feedback {
  id: number;
  status: 'new' | 'archived';
  query: string;
  result: string;
  user: string;
  engine: string;
  date: string;
}
export type FeedbackStatus = 'all' | 'new' | 'archived';
export interface FeedbackArgs {
  status: FeedbackStatus;
  q: string;
  before?: number;
}
export interface FeedbackPage {
  rows: Feedback[];
  next: number | null;
  counts: Record<FeedbackStatus, number>;
}
interface WireFeedback {
  id: number;
  status: 'new' | 'archived';
  query: string;
  result: string;
  engine: string;
  username: string | null;
  created_at: string;
}
/** One cursor page (`before` → `next_cursor`), with the queue's three totals. */
export async function readFeedback(token: string, args: FeedbackArgs, signal?: AbortSignal): Promise<FeedbackPage> {
  const d = await api<{
    feedback: WireFeedback[];
    next_cursor: number | null;
    counts: Record<FeedbackStatus, number>;
  }>('GET', '/admin/search/feedback', {
    token,
    signal,
    ...READ,
    query: {
      status: args.status,
      keyword: args.q.trim() || undefined,
      before: args.before,
      limit: FEEDBACK_PAGE,
    },
  });
  return {
    rows: d.feedback.map((r) => ({
      id: r.id,
      status: r.status,
      query: r.query,
      result: r.result,
      user: r.username ?? '',
      engine: r.engine,
      date: r.created_at,
    })),
    next: d.next_cursor,
    counts: d.counts,
  };
}
/** `204`. */
export const archiveFeedback = (token: string, target: number, archived: boolean) =>
  write(token, 'PUT', `/admin/search/feedback/${seg(target)}/archive`, { archived });
/** Answers `{ deleted }`. */
export function deleteFeedback(token: string, targets: number[]) {
  if (!targets.length) throw new ApiError('invalid');
  return write<{ deleted: number }>(token, 'POST', '/admin/search/feedback/deletions', {
    ids: [...new Set(targets)],
  });
}

// ---- 全站线路 ----------------------------------------------------------------

/**
 * The site-wide API line, one stored row (`website_routing_policy`) that every browser applies
 * (`GET /routing-policy`), the APP's follow-website mode reads, and the relay's origin alert
 * switches to a third-party candidate and back. `GET /admin/api-route-policy` reads the API line
 * with its candidates and failover history, plus the independent media acceleration override.
 * `PUT` answers what it stored and the row's new `revision`.
 */
export interface RouteHistory {
  time: string;
  url: string;
  reason: string;
}
export interface SiteRoutes {
  api: Values;
  media: MediaControl | null;
  revision: number;
  /** The third-party address in use (the first candidate, or the one the alert switched to). */
  currentUrl: string;
  /** The line the origin alert switched away from, restored when the origin recovers. */
  previousPolicy: string | null;
  history: RouteHistory[];
}
export function readScheduler(token: string, signal: AbortSignal, minutes: number) {
  return api<Dashboard>('GET', '/admin/route-scheduler', {
    token,
    signal,
    query: { minutes },
    ...READ,
  });
}
export function saveScheduler(token: string, revision: number, plan: Plan) {
  return adminWrite<Schedule>('PUT', '/admin/route-scheduler', {
    token,
    json: { revision, plan },
  });
}
interface WireApiRoute {
  global_api_route_policy: string;
  global_api_third_party_url: string;
  global_api_third_party_urls: string[];
  global_force_media_acceleration?: boolean;
  media_control?: MediaControl | null;
  relay_origin_previous_policy: string | null;
  global_api_third_party_history: { time?: unknown; url?: unknown; reason?: unknown }[];
  revision: number;
}
export async function readSiteRoutes(token: string, signal?: AbortSignal): Promise<SiteRoutes> {
  const apiLine = await api<WireApiRoute>('GET', '/admin/api-route-policy', { token, signal, ...READ });
  const media = apiLine.media_control ?? null;
  return {
    media,
    api: {
      policy: apiLine.global_api_route_policy,
      third_party_urls: apiLine.global_api_third_party_urls.join('\n'),
      force_media_acceleration: apiLine.global_force_media_acceleration === true,
      ...(media && { media_method: apiLine.global_force_media_acceleration ? (media.method ?? 'user') : 'worker' }),
    },
    revision: apiLine.revision,
    currentUrl: apiLine.global_api_third_party_url,
    previousPolicy: apiLine.relay_origin_previous_policy,
    /* The history is a stored JSON list the alert appends to (`{ time, url, reason }`, Beijing
       time as text): read through `text` so a hand-edited entry cannot fail the panel. */
    history: apiLine.global_api_third_party_history.map((h) => ({
      time: text(h.time),
      url: text(h.url),
      reason: text(h.reason),
    })),
  };
}
/** What a route save answers: the stored line, `global_*` keyed (the patch `applySavedRoutePolicy` takes). */
export interface SavedRoute extends Row {
  revision: number;
}
export const saveApiRoute = (token: string, values: Values, media?: MediaControl | null) => {
  const body = routePayload(values);
  return write<SavedRoute>(token, 'PUT', '/admin/api-route-policy', {
    policy: body.policy,
    third_party_urls: text(body.third_party_urls).split('\n').filter(Boolean),
    force_media_acceleration: body.force_media_acceleration,
    ...(media && { media_control: mediaControlPatch(media, values) }),
  });
};

// ---- 中转服务 ----------------------------------------------------------------

export async function readRelayConfig(token: string, signal?: AbortSignal) {
  const d = await api<{
    concurrency: number;
    switchback_enabled: boolean;
    switchback_attempts: number;
    whitelisted_ips: string[];
    allowed_origins: string[];
  }>('GET', '/admin/relay-config', { token, signal, ...READ });
  return {
    values: {
      concurrency: String(d.concurrency),
      switchback_enabled: d.switchback_enabled,
      whitelisted_ips: d.whitelisted_ips.join('\n'),
      allowed_origins: d.allowed_origins.join('\n'),
    } as Values,
    attempts: d.switchback_attempts,
  };
}
export const saveRelayConfig = (token: string, values: Values) =>
  write(token, 'PUT', '/admin/relay-config', fieldsPayload(relayFields, values));

export interface Page<T> {
  rows: T[];
  page: number;
  total: number;
  totalPages: number;
}
export interface PageArgs {
  page: number;
  perPage?: number;
}
function pageQuery(args: PageArgs) {
  const page = integer(args.page, 1, 1000000),
    perPage = integer(args.perPage ?? 20, 10, 100);
  if (!page || !perPage) throw new ApiError('invalid');
  return { page, per_page: perPage };
}
function pageOf<T>(list: T[], total: number, page: number, args: PageArgs): Page<T> {
  return {
    rows: list,
    total,
    page,
    totalPages: Math.max(1, Math.ceil(total / (args.perPage ?? 20))),
  };
}
/*
 * The relay's stats and error rows are the relay process's own JSON passed through
 * (`metrics::relay_stats` / `relay_logs` copy them field by field), so they are read with the
 * tolerant helpers; the envelope around them is the Rust handler's and is used as typed.
 */
export interface RelayStatsArgs extends PageArgs {
  range: string;
  date: string;
  sort: string;
  order: string;
}
export async function readRelayStats(token: string, args: RelayStatsArgs, signal?: AbortSignal) {
  if (
    !['1', '3', '7', '30'].includes(args.range) ||
    !['total', 'search', 'normal', 'last_seen'].includes(args.sort) ||
    !['asc', 'desc'].includes(args.order)
  )
    throw new ApiError('invalid');
  const d = await api<{ stats: Row[]; pagination: Row; available: boolean; message?: string }>(
    'GET',
    '/admin/relay/stats',
    {
      token,
      signal,
      ...READ,
      query: {
        ...pageQuery(args),
        range: args.range,
        date: dateValue(args.date) || undefined,
        sort: args.sort,
        order: args.order,
      },
    },
  );
  /* `last_seen`'s unit is read from its magnitude (`epochStamp`): the relay answers milliseconds. */
  const list = rows(d.stats).map((r) => ({
    ip: text(r.ip),
    username: text(r.username),
    total: count(r.total),
    search: count(r.search),
    normal: count(r.normal),
    last_seen: epochStamp(r.last_seen),
  }));
  const pagination = record(d.pagination);
  return {
    ...pageOf(list, count(pagination.total), id(pagination.page ?? args.page), args),
    available: d.available,
    message: d.message ?? '',
  };
}
export async function readRelayErrors(token: string, args: PageArgs & { date: string }, signal?: AbortSignal) {
  const d = await api<{
    logs: Row[];
    total: unknown;
    page: unknown;
    dates: string[];
    available: boolean;
  }>('GET', '/admin/relay/error-logs', {
    token,
    signal,
    ...READ,
    query: { ...pageQuery(args), date: dateValue(args.date) || undefined },
  });
  /* The upstream status, the relay's own and the duration are **optional**: for a connect or DNS
     failure the relay never reached Derpibooru, so none of them exists. */
  const list = rows(d.logs).map((r, i) => ({
    key: `${args.page}:${i}`,
    time: text(r.time_beijing) || text(r.time),
    status: optionalCount(r.upstream_status ?? r.status),
    relay: optionalCount(r.relay_status),
    duration: r.duration_ms == null ? null : measurement(r.duration_ms),
    reason: text(r.reason),
    method: text(r.method),
    phase: text(r.phase),
    target: text(r.target_host) + text(r.target_path),
  }));
  return {
    ...pageOf(list, count(d.total), id(d.page), args),
    available: d.available,
    dates: strings(d.dates),
  };
}

// ---- 频率与临时封禁 -------------------------------------------------------------

export interface Lock {
  id: number;
  username: string;
  attempts: number;
  until: string | null;
}
export async function readRateLimits(token: string, signal?: AbortSignal) {
  const d = await api<{
    rules: Record<string, { label: string; max: number; window: number; key_type: string }>;
    temporary_locks: {
      id: number;
      username: string;
      attempts: number;
      locked_until: string | null;
    }[];
    server_time: number;
  }>('GET', '/admin/rate-limit-rules', { token, signal, ...READ });
  const rules: RateRule[] = Object.entries(d.rules).map(([action, r]) => ({
    action,
    label: r.label || action,
    max: String(r.max),
    window: String(r.window),
    key_type: r.key_type,
  }));
  const locks: Lock[] = d.temporary_locks.map((r) => ({
    id: r.id,
    username: r.username,
    attempts: r.attempts,
    until: r.locked_until,
  }));
  return { rules, locks, serverTime: d.server_time };
}
/** Super administrators only; the whole rule set at once. Answers `{ saved }`. */
export const saveRateLimits = (token: string, rules: RateRule[]) =>
  write(token, 'PUT', '/admin/rate-limit-rules', ratePayload(rules));
/** Super administrators only. Answers `{ user_id, released }`. */
export const releaseLock = (token: string, target: number) =>
  write(token, 'POST', `/admin/temporary-locks/${seg(id(target))}/release`);

// ---- 访问统计 ----------------------------------------------------------------

/** One Beijing day: new accounts (`/admin/metrics/registrations`) beside distinct visitors and hits
 *  (`/admin/metrics/visitors`, counted from `POST /site-visits`). */
export interface DayStats {
  date: string;
  newUsers: number;
  visitors: number | null;
  hits: number | null;
}
export interface SiteStatistics {
  todayNewUsers: number;
  /** Accounts and anonymous visitors seen in the last 30 minutes. */
  onlineUsers: number;
  todayVisitors: number;
  onlineVisitors: number;
  days: DayStats[];
}
export const STATISTICS_DAYS = 30;
export interface WireVisitors {
  today_visitors: number;
  online_visitors_30m: number;
  today_new_users: number;
  online_users_30m: number;
  days: { date: string; visitors: number; hits: number }[];
}
/** Newest first (today is the first row), the two reads joined by date. */
export async function readStatistics(token: string, signal?: AbortSignal): Promise<SiteStatistics> {
  const [registrations, visitors] = await Promise.all([
    api<{ stats: { date: string; new_users: number }[] }>('GET', '/admin/metrics/registrations', {
      token,
      signal,
      ...READ,
      query: { days: STATISTICS_DAYS },
    }),
    api<WireVisitors>('GET', '/admin/metrics/visitors', {
      token,
      signal,
      ...READ,
      query: { days: STATISTICS_DAYS },
    }),
  ]);
  const visits = new Map(visitors.days.map((d) => [d.date, d]));
  return {
    todayNewUsers: visitors.today_new_users,
    onlineUsers: visitors.online_users_30m,
    todayVisitors: visitors.today_visitors,
    onlineVisitors: visitors.online_visitors_30m,
    days: registrations.stats.map((r) => ({
      date: r.date,
      newUsers: r.new_users,
      visitors: visits.get(r.date)?.visitors ?? null,
      hits: visits.get(r.date)?.hits ?? null,
    })),
  };
}

// ---- 文本翻译（Azure） -----------------------------------------------------------

/** `GET /admin/text-translation`: the saved settings; the key only as `has_key` and its mask. */
interface LensConfig {
  translate_enabled: boolean;
  endpoint: string;
  timeout_ms: number;
  cache_mib: number;
  revision: number;
  has_key: boolean;
  key_readable: boolean;
  api_key_masked: string;
  cache_entries: number;
  cache_bytes: number;
}
export async function readLens(token: string, signal?: AbortSignal) {
  const d = await api<LensConfig>('GET', '/admin/translation', { token, signal, ...READ });
  if (
    !Number.isSafeInteger(d.revision) ||
    !Number.isInteger(d.timeout_ms) ||
    !Number.isInteger(d.cache_mib) ||
    typeof d.translate_enabled !== 'boolean' ||
    typeof d.endpoint !== 'string'
  )
    throw new ApiError('invalid', { message: '请先更新后端并完成 Lens 数据库迁移' });
  return {
    values: {
      translate_enabled: d.translate_enabled,
      timeout_ms: String(d.timeout_ms),
      cache_mib: String(d.cache_mib),
      revision: String(d.revision),
      api_key: '',
      clear_key: false,
    } as Values,
    endpoint: d.endpoint,
    masked: d.api_key_masked,
    hasKey: d.has_key,
    readable: d.key_readable,
    entries: d.cache_entries,
    bytes: d.cache_bytes,
  };
}
export const saveLens = (token: string, v: Values) =>
  write<{ revision: number }>(token, 'PUT', '/admin/translation', lensPayload(v));
export async function probeLens(token: string, real: boolean) {
  const r = real
    ? await adminWrite<{ ok: boolean; elapsed_ms: number; bytes: number }>('POST', '/admin/translation/test', {
        token,
        timeoutMs: 78000,
      })
    : await api<{ ok: boolean; elapsed_ms: number; bytes?: number }>('GET', '/admin/translation/health', {
        token,
        ...READ,
      });
  if (r.ok !== true || !Number.isFinite(r.elapsed_ms) || (real && !r.bytes)) throw new ApiError('invalid');
  return r;
}
export interface TextTranslationConfig {
  readable: boolean;
  values: Values;
  hasKey: boolean;
  masked: string;
}
interface WireTextTranslation {
  key_readable?: boolean;
  enabled: boolean;
  endpoint: string;
  region: string;
  target_language: string;
  timeout_ms: number;
  has_key: boolean;
  api_key_masked: string;
}
function textTranslationOf(d: WireTextTranslation): TextTranslationConfig {
  return {
    readable: d.key_readable !== false,
    values: {
      enabled: d.enabled,
      endpoint: d.endpoint,
      region: d.region,
      target_language: d.target_language,
      timeout_ms: String(d.timeout_ms),
      api_key: '',
      clear_key: false,
    },
    hasKey: d.has_key,
    masked: d.api_key_masked,
  };
}
export async function readTextTranslation(token: string, signal?: AbortSignal) {
  return textTranslationOf(
    await api<WireTextTranslation>('GET', '/admin/text-translation', { token, signal, ...READ }),
  );
}
/** Answers the saved settings in the read's own shape (the key masked). */
export const saveTextTranslation = (token: string, values: Values) =>
  write<WireTextTranslation>(token, 'PUT', '/admin/text-translation', textTranslationPayload(values));

// ---- 彩彩 AI：额度 -------------------------------------------------------------

export interface QuotaConfig {
  values: Values;
  revision: number;
}
export async function readAiQuota(token: string, signal?: AbortSignal): Promise<QuotaConfig> {
  const d = await api<{
    enabled: boolean;
    daily_points: number;
    points_per_coin: number;
    revision: number;
  }>('GET', '/admin/assistant/quota-config', { token, signal, ...READ });
  return {
    values: {
      enabled: d.enabled,
      daily_points: String(d.daily_points),
      points_per_coin: String(d.points_per_coin),
    },
    revision: d.revision,
  };
}
/** Names the revision read (409 `QUOTA_CONFIG_CONFLICT` when another admin saved since). */
export const saveAiQuota = (token: string, revision: number, values: Values) =>
  write(token, 'PUT', '/admin/assistant/quota-config', {
    expected_revision: revision,
    ...fieldsPayload(quotaFields, values),
  });

// ---- 彩彩 AI：全局提示词与对话策略 ----------------------------------------------------

export interface AssistantHarnessConfig {
  revision: number;
  values: Values;
  systemPrompt: string;
  modelRoundsPerRun: number;
  imageRetainTurns: number;
  maxCumulativeRounds: number;
  contextMaxTurns: number | null;
  contextMaxTokens: number | null;
  compactionModelId: string | null;
  compactionModelName: string | null;
  compactionProviderName: string | null;
  compactionModel: string | null;
  compactionReady: boolean;
  compactionStatus: BoundModelStatus;
  autoTagPrompt: string;
  autoTagDefaultPrompt: string;
  autoTagModelId: string | null;
  autoTagModelName: string | null;
  autoTagProviderName: string | null;
  autoTagModel: string | null;
  autoTagReady: boolean;
  autoTagStatus: BoundModelStatus;
  semanticSearchPrompt: string;
  semanticSearchDefaultPrompt: string;
  semanticSearchModelId: string | null;
  semanticSearchModelName: string | null;
  semanticSearchProviderName: string | null;
  semanticSearchModel: string | null;
  semanticSearchReady: boolean;
  semanticSearchStatus: BoundModelStatus;
  updatedAt: string | null;
}

interface WireAssistantHarnessConfig {
  revision: number;
  system_prompt: string;
  model_rounds_per_run: number;
  image_retain_turns?: number;
  max_cumulative_rounds: number;
  context_max_turns: number | null;
  context_max_tokens: number | null;
  compaction_model_id: string | null;
  compaction_model_name: string | null;
  compaction_provider_name: string | null;
  compaction_model: string | null;
  compaction_ready: boolean;
  compaction_status: string;
  auto_tag_prompt?: string;
  auto_tag_default_prompt?: string;
  auto_tag_model_id: string | null;
  auto_tag_model_name: string | null;
  auto_tag_provider_name: string | null;
  auto_tag_model: string | null;
  auto_tag_ready: boolean;
  auto_tag_status: string;
  semantic_search_prompt?: string;
  semantic_search_default_prompt?: string;
  semantic_search_model_id: string | null;
  semantic_search_model_name: string | null;
  semantic_search_provider_name: string | null;
  semantic_search_model: string | null;
  semantic_search_ready: boolean;
  semantic_search_status: string;
  updated_at: string | null;
}

function assistantHarnessConfig(d: WireAssistantHarnessConfig): AssistantHarnessConfig {
  const systemPrompt = typeof d.system_prompt === 'string' ? d.system_prompt : '';
  const imageRetainTurns =
    typeof d.image_retain_turns === 'number' && Number.isSafeInteger(d.image_retain_turns)
      ? d.image_retain_turns
      : IMAGE_RETAIN_TURNS_DEFAULT;
  const compactionModelId =
    typeof d.compaction_model_id === 'string' && d.compaction_model_id.trim() ? d.compaction_model_id.trim() : null;
  const contextMaxTurns = typeof d.context_max_turns === 'number' ? d.context_max_turns : null;
  const contextMaxTokens = typeof d.context_max_tokens === 'number' ? d.context_max_tokens : null;
  return {
    revision: d.revision,
    values: harnessValues({
      system_prompt: systemPrompt,
      model_rounds_per_run: d.model_rounds_per_run,
      image_retain_turns: imageRetainTurns,
      context_max_turns: contextMaxTurns,
      context_max_tokens: contextMaxTokens,
      compaction_model_id: compactionModelId,
    }),
    systemPrompt,
    modelRoundsPerRun: d.model_rounds_per_run,
    imageRetainTurns,
    maxCumulativeRounds: d.max_cumulative_rounds,
    contextMaxTurns,
    contextMaxTokens,
    compactionModelId,
    compactionModelName: typeof d.compaction_model_name === 'string' ? d.compaction_model_name : null,
    compactionProviderName: typeof d.compaction_provider_name === 'string' ? d.compaction_provider_name : null,
    compactionModel: typeof d.compaction_model === 'string' ? d.compaction_model : null,
    compactionReady: d.compaction_ready === true,
    compactionStatus: normalizeBoundModelStatus(d.compaction_status),
    autoTagPrompt: text(d.auto_tag_prompt),
    autoTagDefaultPrompt: text(d.auto_tag_default_prompt),
    autoTagModelId: d.auto_tag_model_id ?? null,
    autoTagModelName: d.auto_tag_model_name ?? null,
    autoTagProviderName: d.auto_tag_provider_name ?? null,
    autoTagModel: d.auto_tag_model ?? null,
    autoTagReady: d.auto_tag_ready === true,
    autoTagStatus: normalizeBoundModelStatus(d.auto_tag_status),
    semanticSearchPrompt: text(d.semantic_search_prompt),
    semanticSearchDefaultPrompt: text(d.semantic_search_default_prompt),
    semanticSearchModelId: d.semantic_search_model_id ?? null,
    semanticSearchModelName: d.semantic_search_model_name ?? null,
    semanticSearchProviderName: d.semantic_search_provider_name ?? null,
    semanticSearchModel: d.semantic_search_model ?? null,
    semanticSearchReady: d.semantic_search_ready === true,
    semanticSearchStatus: normalizeBoundModelStatus(d.semantic_search_status),
    updatedAt: typeof d.updated_at === 'string' ? d.updated_at : null,
  };
}

export async function readAssistantHarnessConfig(token: string, signal?: AbortSignal): Promise<AssistantHarnessConfig> {
  return assistantHarnessConfig(
    await api<WireAssistantHarnessConfig>('GET', '/admin/assistant/harness-config', { token, signal, ...READ }),
  );
}

/** Names the revision read (409 conflict when another admin saved since); carries `Idempotency-Key`. */
export async function saveAssistantHarnessConfig(
  token: string,
  revision: number,
  values: Values,
  models?: readonly ModelChoice[],
): Promise<AssistantHarnessConfig> {
  const saved = await write<WireAssistantHarnessConfig>(token, 'PUT', '/admin/assistant/harness-config', {
    expected_revision: revision,
    ...harnessPayload(values, models),
  });
  return assistantHarnessConfig(saved);
}

// ---- 彩彩 AI：图片对象存储（Cloudflare R2） ----------------------------------------------

export interface AssistantStorageConfig {
  revision: number;
  values: Values;
  enabled: boolean;
  endpoint: string;
  bucket: string;
  publicBaseUrl: string;
  keyPrefix: string;
  accessKeyId: string;
  hasSecret: boolean;
  secretAvailable: boolean;
  secretHint: string | null;
  ready: boolean;
  status: StorageStatus;
  updatedAt: string | null;
}

interface WireAssistantStorageConfig {
  revision: number;
  enabled: boolean;
  endpoint: string;
  bucket: string;
  public_base_url: string;
  key_prefix: string;
  access_key_id: string;
  has_secret: boolean;
  secret_available: boolean;
  secret_hint: string | null;
  ready: boolean;
  status: string;
  updated_at: string | null;
}

export interface AssistantStorageProbe {
  ok: boolean;
  latency_ms: number;
  put_ok: boolean;
  public_read_ok: boolean;
  delete_ok: boolean;
  error: string | null;
}

function assistantStorageConfig(d: WireAssistantStorageConfig): AssistantStorageConfig {
  const enabled = d.enabled === true;
  const endpoint = typeof d.endpoint === 'string' ? d.endpoint : '';
  const bucket = typeof d.bucket === 'string' ? d.bucket : '';
  const publicBaseUrl = typeof d.public_base_url === 'string' ? d.public_base_url : '';
  const keyPrefix = typeof d.key_prefix === 'string' ? d.key_prefix : '';
  const accessKeyId = typeof d.access_key_id === 'string' ? d.access_key_id : '';
  const status = normalizeStorageStatus(d.status);
  return {
    revision: d.revision,
    values: storageValues({
      enabled,
      endpoint,
      bucket,
      public_base_url: publicBaseUrl,
      key_prefix: keyPrefix,
      access_key_id: accessKeyId,
    }),
    enabled,
    endpoint,
    bucket,
    publicBaseUrl,
    keyPrefix,
    accessKeyId,
    hasSecret: d.has_secret === true,
    secretAvailable: d.secret_available === true,
    secretHint: typeof d.secret_hint === 'string' && d.secret_hint.trim() ? d.secret_hint.trim() : null,
    ready: d.ready === true && status === 'ready',
    status,
    updatedAt: typeof d.updated_at === 'string' ? d.updated_at : null,
  };
}

export async function readAssistantStorageConfig(token: string, signal?: AbortSignal): Promise<AssistantStorageConfig> {
  return assistantStorageConfig(
    await api<WireAssistantStorageConfig>('GET', '/admin/assistant/storage-config', { token, signal, ...READ }),
  );
}

/** Saves Cloudflare R2 object storage settings under CAS `expected_revision` with `Idempotency-Key`. */
export async function saveAssistantStorageConfig(
  token: string,
  revision: number,
  values: Values,
): Promise<AssistantStorageConfig> {
  const { secret_access_key, clear_secret, ...config } = storagePayload(values);
  const json = {
    expected_revision: revision,
    ...config,
    ...(secret_access_key ? { secret_access_key } : {}),
    clear_secret,
  };
  const saved = await write<WireAssistantStorageConfig>(token, 'PUT', '/admin/assistant/storage-config', json);
  return assistantStorageConfig(saved);
}

/** Runs a live PUT -> public GET -> DELETE probe against the saved R2 storage settings. */
export async function probeAssistantStorage(token: string, revision: number): Promise<AssistantStorageProbe> {
  const d = await write<{
    ok: boolean;
    latency_ms: number;
    put_ok: boolean;
    public_read_ok: boolean;
    delete_ok: boolean;
    error?: string | null;
  }>(token, 'POST', '/admin/assistant/storage-config/probe', { expected_revision: revision });
  return {
    ok: d.ok === true,
    latency_ms: typeof d.latency_ms === 'number' && Number.isFinite(d.latency_ms) ? d.latency_ms : 0,
    put_ok: d.put_ok === true,
    public_read_ok: d.public_read_ok === true,
    delete_ok: d.delete_ok === true,
    error: typeof d.error === 'string' && d.error.trim() ? d.error.trim() : null,
  };
}

// ---- 彩彩 AI：供应商（最多 8 个）与模型配置（最多 32 个） ----------------------------

export interface Provider {
  id: string;
  revision: number;
  name: string;
  provider_type: ProviderType;
  base_url: string;
  model_catalog: string[];
  catalog_checked_at: string | null;
  enabled: boolean;
  has_key: boolean;
  /** The key's encryption label is held by this server: a key that is not cannot be used. */
  key_available: boolean;
  key_hint: string | null;
  model_count: number;
  updated_at: string;
}

export interface AssistantModel {
  id: string;
  revision: number;
  provider_id: string;
  provider_name: string;
  provider_type: ProviderType;
  provider_enabled: boolean;
  name: string;
  model: string;
  timeout_ms: number;
  max_tokens: number;
  thinking: ThinkingLevel;
  enabled: boolean;
  chat_enabled: boolean;
  is_primary: boolean;
  fallback_rank: number;
  ready: boolean;
  status: ModelStatus;
  updated_at: string;
}

export const PROVIDER_LIMIT = 8;
export const MODEL_LIMIT = 32;

interface WireProvider extends Omit<Provider, 'provider_type'> {
  provider_type?: string;
}

interface WireAssistantModel extends Omit<AssistantModel, 'provider_type' | 'thinking' | 'status'> {
  provider_type?: string;
  thinking?: string;
  status?: string;
}

interface WireAssistantConfig {
  revision: number;
  providers: WireProvider[];
  models: WireAssistantModel[];
  harness: WireAssistantHarnessConfig;
}

/** A failed probe's static code as a sentence: the backend never forwards the upstream's body. */
const FAILURES: Record<string, string> = {
  MODEL_TIMEOUT: '请求超时',
  MODEL_DNS_TIMEOUT: '域名解析超时',
  MODEL_DNS: '域名解析失败',
  MODEL_NETWORK: '网络连接失败',
  MODEL_AUTHENTICATION: '密钥无效或无权限',
  MODEL_KEY_INVALID: '已保存的密钥无法使用',
  MODEL_KEY_REQUIRED: '请先保存密钥',
  MODEL_RATE_LIMIT: '模型服务限流',
  MODEL_UNAVAILABLE: '模型服务暂不可用',
  MODEL_ENDPOINT: '接口地址无法使用',
  MODEL_INVALID_CATALOG: '模型列表格式无法识别',
  MODEL_CATALOG_TOO_LARGE: '模型列表过大',
  MODEL_EMPTY_COMPLETION: '模型返回空回复',
  MODEL_INCOMPLETE_COMPLETION: '模型回复不完整',
  MODEL_INVALID_COMPLETION: '模型回复格式无法识别',
  MODEL_INVALID_RESPONSE: '模型响应无法识别',
  MODEL_ADDRESS_FORBIDDEN: '该地址不允许访问',
  MODEL_LOCAL_FORBIDDEN: '不允许访问本机或内网地址',
  MODEL_REDIRECT_FORBIDDEN: '模型服务要求重定向，已拒绝',
  MODEL_PROBE_EXPIRED: '检查已过期，请重新发起',
  MODEL_PROBE_BUSY: '已有检查在进行，请稍后再试',
  MODEL_REQUEST_REJECTED: '模型服务拒绝了请求',
  MODEL_RESPONSE_TOO_LARGE: '模型响应过大',
};

export function probeFailure(failure: { code: string; upstream_status?: number | null } | null | undefined): string {
  if (!failure) return '检查失败';
  const sentence = FAILURES[failure.code] ?? `检查失败（${failure.code}）`;
  return failure.upstream_status ? `${sentence}（HTTP ${failure.upstream_status}）` : sentence;
}

function providerOf(row: WireProvider): Provider {
  return {
    ...row,
    provider_type: normalizeProviderType(row.provider_type),
    model_catalog: Array.isArray(row.model_catalog) ? row.model_catalog : [],
    catalog_checked_at: typeof row.catalog_checked_at === 'string' ? row.catalog_checked_at : null,
    model_count: typeof row.model_count === 'number' ? row.model_count : 0,
  };
}

function assistantModelOf(row: WireAssistantModel): AssistantModel {
  const providerType = normalizeProviderType(row.provider_type);
  const status = normalizeModelStatus(row.status);
  return {
    ...row,
    provider_type: providerType,
    thinking: normalizeThinking(providerType, row.thinking),
    chat_enabled: row.chat_enabled === true,
    ready: row.ready === true && status === 'ready',
    status,
  };
}

function assistantConfig(d: WireAssistantConfig): AssistantConfig<Provider, AssistantModel, AssistantHarnessConfig> {
  return {
    revision: d.revision,
    providers: d.providers.map(providerOf),
    models: d.models.map(assistantModelOf),
    harness: assistantHarnessConfig(d.harness),
  };
}

/** The unified assistant config snapshot (shared revision, providers, models, and global harness). */
export async function readAssistantConfig(token: string, signal?: AbortSignal) {
  return assistantConfig(
    await api<WireAssistantConfig>('GET', '/admin/assistant/providers', { token, signal, ...READ }),
  );
}

/** Routing replaces the complete ordered route, not any model parameters. */
export async function saveAssistantChatRoutingConfig(
  token: string,
  revision: number,
  route: ChatRouting,
  models: readonly ModelChoice[],
) {
  const problem = chatRoutingProblem(route, models);
  if (problem) throw new FormProblem({ form: problem });
  const { primary_model_id, fallback_model_ids } = route;
  return catalogWrite(async () => {
    const saved = await adminWrite<WireAssistantConfig>('PUT', '/admin/assistant/chat-routing-config', {
      token,
      json: { revision, primary_model_id, fallback_model_ids },
    });
    return assistantConfig(saved);
  });
}

/** Omitted prompts preserve the override; an empty string restores the server default. */
function modelBindingWriter(path: string, feature: 'auto_tag' | 'semantic_search') {
  return async (
    token: string,
    revision: number,
    modelId: string | null,
    models: readonly ModelChoice[],
    prompt?: string,
    savedId?: string | null,
  ) => {
    const edit = prompt === undefined ? null : bindingPrompt(prompt, feature === 'semantic_search');
    const problem = modelBindingProblem(modelId, models, edit ? savedId : null) ?? edit?.error;
    if (problem) throw new FormProblem({ form: problem });
    return catalogWrite(async () => {
      const saved = await adminWrite<WireAssistantHarnessConfig>('PUT', path, {
        token,
        json: { revision, [`${feature}_model_id`]: modelId, ...(edit && { [`${feature}_prompt`]: edit.value }) },
      });
      if (
        !Number.isSafeInteger(saved.revision) ||
        saved[`${feature}_model_id`] !== modelId ||
        (edit &&
          (!saved[`${feature}_default_prompt`] ||
            saved[`${feature}_prompt`] !== (edit.value || saved[`${feature}_default_prompt`]))) ||
        typeof saved[`${feature}_ready`] !== 'boolean' ||
        typeof saved[`${feature}_status`] !== 'string'
      )
        throw new ApiError('invalid');
      return assistantHarnessConfig(saved);
    });
  };
}

export const saveAssistantAutoTagConfig = modelBindingWriter('/admin/assistant/auto-tag-config', 'auto_tag');
export const saveAssistantSemanticSearchConfig = modelBindingWriter(
  '/admin/assistant/semantic-search-config',
  'semantic_search',
);

/**
 * Create (`providerId` absent) or replace one vendor provider. `request_id` is the backend's own
 * retry key (a `Uuid`): one per press. Answers the full unified snapshot, which replaces the read.
 */
export async function saveAssistantProvider(
  token: string,
  revision: number,
  draft: ProviderDraft,
  providerId?: string,
) {
  const { api_key, clear_key, ...config } = draft;
  const json = {
    request_id: requestUuid(),
    expected_revision: revision,
    config,
    ...(api_key ? { api_key } : {}),
    clear_key,
  };
  const d = await catalogWrite(() =>
    api<{
      saved_id: string;
      configuration: WireAssistantConfig;
    }>(
      providerId ? 'PUT' : 'POST',
      providerId ? `/admin/assistant/providers/${seg(providerId)}` : '/admin/assistant/providers',
      { token, json },
    ),
  );
  return { savedId: d.saved_id, config: assistantConfig(d.configuration) };
}

/** Soft-deletes a provider with no active models and wipes its encrypted key. */
export async function removeAssistantProvider(token: string, revision: number, providerId: string) {
  return assistantConfig(
    await catalogWrite(() =>
      api<WireAssistantConfig>('DELETE', `/admin/assistant/providers/${seg(providerId)}`, {
        token,
        json: { request_id: requestUuid(), expected_revision: revision },
      }),
    ),
  );
}

/** `GET /admin/assistant/models`: configured models (primary first) under the shared revision. */
export async function readAssistantModels(token: string, signal?: AbortSignal) {
  const d = await api<{ revision: number; models: WireAssistantModel[] }>('GET', '/admin/assistant/models', {
    token,
    signal,
    ...READ,
  });
  return {
    revision: d.revision,
    models: d.models.map(assistantModelOf),
  };
}

/**
 * Create (`modelId` absent) or replace one model configuration under a parent provider. Answers the
 * full unified snapshot, which replaces the read.
 */
export async function saveAssistantModel(token: string, revision: number, draft: ModelDraft, modelId?: string) {
  // Allowlist these fields even when a caller passes a full read-model DTO.
  const { provider_id, name, model, timeout_ms, max_tokens, thinking, enabled } = draft;
  const json = {
    request_id: requestUuid(),
    expected_revision: revision,
    config: { provider_id, name, model, timeout_ms, max_tokens, thinking, enabled },
  };
  const d = await catalogWrite(() =>
    api<{
      saved_id: string;
      configuration: WireAssistantConfig;
    }>(modelId ? 'PUT' : 'POST', modelId ? `/admin/assistant/models/${seg(modelId)}` : '/admin/assistant/models', {
      token,
      json,
    }),
  );
  return { savedId: d.saved_id, config: assistantConfig(d.configuration) };
}

/** Deleting a model clears every affected feature binding and promotes a remaining chat model if needed. */
export async function removeAssistantModel(token: string, revision: number, modelId: string) {
  return assistantConfig(
    await catalogWrite(() =>
      api<WireAssistantConfig>('DELETE', `/admin/assistant/models/${seg(modelId)}`, {
        token,
        json: { request_id: requestUuid(), expected_revision: revision },
      }),
    ),
  );
}

/** `GET …/providers/{id}/models`: the last successful catalogue, read without contacting upstream. */
export async function readProviderModels(token: string, providerId: string, signal?: AbortSignal) {
  const d = await api<{
    revision: number;
    provider_revision?: number;
    models: string[];
    catalog_checked_at: string | null;
    source?: string;
  }>('GET', `/admin/assistant/providers/${seg(providerId)}/models`, { token, signal, ...READ });
  return {
    revision: d.revision,
    providerRevision: typeof d.provider_revision === 'number' ? d.provider_revision : d.revision,
    models: d.models,
    checkedAt: d.catalog_checked_at,
    source: typeof d.source === 'string' ? d.source : 'cache',
  };
}

/** A finished probe: `revision` is the global revision after it (the next write/probe names that one). */
export type ProbeResult =
  | {
      ok: true;
      revision: number;
      result: { models?: string[]; model?: string; latency_ms: number };
    }
  | { ok: false; revision: number; failure: string };
/** Catalogue discovery is not a model call and keeps its own polling budget. */
const DISCOVERY_WAIT_MS = 90_000;
const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    signal?.throwIfAborted();
    const abort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', abort, { once: true });
  });

/**
 * Shared 202-polling driver for provider catalogue discovery and per-model benchmarks. The backend
 * answers `202 {state:'running'}` while another request holds the same `request_id`'s lease, and
 * the finished result for a repeat of it — so polling re-sends the **same** body and can never
 * start a second remote call.
 */
async function pollAssistantProbe(
  token: string,
  path: string,
  revision: number,
  extra: Record<string, unknown>,
  waitMs: number,
  signal?: AbortSignal,
): Promise<ProbeResult> {
  const json = {
    request_id: requestUuid(),
    expected_revision: revision,
    ...extra,
  };
  const deadline = Date.now() + waitMs;
  let lost = 0;
  for (;;) {
    let d: {
      state: 'running' | 'done';
      retry_after_seconds?: number;
      revision?: number;
      ok?: boolean;
      result?: { models?: string[]; model?: string; latency_ms: number };
      failure?: { code: string; upstream_status: number | null };
    };
    try {
      d = await api('POST', path, { token, signal, json });
    } catch (error) {
      if (isAborted(error)) throw error;
      const transient =
        error instanceof ApiError &&
        (error.kind === 'network' ||
          error.kind === 'timeout' ||
          (error.kind === 'http' && (error.status ?? 0) >= 500 && error.status !== 501));
      if (!transient || (lost += 1) > 3 || Date.now() > deadline)
        throw transient
          ? new ApiError('timeout', {
              message: '未能确认检查结果，请刷新列表核对',
              retryable: false,
            })
          : error;
      await sleep(2000, signal);
      continue;
    }
    if (d.state === 'running') {
      if (Date.now() > deadline)
        throw new ApiError('timeout', {
          message: '检查仍在进行，请稍后刷新列表查看结果',
          retryable: false,
        });
      await sleep(Math.max(1, d.retry_after_seconds ?? 1) * 1000, signal);
      continue;
    }
    return d.ok
      ? { ok: true, revision: d.revision!, result: d.result! }
      : { ok: false, revision: d.revision!, failure: probeFailure(d.failure) };
  }
}

/** Discover a saved provider's available model catalogue (`POST /admin/assistant/providers/{id}/model-discoveries`). */
export function discoverProviderModels(
  token: string,
  providerId: string,
  revision: number,
  signal?: AbortSignal,
): Promise<ProbeResult> {
  return pollAssistantProbe(
    token,
    `/admin/assistant/providers/${seg(providerId)}/model-discoveries`,
    revision,
    {},
    DISCOVERY_WAIT_MS,
    signal,
  );
}

/** Benchmark one saved model (`POST /admin/assistant/models/{id}/benchmarks`) using its parent provider's credentials. */
export function benchmarkAssistantModel(
  token: string,
  modelId: string,
  revision: number,
  model?: string,
  signal?: AbortSignal,
): Promise<ProbeResult> {
  return pollAssistantProbe(
    token,
    `/admin/assistant/models/${seg(modelId)}/benchmarks`,
    revision,
    model ? { model } : {},
    modelClientTimeoutMs(),
    signal,
  );
}

// ---- 全站统计（Derpibooru） ----------------------------------------------------------

/** Counts ignore gallery filters. These totals use the public line without account credentials. */
export async function collectSiteStats(token: string, current: () => boolean, signal?: AbortSignal) {
  await waitForShared(refreshRoutePolicy, signal);
  const result = { images: 0, tags: 0, comments: 0 };
  for (const type of ['images', 'tags', 'comments'] as const) {
    if (!current() || readToken() !== token) return null;
    signal?.throwIfAborted();
    const url = new URL(`${DERPIBOORU_API_BASE}/search/${type}`);
    url.searchParams.set('q', '*');
    url.searchParams.set('per_page', '1');
    if (type === 'images') url.searchParams.set('filter_id', '56027');
    const deadline = deadlineSignal(signal, 20000);
    try {
      await waitForShared(guardGallery, deadline.signal);
      if (!current() || readToken() !== token) return null;
      const line = resolveApiLine();
      if (line === 'picpony_api') guardRelay();
      const res = await fetch(buildApiLineUrl(url.toString(), line), {
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        redirect: 'error',
        signal: deadline.signal,
      });
      if (!res.ok) {
        const paused = restricted(res, { owned: line === 'picpony_api' });
        void res.body?.cancel().catch(() => {});
        throw new ApiError('http', { status: res.status, retryable: paused ? false : undefined });
      }
      result[type] = count((await readObject<Row>(res)).total);
    } catch (error) {
      throw toApiError(error, deadline.timedOut());
    } finally {
      deadline.dispose();
    }
  }
  return current() && readToken() === token ? result : null;
}

/** Each probe's own budget. */
const PROBE_MS = 5000;
export interface LineCheck {
  name: string;
  latency: number;
  status: number | 'decoded' | null;
  error?: string;
}
/**
 * Manual connectivity probes for the admin console's service-status panel.
 *
 * **Direct `derpicdn.net` reachability is probed with an `Image()`, never a `fetch`**
 * (`probeImage` in `lib/route.ts`): an opaque `no-cors` fetch resolves on a 500 as readily as a
 * 200, so a decoded bitmap is the only reliable signal that images load. API lines stay a `fetch`:
 * they answer JSON, and `picpony_api` is CORS-capable so its real status is readable. For lines
 * that remain opaque, an opaque response proves reachability only, never an HTTP success or an
 * unbanned upstream.
 */
export async function checkServiceLines(token: string, signal: AbortSignal, report: (row: LineCheck) => void) {
  await waitForShared(ensureRoutePolicy, signal);
  signal.throwIfAborted();
  const url = `${DERPIBOORU_API_BASE}/images?per_page=1`;
  const probes: (
    | { name: string; url: string; image: true }
    | { name: string; url: string; opaque: boolean; image?: false; owned?: boolean; site?: boolean }
  )[] = [
    { name: '图库 API 直连', url, opaque: true },
    { name: 'PicPony API 中转', owned: true, url: buildApiLineUrl(url, 'picpony_api'), opaque: false },
    { name: '图片直连', url: IMAGE_PROBE_URL, image: true },
    { name: 'PicPony 主站', url: `${SITE_ORIGIN}/favicon.ico`, opaque: true, site: true },
    ...(apiPolicy() === 'third_party'
      ? [{ name: '全站第三方 API', url: buildApiLineUrl(url, 'third_party'), opaque: true }]
      : []),
  ];
  for (const probe of probes) {
    signal.throwIfAborted();
    if (readToken() !== token) return;
    const started = Date.now(),
      deadline = deadlineSignal(signal, PROBE_MS);
    let row: LineCheck;
    try {
      if (probe.image) {
        /* A decode is the answer, so there is no status to report — `decoded` is what the cell
           prints for the image probe. `probeImage` owns its own 5s timer and takes no signal. */
        try {
          await probeImage(`${probe.url}?_t=${Date.now()}`, PROBE_MS);
          row = { name: probe.name, latency: Date.now() - started, status: 'decoded' };
        } catch {
          const latency = Date.now() - started;
          row = {
            name: probe.name,
            latency,
            status: null,
            error: latency >= PROBE_MS - 100 ? '请求超时' : '无法加载图片',
          };
        }
      } else {
        if (!probe.site) await waitForShared(guardGallery, deadline.signal);
        if (readToken() !== token) return;
        if (probe.owned) guardRelay();
        const response = await fetch(probe.url, {
          mode: probe.opaque ? 'no-cors' : 'cors',
          signal: deadline.signal,
          cache: 'no-store',
          credentials: 'omit',
        });
        if (!probe.site) restricted(response, { owned: probe.owned });
        row = {
          name: probe.name,
          latency: Date.now() - started,
          status: response.type === 'opaque' ? null : response.status,
        };
        await response.body?.cancel();
      }
    } catch (error) {
      if (signal.aborted) throw error;
      row = {
        name: probe.name,
        latency: Date.now() - started,
        status: null,
        error: deadline.timedOut() ? '请求超时' : '无法连接',
      };
    } finally {
      deadline.dispose();
    }
    if (!signal.aborted && readToken() === token) report(row);
  }
}

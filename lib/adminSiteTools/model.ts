import { ApiError } from '@/lib/api/errors';
import {
  MAX_MEDIA_BYTES,
  type MediaControl,
  type MediaControlPatch,
  type MediaTraffic,
  type MediaTrafficPatch,
} from '@/lib/mediaControl';
import { isMediaMethod, REMOTE_RELAY_ORIGIN, REMOTE_RELAY_METHOD } from '@/lib/mediaRoute';

export type Row = Record<string, unknown>;
export type Values = Record<string, string | boolean | string[]>;
export interface FieldSpec {
  key: string;
  label: string;
  kind?: 'text' | 'textarea' | 'password' | 'boolean' | 'number' | 'url' | 'origins' | 'ips';
  min?: number;
  max?: number;
  optional?: boolean;
  disabled?: boolean;
  helper?: string;
  options?: { value: string; label: string; shortLabel?: string }[];
}

export class FormProblem extends ApiError {
  constructor(readonly fields: Record<string, string>) {
    super('invalid', { message: Object.values(fields)[0] || '请检查填写的内容', retryable: false });
  }
}

export function record(value: unknown): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ApiError('invalid');
  return value as Row;
}
export function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
export function count(value: unknown): number {
  if ((typeof value !== 'number' && typeof value !== 'string') || String(value).trim() === '')
    throw new ApiError('invalid');
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0) throw new ApiError('invalid');
  return n;
}
export function measurement(value: unknown): number {
  if ((typeof value !== 'number' && typeof value !== 'string') || String(value).trim() === '')
    throw new ApiError('invalid');
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new ApiError('invalid');
  return n;
}
/**
 * A count the response is allowed not to send. `null` for absent, the number otherwise — for a
 * field whose absence is information rather than a broken response (an error-log row for a request
 * that never reached its upstream has no upstream status). The caller renders `—`.
 */
export function optionalCount(value: unknown): number | null {
  return value == null ? null : count(value);
}
/**
 * A numeric epoch timestamp (passed through from the relay stats service by `src/pg/metrics.rs`),
 * normalised to milliseconds — the unit `lib/format.ts` prints. Values at or above `1e11` are
 * milliseconds; smaller values are seconds. Strings pass through unchanged, and anything
 * unreadable is `null`.
 */
export const EPOCH_MILLISECONDS_FROM = 1e11;
export function epochStamp(value: unknown): number | string | null {
  const scale = (n: number) => (n >= EPOCH_MILLISECONDS_FROM ? n : n * 1000);
  if (typeof value === 'string')
    return value.trim() === '' ? null : /^\d+$/.test(value.trim()) ? scale(Number(value)) : value;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return scale(value);
}
export function id(value: unknown): number {
  const n = count(value);
  if (n < 1) throw new ApiError('invalid');
  return n;
}
export function strings(value: unknown): string[] {
  if (!Array.isArray(value) || value.some((x) => typeof x !== 'string')) throw new ApiError('invalid');
  return value as string[];
}
export function rows(value: unknown): Row[] {
  if (!Array.isArray(value)) throw new ApiError('invalid');
  return value.map(record);
}
export function integer(value: unknown, min: number, max: number): number | null {
  const s = String(value).trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
}
export function webUrl(value: string, originOnly = false): boolean {
  try {
    const u = new URL(value);
    return (
      /^https?:$/.test(u.protocol) &&
      Boolean(u.hostname) &&
      !u.username &&
      !u.password &&
      !u.hash &&
      (!originOnly || ((u.pathname === '/' || u.pathname === '') && !u.search))
    );
  } catch {
    return false;
  }
}
export function ipAddress(value: string): boolean {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value))
    return value.split('.').every((part) => Number(part) <= 255 && String(Number(part)) === part);
  if (!/^[\da-f:.]+$/i.test(value) || !value.includes(':')) return false;
  try {
    return Boolean(new URL(`http://[${value}]/`).hostname);
  } catch {
    return false;
  }
}
export function dateValue(value: string): string {
  if (!value) return '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new FormProblem({ date: '请输入有效的日期' });
  const d = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== value)
    throw new FormProblem({ date: '请输入有效的日期' });
  return value;
}

/** The same schema validates the form and the adapter, including callers outside the UI. */
export function fieldsPayload(fields: readonly FieldSpec[], values: Values): Row {
  const result: Row = {};
  const errors: Record<string, string> = {};
  for (const f of fields) {
    const value = values[f.key];
    if (f.kind === 'boolean') {
      if (typeof value !== 'boolean') errors[f.key] = `请选择${f.label}`;
      else result[f.key] = value;
      continue;
    }
    const s = typeof value === 'string' ? value.trim() : '';
    if (f.kind === 'number') {
      if (!s && f.optional) {
        result[f.key] = null;
        continue;
      }
      const n = integer(s, f.min ?? 0, f.max ?? Number.MAX_SAFE_INTEGER);
      if (n === null) errors[f.key] = `${f.label}须为 ${f.min ?? 0}～${f.max ?? Number.MAX_SAFE_INTEGER} 的整数`;
      else result[f.key] = n;
    } else if (f.kind === 'ips' || f.kind === 'origins') {
      const list = [...new Set(s.split(/[\s,，]+/).filter(Boolean))];
      if (list.some((item) => (f.kind === 'ips' ? !ipAddress(item) : !webUrl(item, true))))
        errors[f.key] =
          f.kind === 'ips'
            ? '请每行填写一个有效的 IP 地址'
            : '请每行填写一个完整的 HTTP 或 HTTPS 站点地址，不含路径或账号';
      else result[f.key] = list;
    } else if (!s && !f.optional) errors[f.key] = `请填写${f.label}`;
    else if (f.max && Array.from(s).length > f.max) errors[f.key] = `${f.label}最多 ${f.max} 个字符`;
    else if (s && f.kind === 'url' && !webUrl(s)) errors[f.key] = '请输入完整的 HTTP 或 HTTPS 地址，不含账号或片段';
    else if (f.options && !f.options.some((o) => o.value === s)) errors[f.key] = `请选择${f.label}`;
    else result[f.key] = s;
  }
  if (Object.keys(errors).length) throw new FormProblem(errors);
  return result;
}

/* The field is 解析模型, not 搜索解析方式: `ConfigEditor` renders the section's heading above it,
   and when the two strings matched the screen showed 搜索解析方式 twice, stacked, which a screen
   reader read as "搜索解析方式 heading, 搜索解析方式 combobox". */
export const modeFields: FieldSpec[] = [
  {
    key: 'semantic_search_mode',
    label: '解析模型',
    options: [
      { value: 'off', label: '关闭智能解析' },
      { value: 'legacy', label: '原有模型' },
      { value: 'qwen', label: 'Qwen 智能解析' },
    ],
  },
];
export const cloudFields: FieldSpec[] = [
  { key: 'semantic_cloud_enabled', label: '启用云端模型', kind: 'boolean' },
  {
    key: 'semantic_cloud_base_url',
    label: '云端服务地址',
    kind: 'url',
    max: 300,
    helper: '须以 https:// 开头',
  },
  { key: 'semantic_cloud_model', label: '模型名称', max: 120 },
  {
    key: 'semantic_cloud_timeout_ms',
    label: '请求超时（毫秒）',
    kind: 'number',
    min: 500,
    max: 30000,
  },
  {
    key: 'semantic_cloud_api_key',
    label: '模型密钥',
    kind: 'password',
    optional: true,
    helper: '留空保留已保存的密钥',
  },
  { key: 'semantic_cloud_clear_key', label: '清除已保存的密钥', kind: 'boolean' },
];
export const galleryRouteFields: FieldSpec[] = [
  {
    key: 'policy',
    label: 'API 线路规则',
    options: [
      { value: 'auto', label: '按用户设置' },
      { value: 'direct', label: '直连' },
      { value: 'picpony_api', label: 'PicPony API' },
      { value: 'third_party', label: '第三方线路' },
    ],
  },
  {
    key: 'third_party_urls',
    label: '第三方候选地址',
    kind: 'textarea',
    optional: true,
    helper: '每行一个 HTTPS 站点根地址，最多 10 个',
  },
  {
    key: 'third_party_pass_api_key',
    label: '允许旧版客户端向第三方传递 API Key',
    kind: 'boolean',
    helper: '仅向首选地址转发客户端自行提供的密钥，自动换站后关闭。不影响本站绑定的密钥。',
  },
];
export const apiRouteFields: FieldSpec[] = [
  ...galleryRouteFields,
  {
    key: 'force_media_acceleration',
    label: '强制使用媒体加速线路',
    kind: 'boolean',
  },
];
export const relayFields: FieldSpec[] = [
  { key: 'concurrency', label: '最大并发请求数', kind: 'number', min: 1, max: 1000 },
  { key: 'switchback_enabled', label: '恢复后自动切回', kind: 'boolean' },
  {
    key: 'whitelisted_ips',
    label: '白名单 IP',
    kind: 'ips',
    optional: true,
    helper: '每行一个 IPv4 或 IPv6 地址',
  },
  {
    key: 'allowed_origins',
    label: '允许使用的站点',
    kind: 'origins',
    optional: true,
    helper: '每行一个完整站点地址，不含路径',
  },
];
export const quotaFields: FieldSpec[] = [
  { key: 'enabled', label: '开放彩彩 AI', kind: 'boolean', helper: '还需同时启用助手模型' },
  { key: 'daily_points', label: '每日赠送点数', kind: 'number', min: 0, max: 100000 },
  { key: 'points_per_coin', label: '每金币兑换点数', kind: 'number', min: 1, max: 10000 },
];
export const lensFields: FieldSpec[] = [
  {
    key: 'translate_enabled',
    kind: 'boolean',
    label: '启用图片翻译',
    helper: '在图片详情中显示一键翻译。关闭后不再提供译图。',
  },
  {
    key: 'timeout_ms',
    kind: 'number',
    min: 5000,
    max: 60000,
    label: '翻译超时（毫秒）',
    helper: '建议 40000，包含图片识别和转码时间',
  },
  {
    key: 'cache_mib',
    kind: 'number',
    min: 16,
    max: 2048,
    label: '译图缓存（MiB）',
    helper: '调低容量会清理最近最少使用的译图',
  },
  {
    key: 'api_key',
    kind: 'password',
    max: 512,
    optional: true,
    label: 'Lens 服务密钥',
    helper: '填写独立服务的内部密钥，留空保留已保存的密钥',
  },
  { key: 'clear_key', kind: 'boolean', label: '清除 Lens 密钥' },
];
export function lensPayload(values: Values): Row {
  const body = fieldsPayload(lensFields, values);
  const key = text(body.api_key);
  if (key && !/^[\x21-\x7e]{16,512}$/.test(key)) throw new FormProblem({ api_key: '请填写 16–512 位不含空格的密钥' });
  if (body.clear_key && (key || body.translate_enabled))
    throw new FormProblem({ form: '清除密钥前请关闭图片翻译并清空新密钥' });
  const revision = Number(values.revision);
  if (typeof values.revision !== 'string' || !values.revision.trim() || !Number.isSafeInteger(revision) || revision < 0)
    throw new FormProblem({ form: '请刷新后重新核对设置' });
  return { ...body, expected_revision: revision };
}

/** 文本翻译 (Azure Translator), `text_translation::Save`. The key is write-only: the read shows its mask. */
export const textTranslationFields: FieldSpec[] = [
  { key: 'enabled', label: '启用文本翻译', kind: 'boolean', helper: '启用前须已保存密钥' },
  {
    key: 'endpoint',
    label: '翻译服务地址',
    kind: 'url',
    max: 300,
    helper: '例如：https://api.cognitive.microsofttranslator.com',
  },
  {
    key: 'region',
    label: '资源区域',
    optional: true,
    max: 64,
    helper: '例如：eastasia；全局资源留空',
  },
  { key: 'target_language', label: '目标语言', max: 16, helper: '例如：zh-Hans' },
  { key: 'timeout_ms', label: '请求超时（毫秒）', kind: 'number', min: 1000, max: 30000 },
  {
    key: 'api_key',
    label: '翻译服务密钥',
    kind: 'password',
    optional: true,
    max: 400,
    helper: '留空保留已保存的密钥',
  },
  { key: 'clear_key', label: '清除已保存的密钥', kind: 'boolean' },
];
/** The host rule `text_translation::validate_endpoint` applies, so a wrong address is refused on its field. */
export function azureEndpoint(value: string): boolean {
  if (!webUrl(value)) return false;
  const u = new URL(value);
  if (u.protocol !== 'https:' || u.port || u.search) return false;
  const host = u.hostname.toLowerCase();
  return (
    host === 'api.cognitive.microsofttranslator.com' ||
    /^api-[a-z]+\.cognitive\.microsofttranslator\.com$/.test(host) ||
    /^[a-z0-9-]+\.cognitiveservices\.azure\.com$/.test(host)
  );
}
export function textTranslationPayload(values: Values): Row {
  const body = fieldsPayload(textTranslationFields, values);
  const problems: Record<string, string> = {};
  if (!azureEndpoint(text(body.endpoint))) problems.endpoint = '请填写 Azure Translator 的 HTTPS 地址';
  const region = text(body.region).toLowerCase();
  if (!/^[a-z0-9]*$/.test(region)) problems.region = '区域只能包含小写字母和数字';
  if (!/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(text(body.target_language)))
    problems.target_language = '目标语言代码无效（例如：zh-Hans）';
  const key = text(body.api_key);
  if (key && !/^[\x21-\x7e]+$/.test(key)) problems.api_key = '密钥包含无效字符';
  if (body.clear_key && key) problems.api_key = '清除密钥时请先清空新密钥';
  if (Object.keys(problems).length) throw new FormProblem(problems);
  return {
    enabled: body.enabled,
    endpoint: text(body.endpoint),
    region,
    target_language: text(body.target_language),
    timeout_ms: body.timeout_ms,
    api_key: key,
    clear_key: body.clear_key,
  };
}

/** The unified assistant config snapshot as `readAssistantConfig` and provider/model writes answer it. */
export interface AssistantConfig<P, M, H> {
  revision: number;
  providers: P[];
  models: M[];
  harness: H;
}

export type ProviderType = 'openai_compatible' | 'gemini';
export type OpenAiThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type GeminiThinkingLevel = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';
export type ThinkingLevel = OpenAiThinkingLevel | GeminiThinkingLevel;
export type ModelStatus =
  'ready' | 'model_disabled' | 'provider_disabled' | 'key_missing' | 'key_unavailable' | 'model_deleted';

export const PROVIDER_TYPE_OPTIONS: { value: ProviderType; label: string }[] = [
  { value: 'openai_compatible', label: 'OpenAI 兼容' },
  { value: 'gemini', label: 'Gemini 原生 API' },
];

export const OPENAI_THINKING_OPTIONS: { value: OpenAiThinkingLevel; label: string }[] = [
  { value: 'off', label: '关闭' },
  { value: 'minimal', label: '极低（minimal）' },
  { value: 'low', label: '低（low）' },
  { value: 'medium', label: '中（medium）' },
  { value: 'high', label: '高（high）' },
  { value: 'xhigh', label: '超高（xhigh）' },
  { value: 'max', label: '最高（max）' },
];

export const GEMINI_THINKING_OPTIONS: { value: GeminiThinkingLevel; label: string }[] = [
  { value: 'minimal', label: '最低（minimal）' },
  { value: 'low', label: '低（low）' },
  { value: 'medium', label: '中（medium）' },
  { value: 'high', label: '高（high）' },
  { value: 'xhigh', label: '超高（xhigh）' },
];

export const MAX_OUTPUT_K = 512;
export const TOKENS_PER_K = 1024;
export const MAX_TIMEOUT_SECONDS = 180;
export const SYSTEM_PROMPT_MAX_CHARS = 12_000;
export const GATEWAY = 'https://ai.picpony.top:10443/v1';

const MODEL_STATUS_SET = new Set<ModelStatus>([
  'ready',
  'model_disabled',
  'provider_disabled',
  'key_missing',
  'key_unavailable',
  'model_deleted',
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DISALLOWED_PROMPT_CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/;

export function normalizeProviderType(raw: unknown): ProviderType {
  return raw === 'gemini' ? 'gemini' : 'openai_compatible';
}

export function normalizeModelStatus(raw: unknown): ModelStatus {
  return typeof raw === 'string' && MODEL_STATUS_SET.has(raw as ModelStatus) ? (raw as ModelStatus) : 'model_disabled';
}

export function modelStatusBadge(status: ModelStatus): {
  tone: 'success' | 'neutral' | 'warning' | 'error';
  label: string;
} {
  switch (status) {
    case 'ready':
      return { tone: 'success', label: '已启用' };
    case 'model_disabled':
      return { tone: 'neutral', label: '已停用' };
    case 'provider_disabled':
      return { tone: 'warning', label: '供应商已停用' };
    case 'key_missing':
      return { tone: 'warning', label: '供应商未配密钥' };
    case 'key_unavailable':
      return { tone: 'error', label: '密钥不可用' };
    case 'model_deleted':
      return { tone: 'warning', label: '模型已删除' };
  }
}

export function thinkingOptionsFor(providerType: ProviderType): { value: ThinkingLevel; label: string }[] {
  return providerType === 'gemini' ? GEMINI_THINKING_OPTIONS : OPENAI_THINKING_OPTIONS;
}

export function normalizeThinking(providerType: ProviderType, raw: unknown): ThinkingLevel {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  const canonical = s === 'minimum' ? 'minimal' : s;
  const options = thinkingOptionsFor(providerType);
  if (options.some((o) => o.value === canonical)) return canonical as ThinkingLevel;
  if (providerType === 'gemini') {
    if (canonical === 'max') return 'xhigh';
    return 'minimal';
  }
  return 'off';
}

export function coerceThinkingForProvider(providerType: ProviderType, current: unknown): ThinkingLevel {
  return normalizeThinking(providerType, current);
}

export function thinkingSummary(providerType: ProviderType, level: ThinkingLevel): string {
  const option = thinkingOptionsFor(providerType).find((o) => o.value === level);
  return option ? option.label.replace(/（.*）$/, '') : level;
}

export function validateModelName(providerType: ProviderType, model: string): string | null {
  const trimmed = model.trim();
  if (!trimmed) return null;
  if (Array.from(trimmed).length > 160) return '模型名称最多 160 个字符';
  if (/[\x00-\x1f\x7f-\x9f]/.test(trimmed)) return '模型名称包含无效字符';
  if (providerType === 'gemini' && (!/^[A-Za-z0-9._-]+$/.test(trimmed) || trimmed.includes('..'))) {
    return 'Gemini 模型名称只能包含字母、数字、点、短横线或下划线';
  }
  return null;
}

/** Layer 1: one vendor connection's form (`assistant_providers::Fields`), plus key write/clear. */
export interface ProviderDraft {
  name: string;
  provider_type: ProviderType;
  base_url: string;
  enabled: boolean;
  api_key: string;
  clear_key: boolean;
}

export function providerFieldsFor(options?: { lockType?: boolean; showClearKey?: boolean }): FieldSpec[] {
  const lockType = options?.lockType === true;
  const showClearKey = options?.showClearKey !== false;
  const fields: FieldSpec[] = [
    { key: 'name', label: '供应商名称', max: 80 },
    {
      key: 'provider_type',
      label: '接口协议',
      options: PROVIDER_TYPE_OPTIONS,
      disabled: lockType,
      helper: lockType ? '该供应商下已有模型配置，需先删除或改绑模型后才可更改接口协议' : undefined,
    },
    {
      key: 'base_url',
      label: '服务地址',
      kind: 'url',
      max: 2048,
      helper: '须以 https:// 开头；修改地址时需重新填写或清除已保存密钥',
    },
    {
      key: 'api_key',
      label: 'API Key',
      kind: 'password',
      optional: true,
      max: 400,
      helper: '留空保留现有密钥',
    },
    {
      key: 'enabled',
      label: '启用此供应商',
      kind: 'boolean',
      helper: '启用前须已保存密钥；停用后其下所有模型将不可用',
    },
  ];
  if (showClearKey) {
    fields.push({ key: 'clear_key', label: '清除已保存的密钥', kind: 'boolean' });
  }
  return fields;
}

export function providerValues(source: Omit<ProviderDraft, 'api_key' | 'clear_key'> | null): Values {
  const p = source ?? {
    name: '',
    provider_type: 'openai_compatible' as ProviderType,
    base_url: '',
    enabled: false,
  };
  return {
    name: p.name,
    provider_type: normalizeProviderType(p.provider_type),
    base_url: p.base_url,
    enabled: p.enabled,
    api_key: '',
    clear_key: false,
  };
}

export function providerPayload(values: Values): ProviderDraft {
  const normalizedValues: Values = {
    ...values,
    provider_type: normalizeProviderType(values.provider_type),
    clear_key: values.clear_key === true,
  };
  const body = fieldsPayload(providerFieldsFor({ showClearKey: true }), normalizedValues);
  const problems: Record<string, string> = {};
  if (text(body.base_url) && !text(body.base_url).toLowerCase().startsWith('https://')) {
    problems.base_url = '请填写 HTTPS 地址';
  }
  if (body.clear_key && body.api_key) {
    problems.api_key = '清除密钥时请先清空新密钥';
  }
  if (Object.keys(problems).length) throw new FormProblem(problems);
  return {
    name: text(body.name),
    provider_type: normalizeProviderType(body.provider_type),
    base_url: text(body.base_url),
    enabled: body.enabled === true,
    api_key: text(body.api_key),
    clear_key: body.clear_key === true,
  };
}

/** Layer 2: one model configuration bound to a parent provider (`assistant_models::Fields`). */
export interface ModelProviderChoice {
  id: string;
  name: string;
  provider_type: ProviderType;
  enabled: boolean;
  has_key: boolean;
  key_available: boolean;
}

export interface ModelDraft {
  provider_id: string;
  name: string;
  model: string;
  timeout_ms: number;
  max_tokens: number;
  thinking: ThinkingLevel;
  enabled: boolean;
}

export function modelProviderOptionLabel(provider: ModelProviderChoice): string {
  const typeLabel = provider.provider_type === 'gemini' ? 'Gemini' : 'OpenAI';
  const notes = [typeLabel];
  if (!provider.enabled) notes.push('已停用');
  else if (!provider.has_key) notes.push('未配密钥');
  else if (!provider.key_available) notes.push('密钥不可用');
  return `${provider.name}（${notes.join(' · ')}）`;
}

function modelValidationFields(providerType: ProviderType, providers?: readonly ModelProviderChoice[]): FieldSpec[] {
  return [
    { key: 'name', label: '配置名称', max: 80 },
    providers
      ? {
          key: 'provider_id',
          label: '所属供应商',
          options: providers.map((p) => ({ value: p.id, label: modelProviderOptionLabel(p) })),
        }
      : { key: 'provider_id', label: '所属供应商' },
    { key: 'model', label: '模型名称', max: 160 },
    { key: 'thinking', label: '思考等级', options: thinkingOptionsFor(providerType) },
    { key: 'max_tokens_k', label: '最大输出长度（K）', kind: 'number', min: 1, max: MAX_OUTPUT_K },
    { key: 'timeout_seconds', label: '请求超时（秒）', kind: 'number', min: 1, max: MAX_TIMEOUT_SECONDS },
    { key: 'enabled', label: '启用此模型', kind: 'boolean' },
  ];
}

export function modelValues(
  source: ModelDraft | null,
  fallbackProviderId = '',
  providerType: ProviderType = 'openai_compatible',
): Values {
  const m = source ?? {
    provider_id: fallbackProviderId,
    name: '',
    model: '',
    timeout_ms: 30_000,
    max_tokens: 8 * TOKENS_PER_K,
    thinking: (providerType === 'gemini' ? 'minimal' : 'off') as ThinkingLevel,
    enabled: false,
  };
  const timeoutSeconds = Math.max(1, Math.min(MAX_TIMEOUT_SECONDS, Math.round(m.timeout_ms / 1000)));
  const maxTokensK = Math.max(1, Math.min(MAX_OUTPUT_K, Math.round(m.max_tokens / TOKENS_PER_K)));
  return {
    provider_id: m.provider_id,
    name: m.name,
    model: m.model,
    timeout_seconds: String(timeoutSeconds),
    max_tokens_k: String(maxTokensK),
    thinking: normalizeThinking(providerType, m.thinking),
    enabled: m.enabled === true,
  };
}

export function modelPayload(
  values: Values,
  providers?: readonly ModelProviderChoice[],
  explicitProviderType?: ProviderType,
): ModelDraft {
  const providerId = typeof values.provider_id === 'string' ? values.provider_id.trim() : '';
  const parent = providers?.find((p) => p.id === providerId);
  const providerType = parent ? parent.provider_type : normalizeProviderType(explicitProviderType);
  const rawThinking = typeof values.thinking === 'string' ? values.thinking.trim().toLowerCase() : values.thinking;
  const normalizedValues: Values = {
    ...values,
    provider_id: providerId,
    thinking: rawThinking === 'minimum' ? 'minimal' : rawThinking,
  };
  const body = fieldsPayload(modelValidationFields(providerType, providers), normalizedValues);
  const problems: Record<string, string> = {};
  if (!providers && !UUID_RE.test(text(body.provider_id))) {
    problems.provider_id = '请选择所属供应商';
  }
  const model = text(body.model);
  const modelProblem = validateModelName(providerType, model);
  if (modelProblem) problems.model = modelProblem;
  if (Object.keys(problems).length) throw new FormProblem(problems);
  return {
    provider_id: text(body.provider_id),
    name: text(body.name),
    model,
    timeout_ms: Number(body.timeout_seconds) * 1000,
    max_tokens: Number(body.max_tokens_k) * TOKENS_PER_K,
    thinking: normalizeThinking(providerType, body.thinking),
    enabled: body.enabled === true,
  };
}

/** Both compaction and auto-tagging bind a model independently of chat routing. */
export type BoundModelStatus = ModelStatus | 'not_configured';

export interface ModelChoice {
  id: string;
  name: string;
  model: string;
  provider_name: string;
  status: ModelStatus;
  ready: boolean;
}

export interface ChatRouting {
  primary_model_id: string | null;
  fallback_model_ids: string[];
}

interface RoutedModel extends ModelChoice {
  chat_enabled: boolean;
  is_primary: boolean;
  fallback_rank: number;
}

/** Include unavailable bindings so viewing or editing a route never silently drops them. */
export function chatRoutingFor(models: readonly RoutedModel[]): ChatRouting {
  const routed = models.filter((model) => model.chat_enabled);
  return {
    primary_model_id: routed.find((model) => model.is_primary)?.id ?? null,
    fallback_model_ids: routed
      .filter((model) => !model.is_primary)
      .sort((a, b) => a.fallback_rank - b.fallback_rank)
      .map((model) => model.id),
  };
}

export function readyModel(model: ModelChoice): boolean {
  return model.ready && model.status === 'ready';
}

/** Promotion swaps slots so switching back restores the exact order. Never demote an unusable primary into the queue. */
export function selectChatPrimary(route: ChatRouting, id: string | null, models: readonly ModelChoice[]): ChatRouting {
  if (id === null) return { primary_model_id: null, fallback_model_ids: [] };
  const fallbacks = [...route.fallback_model_ids];
  const slot = fallbacks.indexOf(id);
  if (slot >= 0) {
    const previous = models.find((model) => model.id === route.primary_model_id);
    if (previous && readyModel(previous)) fallbacks[slot] = previous.id;
    else fallbacks.splice(slot, 1);
  }
  return { primary_model_id: id, fallback_model_ids: fallbacks };
}

export function moveFallback(route: ChatRouting, index: number, delta: -1 | 1): ChatRouting {
  const next = index + delta;
  const ids = [...route.fallback_model_ids];
  if (!ids[index] || !ids[next]) return route;
  [ids[index], ids[next]] = [ids[next], ids[index]];
  return { ...route, fallback_model_ids: ids };
}

export function chatRoutingProblem(route: ChatRouting, models: readonly ModelChoice[]): string | null {
  const { primary_model_id: primary, fallback_model_ids: fallbacks } = route;
  if (primary === null) return fallbacks.length ? '请先选择主模型，再添加备选模型' : null;
  const ids = [primary, ...fallbacks];
  if (new Set(ids).size !== ids.length) return '主模型与备选模型不能重复';
  const available = new Set(models.filter(readyModel).map((model) => model.id));
  if (!available.has(primary)) return '主模型不可用，请更换主模型或暂停对话路由';
  return fallbacks.some((id) => !available.has(id)) ? '请移除未就绪的备选模型，或先在供应商与模型中恢复其配置' : null;
}

export function autoTagProblem(id: string | null, models: readonly ModelChoice[]): string | null {
  return id === null || models.some((model) => model.id === id && readyModel(model))
    ? null
    : '请选择已就绪的模型或关闭自动打标';
}

export interface HarnessConfigDraft {
  system_prompt: string;
  model_rounds_per_run: number;
  image_retain_turns: number;
  context_max_turns: number | null;
  context_max_tokens: number | null;
  compaction_model_id: string | null;
}

export const MODEL_ROUNDS_MIN = 1;
export const MODEL_ROUNDS_MAX = 20;
export const IMAGE_RETAIN_TURNS_MIN = 0;
export const IMAGE_RETAIN_TURNS_MAX = 50;
export const IMAGE_RETAIN_TURNS_DEFAULT = 3;
export const CONTEXT_MAX_TURNS_MIN = 2;
export const CONTEXT_MAX_TURNS_MAX = 200;
export const CONTEXT_MAX_TOKENS_MIN = 2_000;
export const CONTEXT_MAX_TOKENS_MAX = 500_000;

export function normalizeBoundModelStatus(raw: unknown): BoundModelStatus {
  return typeof raw === 'string' && MODEL_STATUS_SET.has(raw as ModelStatus) ? (raw as ModelStatus) : 'not_configured';
}

/** Confirmations identify a configuration by provider and name. Use the whole snapshot,
 * not the ready subset or queue position, so a duplicate keeps its ID across views. */
export function duplicateModelNames(models: readonly ModelChoice[]): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  for (const choice of models) {
    const peers = models.filter(
      (m) => m.id !== choice.id && m.provider_name === choice.provider_name && m.name === choice.name,
    );
    if (!peers.length) continue;
    const suffix = choice.id.slice(-8);
    const tag = peers.some((m) => m.id.endsWith(suffix)) ? choice.id : suffix;
    names.set(choice.id, `#${tag} ${choice.name}`);
  }
  return names;
}

export function modelOptionLabel(choice: ModelChoice, name = choice.name): string {
  const label = [choice.provider_name, name, choice.model].filter(Boolean).join(' · ');
  return choice.ready ? label : `${label}（${modelStatusBadge(choice.status).label}）`;
}

export function modelOption(choice: ModelChoice, name = choice.name) {
  return { value: choice.id, label: modelOptionLabel(choice, name), shortLabel: choice.ready ? name : undefined };
}

export function compactionStatusSummary(
  status: BoundModelStatus,
  modelName?: string | null,
  modelIdName?: string | null,
  providerName?: string | null,
): { tone: 'neutral' | 'warning'; text: string } {
  switch (status) {
    case 'ready': {
      const base = modelName ? (modelIdName ? `${modelName} · ${modelIdName}` : modelName) : '已选模型';
      const target = providerName ? `${base}（${providerName}）` : base;
      return { tone: 'neutral', text: `当前压缩模型已就绪：${target}。` };
    }
    case 'not_configured':
      return { tone: 'neutral', text: '当前未指定上下文压缩模型，上下文压缩处于关闭状态。' };
    case 'model_deleted':
      return { tone: 'warning', text: '原上下文压缩模型已被删除，请重新选择模型或切换为未指定。' };
    case 'model_disabled':
      return { tone: 'warning', text: '所选上下文压缩模型当前已停用，触发压缩时将重试并失败，不会回退到其他模型。' };
    case 'provider_disabled':
      return {
        tone: 'warning',
        text: '所选上下文压缩模型所属供应商当前已停用，触发压缩时将重试并失败，不会回退到其他模型。',
      };
    case 'key_missing':
      return { tone: 'warning', text: '所选上下文压缩模型所属供应商尚未保存密钥，触发压缩时将重试并失败。' };
    case 'key_unavailable':
      return { tone: 'warning', text: '所选上下文压缩模型所属供应商的密钥无法解密，请重新填写并保存密钥。' };
  }
}

const HARNESS_BASE_FIELDS: readonly FieldSpec[] = [
  {
    key: 'system_prompt',
    label: '全局角色提示词',
    kind: 'textarea',
    optional: true,
    max: SYSTEM_PROMPT_MAX_CHARS,
    helper: '统一应用于所有对话模型；留空则仅使用系统内置指令',
  },
  {
    key: 'model_rounds_per_run',
    label: '单次最大工具轮数',
    kind: 'number',
    min: MODEL_ROUNDS_MIN,
    max: MODEL_ROUNDS_MAX,
    helper: `${MODEL_ROUNDS_MIN}～${MODEL_ROUNDS_MAX} 轮；每次对话允许连续调用工具的上限`,
  },
  {
    key: 'image_retain_turns',
    label: '图片保留轮数',
    kind: 'number',
    min: IMAGE_RETAIN_TURNS_MIN,
    max: IMAGE_RETAIN_TURNS_MAX,
    helper: '0 仅当前轮结束后自动清理；填 N 则保留最近 N 轮未压缩对话原图，超出轮数或触发压缩时自动从 R2 清理',
  },
  {
    key: 'context_max_turns',
    label: '触发压缩最大轮数',
    kind: 'number',
    min: CONTEXT_MAX_TURNS_MIN,
    max: CONTEXT_MAX_TURNS_MAX,
    optional: true,
    helper: `${CONTEXT_MAX_TURNS_MIN}～${CONTEXT_MAX_TURNS_MAX} 轮，留空表示不按轮数触发`,
  },
  {
    key: 'context_max_tokens',
    label: '触发压缩最大 Token 数',
    kind: 'number',
    min: CONTEXT_MAX_TOKENS_MIN,
    max: CONTEXT_MAX_TOKENS_MAX,
    optional: true,
    helper: `${CONTEXT_MAX_TOKENS_MIN}～${CONTEXT_MAX_TOKENS_MAX} Token，留空表示不按 Token 数触发`,
  },
];

export function harnessFieldsFor(models: readonly ModelChoice[], currentCompactionId?: string | null): FieldSpec[] {
  const names = duplicateModelNames(models);
  const options: NonNullable<FieldSpec['options']> = [
    { value: '', label: '未指定（关闭上下文压缩）' },
    ...models.map((m) => modelOption(m, names.get(m.id))),
  ];
  const currentId = typeof currentCompactionId === 'string' ? currentCompactionId.trim() : '';
  if (currentId && !models.some((m) => m.id === currentId)) {
    options.push({ value: currentId, label: '已删除的模型配置（请重新选择）' });
  }
  return [
    ...HARNESS_BASE_FIELDS,
    {
      key: 'compaction_model_id',
      label: '上下文压缩模型',
      optional: true,
      options,
      helper: '达到任一上限时仅使用此模型压缩上下文（可用专用非对话模型）',
    },
  ];
}

export function harnessValues(source: HarnessConfigDraft): Values {
  return {
    system_prompt: source.system_prompt,
    model_rounds_per_run: String(source.model_rounds_per_run),
    image_retain_turns: String(source.image_retain_turns),
    context_max_turns: source.context_max_turns == null ? '' : String(source.context_max_turns),
    context_max_tokens: source.context_max_tokens == null ? '' : String(source.context_max_tokens),
    compaction_model_id: source.compaction_model_id ?? '',
  };
}

export function harnessPayload(values: Values, models?: readonly ModelChoice[]): HarnessConfigDraft {
  const rawCompactionId = typeof values.compaction_model_id === 'string' ? values.compaction_model_id.trim() : '';
  const fields: readonly FieldSpec[] = models
    ? harnessFieldsFor(models, rawCompactionId)
    : [...HARNESS_BASE_FIELDS, { key: 'compaction_model_id', label: '上下文压缩模型', optional: true }];
  const body = fieldsPayload(fields, { system_prompt: '', ...values });
  const problems: Record<string, string> = {};
  const systemPrompt = text(body.system_prompt);
  if (DISALLOWED_PROMPT_CONTROL_RE.test(systemPrompt)) {
    problems.system_prompt = '全局角色提示词包含无效字符';
  }
  const maxTurns = body.context_max_turns === null ? null : Number(body.context_max_turns);
  const maxTokens = body.context_max_tokens === null ? null : Number(body.context_max_tokens);
  if (maxTurns === null && maxTokens === null) {
    problems.context_max_turns = '触发压缩最大轮数与最大 Token 数至少填写一项';
    problems.context_max_tokens = '触发压缩最大轮数与最大 Token 数至少填写一项';
  }
  const compactionRaw = text(body.compaction_model_id).trim();
  let compactionModelId: string | null = null;
  if (compactionRaw) {
    if (models) {
      const selected = models.find((m) => m.id === compactionRaw);
      if (!selected) {
        problems.compaction_model_id = '所选压缩模型已删除，请重新选择或切换为未指定';
      } else if (!selected.ready) {
        problems.compaction_model_id = `所选模型尚未就绪（${modelStatusBadge(selected.status).label}），请先启用模型与供应商并配置密钥`;
      } else {
        compactionModelId = compactionRaw;
      }
    } else if (!UUID_RE.test(compactionRaw)) {
      problems.compaction_model_id = '请选择有效的上下文压缩模型';
    } else {
      compactionModelId = compactionRaw;
    }
  }
  if (Object.keys(problems).length) throw new FormProblem(problems);
  return {
    system_prompt: systemPrompt,
    model_rounds_per_run: Number(body.model_rounds_per_run),
    image_retain_turns: Number(body.image_retain_turns),
    context_max_turns: maxTurns,
    context_max_tokens: maxTokens,
    compaction_model_id: compactionModelId,
  };
}

/** Layer 4: Cloudflare R2 object storage for retained multimodal chat attachments. */
export type StorageStatus = 'ready' | 'disabled' | 'incomplete' | 'secret_unavailable';

export interface StorageConfigDraft {
  enabled: boolean;
  endpoint: string;
  bucket: string;
  public_base_url: string;
  key_prefix: string;
  access_key_id: string;
  secret_access_key: string;
  clear_secret: boolean;
}

export const STORAGE_ENDPOINT_MAX = 512;
export const STORAGE_BUCKET_MAX = 128;
export const STORAGE_PUBLIC_URL_MAX = 512;
export const STORAGE_KEY_PREFIX_MAX = 64;
export const STORAGE_ACCESS_KEY_MAX = 128;
export const STORAGE_SECRET_KEY_MAX = 400;

const STORAGE_STATUS_SET = new Set<StorageStatus>(['ready', 'disabled', 'incomplete', 'secret_unavailable']);

export function normalizeStorageStatus(raw: unknown): StorageStatus {
  return typeof raw === 'string' && STORAGE_STATUS_SET.has(raw as StorageStatus) ? (raw as StorageStatus) : 'disabled';
}

export function storageStatusBadge(status: StorageStatus): {
  tone: 'success' | 'neutral' | 'warning' | 'error';
  label: string;
} {
  switch (status) {
    case 'ready':
      return { tone: 'success', label: '已就绪' };
    case 'disabled':
      return { tone: 'neutral', label: '未启用' };
    case 'incomplete':
      return { tone: 'warning', label: '配置不完整' };
    case 'secret_unavailable':
      return { tone: 'error', label: '密钥不可用' };
  }
}

export function storageStatusSummary(
  status: StorageStatus,
  options?: { hasSecret?: boolean; secretHint?: string | null },
): { tone: 'neutral' | 'warning'; text: string } {
  const secretLabel = options?.hasSecret
    ? options.secretHint
      ? `已保存 Secret Access Key（${options.secretHint}）`
      : '已保存 Secret Access Key'
    : '尚未保存 Secret Access Key';
  switch (status) {
    case 'ready':
      return {
        tone: 'neutral',
        text: `图片对象存储已就绪（${secretLabel}，留空即可保留）。刷新页面后将通过自定义域名展示保留轮数内的图片原图。`,
      };
    case 'disabled':
      return {
        tone: 'neutral',
        text: `当前未启用图片对象存储（${secretLabel}）。对话图片仅在当前浏览器会话中临时预览，不上传至 R2。`,
      };
    case 'incomplete':
      return {
        tone: 'warning',
        text: `图片对象存储配置尚不完整（${secretLabel}），请补全 Endpoint、存储桶、自定义公开域名及访问密钥后再启用。`,
      };
    case 'secret_unavailable':
      return {
        tone: 'warning',
        text: '已保存的 Secret Access Key 当前无法解密，请重新填写并保存密钥后再启用或测试连接。',
      };
  }
}

function httpsUrlWithoutQuery(value: string): boolean {
  if (!webUrl(value)) return false;
  const u = new URL(value);
  return u.protocol === 'https:' && !u.search;
}

export function storageFieldsFor(options?: { showClearSecret?: boolean }): FieldSpec[] {
  const showClearSecret = options?.showClearSecret === true;
  const fields: FieldSpec[] = [
    {
      key: 'enabled',
      label: '启用 Cloudflare R2 图片存储',
      kind: 'boolean',
      helper: '开启后聊天图片上传至 R2 并通过自定义域名展示，超出保留轮数或触发压缩后自动清理',
    },
    {
      key: 'endpoint',
      label: 'S3 API Endpoint',
      kind: 'url',
      optional: true,
      max: STORAGE_ENDPOINT_MAX,
      helper: '须以 https:// 开头；修改地址时需重新填写或清除已保存密钥',
    },
    {
      key: 'public_base_url',
      label: '自定义公开访问域名',
      kind: 'url',
      optional: true,
      max: STORAGE_PUBLIC_URL_MAX,
      helper: '绑定到该存储桶的 HTTPS 公开访问地址，不含查询参数',
    },
    {
      key: 'bucket',
      label: '存储桶名称（Bucket）',
      optional: true,
      max: STORAGE_BUCKET_MAX,
      helper: 'R2 存储桶名称',
    },
    {
      key: 'key_prefix',
      label: '对象路径前缀',
      optional: true,
      max: STORAGE_KEY_PREFIX_MAX,
      helper: '默认 assistant；仅支持字母、数字、点、短横线、下划线与单斜杠',
    },
    {
      key: 'access_key_id',
      label: 'Access Key ID',
      optional: true,
      max: STORAGE_ACCESS_KEY_MAX,
      helper: 'R2 API 令牌的 Access Key ID',
    },
    {
      key: 'secret_access_key',
      label: 'Secret Access Key',
      kind: 'password',
      optional: true,
      max: STORAGE_SECRET_KEY_MAX,
      helper: '留空保留已保存的密钥',
    },
  ];
  if (showClearSecret) {
    fields.push({ key: 'clear_secret', label: '清除已保存的密钥', kind: 'boolean' });
  }
  return fields;
}

export function storageValues(source: Omit<StorageConfigDraft, 'secret_access_key' | 'clear_secret'> | null): Values {
  const s = source ?? {
    enabled: false,
    endpoint: '',
    bucket: '',
    public_base_url: '',
    key_prefix: 'assistant',
    access_key_id: '',
  };
  return {
    enabled: s.enabled === true,
    endpoint: s.endpoint,
    bucket: s.bucket,
    public_base_url: s.public_base_url,
    key_prefix: s.key_prefix,
    access_key_id: s.access_key_id,
    secret_access_key: '',
    clear_secret: false,
  };
}

export function storagePayload(values: Values): StorageConfigDraft {
  const normalizedValues: Values = {
    enabled: values.enabled === true,
    endpoint: typeof values.endpoint === 'string' ? values.endpoint : '',
    bucket: typeof values.bucket === 'string' ? values.bucket : '',
    public_base_url: typeof values.public_base_url === 'string' ? values.public_base_url : '',
    key_prefix: typeof values.key_prefix === 'string' ? values.key_prefix : '',
    access_key_id: typeof values.access_key_id === 'string' ? values.access_key_id : '',
    secret_access_key: typeof values.secret_access_key === 'string' ? values.secret_access_key : '',
    clear_secret: values.clear_secret === true,
  };
  const body = fieldsPayload(storageFieldsFor({ showClearSecret: true }), normalizedValues);
  const problems: Record<string, string> = {};
  const enabled = body.enabled === true;
  const endpoint = text(body.endpoint);
  const bucket = text(body.bucket);
  const publicBaseUrl = text(body.public_base_url);
  const keyPrefix = text(body.key_prefix);
  const accessKeyId = text(body.access_key_id);
  const secretAccessKey = text(body.secret_access_key);
  const clearSecret = body.clear_secret === true;

  if (enabled && !endpoint) {
    problems.endpoint = '启用对象存储时请填写 S3 API Endpoint';
  } else if (endpoint && !httpsUrlWithoutQuery(endpoint)) {
    problems.endpoint = '请填写有效的 HTTPS Endpoint 地址，不含查询参数、账号或片段';
  }

  if (enabled && !publicBaseUrl) {
    problems.public_base_url = '启用对象存储时请填写自定义公开访问域名';
  } else if (publicBaseUrl && !httpsUrlWithoutQuery(publicBaseUrl)) {
    problems.public_base_url = '请填写有效的 HTTPS 公开访问域名，不含查询参数、账号或片段';
  }

  if (enabled && !bucket) {
    problems.bucket = '启用对象存储时请填写存储桶名称';
  } else if (
    bucket &&
    (!/^[a-z0-9._-]+$/.test(bucket) ||
      bucket.startsWith('.') ||
      bucket.endsWith('.') ||
      bucket.startsWith('-') ||
      bucket.endsWith('-') ||
      bucket.includes('..'))
  ) {
    problems.bucket = '存储桶名称须为小写字母、数字、点、短横线或下划线（不能以点或短横线开头结尾）';
  }

  if (
    keyPrefix &&
    (!/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(keyPrefix) ||
      keyPrefix.split('/').some((segment) => segment === '.' || segment === '..'))
  ) {
    problems.key_prefix = '对象路径前缀仅支持字母、数字、点、短横线、下划线与单斜杠（不含首尾斜杠或 ..）';
  }

  if (enabled && !accessKeyId) {
    problems.access_key_id = '启用对象存储时请填写 Access Key ID';
  } else if (accessKeyId && !/^[A-Za-z0-9_-]+$/.test(accessKeyId)) {
    problems.access_key_id = 'Access Key ID 仅支持字母、数字、下划线或短横线';
  }

  if (secretAccessKey && !/^[\x21-\x7e]+$/.test(secretAccessKey)) {
    problems.secret_access_key = 'Secret Access Key 包含无效字符';
  }
  if (clearSecret && secretAccessKey) {
    problems.secret_access_key = '清除密钥时请先清空新密钥';
  }
  if (enabled && clearSecret) {
    problems.clear_secret = '启用对象存储时不能同时清除已保存的密钥';
  }

  if (Object.keys(problems).length) throw new FormProblem(problems);
  return {
    enabled,
    endpoint,
    bucket,
    public_base_url: publicBaseUrl,
    key_prefix: keyPrefix,
    access_key_id: accessKeyId,
    secret_access_key: secretAccessKey,
    clear_secret: clearSecret,
  };
}

/** Form inputs use the same decimal GB as the monthly ledger, never binary GiB. */
export const MEDIA_GB = 1_000_000_000;

export type TrafficMethod = 'relay' | typeof REMOTE_RELAY_METHOD;

/** The local ledger keys the editor. Bind remote edits to their own month and version so a
 * refresh of that ledger never resets the other fields or rebases an old adjustment. */
export function trafficFields(method: TrafficMethod, meter: MediaTraffic) {
  if (method === 'relay') return { adjust: 'adjust_traffic', limit: 'limit_gb', used: 'used_gb', token: true };
  return {
    adjust: 'remote_adjust_traffic',
    limit: 'remote_limit_gb',
    used: 'remote_used_gb',
    token: `${meter.version}:${meter.untilMs}`,
  };
}

export function mediaControlPatch(media: MediaControl, values: Values): MediaControlPatch {
  const method = values.force_media_acceleration ? values.media_method : null;
  if (method !== null && method !== 'user' && !isMediaMethod(method))
    throw new FormProblem({ media_method: '请选择媒体加速线路' });
  const errors: Record<string, string> = {};
  function amount(key: string, fallback?: number) {
    const raw = text(values[key]).trim();
    if (!raw && fallback !== undefined) return fallback;
    const bytes = Math.round(Number(raw) * MEDIA_GB);
    if (!/^\d+(?:\.\d{1,9})?$/.test(raw) || bytes > MAX_MEDIA_BYTES)
      errors[key] = '请输入 0 至 1000 之间的数值，最多 9 位小数';
    return bytes;
  }
  function adjustment(line: TrafficMethod, meter: MediaTraffic): MediaTrafficPatch {
    const keys = trafficFields(line, meter);
    const change: MediaTrafficPatch = { version: meter.version, untilMs: meter.untilMs };
    if (values[keys.adjust] !== keys.token) return change;
    const limit = amount(keys.limit);
    const used = amount(keys.used, meter.usedBytes);
    if (limit !== meter.limitBytes) change.limitBytes = limit;
    if (used !== meter.usedBytes) change.usage = { from: meter.usedBytes, to: used };
    return change;
  }
  const patch: MediaControlPatch = {
    method: method === 'user' ? null : method,
    ...adjustment('relay', media),
  };
  if (REMOTE_RELAY_ORIGIN && media.taiwan) {
    const remote = adjustment(REMOTE_RELAY_METHOD, media.taiwan);
    if (remote.limitBytes !== undefined || remote.usage) patch.taiwan = remote;
  }
  if (Object.keys(errors).length) throw new FormProblem(errors);
  return patch;
}

export function routePayload(values: Values): Row {
  const body = fieldsPayload(apiRouteFields, { force_media_acceleration: false, ...values });
  const urls = text(body.third_party_urls)
    .split(/[\s,，]+/)
    .filter(Boolean);
  if (
    (body.policy === 'third_party' && !urls.length) ||
    urls.some((u) => !webUrl(u, true) || !u.startsWith('https://') || /[?#]/.test(u))
  )
    throw new FormProblem({
      third_party_urls: '请填写有效的 HTTPS 第三方站点地址，不含路径、账号或查询参数',
    });
  // The confirmation must list exactly the origins the relay policy can keep, in order.
  const origins = new Set(urls.map((url) => new URL(url).origin));
  if (origins.size > 10) throw new FormProblem({ third_party_urls: '最多可设置 10 个第三方站点地址' });
  body.third_party_urls = [...origins].join('\n');
  if (body.policy !== 'third_party') body.third_party_pass_api_key = false;
  return body;
}

export function cloudPayload(values: Values): Row {
  const body = fieldsPayload(cloudFields, values);
  if (body.semantic_cloud_clear_key && body.semantic_cloud_api_key)
    throw new FormProblem({ semantic_cloud_api_key: '清除密钥时请先清空新密钥' });
  if (!text(body.semantic_cloud_base_url).toLowerCase().startsWith('https://'))
    throw new FormProblem({ semantic_cloud_base_url: '云端服务地址须以 https:// 开头' });
  return body;
}
/** An announcement's body is Markdown, sent as the editor wrote it: every reader renders and sanitises it (`AnnouncementBody`). */
export function announcementPayload(values: Values): {
  version: string;
  title: string;
  content: string;
} {
  const p = fieldsPayload(
    [
      { key: 'version', label: '版本' },
      { key: 'title', label: '标题' },
      { key: 'content', label: '公告正文' },
    ],
    values,
  );
  return {
    version: text(p.version),
    title: text(p.title),
    content: text(p.content),
  };
}

export interface RateRule {
  action: string;
  label: string;
  max: string;
  window: string;
  key_type: string;
}
export function ratePayload(rules: RateRule[]): Row {
  const result: Row = Object.create(null);
  if (!rules.length) throw new FormProblem({ rules: '没有可保存的频率规则' });
  const errors: Record<string, string> = {};
  for (const r of rules) {
    const max = integer(r.max, 1, 10000),
      window = integer(r.window, 1, 86400);
    if (!r.action) throw new FormProblem({ rules: '规则缺少接口名称，请刷新后重试' });
    if (!max) errors[`${r.action}:max`] = `「${r.label}」最多次数请输入 1～10000 的整数`;
    if (!window) errors[`${r.action}:window`] = `「${r.label}」时间窗口请输入 1～86400 秒的整数`;
    if (!['ip', 'user'].includes(r.key_type)) errors[`${r.action}:key_type`] = `请选择「${r.label}」的计数对象`;
    result[r.action] = { max, window, key_type: r.key_type };
  }
  if (Object.keys(errors).length) throw new FormProblem(errors);
  return { rules: result };
}

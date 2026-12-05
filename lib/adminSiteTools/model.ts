import { ApiError } from '@/lib/api/errors';

export type Row = Record<string, unknown>;
export type Values = Record<string, string | boolean | string[]>;
export interface FieldSpec {
  key: string;
  label: string;
  kind?: 'text' | 'textarea' | 'password' | 'boolean' | 'number' | 'url' | 'origins' | 'ips';
  min?: number;
  max?: number;
  optional?: boolean;
  helper?: string;
  options?: { value: string; label: string }[];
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
    else if (f.max && s.length > f.max) errors[f.key] = `${f.label}最多 ${f.max} 个字符`;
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
/* The policy field is 线路规则 — the original console's own word for it — under the editor's API 线路
   heading: as 全站 API 线路 the field repeated the heading directly above it (G2-016, as 搜索解析方式 did). */
export const apiRouteFields: FieldSpec[] = [
  {
    key: 'policy',
    label: '线路规则',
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
    helper: '每行一个完整的 HTTPS 站点地址',
  },
  {
    key: 'third_party_pass_api_key',
    label: '向第三方线路传递用户的 API Key',
    kind: 'boolean',
    helper: '开启后，所选第三方服务可接收到用户绑定的密钥',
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

/** The provider list as `readAssistantConfig` answers it. */
export interface AssistantConfig<P> {
  revision: number;
  providers: P[];
}

export type ProviderType = 'openai_compatible' | 'gemini';
export type OpenAiThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type GeminiThinkingLevel = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';
export type ThinkingLevel = OpenAiThinkingLevel | GeminiThinkingLevel;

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

export function normalizeProviderType(raw: unknown): ProviderType {
  return raw === 'gemini' ? 'gemini' : 'openai_compatible';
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

/** One provider's form (`assistant_providers::Fields`), and the key as a replacement or a clear. */
export interface ProviderDraft {
  name: string;
  provider_type: ProviderType;
  base_url: string;
  model: string;
  timeout_ms: number;
  max_tokens: number;
  thinking: ThinkingLevel;
  system_prompt: string;
  enabled: boolean;
  is_primary: boolean;
  fallback_rank: number;
  api_key: string;
  clear_key: boolean;
}

export function providerFieldsFor(providerType: ProviderType): FieldSpec[] {
  return [
    { key: 'name', label: '配置名称', max: 80 },
    {
      key: 'provider_type',
      label: '接口协议',
      options: PROVIDER_TYPE_OPTIONS,
    },
    {
      key: 'base_url',
      label: '模型服务地址',
      kind: 'url',
      max: 2048,
      helper: '须以 https:// 开头',
    },
    {
      key: 'model',
      label: '模型名称',
      optional: true,
      max: 160,
    },
    {
      key: 'api_key',
      label: '助手模型密钥',
      kind: 'password',
      optional: true,
      max: 400,
      helper: '留空保留现有密钥',
    },
    {
      key: 'timeout_seconds',
      label: '请求超时（秒）',
      kind: 'number',
      min: 1,
      max: MAX_TIMEOUT_SECONDS,
      helper: `1～${MAX_TIMEOUT_SECONDS} 秒`,
    },
    {
      key: 'max_tokens_k',
      label: '最大输出长度（K）',
      kind: 'number',
      min: 1,
      max: MAX_OUTPUT_K,
      helper: `1～${MAX_OUTPUT_K}K（含思考输出）`,
    },
    {
      key: 'thinking',
      label: '思考等级',
      options: thinkingOptionsFor(providerType),
    },
    {
      key: 'fallback_rank',
      label: '备用顺序',
      kind: 'number',
      min: 0,
      max: 100,
      helper: '数字越小越优先',
    },
    {
      key: 'system_prompt',
      label: '角色提示词',
      kind: 'textarea',
      optional: true,
      max: 12000,
    },
    { key: 'enabled', label: '启用此配置', kind: 'boolean', helper: '需已填模型并保存密钥' },
    { key: 'is_primary', label: '设为主模型', kind: 'boolean' },
    { key: 'clear_key', label: '清除已保存的密钥', kind: 'boolean' },
  ];
}
export const providerFields: FieldSpec[] = providerFieldsFor('openai_compatible');
export const GATEWAY = 'https://ai.picpony.top:10443/v1';

/** The form's values for a provider (or a new one), using seconds for timeout and K for max tokens. */
export function providerValues(source: Omit<ProviderDraft, 'api_key' | 'clear_key'> | null): Values {
  const p = source ?? {
    name: '',
    provider_type: 'openai_compatible' as ProviderType,
    base_url: '',
    model: '',
    timeout_ms: 30_000,
    max_tokens: 8 * TOKENS_PER_K,
    thinking: 'off' as ThinkingLevel,
    system_prompt: '',
    enabled: false,
    is_primary: false,
    fallback_rank: 0,
  };
  const providerType = normalizeProviderType(p.provider_type);
  const timeoutSeconds = Math.max(1, Math.min(MAX_TIMEOUT_SECONDS, Math.round(p.timeout_ms / 1000)));
  const maxTokensK = Math.max(1, Math.min(MAX_OUTPUT_K, Math.round(p.max_tokens / TOKENS_PER_K)));
  return {
    name: p.name,
    provider_type: providerType,
    base_url: p.base_url,
    model: p.model,
    timeout_seconds: String(timeoutSeconds),
    max_tokens_k: String(maxTokensK),
    thinking: normalizeThinking(providerType, p.thinking),
    system_prompt: p.system_prompt,
    enabled: p.enabled,
    is_primary: p.is_primary,
    fallback_rank: String(p.fallback_rank),
    api_key: '',
    clear_key: false,
  };
}

export function validateModelName(providerType: ProviderType, model: string): string | null {
  const trimmed = model.trim();
  if (!trimmed) return null;
  if (trimmed.length > 160) return '模型名称最多 160 个字符';
  if (providerType === 'gemini' && (!/^[A-Za-z0-9._-]+$/.test(trimmed) || trimmed.includes('..'))) {
    return 'Gemini 模型名称只能包含字母、数字、点、短横线或下划线';
  }
  return null;
}

export function providerPayload(values: Values): ProviderDraft {
  const providerType = normalizeProviderType(values.provider_type);
  const rawThinking = typeof values.thinking === 'string' ? values.thinking.trim().toLowerCase() : values.thinking;
  const normalizedValues: Values = rawThinking === 'minimum' ? { ...values, thinking: 'minimal' } : values;
  const body = fieldsPayload(providerFieldsFor(providerType), normalizedValues);
  const problems: Record<string, string> = {};
  const model = text(body.model);
  if (body.enabled === true && !model) problems.model = '启用配置前请填写模型名称';
  const modelProblem = validateModelName(providerType, model);
  if (modelProblem) problems.model = modelProblem;
  if (text(body.base_url) && !text(body.base_url).toLowerCase().startsWith('https://'))
    problems.base_url = '请填写 HTTPS 地址';
  if (body.clear_key && body.api_key) problems.api_key = '清除密钥时请先清空新密钥';
  if (Object.keys(problems).length) throw new FormProblem(problems);
  return {
    name: text(body.name),
    provider_type: providerType,
    base_url: text(body.base_url),
    model,
    timeout_ms: Number(body.timeout_seconds) * 1000,
    max_tokens: Number(body.max_tokens_k) * TOKENS_PER_K,
    thinking: normalizeThinking(providerType, body.thinking),
    system_prompt: text(body.system_prompt),
    enabled: body.enabled === true,
    is_primary: body.is_primary === true,
    fallback_rank: Number(body.fallback_rank),
    api_key: text(body.api_key),
    clear_key: body.clear_key === true,
  };
}

export type CompactionStatus =
  | 'ready'
  | 'not_configured'
  | 'provider_deleted'
  | 'provider_disabled'
  | 'model_missing'
  | 'key_missing'
  | 'key_unavailable';

export interface CompactionProviderChoice {
  id: string;
  name: string;
  model: string;
  enabled: boolean;
  has_key: boolean;
  key_available: boolean;
}

export interface HarnessConfigDraft {
  model_rounds_per_run: number;
  context_max_turns: number | null;
  context_max_chars: number | null;
  compaction_provider_id: string | null;
}

export const MODEL_ROUNDS_MIN = 1;
export const MODEL_ROUNDS_MAX = 20;
export const CONTEXT_MAX_TURNS_MIN = 2;
export const CONTEXT_MAX_TURNS_MAX = 200;
export const CONTEXT_MAX_CHARS_MIN = 4000;
export const CONTEXT_MAX_CHARS_MAX = 500_000;

const COMPACTION_STATUS_SET = new Set<CompactionStatus>([
  'ready',
  'not_configured',
  'provider_deleted',
  'provider_disabled',
  'model_missing',
  'key_missing',
  'key_unavailable',
]);

export function normalizeCompactionStatus(raw: unknown): CompactionStatus {
  return typeof raw === 'string' && COMPACTION_STATUS_SET.has(raw as CompactionStatus)
    ? (raw as CompactionStatus)
    : 'not_configured';
}

export function compactionProviderOptionLabel(provider: CompactionProviderChoice): string {
  const status = !provider.enabled
    ? '未启用'
    : !provider.model
      ? '未选模型'
      : !provider.has_key
        ? '未配密钥'
        : !provider.key_available
          ? '密钥不可用'
          : '';
  const head = provider.model ? `${provider.name} · ${provider.model}` : provider.name;
  return status ? `${head}（${status}）` : head;
}

export function compactionStatusSummary(
  status: CompactionStatus,
  providerName?: string | null,
  providerModel?: string | null,
): { tone: 'neutral' | 'warning'; text: string } {
  switch (status) {
    case 'ready': {
      const target = providerName ? (providerModel ? `${providerName} · ${providerModel}` : providerName) : '已选模型';
      return { tone: 'neutral', text: `当前压缩模型已就绪：${target}。` };
    }
    case 'not_configured':
      return { tone: 'neutral', text: '当前未指定上下文压缩模型，上下文压缩处于关闭状态。' };
    case 'provider_deleted':
      return { tone: 'warning', text: '原上下文压缩模型已被删除，请重新选择模型或切换为未指定。' };
    case 'provider_disabled':
      return { tone: 'warning', text: '所选上下文压缩模型当前未启用，触发压缩时将重试并失败，不会回退到其他模型。' };
    case 'model_missing':
      return { tone: 'warning', text: '所选上下文压缩配置尚未填写模型名称，触发压缩时将重试并失败。' };
    case 'key_missing':
      return { tone: 'warning', text: '所选上下文压缩配置尚未保存密钥，触发压缩时将重试并失败。' };
    case 'key_unavailable':
      return { tone: 'warning', text: '所选上下文压缩配置的密钥无法解密，请重新填写并保存密钥。' };
  }
}

const HARNESS_NUMERIC_FIELDS: readonly FieldSpec[] = [
  {
    key: 'model_rounds_per_run',
    label: '单次最大工具轮数',
    kind: 'number',
    min: MODEL_ROUNDS_MIN,
    max: MODEL_ROUNDS_MAX,
    helper: `${MODEL_ROUNDS_MIN}～${MODEL_ROUNDS_MAX} 轮；每次对话允许连续调用工具的上限`,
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
    key: 'context_max_chars',
    label: '触发压缩最大字符数',
    kind: 'number',
    min: CONTEXT_MAX_CHARS_MIN,
    max: CONTEXT_MAX_CHARS_MAX,
    optional: true,
    helper: `${CONTEXT_MAX_CHARS_MIN}～${CONTEXT_MAX_CHARS_MAX} 字符，留空表示不按字符数触发`,
  },
];

export function harnessFieldsFor(
  providers: readonly CompactionProviderChoice[],
  currentCompactionId?: string | null,
): FieldSpec[] {
  const options: { value: string; label: string }[] = [
    { value: '', label: '未指定（关闭上下文压缩）' },
    ...providers.map((p) => ({ value: p.id, label: compactionProviderOptionLabel(p) })),
  ];
  const currentId = typeof currentCompactionId === 'string' ? currentCompactionId.trim() : '';
  if (currentId && !providers.some((p) => p.id === currentId)) {
    options.push({ value: currentId, label: '已删除的模型配置（请重新选择）' });
  }
  return [
    ...HARNESS_NUMERIC_FIELDS,
    {
      key: 'compaction_provider_id',
      label: '上下文压缩模型',
      optional: true,
      options,
      helper: '达到任一上限时仅使用此模型压缩上下文',
    },
  ];
}

export function harnessValues(source: HarnessConfigDraft): Values {
  return {
    model_rounds_per_run: String(source.model_rounds_per_run),
    context_max_turns: source.context_max_turns == null ? '' : String(source.context_max_turns),
    context_max_chars: source.context_max_chars == null ? '' : String(source.context_max_chars),
    compaction_provider_id: source.compaction_provider_id ?? '',
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function harnessPayload(values: Values, providers?: readonly CompactionProviderChoice[]): HarnessConfigDraft {
  const rawCompactionId = typeof values.compaction_provider_id === 'string' ? values.compaction_provider_id.trim() : '';
  const fields: readonly FieldSpec[] = providers
    ? harnessFieldsFor(providers, rawCompactionId)
    : [...HARNESS_NUMERIC_FIELDS, { key: 'compaction_provider_id', label: '上下文压缩模型', optional: true }];
  const body = fieldsPayload(fields, values);
  const problems: Record<string, string> = {};
  const maxTurns = body.context_max_turns === null ? null : Number(body.context_max_turns);
  const maxChars = body.context_max_chars === null ? null : Number(body.context_max_chars);
  if (maxTurns === null && maxChars === null) {
    problems.context_max_turns = '触发压缩最大轮数与最大字符数至少填写一项';
    problems.context_max_chars = '触发压缩最大轮数与最大字符数至少填写一项';
  }
  const compactionRaw = text(body.compaction_provider_id).trim();
  let compactionProviderId: string | null = null;
  if (compactionRaw) {
    if (providers && !providers.some((p) => p.id === compactionRaw)) {
      problems.compaction_provider_id = '所选压缩模型已删除，请重新选择或切换为未指定';
    } else if (!providers && !UUID_RE.test(compactionRaw)) {
      problems.compaction_provider_id = '请选择有效的上下文压缩模型';
    } else {
      compactionProviderId = compactionRaw;
    }
  }
  if (Object.keys(problems).length) throw new FormProblem(problems);
  return {
    model_rounds_per_run: Number(body.model_rounds_per_run),
    context_max_turns: maxTurns,
    context_max_chars: maxChars,
    compaction_provider_id: compactionProviderId,
  };
}

export function routePayload(values: Values): Row {
  const body = fieldsPayload(apiRouteFields, values);
  const urls = text(body.third_party_urls)
    .split(/[\s,，]+/)
    .filter(Boolean);
  if (
    (body.policy === 'third_party' && !urls.length) ||
    urls.some((u) => !webUrl(u, true) || !u.startsWith('https://'))
  )
    throw new FormProblem({
      third_party_urls: '请填写有效的 HTTPS 第三方站点地址，不含路径、账号或查询参数',
    });
  body.third_party_urls = [...new Set(urls)].join('\n');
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
  for (const r of rules) {
    const max = integer(r.max, 1, 10000),
      window = integer(r.window, 1, 86400);
    if (!r.action || !max || !window || !['ip', 'user'].includes(r.key_type))
      throw new FormProblem({
        [r.action]: `请检查「${r.label}」的次数（1～10000）、窗口（1～86400 秒）和计数对象`,
      });
    result[r.action] = { max, window, key_type: r.key_type };
  }
  return { rules: result };
}

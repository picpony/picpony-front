import { MODEL_MAX_TIMEOUT_MS, modelClientTimeoutMs } from '@/lib/modelTimeout';

export interface SemanticInputs {
  mode: string;
  /** Effective cloud timeout when available; zero means local only, regardless of the mode. */
  cloudTimeoutMs: number;
}

export interface SemanticSearchConfig extends SemanticInputs {
  availability: 'on' | 'off' | 'unknown';
  estimateMs: number;
  timeoutMs: number;
}

/** `GET /api/v1/semantic-searches/settings` — public mode, cloud readiness and timing. */
export interface SemanticSearchSettings {
  semantic_search_enabled: boolean;
  /** `off` | `legacy` | `qwen` */
  semantic_search_mode: string;
  semantic_cloud_enabled: boolean;
  semantic_cloud_has_key: boolean;
  semantic_cloud_configured: boolean;
  semantic_cloud_timeout_ms: number;
  semantic_search_estimate_ms: number | null;
}

/** A disabled or unbound model never consumes a cloud request. Do not truncate a live model on bad timing data. */
export function semanticModelTimeout(configured: boolean, timeoutMs?: number) {
  if (!configured) return 0;
  return typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
    ? Math.min(timeoutMs, MODEL_MAX_TIMEOUT_MS)
    : MODEL_MAX_TIMEOUT_MS;
}

/** Mode and model saves are independent. Recalculate from both facts, even on cached Back navigation. */
export function resolveSemanticConfig(
  { mode, cloudTimeoutMs }: SemanticInputs,
  measured?: number | null,
): SemanticSearchConfig {
  const availability = mode === 'unknown' ? 'unknown' : mode === 'off' ? 'off' : 'on';
  const cloud = (mode === 'qwen' || mode === 'unknown') && cloudTimeoutMs > 0;
  const estimateMs =
    typeof measured === 'number' && Number.isFinite(measured) && measured >= 800
      ? Math.round(measured)
      : cloud
        ? 3500
        : 7000;
  const timeoutMs = modelClientTimeoutMs(cloud ? cloudTimeoutMs : 0);
  return { mode, cloudTimeoutMs, availability, estimateMs, timeoutMs };
}

export const UNKNOWN_SEMANTIC_CONFIG = resolveSemanticConfig({ mode: 'unknown', cloudTimeoutMs: MODEL_MAX_TIMEOUT_MS });

export function withSemanticPatch(initial: SemanticSearchConfig, patch: Partial<SemanticInputs> | undefined) {
  return patch ? resolveSemanticConfig({ ...initial, ...patch }) : initial;
}

export function semanticConfigFrom(data: SemanticSearchSettings): SemanticSearchConfig {
  const mode = data.semantic_search_mode;
  if (mode !== 'legacy' && mode !== 'qwen' && mode !== 'off') return UNKNOWN_SEMANTIC_CONFIG;
  const cloudTimeoutMs = semanticModelTimeout(data.semantic_cloud_configured, data.semantic_cloud_timeout_ms);
  return resolveSemanticConfig({ mode, cloudTimeoutMs }, data.semantic_search_estimate_ms);
}

import type { AssistantHarnessConfig, AssistantModel } from '@/lib/api/adminSiteTools';
import { semanticQuery } from '@/lib/resources';
import { semanticModelTimeout } from '@/lib/semanticConfig';
import { publishSavedSiteStatus } from '@/lib/siteStatus';

/** A binding, model or provider change can affect parse timing, never search mode. */
export function publishSemanticBinding(harness: AssistantHarnessConfig, models: readonly AssistantModel[]) {
  const model = models.find((m) => m.id === harness.semanticSearchModelId);
  const ready = harness.semanticSearchReady && harness.semanticSearchStatus === 'ready';
  publishSavedSiteStatus({ semantic: { cloudTimeoutMs: semanticModelTimeout(ready, model?.timeout_ms) } });
  semanticQuery.invalidate();
}

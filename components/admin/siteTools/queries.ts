'use client';

import { defineResource, SKIP, useResource } from '@/lib/resource';
import { readToken } from '@/lib/hooks';
import { apiErrorMessage, isRetryable } from '@/lib/api/errors';
import * as api from '@/lib/api/adminSiteTools';
import { defineAdminQuery } from '../queries';
import { useShownListKey } from '../paging';

/** One dashboard resource per aggregation window; the configuration revision is shared. */
export const schedulerQueries = Object.fromEntries(
  [5, 60, 1440, 10080, 43200].map(
    (minutes) =>
      [
        String(minutes),
        defineAdminQuery('scheduler-' + minutes, (token, signal) => api.readScheduler(token, signal, minutes)),
      ] as const,
  ),
);
/** 全站线路: the stored API line (`GET /admin/api-route-policy`). */
export const routesQuery = defineAdminQuery('site-routes', api.readSiteRoutes);
/** 智能搜索: the stored mode and cloud model (`GET /admin/semantic-search`, `/admin/semantic-cloud`). */
export const semanticConfigQuery = defineAdminQuery('semantic-config', api.readSemanticConfig);
export const relayConfigQuery = defineAdminQuery('relay-config', api.readRelayConfig);
export const rateQuery = defineAdminQuery('rate-management', api.readRateLimits);
export const statisticsQuery = defineAdminQuery('site-statistics', api.readStatistics);
export const quotaQuery = defineAdminQuery('ai-quota', api.readAiQuota);
/** Unified 彩彩 AI admin config (`GET /admin/assistant/providers`: revision, providers, models, harness). */
export const assistantQuery = defineAdminQuery('ai-assistant', api.readAssistantConfig);
/** 彩彩 AI 图片对象存储配置（Cloudflare R2, `GET /admin/assistant/storage-config`）。 */
export const assistantStorageQuery = defineAdminQuery('ai-storage', api.readAssistantStorageConfig);
export const lensQuery = defineAdminQuery('lens', api.readLens);
export const textTranslationQuery = defineAdminQuery('text-translation', api.readTextTranslation);

function paged<A, T>(name: string, fetcher: (token: string, args: A, signal?: AbortSignal) => Promise<T>) {
  return defineResource<A & { token: string }, T>({
    name: `admin-site-tools-${name}`,
    key: (args) => JSON.stringify(args),
    ttl: 60000,
    maxEntries: 12,
    fetch: (args, signal) => {
      if (readToken() !== args.token) throw new Error('登录状态已失效，请重新登录');
      return fetcher(args.token, args, signal);
    },
  });
}
export const feedbackQuery = paged('feedback', api.readFeedback);
export const relayStatsQuery = paged('relay-stats', api.readRelayStats);
export const relayErrorsQuery = paged('relay-errors', api.readRelayErrors);
export const announcementsQuery = paged('announcements', (_token, args: { page: number }, signal) =>
  api.readAnnouncementHistory(args.page, signal),
);
export function useToolPage<A extends object, T>(
  resource: ReturnType<typeof paged<A, T>>,
  token: string,
  args: A,
  scope: string,
) {
  const read = useResource(resource, token ? { ...args, token } : SKIP, {
    keepPrevious: `${token}:${scope}`,
  });
  const listKey = useShownListKey(
    `${scope}
${JSON.stringify(args)}`,
    read.isPrevious,
  );
  return {
    ...read,
    listKey,
    loading: read.data === undefined && !read.error,
    refreshing: read.isLoading && read.data !== undefined,
    message: read.error ? apiErrorMessage(read.error) : undefined,
    retry: read.error && isRetryable(read.error) ? read.refresh : undefined,
  };
}

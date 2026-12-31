'use client';

import { defineResource } from '@/lib/resource';
import { readToken } from '@/lib/hooks';
import { ApiError } from '@/lib/api/errors';
import {
  getDictionary,
  getDictionaryDuplicates,
  getDictionaryTagHistory,
  type DictionaryHistoryRow,
  type DictionaryStats,
} from '@/lib/api/picpony';
import { searchDerpiTags } from '@/lib/api/derpi';
import * as adminApi from '@/lib/api/admin';
import type { DerpiTagRow, GlossaryTag } from './model';

/*
 * The glossary's reads, on the resource layer (R9-043): cancellation, account isolation, paging
 * with the previous page held, and a refresh that re-reads under what is shown. They live with the
 * panel rather than in `lib/resources.ts`, so none of them reaches a public route's bundle.
 */

function signedIn(token: string) {
  if (readToken() !== token) throw new ApiError('http', { status: 401, message: '登录状态已失效，请重新登录' });
}

export interface DictionaryArgs {
  token: string;
  page: number;
  limit: number;
  keyword: string;
  sort: string;
  category: string;
  untranslated: boolean;
  wiki_overlap?: boolean;
  exclude_artist?: boolean;
  exclude_oc?: boolean;
  advanced?: boolean;
  exact?: boolean;
  target?: string;
}

export interface DictionaryPage {
  tags: GlossaryTag[];
  total: number;
  stats: DictionaryStats | null;
}

export const dictionaryPage = defineResource<DictionaryArgs, DictionaryPage>({
  name: 'admin-dictionary',
  key: (args) =>
    [
      args.token,
      args.page,
      args.limit,
      args.keyword,
      args.sort,
      args.category,
      args.untranslated ? 1 : 0,
      !!args.wiki_overlap,
      !!args.exclude_artist,
      !!args.exclude_oc,
      args.advanced,
      args.exact,
      args.target,
    ].join('\n'),
  ttl: 60_000,
  maxEntries: 8,
  fetch: async (args, signal) => {
    signedIn(args.token);
    if (args.target) {
      const tag = await adminApi.getExactDictionaryTag(args.token, args.target, signal);
      return { tags: tag ? [tag] : [], total: tag ? 1 : 0, stats: null };
    }
    const data = await getDictionary(
      args.token,
      {
        page: args.page,
        limit: args.limit,
        keyword: args.keyword,
        advanced: args.advanced,
        exact: args.exact,
        sort: args.sort,
        category: args.category,
        untranslated: args.untranslated ? 1 : 0,
        wiki_overlap: args.wiki_overlap,
        exclude_artist: args.exclude_artist,
        exclude_oc: args.exclude_oc,
      },
      signal,
    );
    return {
      tags: data.tags,
      /* `total_matches` is the backend's count of the filtered list (`null` only when it did not
         count it); the page's own rows are then all that is known. */
      total: data.total_matches ?? data.tags.length,
      stats: data.stats ?? null,
    };
  },
});

export const sourceJobs = defineResource<{ token: string; request: string }, adminApi.SourceStatus>({
  name: 'admin-dictionary-source-jobs',
  key: ({ token, request }) => JSON.stringify([token, request]),
  maxEntries: 2,
  fetch: ({ token }, signal) => {
    signedIn(token);
    return adminApi.sourceStatus(token, signal);
  },
});

export const ratingAdvice = defineResource<{ token: string; tag: string; request: string }, adminApi.RatingSamples>({
  name: 'admin-dictionary-rating-advice',
  key: ({ token, tag, request }) => JSON.stringify([token, tag, request]),
  maxEntries: 2,
  fetch: ({ token, tag }, signal) => {
    signedIn(token);
    return adminApi.ratingSamples(token, tag, signal);
  },
});

export const exportStatus = defineResource<{ token: string; id: string }, adminApi.DictionaryExportState>({
  name: 'admin-dictionary-export-status',
  key: ({ token, id }) => JSON.stringify([token, id]),
  ttl: 0,
  maxEntries: 3,
  fetch: async ({ token, id }, signal) => {
    signedIn(token);
    const job = await adminApi.getDictionaryExport(token, id, signal);
    if (
      job?.id !== id ||
      !['queued', 'running', 'completed', 'cancelled', 'failed', 'expired'].includes(job.state) ||
      !Number.isSafeInteger(job.processed) ||
      job.processed < 0 ||
      (job.total !== null && (!Number.isSafeInteger(job.total) || job.total < 0)) ||
      (job.state === 'completed' &&
        (job.total === null ||
          job.size_bytes === null ||
          !Number.isSafeInteger(job.size_bytes) ||
          job.size_bytes < 0 ||
          (job.total === 0) !== (job.size_bytes === 0)))
    )
      throw new ApiError('invalid');
    return job;
  },
});

export const importMatches = defineResource<
  { token: string; names: string[]; session: string },
  adminApi.ImportMatch[]
>({
  name: 'admin-dictionary-import-preview',
  key: ({ token, names, session }) => JSON.stringify([token, names, session]),
  ttl: 60000,
  maxEntries: 2,
  fetch: ({ token, names }, signal) => {
    signedIn(token);
    return adminApi.readImportMatches(token, names, signal);
  },
});

export const wikiMatch = defineResource<{ token: string; en: string }, adminApi.WikiEntry | null>({
  name: 'admin-glossary-wiki-match',
  key: ({ token, en }) => JSON.stringify([token, en]),
  ttl: 15000,
  maxEntries: 8,
  fetch: ({ token, en }, signal) => {
    signedIn(token);
    return adminApi.getMatchingWikiEntry(token, en, signal);
  },
});

export const duplicateTags = defineResource<
  { token: string; mode: 'en' | 'cn'; page: number; limit: number },
  { tags: GlossaryTag[]; total_matches: number; total_groups: number }
>({
  name: 'admin-dictionary-duplicates',
  key: ({ token, mode, page, limit }) => [token, mode, page, limit].join('\n'),
  ttl: 60000,
  maxEntries: 4,
  fetch: async ({ token, mode, page, limit }, signal) => {
    signedIn(token);
    return getDictionaryDuplicates(token, mode, page, limit, signal);
  },
});

export type TagHistoryRow = DictionaryHistoryRow;

export const tagHistory = defineResource<{ token: string; tagId: number }, TagHistoryRow[]>({
  name: 'admin-dictionary-history',
  key: ({ token, tagId }) => `${token}\n${tagId}`,
  ttl: 30_000,
  maxEntries: 6,
  fetch: async ({ token, tagId }, signal) => {
    signedIn(token);
    return getDictionaryTagHistory(token, tagId, signal);
  },
});

export type FeedbackStatus = 'pending' | 'processed' | 'rejected';

/** A row of `GET /editor/dictionary/feedback` (`tag_feedback` plus the two user names). */
export type Feedback = adminApi.TagFeedbackRow;

export interface FeedbackPage {
  counts: adminApi.FeedbackCounts;
  rows: Feedback[];
  /** The cursor of the next page (`next_cursor`), `null` on the last one. */
  next: number | null;
}

export const FEEDBACK_PAGE_SIZE = 40;

/** The counts cover the whole queue, independent of the cursor and filter. */
export const tagFeedback = defineResource<
  { token: string; status: FeedbackStatus | 'all'; before?: number; keyword: string },
  FeedbackPage
>({
  name: 'admin-tag-feedback',
  key: ({ token, status, before, keyword }) => `${token}\n${status}\n${before ?? ''}\n${keyword}`,
  ttl: 30_000,
  maxEntries: 8,
  fetch: async ({ token, status, before, keyword }, signal) => {
    signedIn(token);
    const data = await adminApi.getTagFeedback(
      token,
      {
        status: status === 'all' ? undefined : status,
        keyword: keyword || undefined,
        before,
        limit: FEEDBACK_PAGE_SIZE,
      },
      signal,
    );
    return { rows: data.feedback, next: data.next, counts: data.counts };
  },
});

/**
 * Derpibooru's tag search, for the create dialog's suggestions and the 搜索 Derpibooru 标签 dialog. On the
 * Derpibooru lane, keyed by the query: a new query moves the reader off the old key, which
 * abandons a first read nobody is waiting for (R9-031 — eleven requests for 12 typed characters,
 * then five 429s).
 */
export const derpiTagSearch = defineResource<{ query: string }, DerpiTagRow[]>({
  name: 'admin-derpi-tag-search',
  lane: 'derpi',
  key: ({ query }) => query,
  ttl: 5 * 60_000,
  maxEntries: 16,
  fetch: async ({ query }, signal) => (await searchDerpiTags(query, signal)).tags,
});

export const batchRecords = defineResource<
  { token: string; page: number },
  { batches: adminApi.BatchRecord[]; total: number }
>({
  name: 'admin-dictionary-batches',
  key: ({ token, page }) => token + '\n' + page,
  maxEntries: 4,
  ttl: 30000,
  fetch: ({ token, page }, signal) => {
    signedIn(token);
    return adminApi.getBatchPage(token, page, signal);
  },
});
export const batchDetail = defineResource<{ token: string; id: string }, { rows: adminApi.ReviewRow[] }>({
  name: 'admin-dictionary-batch-detail',
  key: ({ token, id }) => token + '\n' + id,
  maxEntries: 3,
  ttl: 15000,
  fetch: ({ token, id }, signal) => {
    signedIn(token);
    return adminApi.getBatchDetail(token, id, signal);
  },
});

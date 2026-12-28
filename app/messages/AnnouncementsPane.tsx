'use client';

import { useEffect } from 'react';
import { MdCampaign } from '@/components/icons/messages';
import AnnouncementBody from '@/components/AnnouncementBody';
import Badge from '@/components/Badge';
import EmptyState from '@/components/EmptyState';
import ErrorRetry from '@/components/ErrorRetry';
import Pagination from '@/components/Pagination';
import { apiErrorMessage, isRetryable } from '@/lib/api/errors';
import { formatDateTime, formatDayLabel, parseBackendTime } from '@/lib/format';
import { useNow } from '@/lib/hooks';
import { ICON } from '@/lib/icons';
import { useResource } from '@/lib/resource';
import { announcementHistory } from '@/lib/resources';
import { useScreenPage } from '@/lib/screenState';
import { ListRowsSkeleton } from './Skeletons';

/**
 * 公告: every release note, newest first, ten to a page. Public.
 *
 * Each body is Markdown through the shared renderer — or, for one written as HTML before bodies
 * were Markdown, that markup sanitised by the adapter (`readAnnouncementHistory`), the same way the
 * pop-up's are. A link looks like a link and a list has its markers, in the app's paragraph rhythm.
 */
export default function AnnouncementsPane({ active }: { active: boolean }) {
  const { page, turnPage } = useScreenPage('messages:announcement-page');
  const read = useResource(announcementHistory, { page }, { keepPrevious: true });
  const now = useNow();

  /* Shown again after a while away: re-read underneath if the answer has gone stale. */
  useEffect(() => {
    if (active) void announcementHistory.read({ page }).catch(() => {});
  }, [active, page]);

  const data = read.data;
  if (data === undefined) {
    if (read.error) {
      return (
        <ErrorRetry
          size="pane"
          title="公告加载失败"
          message={apiErrorMessage(read.error)}
          onRetry={isRetryable(read.error) ? read.refresh : undefined}
        />
      );
    }
    return <ListRowsSkeleton />;
  }
  if (data.announcements.length === 0 && page === 1) {
    return <EmptyState size="pane" icon={<MdCampaign size={ICON.display} />} title="暂无公告" />;
  }

  const turning = read.isPrevious && read.isLoading;
  return (
    <div data-pagination-anchor aria-busy={read.isLoading || undefined}>
      {read.isPrevious && read.error !== undefined && (
        <ErrorRetry
          size="inline"
          className="mb-4"
          title="公告加载失败"
          message={apiErrorMessage(read.error)}
          onRetry={isRetryable(read.error) ? read.refresh : undefined}
        />
      )}
      <ul
        inert={turning || undefined}
        className={`transition-opacity spring-default-effects ${turning ? 'paging-dim' : 'opacity-100'}`}
      >
        {data.announcements.map((item) => {
          const stamp = parseBackendTime(item.date);
          return (
            <li key={item.id} className="m3-row bg-surface-container-low p-4">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <div className="flex min-w-0 max-w-full items-center gap-3">
                  {item.version && (
                    <Badge tone="primary" size="md" className="shrink-0">
                      {item.version}
                    </Badge>
                  )}
                  <h2 className="text-title-m-emphasized text-on-surface min-w-0 wrap-anywhere">{item.title}</h2>
                </div>
                <time
                  dateTime={stamp?.toISOString()}
                  title={formatDateTime(item.date)}
                  className="text-body-s text-on-surface-variant shrink-0 tabular-nums"
                >
                  {now === null ? formatDateTime(item.date) : formatDayLabel(item.date, now)}
                </time>
              </div>
              <div className="text-body-m text-on-surface-variant">
                <AnnouncementBody content={item.content} />
              </div>
            </li>
          );
        })}
      </ul>
      {data.totalPages > 1 && (
        <Pagination
          currentPage={page}
          totalPages={data.totalPages}
          onPageChange={turnPage}
          disabled={turning}
          onPrefetchPage={(next) => announcementHistory.prefetch({ page: next })}
        />
      )}
    </div>
  );
}

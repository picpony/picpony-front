'use client';

import { useEffect, useRef } from 'react';
import { MdNotificationsNone } from '@/components/icons/messages';
import EmptyState from '@/components/EmptyState';
import ErrorRetry from '@/components/ErrorRetry';
import Pagination from '@/components/Pagination';
import { apiErrorMessage, isRetryable } from '@/lib/api/errors';
import { markNotificationsRead } from '@/lib/api/messages';
import { formatDateTime, formatRelativeTime, parseBackendTime } from '@/lib/format';
import { useNow } from '@/lib/hooks';
import { ICON } from '@/lib/icons';
import { useResource } from '@/lib/resource';
import { notificationPage } from '@/lib/resources';
import { useScreenPage } from '@/lib/screenState';
import { cn } from '@/lib/utils';
import type { Notification } from '@/lib/types/message';
import { NotificationBody } from './MessageBody';
import { ListRowsSkeleton } from './Skeletons';
import { markRead } from './unread';

const COPY = {
  system: { failed: '系统消息加载失败', empty: '暂无系统消息' },
  interaction: { failed: '互动消息加载失败', empty: '暂无互动消息' },
} as const;

type NotificationsPaneProps = {
  active: boolean;
  /** This tab's unread count, as the badge has it. */
  unread: number;
} & (
  | { type: 'system'; token: string | null }
  /* 互动 is somebody's own: the screen offers it only signed in (decision 22). */
  | { type: 'interaction'; token: string }
);

/**
 * 系统 or 互动: a paged list of notices, newest first.
 *
 * **系统 is public.** A signed-out visitor reads the site-wide notices without a token, as the
 * original front end let them. 互动 is somebody's own and is not offered until there is a
 * somebody (decision 22), so its props take no missing token — it used to show a sign-in pane,
 * and before that 「消息加载失败 / 请先登录 / 重试」, a retry that could never succeed.
 *
 * **Page 1 on screen marks its unread notices read** on the server (the backend's read receipt
 * takes the ids; a read marks nothing by itself), and the tab's count and the app bar's badge are
 * corrected the moment it is shown (`markRead`) instead of a minute later.
 *
 * Page turns keep the rows on screen (`keepPrevious`) and say so when one fails; the page is
 * remembered for the session. A sign-in keeps them too: the screen survives it, and 系统's rows
 * stay until the account's own list replaces them rather than blinking to a skeleton — they are
 * the site's public notices, nobody's private ones. A page past the end (the list shrank, or
 * became the account's) is the last page there is.
 */
export default function NotificationsPane({ token, type, active, unread }: NotificationsPaneProps) {
  const { page, setPage, turnPage } = useScreenPage(`messages:${type}-page`);
  const read = useResource(notificationPage, { token, type, page }, { keepPrevious: true });
  const now = useNow();
  const copy = COPY[type];

  /* Shown again after a while away: re-read underneath if the answer has gone stale. */
  useEffect(() => {
    if (!active) return;
    void notificationPage.read({ token, type, page }).catch(() => {});
  }, [active, token, type, page]);

  /* Page 1 on screen is page 1 read. Once per answer, so a re-read does not send the same
     receipt again. */
  const markedFor = useRef<unknown>(null);
  const data = read.data;
  useEffect(() => {
    if (!token || !active || page !== 1 || !data || read.isPrevious || unread <= 0) return;
    if (markedFor.current === data) return;
    markedFor.current = data;
    const ids = data.notifications.filter((item) => !item.read).map((item) => item.id);
    if (ids.length === 0) return;
    const tab = type === 'system' ? 'notification' : 'interaction';
    /* The badge follows the receipt rather than racing it: `markRead` re-reads the count, and a
       re-read that overtook the receipt would put the old number back. */
    void markNotificationsRead(token, ids).then(
      () => markRead(token, tab, ids.length),
      () => {},
    );
  }, [token, active, page, data, read.isPrevious, unread, type]);

  const lastPage = data && !read.isPrevious ? Math.max(1, data.totalPages) : null;
  useEffect(() => {
    if (lastPage !== null && page > lastPage) setPage(lastPage);
  }, [lastPage, page, setPage]);

  if (data === undefined) {
    if (read.error) {
      return (
        <ErrorRetry
          size="pane"
          title={copy.failed}
          message={apiErrorMessage(read.error)}
          onRetry={isRetryable(read.error) ? read.refresh : undefined}
        />
      );
    }
    return <ListRowsSkeleton />;
  }
  if (data.notifications.length === 0 && page === 1) {
    return <EmptyState size="pane" icon={<MdNotificationsNone size={ICON.display} />} title={copy.empty} />;
  }

  const turning = read.isPrevious && read.isLoading;
  return (
    <div data-pagination-anchor aria-busy={read.isLoading || undefined}>
      {read.isPrevious && read.error !== undefined && (
        <ErrorRetry
          size="inline"
          className="mb-4"
          title={copy.failed}
          message={apiErrorMessage(read.error)}
          onRetry={isRetryable(read.error) ? read.refresh : undefined}
        />
      )}
      <ul
        inert={turning || undefined}
        className={`transition-opacity spring-default-effects ${turning ? 'paging-dim' : 'opacity-100'}`}
      >
        {data.notifications.map((item) => (
          <NotificationRow key={item.id} item={item} now={now} />
        ))}
      </ul>
      {data.totalPages > 1 && (
        <Pagination
          currentPage={page}
          totalPages={data.totalPages}
          onPageChange={turnPage}
          disabled={turning}
          onPrefetchPage={(next) => notificationPage.prefetch({ token, type, page: next })}
        />
      )}
    </div>
  );
}

function NotificationRow({ item, now }: { item: Notification; now: number | null }) {
  const unread = !item.read;
  const stamp = parseBackendTime(item.created_at);
  return (
    <li
      /* Unread is carried by the row's own container pair, and by nothing else — the pair this
         app means "this one" with (the sidebar's route, a selected chip, the current contact).
         The body inherits the row's ink (`on-secondary-container` while unread, `on-surface-variant`
         once read), while read titles step up to `on-surface` so titles remain scannable. */
      className={cn(
        'm3-row p-4',
        unread
          ? 'bg-secondary-container text-on-secondary-container forced-selected'
          : 'bg-surface-container-low text-on-surface-variant',
      )}
    >
      <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        {/* The pane's first level under the page's heading: the tab is the section. */}
        <h2 className={cn('text-title-m-emphasized min-w-0 wrap-anywhere', !unread && 'text-on-surface')}>
          {unread && <span className="sr-only">未读：</span>}
          {item.title}
        </h2>
        <time
          dateTime={stamp?.toISOString()}
          title={formatDateTime(item.created_at)}
          className="text-body-s shrink-0 tabular-nums"
        >
          {now === null ? formatDateTime(item.created_at) : formatRelativeTime(item.created_at, now)}
        </time>
      </div>
      {/* The body is Markdown — a list or a quote from the admin's editor — with bare URLs and
          canonical in-app paths clickable; its line breaks are kept. */}
      <div className="text-body-m wrap-anywhere">
        <NotificationBody content={item.content} />
      </div>
    </li>
  );
}

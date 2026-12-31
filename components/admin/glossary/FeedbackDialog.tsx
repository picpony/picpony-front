'use client';

import { useState } from 'react';
import Badge from '@/components/Badge';
import Button from '@/components/Button';
import Card from '@/components/Card';
import { useConfirm, usePrompt } from '@/components/ConfirmDialog';
import { reportText } from './model';
import Chip from '@/components/Chip';
import EmptyState from '@/components/EmptyState';
import ErrorRetry from '@/components/ErrorRetry';
import FollowHeight from '@/components/FollowHeight';
import Modal from '@/components/Modal';
import Pagination from '@/components/Pagination';
import SearchInput from '@/components/SearchInput';
import { PageLoadingIndicator } from '@/components/LoadingIndicator';
import { showToast } from '@/components/Toast';
import { SKIP, useResource } from '@/lib/resource';
import { ApiError, apiErrorMessage, isRetryable } from '@/lib/api/errors';
import { formatDateTime } from '@/lib/format';
import * as adminApi from '@/lib/api/admin';
import { retryError } from '../queries';
import { useAdminMutation } from '../useAdminMutation';
import { useCursorPages } from '../paging';
import { useSettled } from '../useSettled';
import { tagFeedback, type Feedback, type FeedbackStatus } from './resources';

const STATUS_LABEL: Record<FeedbackStatus, string> = {
  pending: '待处理',
  processed: '已采纳',
  rejected: '已忽略',
};
const STATUS_TONE: Record<FeedbackStatus, 'warning' | 'success' | 'neutral'> = {
  pending: 'warning',
  processed: 'success',
  rejected: 'neutral',
};
const FILTERS: (FeedbackStatus | 'all')[] = ['pending', 'processed', 'rejected', 'all'];

/**
 * 用户反馈 — the glossary's work queue. The dialog's own body is the one scroller (R9-037: a
 * second, 60vh one inside it gave the dialog two scrollbars); the pager finds it as the body's
 * `data-app-scroll-container`. 处理并编辑标签 hands the feedback to the panel, which opens that
 * tag's editor and closes the feedback when the tag is saved.
 *
 * **The read outlives `open` by the exit** (`live`, released by `Modal`'s `onExited`): gated on
 * `open`, the commit that closed the dialog dropped the page — `SKIP` clears the retained answer —
 * and five cards gave way to nine skeleton bars, the panel shrinking 208px and re-centring before
 * its fade had begun (M1-008).
 */
export default function FeedbackDialog({
  open,
  token,
  onClose,
  onHandle,
}: {
  open: boolean;
  token: string;
  onClose: () => void;
  onHandle: (feedback: Feedback) => void;
}) {
  const [status, setStatus] = useState<FeedbackStatus | 'all'>('pending');
  const [search, setSearch] = useState('');
  const keyword = useSettled(search.trim(), search.trim() ? 400 : 0);
  const scope = `${token}\n${status}\n${keyword}`;
  /* A cursor list: the pager offers the pages reached so far and the next one when there is one. */
  const pages = useCursorPages(scope);
  const current = pages.page;
  const [live, setLive] = useState(open);
  if (open && !live) setLive(true);
  const read = useResource(tagFeedback, live && token ? { token, status, before: pages.cursor, keyword } : SKIP, {
    keepPrevious: scope,
  });
  if (read.data && !read.isPrevious && !read.error) {
    /* A page emptied by handling its last feedback steps back to the one before it, rather than
       sitting on an empty page with its pager gone (review P6-F5). */
    if (read.data.rows.length === 0 && current > 1 && !read.isLoading) pages.setPage(current - 1);
    else pages.learn(current, read.data.next);
  }
  const mutation = useAdminMutation(token);

  const { prompt, promptDialog } = usePrompt();
  const { confirmThen, confirmDialog } = useConfirm();
  const counts = read.data?.counts;
  const stale = read.isPrevious || !!read.error || keyword !== search.trim();
  const setState = async (feedback: Feedback, next: 'pending' | 'rejected') => {
    const note =
      next === 'rejected'
        ? await prompt({
            title: '忽略反馈',
            label: '审核备注（选填）',
            message: '仅审核人员可见。提交人只会收到处理结果。',
            allowEmpty: true,
            confirmLabel: '确认忽略',
          })
        : '';
    if (note === null) return;
    void mutation.run(
      async () => {
        try {
          return await adminApi.handleTagFeedback(token, feedback, next, note);
        } catch (error) {
          tagFeedback.invalidate();
          if (
            error instanceof ApiError &&
            (error.kind === 'network' || error.kind === 'timeout' || (error.status ?? 0) >= 500)
          )
            throw new ApiError('invalid', { message: '处理结果尚未确认，请刷新反馈后核对' });
          throw error;
        }
      },
      () => showToast(next === 'rejected' ? '已忽略该反馈' : '已标记为待处理', 'success'),
      '操作失败',
      { key: feedback.id, onCommitted: () => tagFeedback.invalidate() },
    );
  };
  const clearGuests = () =>
    confirmThen(
      '确认清理游客反馈',
      '将永久删除全部游客的待处理反馈，不受当前搜索条件限制。注册用户和已处理的反馈不受影响。',
      () =>
        void mutation.run(
          () => adminApi.clearGuestFeedback(token),
          ({ deleted_count }) => showToast('已清理 ' + deleted_count + ' 条游客反馈', 'success'),
          '清理失败',
          { key: 'guests', onCommitted: () => tagFeedback.invalidate() },
        ),
      { tone: 'danger', confirmLabel: '清理' },
    );
  const rows = read.data?.rows ?? [];
  const paging = read.isPrevious && read.isLoading;

  return (
    <>
      <Modal isOpen={open} onClose={onClose} onExited={() => setLive(false)} title="用户反馈与翻译申请" maxWidth="xl">
        <div className="space-y-4">
          <SearchInput value={search} onChange={setSearch} placeholder="搜索标签、用户或内容…" />
          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap" role="group" aria-label="按处理状态筛选">
            {FILTERS.map((value) => (
              <Chip
                key={value}
                className="max-sm:[&>button]:w-full max-sm:[&>button]:justify-center max-sm:[&>button]:px-1"
                variant="filter"
                selected={status === value}
                onClick={() => setStatus(value)}
              >
                {value === 'all' ? '全部' : STATUS_LABEL[value]}
                {counts && <span className="ml-1 tabular-nums">{counts[value]}</span>}
              </Chip>
            ))}
          </div>
          {read.data && !read.isPrevious && Boolean(read.error) && (
            <ErrorRetry
              size="inline"
              title="反馈刷新失败"
              message={apiErrorMessage(read.error)}
              onRetry={read.refresh}
            />
          )}
          <FollowHeight>
            {read.data === undefined && read.error ? (
              <ErrorRetry
                size="inline"
                {...retryError('反馈加载失败', apiErrorMessage(read.error))}
                onRetry={isRetryable(read.error) ? read.refresh : undefined}
              />
            ) : read.data === undefined ? (
              <PageLoadingIndicator size="inline" indicatorSize="md" label="正在加载反馈…" className="min-h-36" />
            ) : rows.length === 0 ? (
              <EmptyState size="inline" title={keyword ? '没有匹配的反馈' : '暂无反馈'} />
            ) : (
              <div data-pagination-anchor="" className="space-y-3">
                {read.isPrevious && Boolean(read.error) && (
                  <ErrorRetry
                    size="inline"
                    title={`反馈第 ${current} 页加载失败`}
                    message={apiErrorMessage(read.error)}
                    onRetry={read.refresh}
                  />
                )}
                <ul
                  aria-busy={paging || undefined}
                  inert={paging || undefined}
                  className={`space-y-3 transition-opacity spring-default-effects ${paging ? 'paging-dim' : 'opacity-100'}`}
                >
                  {rows.map((feedback) => {
                    const { reason, suggestion } = reportText(feedback);
                    return (
                      <li key={feedback.id}>
                        <Card variant="filled" className="space-y-3">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="font-mono text-label-l-emphasized text-on-surface wrap-anywhere">
                                {feedback.tag}
                              </p>
                              {feedback.status === 'pending' && feedback.pending_count > 1 && (
                                <p className="text-label-m text-primary-ink">
                                  此标签有 {feedback.pending_count} 条待处理
                                </p>
                              )}
                              <p className="text-body-s tabular-nums text-on-surface-variant wrap-anywhere">
                                {`来自：${feedback.username || '访客'} · ${formatDateTime(feedback.created_at)}`}
                              </p>
                            </div>
                            <Badge tone={STATUS_TONE[feedback.status]} size="md">
                              {STATUS_LABEL[feedback.status]}
                            </Badge>
                          </div>
                          {reason && (
                            <div className="rich-text-content text-body-m">
                              <blockquote className="whitespace-pre-wrap wrap-anywhere">{reason}</blockquote>
                            </div>
                          )}
                          {feedback.status === 'pending' && (
                            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-body-m">
                              <dt className="text-on-surface-variant">当前译名</dt>
                              <dd className="wrap-anywhere">{feedback.current_translation ?? '词库未收录'}</dd>
                              {suggestion && (
                                <>
                                  <dt className="text-on-surface-variant">建议译名</dt>
                                  <dd className="text-primary-ink wrap-anywhere">{suggestion}</dd>
                                </>
                              )}
                            </dl>
                          )}
                          {feedback.status !== 'pending' && suggestion && (
                            <p className="text-body-m wrap-anywhere">建议译名：{suggestion}</p>
                          )}
                          {feedback.review_note && (
                            <p className="text-body-m whitespace-pre-wrap wrap-anywhere">
                              审核备注：{feedback.review_note}
                            </p>
                          )}
                          {feedback.status !== 'pending' && (
                            <p className="text-body-s tabular-nums text-on-surface-variant wrap-anywhere">
                              {[
                                `由 ${feedback.handler_username || '管理员'} 处理`,
                                feedback.handled_at ? formatDateTime(feedback.handled_at) : null,
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            </p>
                          )}
                          <div className="flex flex-wrap justify-end gap-2">
                            {feedback.status === 'pending' ? (
                              <>
                                <Button
                                  type="button"
                                  variant="text"
                                  size="xs"
                                  disabled={stale || mutation.busy}
                                  loading={mutation.pendingKeys.has(feedback.id)}
                                  onClick={() => setState(feedback, 'rejected')}
                                >
                                  忽略
                                </Button>
                                <Button
                                  type="button"
                                  variant="filled"
                                  size="xs"
                                  disabled={stale || mutation.busy}
                                  onClick={() => onHandle(feedback)}
                                >
                                  处理并编辑标签
                                </Button>
                              </>
                            ) : (
                              <Button
                                type="button"
                                variant="text"
                                size="xs"
                                disabled={stale || mutation.busy}
                                loading={mutation.pendingKeys.has(feedback.id)}
                                onClick={() => setState(feedback, 'pending')}
                              >
                                标记为待处理
                              </Button>
                            )}
                          </div>
                        </Card>
                      </li>
                    );
                  })}
                </ul>
                {pages.totalPages > 1 && (
                  <Pagination
                    currentPage={current}
                    totalPages={pages.totalPages}
                    onPageChange={pages.setPage}
                    disabled={paging}
                    siblings={1}
                    className="mt-0 w-full"
                  />
                )}
              </div>
            )}
          </FollowHeight>
          {counts && counts.guests > 0 && status === 'pending' && !search.trim() && current === 1 && (
            <div className="flex justify-end">
              <Button
                variant="text"
                size="xs"
                onClick={clearGuests}
                disabled={stale || mutation.busy}
                loading={mutation.pendingKeys.has('guests')}
              >
                清理游客反馈（{counts.guests}）
              </Button>
            </div>
          )}
        </div>
      </Modal>
      {promptDialog}
      {confirmDialog}
    </>
  );
}

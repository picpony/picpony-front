'use client';

import { memo, type RefCallback } from 'react';
import { MdDeleteOutline, MdReply } from 'react-icons/md';
import IconButton from '@/components/IconButton';
import Pagination from '@/components/Pagination';
import SectionHeading from '@/components/SectionHeading';
import EmptyState from '@/components/EmptyState';
import ErrorRetry from '@/components/ErrorRetry';
import RichTextRenderer from '@/components/RichTextRenderer';
import { PageLoadingIndicator } from '@/components/LoadingIndicator';
import ForumAuthor from '@/components/forum/ForumAuthor';
import { apiErrorMessage, isRetryable } from '@/lib/api/errors';
import { formatCompactDateTime, formatDate, formatDateTime } from '@/lib/format';
import { useNow } from '@/lib/hooks';
import { cn } from '@/lib/utils';
import type { ForumComment } from '@/lib/types/forum';

/** The id a reply's row carries, for landing on it after it is sent. */
export const replyElementId = (id: number) => `reply-${id}`;

/**
 * A reply's floor number, from the page it is on: a page before the last is full, so its length
 * is the page size; the last page ends at the total. Nothing assumes the backend's page size
 * (R6-038) — it has never been observed past one page.
 */
export function floorOf(index: number, page: number, totalPages: number, pageLength: number, total: number): number {
  if (page < totalPages) return (page - 1) * pageLength + index + 1;
  return Math.max(0, total - pageLength) + index + 1;
}

const ReplyRow = memo(function ReplyRow({
  comment,
  floor,
  now,
  canDelete,
  deleting,
  highlighted = false,
  rowRef,
  onReply,
  onDelete,
}: {
  comment: ForumComment;
  floor: number;
  now: number | null;
  canDelete: boolean;
  deleting: boolean;
  highlighted?: boolean;
  rowRef?: RefCallback<HTMLElement>;
  onReply: (comment: ForumComment) => void;
  onDelete: (comment: ForumComment) => void;
}) {
  return (
    <article
      ref={rowRef}
      id={replyElementId(comment.id)}
      data-forum-reply={highlighted ? comment.id : undefined}
      /* Focus lands here after a reply is sent or linked directly, so a keyboard user arrives where the eye does. */
      tabIndex={-1}
      aria-label={`${comment.username} 的回复`}
      /* The same grouped-list row as the image detail's comments. A deep-linked reply steps up on
         the surface ladder and carries a primary-ink inset ring so it stays distinct without
         changing child ink roles. */
      className={cn(
        'group m3-row scroll-mt-20 p-4 focus-visible:outline-hidden focus-visible:inset-ring-2 focus-visible:focus-ring-inset compact:p-3',
        highlighted ? 'bg-surface-container-high inset-ring-2 inset-ring-primary-ink' : 'bg-surface-container-low',
      )}
    >
      <ForumAuthor
        userId={comment.user_id}
        username={comment.username}
        avatar={comment.avatar}
        role={comment.role}
        experience={comment.experience}
        badges={comment.badges}
        meta={
          <>
            <time dateTime={comment.created_at} title={formatDateTime(comment.created_at)} className="tabular-nums">
              {now === null ? formatDate(comment.created_at) : formatCompactDateTime(comment.created_at, now)}
            </time>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">#{floor}</span>
          </>
        }
        actions={
          <div className={cn('flex items-center gap-1 pointer-coarse:gap-4', !deleting && 'hover-reveal')}>
            <IconButton size="sm" aria-label="回复" icon={<MdReply />} onClick={() => onReply(comment)} />
            {canDelete && (
              <IconButton
                size="sm"
                variant="danger-quiet"
                loading={deleting}
                aria-label="删除"
                icon={<MdDeleteOutline />}
                onClick={() => onDelete(comment)}
              />
            )}
          </div>
        }
      >
        {/* A reply is a remark, not an article: `body-m`, and the rhythm follows in `em`. */}
        <div className="mt-1 min-w-0 text-body-m text-on-surface wrap-anywhere">
          <RichTextRenderer content={comment.content} format="bbcode" eagerImages={highlighted ? 2 : undefined} />
        </div>
      </ForumAuthor>
    </article>
  );
});

/** A full post preview can beat the replies by just one frame. Keep the well but defer its ink. */
function RepliesSkeleton() {
  return (
    <PageLoadingIndicator
      size="inline"
      indicatorSize="md"
      holdFooter
      delay={160}
      label="正在加载回复…"
      className="min-h-36"
    />
  );
}

interface ThreadCommentsProps {
  headingId: string;
  /** `undefined` while the first page is on its way. */
  comments: ForumComment[] | undefined;
  total: number;
  page: number;
  totalPages: number;
  /** A failed read: the first (with the post already on screen) or a page turn's. */
  error: unknown;
  onRetry: () => void;
  onPageChange: (page: number) => void;
  canDelete: (comment: ForumComment) => boolean;
  deletingId: number | null;
  onReply: (comment: ForumComment) => void;
  onDelete: (comment: ForumComment) => void;
  /** Deep-linked reply id (`#reply-{id}`), highlighted and wired to the forum container transform. */
  targetReplyId?: number | null;
  targetReplyRef?: RefCallback<HTMLElement>;
}

/**
 * The thread's replies: a heading with the count, the rows, and the pager under them — it is the
 * pager's anchor, so a page turn lands on the heading rather than on the post above.
 */
export default function ThreadComments({
  headingId,
  comments,
  total,
  page,
  totalPages,
  error,
  onRetry,
  onPageChange,
  canDelete,
  deletingId,
  onReply,
  onDelete,
  targetReplyId = null,
  targetReplyRef,
}: ThreadCommentsProps) {
  const now = useNow();
  const failed = error !== undefined && error !== null;
  return (
    <section data-pagination-anchor aria-labelledby={headingId} className="mb-region scroll-mt-20">
      <SectionHeading id={headingId} aside={total}>
        全部回复
      </SectionHeading>
      {failed && (
        <div className={comments ? 'mb-4' : undefined}>
          <ErrorRetry
            size="inline"
            title={comments ? `第 ${page} 页加载失败` : '回复加载失败'}
            message={apiErrorMessage(error)}
            onRetry={isRetryable(error) ? onRetry : undefined}
          />
        </div>
      )}
      {comments === undefined ? (
        !failed && <RepliesSkeleton />
      ) : comments.length === 0 ? (
        <EmptyState size="inline" title="暂无回复" />
      ) : (
        <div>
          {comments.map((comment, index) => {
            const targeted = targetReplyId !== null && comment.id === targetReplyId;
            return (
              <ReplyRow
                key={comment.id}
                comment={comment}
                floor={floorOf(index, page, totalPages, comments.length, total)}
                now={now}
                canDelete={canDelete(comment)}
                deleting={deletingId === comment.id}
                highlighted={targeted}
                rowRef={targeted ? targetReplyRef : undefined}
                onReply={onReply}
                onDelete={onDelete}
              />
            );
          })}
        </div>
      )}
      {totalPages > 1 && comments !== undefined && (
        <Pagination currentPage={page} totalPages={totalPages} onPageChange={onPageChange} />
      )}
    </section>
  );
}

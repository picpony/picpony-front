'use client';

import { memo, useEffect, useRef, type MouseEvent } from 'react';
import Link from 'next/link';
import { MdChatBubbleOutline, MdForum, MdImage } from 'react-icons/md';
import { SKIP, useResource } from '@/lib/resource';
import { forumThread, siteComments, userComments } from '@/lib/resources';
import { useScreenStateFor } from '@/lib/screenState';
import { hiddenFromVisitors, tabVisible } from '@/lib/profiles';
import { rememberForumOrigin, useForumReturn, warmForumTransition } from '@/lib/forumTransition';
import { decodeDetailStill, detailStillPreview, prefetchImageDetail } from '@/lib/detail';
import { rememberDetailOrigin, warmDetailTransit } from '@/lib/detailTransit';
import { prefetchRoutePayload } from '@/lib/routePayload';
import { useIntentPrefetch } from '@/lib/useIntentPrefetch';
import { isPlainActivation } from '@/lib/richTextLinks';
import { apiErrorMessage, isRetryable } from '@/lib/api/errors';
import { formatCompactDateTime } from '@/lib/format';
import { cn, runWhenIdle } from '@/lib/utils';
import { ICON } from '@/lib/icons';
import type { UserComment } from '@/lib/types/user';
import Badge from '@/components/Badge';
import Pagination from '@/components/Pagination';
import EmptyState from '@/components/EmptyState';
import ErrorRetry from '@/components/ErrorRetry';
import RichTextRenderer from '@/components/RichTextRenderer';
import {
  ListRowsSkeleton,
  OwnerHiddenNote,
  PaneFailure,
  PaneHidden,
  useVisited,
  type ProfilePaneProps,
} from './ProfilePaneStates';

function target(comment: UserComment): { href: string; routeHref: string; label: string; icon: React.ReactNode } {
  return comment.kind === 'post'
    ? {
        href: `/forum/${comment.target_id}#reply-${comment.id}`,
        routeHref: `/forum/${comment.target_id}`,
        label: '论坛帖子',
        icon: <MdForum />,
      }
    : {
        href: `/pic/${comment.target_id}#comment-${comment.id}`,
        routeHref: `/pic/${comment.target_id}`,
        label: '图片',
        icon: <MdImage />,
      };
}

function CommentRow({ comment, token, now }: { comment: UserComment; token: string | null; now: number }) {
  const where = target(comment);
  const when = formatCompactDateTime(comment.created_at, now);
  const isPost = comment.kind === 'post';

  const warmImage = (priority: 'background' | 'immediate') => {
    prefetchImageDetail(comment.target_id, { priority })
      .then(({ image }) => decodeDetailStill(detailStillPreview(image)))
      .catch(() => {});
  };

  /* Post reads count a view, so only warm `forumThread` on press (`ForumPostList`); image records,
     comments and route payloads warm on hover/focus/press intent (`app/history/page.tsx`). */
  const pressIntent = useIntentPrefetch(
    isPost ? () => forumThread.prefetch({ id: String(comment.target_id), page: 1, token }) : null,
  );
  const hoverIntent = useIntentPrefetch(() => {
    if (isPost) {
      warmForumTransition();
      prefetchRoutePayload(where.routeHref);
    } else {
      warmDetailTransit();
      prefetchRoutePayload(where.routeHref);
      warmImage('background');
      siteComments.prefetch({ imageId: comment.target_id }, { priority: 'background' });
    }
  });

  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainActivation(event)) return;
    const row = event.currentTarget.parentElement;
    if (isPost) {
      if (!row) return;
      const args = { id: String(comment.target_id), page: 1, token };
      const warmed = forumThread.peek(args).data;
      void forumThread.read(args, { priority: 'immediate' }).catch(() => {});
      const hasReplyOnFirstPage = Boolean(warmed?.comments.some((reply) => reply.id === comment.id));
      /* Fly straight into `#reply-{id}` whenever page 1 holds it (including cold opens whose
         thread lands within `CONTAINER_HOLD_MS`); if already cached on a later page, skip the
         opening transform onto page 1 while still recording the source row so Back shrinks
         `#reply-{id}` into this comment row once located. */
      const knownLaterPage = Boolean(warmed?.post && warmed.total_pages > 1 && !hasReplyOnFirstPage);
      const knownPostFallback = Boolean(warmed?.post && warmed.total_pages <= 1 && !hasReplyOnFirstPage);
      const options = knownLaterPage
        ? { replyId: comment.id, allowFly: false }
        : knownPostFallback
          ? undefined
          : { replyId: comment.id };
      rememberForumOrigin(comment.target_id, row, warmed?.post && !knownLaterPage ? warmed.post : undefined, options);
    } else {
      rememberDetailOrigin(comment.target_id, row);
      warmImage('immediate');
      siteComments.prefetch({ imageId: comment.target_id }, { priority: 'immediate' });
    }
  };

  return (
    <article
      /* Per-comment key disambiguates multiple comments on the same post. */
      data-forum-row={isPost ? `comment:${comment.id}` : undefined}
      data-detail-origin={!isPost ? comment.target_id : undefined}
      className="m3-row relative bg-surface-container-low p-4"
    >
      <Link
        scroll={false}
        href={where.href}
        aria-label={`查看原${where.label}评论：${when}`}
        onClick={onClick}
        onPointerEnter={hoverIntent.onPointerEnter}
        onPointerLeave={hoverIntent.onPointerLeave}
        onFocus={hoverIntent.onFocus}
        onBlur={hoverIntent.onBlur}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          /* Touch has no hover and cancels `useIntentPrefetch`'s 100ms timer on a normal tap, so
             warm the static playback chunk at pointerdown (zero API calls) ahead of `click`. */
          if (isPost) warmForumTransition();
          else warmDetailTransit();
          hoverIntent.onPointerDown(event);
          if (isPost) pressIntent.onPointerDown(event);
        }}
        onPointerCancel={() => {
          pressIntent.onPointerCancel();
          hoverIntent.onPointerCancel();
        }}
        data-ripple=""
        /* Under the content, the row's whole box: its corner is the row's own (the
           grouped list's), so the state layer and the ripple follow it. Inset ring: the
           run of rows sits flush, and an outset one would lie on the neighbours. */
        className="absolute inset-0 rounded-[inherit] state-layer transition-ui focus-visible:outline-hidden focus-visible:inset-ring-2 focus-visible:focus-ring-inset"
      />
      <div className="pointer-events-none relative flex items-start gap-3 [&_a]:pointer-events-auto [&_button]:pointer-events-auto">
        <div className="min-w-0 flex-1">
          <div className="mb-1.5 flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1">
            <Badge tone="primary" icon={where.icon}>
              {where.label}
            </Badge>
            <span className="text-body-s tabular-nums text-on-surface-variant">{when}</span>
          </div>
          <div className="line-clamp-3 text-body-m text-on-surface wrap-anywhere">
            <RichTextRenderer content={comment.content} format="bbcode" />
          </div>
        </div>
      </div>
    </article>
  );
}

const MemoCommentRow = memo(CommentRow);

/**
 * 历史评论 — each row is the comment and a link to where it was written, and **the whole row is
 * the target** (R7-036: the only link was the small badge and date). The row cannot *be* the link:
 * the comment is rich text, whose own links would then be nested inside it, which is invalid and
 * fails invisibly (docs/design/primitives.md#buttons-icons-and-semantics). So the link
 * is a sibling laid under the row's content — the `DropZone` arrangement: the content lets the
 * pointer through to it, except on a link of the comment's own. Forum comments share the forum
 * container transform (`useForumReturn`) and image comments share the history row container
 * transform (`detailTransit`).
 */
export default function CommentsPane({ profile, id, own, ready, active, token, now }: ProfilePaneProps) {
  const visited = useVisited(active);
  const [page, setPage] = useScreenStateFor('profile:comments', id, 1);
  const visible = tabVisible(profile, 'comments', own);
  const read = useResource(userComments, ready && visited && visible ? { id, page, token } : SKIP, {
    keepPrevious: id,
  });
  const rootRef = useRef<HTMLDivElement>(null);
  useForumReturn(rootRef, { active, deps: read.data?.comments });
  useEffect(() => {
    if (!active || !visible) return;
    return runWhenIdle(warmForumTransition);
  }, [active, visible]);

  if (!ready) return <ListRowsSkeleton />;
  if (!visible) return <PaneHidden />;
  const data = read.data;
  if (data === undefined) {
    return read.error ? (
      <PaneFailure error={read.error} title="评论加载失败" onRetry={read.refresh} />
    ) : (
      <ListRowsSkeleton />
    );
  }
  if (data.comments.length === 0 && !read.isPrevious) {
    return <EmptyState size="pane" icon={<MdChatBubbleOutline size={ICON.display} />} title="暂无评论" />;
  }

  const failedTurn = read.isPrevious && Boolean(read.error);
  return (
    <div ref={rootRef} className="mx-auto max-w-4xl" aria-busy={read.isLoading || undefined}>
      {own && hiddenFromVisitors(profile, 'comments') && <OwnerHiddenNote tab="comments" />}
      {failedTurn && (
        <div className="mb-4">
          <ErrorRetry
            size="inline"
            title={`第 ${page} 页加载失败`}
            message={apiErrorMessage(read.error)}
            onRetry={isRetryable(read.error) ? read.refresh : undefined}
          />
        </div>
      )}
      <div className={cn('transition-opacity spring-default-effects', read.isLoading ? 'paging-dim' : 'opacity-100')}>
        {data.comments.map((comment, index) => (
          <MemoCommentRow key={`${comment.kind}-${comment.id}-${index}`} comment={comment} token={token} now={now} />
        ))}
      </div>
      {data.totalPages > 1 && (
        <Pagination
          currentPage={page}
          totalPages={data.totalPages}
          onPageChange={setPage}
          onPrefetchPage={(next) => userComments.prefetch({ id, page: next, token })}
          disabled={read.isLoading}
          className="mt-8"
        />
      )}
    </div>
  );
}

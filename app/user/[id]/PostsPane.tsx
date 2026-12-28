'use client';

import { memo, useEffect, useRef, type MouseEvent } from 'react';
import Link from 'next/link';
import { MdArticle, MdComment, MdThumbUp } from 'react-icons/md';
import { SKIP, useResource } from '@/lib/resource';
import { forumThread, userPosts } from '@/lib/resources';
import { useScreenPage } from '@/lib/screenState';
import { hiddenFromVisitors, tabVisible } from '@/lib/profiles';
import { rememberForumOrigin, useForumReturn, warmForumTransition } from '@/lib/forumTransition';
import { prefetchRoutePayload } from '@/lib/routePayload';
import { useIntentPrefetch } from '@/lib/useIntentPrefetch';
import { isPlainActivation } from '@/lib/richTextLinks';
import { apiErrorMessage, isRetryable } from '@/lib/api/errors';
import { formatCompactDateTime } from '@/lib/format';
import { cn, getAssetUrl, runWhenIdle } from '@/lib/utils';
import { ICON } from '@/lib/icons';
import { MEDIA_SIZES } from '@/lib/mediaSize';
import type { UserPost } from '@/lib/types/user';
import FadeInImage from '@/components/FadeInImage';
import Pagination from '@/components/Pagination';
import EmptyState from '@/components/EmptyState';
import ErrorRetry from '@/components/ErrorRetry';
import {
  ListRowsSkeleton,
  OwnerHiddenNote,
  PaneFailure,
  PaneHidden,
  useVisited,
  type ProfilePaneProps,
} from './ProfilePaneStates';

function PostRow({ post, token, now }: { post: UserPost; token: string | null; now: number }) {
  /* Warmed on press only — a thread read counts a view on the server, matching `ForumPostList`. */
  const intent = useIntentPrefetch(() => forumThread.prefetch({ id: String(post.id), page: 1, token }));
  const href = `/forum/${post.id}`;
  const page = useIntentPrefetch(() => {
    warmForumTransition();
    prefetchRoutePayload(href);
  });
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainActivation(event)) return;
    const args = { id: String(post.id), page: 1, token };
    const warmed = forumThread.peek(args).data?.post;
    void forumThread.read(args, { priority: 'immediate' }).catch(() => {});
    rememberForumOrigin(post.id, event.currentTarget, warmed);
  };

  return (
    <Link
      scroll={false}
      href={href}
      onClick={onClick}
      onPointerEnter={page.onPointerEnter}
      onPointerLeave={page.onPointerLeave}
      onFocus={page.onFocus}
      onBlur={page.onBlur}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        warmForumTransition();
        page.onPointerDown(event);
        intent.onPointerDown(event);
      }}
      onPointerCancel={() => {
        intent.onPointerCancel();
        page.onPointerCancel();
      }}
      data-forum-row={post.id}
      data-ripple=""
      className="m3-row state-layer block bg-surface-container-low p-4 transition-ui focus-visible:outline-hidden focus-visible:inset-ring-2 focus-visible:focus-ring-inset"
    >
      <div className="flex items-start gap-3">
        {post.cover_image ? (
          <div className="relative size-14 shrink-0 overflow-hidden rounded-sm bg-surface-container-highest">
            <FadeInImage
              src={getAssetUrl(post.cover_image)}
              alt=""
              fill
              sizes={MEDIA_SIZES.micro}
              className="object-cover"
            />
          </div>
        ) : null}
        <div className="min-w-0 flex-1">
          <h3 className="mb-1.5 line-clamp-2 wrap-anywhere text-title-m-emphasized text-on-surface">{post.title}</h3>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-label-m text-on-surface-variant">
            <span className="tabular-nums">{formatCompactDateTime(post.created_at, now)}</span>
            <span className="flex items-center gap-1 whitespace-nowrap tabular-nums">
              <MdComment size={ICON.dense} aria-hidden="true" />
              <span className="sr-only">回复数</span>
              {post.reply_count}
            </span>
            <span className="flex items-center gap-1 whitespace-nowrap tabular-nums">
              <MdThumbUp size={ICON.dense} aria-hidden="true" />
              <span className="sr-only">点赞数</span>
              {post.like_count}
            </span>
          </div>
        </div>
      </div>
    </Link>
  );
}

const MemoPostRow = memo(PostRow);

/**
 * 发布的帖子 — the grouped rows the forum and history lists use. A row is the post's link, warms
 * the route payload on hover/focus and the thread on press, hands the row's rectangle and warmed
 * preview to the thread's container transform (`rememberForumOrigin`), and shrinks back into the
 * row on Back (`useForumReturn`) — the same transition as the forum list.
 */
export default function PostsPane({ profile, id, own, ready, active, token, now }: ProfilePaneProps) {
  const visited = useVisited(active);
  const { page, turnPage } = useScreenPage('profile:posts', id);
  const visible = tabVisible(profile, 'posts', own);
  const read = useResource(userPosts, ready && visited && visible ? { id, page, token } : SKIP, {
    keepPrevious: id,
  });
  const rootRef = useRef<HTMLDivElement>(null);
  useForumReturn(rootRef, { active, deps: read.data?.posts });
  useEffect(() => {
    if (!active || !visible) return;
    return runWhenIdle(warmForumTransition);
  }, [active, visible]);

  if (!ready) return <ListRowsSkeleton />;
  if (!visible) return <PaneHidden />;
  const data = read.data;
  if (data === undefined) {
    return read.error ? (
      <PaneFailure error={read.error} title="帖子加载失败" onRetry={read.refresh} />
    ) : (
      <ListRowsSkeleton />
    );
  }
  if (data.posts.length === 0 && !read.isPrevious) {
    return <EmptyState size="pane" icon={<MdArticle size={ICON.display} />} title="暂无帖子" />;
  }

  const failedTurn = read.isPrevious && Boolean(read.error);
  return (
    <div ref={rootRef} className="mx-auto max-w-4xl" aria-busy={read.isLoading || undefined}>
      {own && hiddenFromVisitors(profile, 'posts') && <OwnerHiddenNote tab="posts" />}
      {/* In-flow rows, so scroll anchoring does what the masonry's needs `FailedTurnHold` for:
          at the list's top the tab row is the anchor and the message shows under it; deeper in,
          the row under the viewer is, and nothing moves. */}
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
      <div
        inert={read.isLoading || undefined}
        className={cn('transition-opacity spring-default-effects', read.isLoading ? 'paging-dim' : 'opacity-100')}
      >
        {data.posts.map((post) => (
          <MemoPostRow key={post.id} post={post} token={token} now={now} />
        ))}
      </div>
      {data.totalPages > 1 && (
        <Pagination
          currentPage={page}
          totalPages={data.totalPages}
          onPageChange={turnPage}
          onPrefetchPage={(next) => userPosts.prefetch({ id, page: next, token })}
          disabled={read.isLoading}
        />
      )}
    </div>
  );
}

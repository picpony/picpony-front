'use client';

import type { ReactNode, RefObject } from 'react';
import StatusIllustration from '@/components/StatusIllustration';
import ErrorRetry from '@/components/ErrorRetry';
import EmptyState from '@/components/EmptyState';
import ImageGridSkeleton from '@/components/ImageGridSkeleton';
import MasonryGrid from '@/components/MasonryGrid';
import Pagination from '@/components/Pagination';
import Skeleton from '@/components/Skeleton';
import { apiErrorMessage, isApiError, isRetryable } from '@/lib/api/errors';
import { formatCount } from '@/lib/format';
import type { ImageSequenceSource } from '@/lib/imageSequence';
import type { ApiResponse } from '@/lib/types/image';
import { cn } from '@/lib/utils';

export interface EmptyAdvice {
  title: string;
  description: ReactNode;
  action?: ReactNode;
}

interface SearchResultsProps {
  /** `waiting`: there is nothing to ask for yet (the semantic parse is still running). */
  waiting: boolean;
  data: ApiResponse | undefined;
  error: unknown;
  /** The rows on screen belong to another page of this search (a page turn in flight or failed). */
  isPrevious: boolean;
  refresh: () => void;
  /** The page the URL asks for, and the page whose pictures are on screen. */
  page: number;
  shownPage: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  onPrefetchPage: (page: number) => void;
  sequence?: ImageSequenceSource;
  gridRef: RefObject<HTMLDivElement | null>;
  /**
   * One per result set, handed to the grid as its `listKey`. The grid defers a page turn to a
   * background render (it keeps the page it had meanwhile); a *different search* must not wait
   * like that — on Back to a cached search the previous search's pictures stood under the
   * restored caption for a frame, and the scroll offset being restored was clamped against
   * their height. A new list key renders the new list at once and whole; a page turn keeps the
   * key and the deferral. It is not a React `key`: remounting the grid rendered a cached Back in
   * chunks instead of whole.
   */
  gridKey: string;
  empty: EmptyAdvice;
  /** Shown under the results (or under the empty state): the semantic parse's feedback. */
  footer?: ReactNode;
  /** The caption row's trailing control, shown once there are pictures to act on. */
  captionAction?: ReactNode;
}

/**
 * The caption row: how many pictures, and which page. **One row whatever arrives**, so nothing
 * can push the grid down after it has painted. A one-tag search's dictionary entry is not here:
 * it is `TagInfo`, above this area, under the field.
 */
function ResultCaption({
  total,
  shownPage,
  action,
}: {
  total: number | null;
  shownPage: number;
  /** A control for the whole result set (分享), at the row's trailing end. */
  action?: ReactNode;
}) {
  return (
    <div className="mb-3 flex min-h-10 items-center gap-3">
      <div
        className="flex min-w-0 flex-1 items-center gap-1.5 text-body-m tabular-nums text-on-surface-variant"
        role="status"
      >
        <div className="shrink-0">
          {total === null ? (
            /* The count's own box while the answer is on its way. */
            <Skeleton className="inline-block h-4 w-24 align-middle" />
          ) : (
            <>
              共 {formatCount(total)} 张{shownPage > 1 ? ` · 第 ${shownPage} 页` : ''}
            </>
          )}
        </div>
      </div>
      {action}
    </div>
  );
}

/**
 * The result area of a text search. Loading is the destination's shape — a caption row and a
 * grid skeleton, never the previous search's pictures under the new caption: retention is
 * scoped to one result set (`keepPrevious` in the screen), so only a page turn keeps its rows,
 * dimmed and busy until the new page lands.
 */
export default function SearchResults({
  waiting,
  data,
  error,
  isPrevious,
  refresh,
  page,
  shownPage,
  totalPages,
  onPageChange,
  onPrefetchPage,
  sequence,
  gridRef,
  gridKey,
  empty,
  footer,
  captionAction,
}: SearchResultsProps) {
  if (waiting || (data === undefined && !error)) {
    return (
      <div aria-busy="true">
        <ResultCaption total={null} shownPage={page} />
        <ImageGridSkeleton />
      </div>
    );
  }

  if (data === undefined) {
    const syntax = isApiError(error) && error.kind === 'syntax';
    const network = isApiError(error) && error.kind === 'network';
    return (
      <>
        <ErrorRetry
          size="pane"
          icon={syntax ? undefined : <StatusIllustration artwork={network ? 'offline' : 'page-error'} />}
          title={syntax ? '搜索语法有误' : '搜索结果加载失败'}
          message={apiErrorMessage(error)}
          onRetry={isRetryable(error) ? refresh : undefined}
        />
        {footer}
      </>
    );
  }

  if (data.images.length === 0) {
    return (
      <>
        <EmptyState
          size="pane"
          icon={<StatusIllustration artwork="search-empty" />}
          title={empty.title}
          description={empty.description}
          action={empty.action}
        />
        {footer}
      </>
    );
  }

  const turning = isPrevious && !error;
  return (
    /* Scroll target for <Pagination>: a page turn lands on the caption, not above the field. */
    <div data-pagination-anchor>
      <ResultCaption total={data.total} shownPage={shownPage} action={captionAction} />
      {isPrevious && error ? (
        /* The page turn failed: the pictures below are the last page that loaded, and the
           screen says so rather than leaving the pager on a page it is not showing. */
        <div className="mb-4">
          <ErrorRetry
            size="inline"
            title={`第 ${page} 页加载失败`}
            message={apiErrorMessage(error)}
            onRetry={isRetryable(error) ? refresh : undefined}
          />
        </div>
      ) : null}
      <div
        ref={gridRef}
        aria-busy={turning || undefined}
        inert={turning || undefined}
        className={cn('transition-opacity spring-default-effects', turning ? 'paging-dim' : 'opacity-100')}
      >
        <MasonryGrid listKey={gridKey} page={shownPage} images={data.images} sequence={sequence} />
      </div>
      {totalPages > 1 && (
        <Pagination
          currentPage={page}
          totalPages={totalPages}
          onPageChange={onPageChange}
          onPrefetchPage={onPrefetchPage}
          disabled={turning}
        />
      )}
      {footer}
    </div>
  );
}

'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import { MdCloudUpload, MdLinkOff, MdSearch, MdSettings, MdUpload } from 'react-icons/md';
import { SKIP, useResource } from '@/lib/resource';
import { useBrowsingFingerprint, useDerpiListKey, userUploads } from '@/lib/resources';
import { useScreenPage } from '@/lib/screenState';
import { createPagedSequence } from '@/lib/imageSequence';
import { useListReveal } from '@/lib/listReveal';
import { hiddenFromVisitors, tabVisible, uploaderTerm } from '@/lib/profiles';
import { apiErrorMessage, isRetryable } from '@/lib/api/errors';
import { apiKeyPrompt, derpiCredential } from '@/lib/derpiCredential';
import { useSession } from '@/lib/hooks';
import { formatCount } from '@/lib/format';
import { ICON } from '@/lib/icons';
import MasonryGrid from '@/components/MasonryGrid';
import ImageGridSkeleton from '@/components/ImageGridSkeleton';
import Skeleton from '@/components/Skeleton';
import Pagination from '@/components/Pagination';
import EmptyState from '@/components/EmptyState';
import ErrorRetry from '@/components/ErrorRetry';
import FailedTurnHold from '@/components/FailedTurnHold';
import Button from '@/components/Button';
import ButtonLink from '@/components/ButtonLink';
/* 编辑资料, the API key, the privacy switches: all of them are 账户's, and the bare address opens
   偏好 (review P5-F3). */
import { settingsHref } from '@/app/settings/tabs';
import { OwnerHiddenNote, PaneFailure, PaneHidden, useVisited, type ProfilePaneProps } from './ProfilePaneStates';

/** A page of the grid — also `lib/prefetchRoute.ts`'s `PROFILE_PER_PAGE`, which warms page 1. */
export const UPLOADS_PER_PAGE = 12;

function UploadsSkeleton() {
  return (
    <div>
      <div className="mb-4 flex h-10 items-center" aria-hidden="true">
        <Skeleton className="h-4 w-20" />
      </div>
      <ImageGridSkeleton entrance={false} />
    </div>
  );
}

/**
 * Public grids use the confirmed profile ID. An owner without one can still see their own
 * uploads with a verified binding. Images from that read never establish public ownership.
 *
 * Every answer that is not a list is its own state rather than a failing tab: an identity not
 * yet verified (only the owner knows why), a tab the owner hides, a refusal, a page past the
 * end. The grid is the gallery's — `MasonryGrid`, its pages a `createPagedSequence` source so the
 * detail's 上一张 / 下一张 cross them, and the return flight turns this list to the picture's page.
 */
export default function UploadsPane({ profile, id, own, ready, active, token }: ProfilePaneProps) {
  const visited = useVisited(active);
  const { user } = useSession();
  const fp = useBrowsingFingerprint();
  const visible = tabVisible(profile, 'uploads', own);
  const owner = own && user?.token === token && user.id === profile.id && String(user.id) === id ? user : null;
  const status = owner?.upstream_credential_status;
  const credential = status === 'key_verified' ? derpiCredential(owner) : null;
  const ownerRevision = credential?.revision;
  const uploader = profile.upstream_identity?.id ?? null;
  const source = credential ? 'private' : (uploader ?? 'unbound');
  const listKey = useDerpiListKey(`profile-uploads:${id}:${source}`, credential, fp);
  const { page, setPage, turnPage } = useScreenPage(
    'profile:uploads',
    credential ? JSON.stringify([id, token, ownerRevision]) : id,
  );
  const query = useMemo(
    () => ({ id, perPage: UPLOADS_PER_PAGE, token, fp, ownerRevision, uploader }),
    [id, token, fp, ownerRevision, uploader],
  );
  /* Retention is scoped to the owner, the session and the viewer's exclusions: a page turn keeps
     its rows, a filter change never shows the rows it just asked to hide. */
  const read = useResource(userUploads, ready && visited && visible ? { ...query, page } : SKIP, {
    keepPrevious: JSON.stringify([id, token, fp, ownerRevision, uploader]),
  });

  const [pane, setPane] = useState<HTMLDivElement | null>(null);
  const [rows, setRows] = useState<HTMLDivElement | null>(null);
  const failureRef = useRef<HTMLDivElement>(null);

  /* The page the rows on screen belong to: while a turn is in flight or has failed the rows are
     the previous page's (`isPrevious`), and 上一张 / 下一张 must walk the page they show. */
  const [dataPage, setDataPage] = useState(page);
  if (read.data !== undefined && !read.isPrevious && dataPage !== page) setDataPage(page);

  const readPage = useCallback(
    async (target: number) => (await userUploads.read({ ...query, page: target })).uploads.map((image) => image.id),
    [query],
  );
  const reveal = useListReveal(readPage, page, setPage, () => pane);
  const uploads = read.data?.uploads;
  const totalPages = read.data?.totalPages ?? null;
  const sequence = useMemo(
    () =>
      uploads && uploads.length > 0
        ? createPagedSequence({
            key: listKey,
            page: dataPage,
            current: { ids: uploads.map((image) => image.id), previews: uploads, totalPages },
            pageSize: UPLOADS_PER_PAGE,
            fetchPage: async (target) => {
              const result = await userUploads.read({ ...query, page: target });
              return {
                ids: result.uploads.map((image) => image.id),
                previews: result.uploads,
                totalPages: result.totalPages,
              };
            },
            reveal,
          })
        : undefined,
    [uploads, dataPage, totalPages, listKey, query, reveal],
  );

  if (!ready) return <UploadsSkeleton />;
  if (!visible) return <PaneHidden />;

  const data = read.data;
  if (data === undefined) {
    if (read.error) return <PaneFailure error={read.error} title="上传记录加载失败" onRetry={read.refresh} />;
    return <UploadsSkeleton />;
  }
  if (data.binding === 'hidden') return <PaneHidden />;
  if (data.binding === 'unbound') {
    if (!own) {
      return (
        <EmptyState
          size="pane"
          icon={<MdLinkOff size={ICON.display} />}
          title="暂无上传记录"
          description="暂无可展示的 Derpibooru 上传记录"
        />
      );
    }
    const prompt = apiKeyPrompt(status, '请在账户设置中绑定 API Key，即可查看自己的上传记录');
    if (!prompt) {
      return <EmptyState size="pane" title="上传记录尚未同步" description="请刷新页面后重试" />;
    }
    return (
      <EmptyState
        size="pane"
        icon={<MdLinkOff size={ICON.display} />}
        {...prompt}
        action={
          <ButtonLink href={settingsHref('account')} variant="tonal" icon={<MdSettings />}>
            前往设置
          </ButtonLink>
        }
      />
    );
  }

  const failedTurn = read.isPrevious && Boolean(read.error);
  // A whole Everything page can be withheld while later (or earlier) pages remain reachable.
  const emptyPage = data.uploads.length === 0 && !read.isPrevious;
  if (emptyPage && (data.totalPages === 1 || page > data.totalPages)) {
    if (page > 1) {
      return (
        <EmptyState
          size="pane"
          title="此页暂无图片"
          action={
            <Button variant="tonal" onClick={() => turnPage(1)}>
              回到第一页
            </Button>
          }
        />
      );
    }
    return own ? (
      <EmptyState
        size="pane"
        icon={<MdCloudUpload size={ICON.display} />}
        title="暂无上传记录"
        description="在当前内容筛选设置下，暂无可显示的图片"
        action={
          <ButtonLink href="/upload" variant="tonal" icon={<MdUpload />}>
            发布图片
          </ButtonLink>
        }
      />
    ) : (
      <EmptyState
        size="pane"
        icon={<MdCloudUpload size={ICON.display} />}
        title="暂无上传记录"
        description="在当前内容筛选设置下，暂无可显示的图片"
      />
    );
  }

  const term = credential ? null : uploaderTerm(profile);
  return (
    <div ref={setPane} aria-busy={read.isLoading || undefined}>
      {credential ? (
        <p className="mb-4 text-body-s text-on-surface-variant">仅自己可见，核验账号后可公开展示</p>
      ) : own && hiddenFromVisitors(profile, 'uploads') ? (
        <OwnerHiddenNote tab="uploads" />
      ) : null}
      {/* Only a public uploader term can be opened in /search. */}
      <div className="mb-4 flex min-h-10 flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <p className="text-body-m text-on-surface-variant tabular-nums">共 {formatCount(data.total)} 张</p>
        {term && (
          <ButtonLink href={`/search?q=${encodeURIComponent(term)}`} variant="text" size="xs" icon={<MdSearch />}>
            {own ? '搜索我的作品' : '搜索该用户的作品'}
          </ButtonLink>
        )}
      </div>
      {failedTurn && (
        <div ref={failureRef} className="mb-4">
          <ErrorRetry
            size="inline"
            title={`第 ${page} 页加载失败`}
            message={apiErrorMessage(read.error)}
            onRetry={isRetryable(read.error) ? read.refresh : undefined}
          />
        </div>
      )}
      <div
        ref={setRows}
        inert={read.isLoading || undefined}
        className={`transition-opacity spring-default-effects ${read.isLoading ? 'paging-dim' : 'opacity-100'}`}
      >
        {/* The pane already owns its entrance; the card still owns opening the image. */}
        {emptyPage ? (
          <EmptyState size="pane" title="本页没有可显示的图片" />
        ) : (
          <MasonryGrid images={data.uploads} entrance={false} sequence={sequence} listKey={listKey} />
        )}
      </div>
      {data.totalPages > 1 && (
        <Pagination
          currentPage={page}
          totalPages={data.totalPages}
          onPageChange={turnPage}
          onPrefetchPage={(next) => userUploads.prefetch({ ...query, page: next })}
          disabled={read.isLoading}
        />
      )}
      <FailedTurnHold failed={failedTurn} rows={rows} failure={failureRef} />
    </div>
  );
}

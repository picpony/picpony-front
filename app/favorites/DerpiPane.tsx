'use client';

import { usePathname } from 'next/navigation';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { MdCloudUpload, MdKey, MdStarBorder } from 'react-icons/md';
import { SKIP, useResource } from '@/lib/resource';
import { derpiFaves, faveFolders, isCurrentDerpiCredential, useDerpiListKey } from '@/lib/resources';
import { useScreenPage } from '@/lib/screenState';
import { createPagedSequence } from '@/lib/imageSequence';
import { useListReveal } from '@/lib/listReveal';
import { apiErrorMessage, isRetryable } from '@/lib/api/errors';
import { LOOKUP_LIMIT } from '@/lib/api/favorites';
import { freshIndex, importFavourites } from '@/lib/favoritesActions';
import { resolveDefaultFolder, settled } from '@/lib/favorites';
import { useSyncedSetting } from '@/lib/settingsSync';
import { readToken, useSession } from '@/lib/hooks';
import { apiKeyPrompt, derpiCredential } from '@/lib/derpiCredential';
import { formatCount } from '@/lib/format';
import { ICON } from '@/lib/icons';
import Button from '@/components/Button';
import ButtonLink from '@/components/ButtonLink';
import EmptyState from '@/components/EmptyState';
import ErrorRetry from '@/components/ErrorRetry';
import FailedTurnHold from '@/components/FailedTurnHold';
import ImageGridSkeleton from '@/components/ImageGridSkeleton';
import { PageLoadingIndicator } from '@/components/LoadingIndicator';
import MasonryGrid from '@/components/MasonryGrid';
import Pagination from '@/components/Pagination';
import Skeleton from '@/components/Skeleton';
import { showToast } from '@/components/Toast';
import { WithheldNotice, useDeviceRules } from '@/components/favorites/FaveGrid';
import ImportDialog from '@/components/favorites/ImportDialog';
import { runSummary, useProgressRun } from '@/components/favorites/ProgressDialog';
import { settingsHref } from '@/app/settings/tabs';

/** Derpibooru's own page size: one search a page. */
const PER_PAGE = LOOKUP_LIMIT;

/** 已导入 12 张，1 张失败 — and when nothing went in, the backend's own refusal. */
function importSentence(
  result: { imported: number[]; failed: { error: unknown }[] },
  stopped: boolean,
): [string, 'success' | 'warning' | 'error'] {
  const failed = result.failed.length;
  if (failed > 0 && result.imported.length === 0) return [apiErrorMessage(result.failed[0].error, '导入失败'), 'error'];
  const summary = runSummary('已导入', result.imported.length, failed);
  return [stopped ? `已停止：${summary}` : summary, failed > 0 ? 'warning' : 'success'];
}

/**
 * Derpibooru — the account's favourites on Derpibooru itself (`my:faves`, read by PicPony),
 * through the device's content settings like every list here (C11, R5-024): the page says how many
 * it withheld. A missing key is its own state, pointing at the binding in 账户.
 *
 * `导入本页到云端` skips pictures already in PicPony favourites. After the user confirms the
 * count and destination (the default folder or another one), `importFavourites` adds the
 * remaining pictures in batches. The dialog shows progress and offers `停止`.
 */
export default function DerpiPane({ token, active }: { token: string; active: boolean }) {
  const { user, ready } = useSession();
  const owner = ready && user?.token === token ? user : null;
  const credential = useMemo(() => derpiCredential(owner), [owner]);
  const rules = useDeviceRules();
  const listKey = useDerpiListKey('fave-derpi', credential, rules.fp);
  const { page, setPage, turnPage } = useScreenPage('favorites:derpi', JSON.stringify([token, credential?.revision]));
  const read = useResource(derpiFaves, credential ? { ...credential, page } : SKIP, { keepPrevious: listKey });

  const data = read.data;
  const shown = useMemo(
    () =>
      data
        ? rules.withhold(
            data.images,
            data.images.map((image) => image.id),
          )
        : undefined,
    [data, rules],
  );
  const totalPages = data ? Math.max(1, Math.ceil(data.total / PER_PAGE)) : 1;

  const [dataPage, setDataPage] = useState(page);
  if (data !== undefined && !read.isPrevious && dataPage !== page) setDataPage(page);

  const [pane, setPane] = useState<HTMLDivElement | null>(null);
  const [rows, setRows] = useState<HTMLDivElement | null>(null);
  const failureRef = useRef<HTMLDivElement>(null);

  const readPage = useCallback(
    async (target: number) => {
      if (!credential) return [];
      const result = await derpiFaves.read({ ...credential, page: target });
      return rules
        .withhold(
          result.images,
          result.images.map((image) => image.id),
        )
        .images.map((image) => image.id);
    },
    [credential, rules],
  );
  const reveal = useListReveal(readPage, page, setPage, () => pane);
  const images = shown?.images;
  const sequence = useMemo(
    () =>
      credential && images && images.length > 0
        ? createPagedSequence({
            key: listKey,
            page: dataPage,
            current: { ids: images.map((image) => image.id), previews: images, totalPages },
            pageSize: PER_PAGE,
            fetchPage: async (target) => {
              const result = await derpiFaves.read({ ...credential, page: target });
              const kept = rules.withhold(
                result.images,
                result.images.map((image) => image.id),
              ).images;
              return {
                ids: kept.map((image) => image.id),
                previews: kept,
                totalPages: Math.max(1, Math.ceil(result.total / PER_PAGE)),
              };
            },
            reveal,
          })
        : undefined,
    [credential, images, dataPage, totalPages, listKey, rules, reveal],
  );

  /* ---- 导入本页到云端 ---- */
  const folderRead = useResource(faveFolders, active && credential ? { token } : SKIP);
  const folders = folderRead.data?.folders ?? [];
  const stored = useSyncedSetting('defaultFaveFolder');
  const { progress, begin, step, stop, end } = useProgressRun();
  const pathname = usePathname();
  const scope =
    active && pathname === '/favorites' && credential && !read.isPrevious && images?.length
      ? JSON.stringify([listKey, page, images.map((image) => image.id)])
      : null;
  // A retained pane can leave and return to the very same page before freshIndex answers.
  // Invalidate the check and its confirmation by identity, never a write already in progress.
  const [pending, setPending] = useState<{ scope: string; ids: number[] | null } | null>(null);
  const importRef = useRef<typeof pending>(null);
  const setImport = (next: typeof pending) => {
    importRef.current = next;
    setPending(next);
  };
  useLayoutEffect(
    () => () => {
      importRef.current = null;
    },
    [scope],
  );
  if (pending && pending.scope !== scope && !progress) setPending(null);
  const importIds = pending?.ids ?? null;

  const startImport = async () => {
    if (!scope || !images || importRef.current || progress || !credential || !isCurrentDerpiCredential(credential))
      return;
    const request = { scope, ids: null };
    setImport(request);
    const outcome = await settled(freshIndex(token));
    if (importRef.current !== request) return;
    setImport(null);
    if (!isCurrentDerpiCredential(credential)) return;
    if (!outcome.ok) {
      showToast(apiErrorMessage(outcome.error, '收藏加载失败'), 'error');
      return;
    }
    const known = new Set(outcome.value.ids);
    const missing = images.map((image) => image.id).filter((id) => !known.has(id));
    if (missing.length === 0) showToast('本页的图片都已收藏到云端', 'info');
    else setImport({ scope, ids: missing });
  };

  /* The confirm turns into the run in place (`ImportDialog`, M1-010); the dialog closes once the
     run is over — after its meter has landed, when it went to the end (M1-007). */
  const runImport = async (folderId: number) => {
    if (!importIds || importRef.current !== pending || !credential || !isCurrentDerpiCredential(credential)) return;
    const controller = begin('正在导入到云端收藏', '正在导入', importIds.length);
    if (!controller) return;
    const outcome = await settled(
      importFavourites(token, importIds, folderId, { signal: controller.signal, onProgress: step }),
    );
    const stopped = controller.signal.aborted;
    await end(
      controller,
      outcome.ok ? runSummary('已导入', outcome.value.imported.length, outcome.value.failed.length) : null,
    );
    setImport(null);
    if (readToken() !== token) return;
    if (!outcome.ok) {
      showToast(apiErrorMessage(outcome.error, '导入失败'), 'error');
      return;
    }
    showToast(...importSentence(outcome.value, stopped));
  };

  const defaultFolderId = folders.length > 0 ? resolveDefaultFolder(folders, stored).id : stored.id;

  if (!credential) {
    const prompt = apiKeyPrompt(owner?.upstream_credential_status, '绑定后可查看你在 Derpibooru 的收藏');
    if (!prompt) return <PageLoadingIndicator size="pane" indicatorSize="lg" holdFooter label="正在加载账号信息…" />;
    return (
      <EmptyState
        size="pane"
        icon={<MdKey size={ICON.display} />}
        {...prompt}
        action={
          <ButtonLink href={settingsHref('account')} variant="tonal">
            前往设置
          </ButtonLink>
        }
      />
    );
  }
  if (shown === undefined || data === undefined) {
    if (read.error) {
      return (
        <ErrorRetry
          size="pane"
          title="Derpibooru 收藏加载失败"
          message={apiErrorMessage(read.error)}
          onRetry={isRetryable(read.error) ? read.refresh : undefined}
        />
      );
    }
    return (
      <div data-page-loading="">
        <div className="mb-4 flex min-h-10 items-center" aria-hidden="true">
          <Skeleton className="h-4 w-20" />
        </div>
        <ImageGridSkeleton entrance={false} />
      </div>
    );
  }

  const failedTurn = read.isPrevious && Boolean(read.error);
  /* The paging dim, for a turn in flight only: a refresh of the page on screen is not one. */
  const turning = read.isPrevious && read.isLoading;
  return (
    <div ref={setPane} aria-busy={read.isLoading || undefined} data-pagination-anchor="">
      <div className="mb-4 flex min-h-10 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="text-body-m text-on-surface-variant tabular-nums">共 {formatCount(data.total)} 张</p>
        {shown.images.length > 0 && (
          <Button
            variant="tonal"
            icon={<MdCloudUpload />}
            disabled={!scope}
            loading={pending?.ids === null}
            onClick={() => void startImport()}
          >
            导入本页到云端
          </Button>
        )}
      </div>
      <WithheldNotice filtered={shown.filtered} missing={0} />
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
      {shown.images.length === 0 && !read.isPrevious ? (
        shown.filtered > 0 ? (
          <EmptyState size="pane" title="本页没有可显示的图片" />
        ) : (
          <EmptyState size="pane" icon={<MdStarBorder size={ICON.display} />} title="暂无收藏" />
        )
      ) : (
        <div
          ref={setRows}
          inert={turning || undefined}
          className={`transition-opacity spring-default-effects ${turning ? 'paging-dim' : 'opacity-100'}`}
        >
          <MasonryGrid images={shown.images} entrance={false} sequence={sequence} listKey={listKey} />
        </div>
      )}
      {totalPages > 1 && (
        <Pagination
          currentPage={page}
          totalPages={totalPages}
          onPageChange={turnPage}
          onPrefetchPage={(next) => derpiFaves.prefetch({ ...credential, page: next })}
          disabled={turning}
        />
      )}
      <FailedTurnHold failed={failedTurn} rows={rows} failure={failureRef} />
      <ImportDialog
        open={importIds !== null}
        count={importIds?.length ?? 0}
        folders={folders}
        loading={folderRead.data === undefined && !folderRead.error}
        error={folderRead.data === undefined ? folderRead.error : undefined}
        onRetry={isRetryable(folderRead.error) ? folderRead.refresh : undefined}
        defaultFolderId={defaultFolderId}
        progress={progress}
        onStop={stop}
        onClose={() => setImport(null)}
        onConfirm={(folderId) => void runImport(folderId)}
      />
    </div>
  );
}

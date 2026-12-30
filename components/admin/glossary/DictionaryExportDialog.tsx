'use client';

import { useEffect, useRef, useState } from 'react';
import Badge from '@/components/Badge';
import Button from '@/components/Button';
import Card from '@/components/Card';
import EmptyState from '@/components/EmptyState';
import ErrorRetry from '@/components/ErrorRetry';
import Modal from '@/components/Modal';
import { PageLoadingIndicator } from '@/components/LoadingIndicator';
import { showToast } from '@/components/Toast';
import { ApiError, apiErrorMessage, isNotFound, isRetryable } from '@/lib/api/errors';
import { SKIP, useResource } from '@/lib/resource';
import { catalogWrite } from '@/lib/api/adminCatalogTools';
import MutationResult from '../catalogTools/MutationResult';
import { useCatalogMutation } from '../catalogTools/useCatalogMutation';
import { useAdminMutation } from '../useAdminMutation';
import * as admin from '@/lib/api/admin';
import { exportStatus, type DictionaryArgs } from './resources';

type Mode = 'translated' | 'filtered';
type Filters = Omit<DictionaryArgs, 'token' | 'page' | 'limit' | 'target'>;
export default function DictionaryExportDialog({
  open,
  mode,
  token,
  filters,
  resume,
  onClose,
}: {
  open: boolean;
  mode: Mode;
  token: string;
  filters: Filters;
  resume: string | null;
  onClose: (pending: string | null) => void;
}) {
  const [translatedDone, setTranslatedDone] = useState(false);
  const [live, setLive] = useState(open);
  const [jobId, setJobId] = useState(resume);
  const [cancelling, setCancelling] = useState(false);
  const downloadController = useRef<AbortController | null>(null);
  const creation = useCatalogMutation(token);
  const mutation = useAdminMutation(token);
  const busy = creation.busy || mutation.busy;
  const {
    data: job,
    error,
    isLoading,
    refresh,
  } = useResource(exportStatus, live && jobId ? { token, id: jobId } : SKIP);
  const active = !!jobId && !isNotFound(error) && (!job || job.state === 'queued' || job.state === 'running');
  const completed = job?.state === 'completed' ? job : null;
  const empty = completed?.total === 0 && completed.size_bytes === 0;
  const cancelRequested = cancelling || job?.cancel_requested;
  const close = () => {
    if (!creation.busy && !mutation.isPending('cancel') && !mutation.isPending('download'))
      onClose(active ? jobId : null);
  };

  // One timer per settled status. A cancellation refresh supersedes any older GET.
  useEffect(() => {
    if (!open || !active || !job || isLoading || error || busy) return;
    const timer = setTimeout(refresh, 2500);
    return () => clearTimeout(timer);
  }, [open, active, job, isLoading, error, busy, refresh]);
  useEffect(() => () => downloadController.current?.abort(), [token]);

  const start = () => {
    if (busy || jobId || creation.uncertain) return;
    void creation.run(
      () =>
        catalogWrite(async () => {
          const created = await admin.createDictionaryExport(token, {
            keyword: filters.keyword || undefined,
            category: filters.category === 'all' ? undefined : filters.category,
            sort: filters.sort || undefined,
            untranslated: filters.untranslated || undefined,
            wiki_overlap: filters.wiki_overlap || undefined,
            exclude_artist: filters.exclude_artist || undefined,
            exclude_oc: filters.exclude_oc || undefined,
            advanced: filters.advanced || undefined,
            exact: filters.exact || undefined,
          });
          if (typeof created?.id !== 'string' || !created.id || created.state !== 'queued')
            throw new ApiError('invalid');
          return created;
        }),
      (created) => setJobId(created.id),
    );
  };
  const cancel = () => {
    if (!jobId || !active || busy || cancelRequested) return;
    void mutation.run(
      () => admin.cancelDictionaryExport(token, jobId),
      (result) => {
        if (result.cancel_requested) {
          setCancelling(true);
          showToast('已请求安全取消导出', 'info');
        }
        refresh();
      },
      '取消导出失败',
      { key: 'cancel' },
    );
  };
  const download = () => {
    const translated = mode === 'translated';
    if (busy || translatedDone || (!translated && (!completed || empty))) return;
    void mutation.run(
      async () => {
        const controller = new AbortController();
        downloadController.current = controller;
        if (translated) return { bytes: await admin.downloadTranslatedDictionary(token, controller.signal) };
        if (!completed?.size_bytes) throw new ApiError('invalid');
        const bytes = await admin.downloadDictionaryExport(
          token,
          '/editor/dictionary/exports/' + encodeURIComponent(completed.id) + '/download',
          `tags_filtered_${completed.id}.jsonl`,
          controller.signal,
          completed.size_bytes,
        );
        return { bytes };
      },
      ({ bytes }) => {
        if (translated) setTranslatedDone(true);
        showToast(`${translated ? '已下载全部已翻译词条' : '导出完成'} · ${Math.ceil(bytes / 1024)} KiB`, 'success');
      },
      '下载导出文件失败',
      { key: 'download' },
    );
  };
  return (
    <Modal
      isOpen={open}
      onExited={() => setLive(false)}
      title={mode === 'translated' ? '导出全部已翻译' : '导出完整筛选结果'}
      onClose={close}
      closeOnEscape={!busy}
      maxWidth="md"
      footer={
        <>
          <Button variant="text" onClick={close} disabled={busy}>
            关闭
          </Button>
          {mode === 'filtered' && !jobId && (
            <Button variant="filled" loading={creation.busy} onClick={start} disabled={busy || creation.uncertain}>
              创建后台导出
            </Button>
          )}
          {mode === 'translated' && (
            <Button variant="filled" loading={busy} disabled={translatedDone} onClick={download}>
              下载 JSONL
            </Button>
          )}
          {active && (
            <Button
              variant="danger"
              loading={mutation.pendingKeys.has('cancel')}
              disabled={busy || cancelRequested}
              onClick={cancel}
            >
              安全取消
            </Button>
          )}
          {completed && !empty && (
            <Button variant="filled" loading={mutation.pendingKeys.has('download')} onClick={download}>
              下载 JSONL
            </Button>
          )}
          {job && (job.state === 'failed' || job.state === 'cancelled' || job.state === 'expired') && (
            <Button
              variant="tonal"
              disabled={busy}
              onClick={() => {
                setJobId(null);
                setCancelling(false);
              }}
            >
              重新创建
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-4">
        <MutationResult mutation={creation} />
        {!!error && (
          <ErrorRetry
            size="inline"
            title="导出状态加载失败"
            message={apiErrorMessage(error)}
            onRetry={isRetryable(error) ? refresh : undefined}
          />
        )}
        {active && (
          <p className="text-body-s text-on-surface-variant">关闭后任务仍在后台运行，可再次打开此工具查询当前任务。</p>
        )}
        {active && !job && !error && <PageLoadingIndicator size="inline" label="正在查询导出状态…" />}
        {mode === 'filtered' && !jobId && (
          <Card variant="filled" padding="sm" className="space-y-2">
            <p>将导出当前筛选条件匹配的全部标签，不受当前页数限制。</p>
            <div className="flex flex-wrap gap-2">
              {filters.wiki_overlap && <Badge>百科同名</Badge>}
              {filters.exclude_artist && <Badge>排除画师</Badge>}
              {filters.exclude_oc && <Badge>排除 OC</Badge>}
              {filters.untranslated && <Badge>只看未翻译</Badge>}
            </div>
            <p className="text-body-s text-on-surface-variant">
              后台生成 JSONL；任务完成后文件保留 24 小时。每个账号最多同时运行 3 个任务。
            </p>
          </Card>
        )}
        {job && (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={job.state === 'failed' ? 'error' : job.state === 'completed' ? 'success' : 'info'}>
                {
                  {
                    queued: '排队中',
                    running: '正在导出',
                    completed: '已完成',
                    cancelled: '已取消',
                    failed: '导出失败',
                    expired: '已过期',
                  }[job.state]
                }
              </Badge>
              {job.error_code && <span className="text-body-s text-on-surface-variant">{job.error_code}</span>}
            </div>
            {active && (
              <Card variant="filled" padding="sm" className="space-y-3">
                <p className="text-body-m tabular-nums">
                  {job.processed.toLocaleString()} / {job.total === null ? '未知' : job.total.toLocaleString()} 条
                </p>
                {cancelRequested && (
                  <p className="text-body-s text-on-surface-variant">正在安全取消，数据库事务可能需要片刻完成。</p>
                )}
              </Card>
            )}
            {empty && <EmptyState size="inline" title="没有符合筛选条件的词条" />}
            {completed && !empty && (
              <p className="text-body-m">
                共 {job.total?.toLocaleString()} 条，SHA-256：<span className="font-mono break-all">{job.sha256}</span>
              </p>
            )}
            {(job.state === 'failed' || job.state === 'cancelled' || job.state === 'expired') && (
              <p className="text-body-m text-on-surface-variant">
                任务未生成可下载文件。重新创建会启动一个新的导出任务。
              </p>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}

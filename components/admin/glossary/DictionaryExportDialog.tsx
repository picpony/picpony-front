'use client';

import { useState } from 'react';
import Badge from '@/components/Badge';
import Button from '@/components/Button';
import Card from '@/components/Card';
import Modal from '@/components/Modal';
import { PageLoadingIndicator } from '@/components/LoadingIndicator';
import { showToast } from '@/components/Toast';
import { apiErrorMessage } from '@/lib/api/errors';
import { useAdminMutation } from '../useAdminMutation';
import * as admin from '@/lib/api/admin';
import type { DictionaryArgs } from './resources';

type Mode = 'translated' | 'filtered';
type Filters = Omit<DictionaryArgs, 'token' | 'page' | 'limit' | 'target'>;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export default function DictionaryExportDialog({
  open,
  mode,
  token,
  filters,
  onClose,
}: {
  open: boolean;
  mode: Mode;
  token: string;
  filters: Filters;
  onClose: () => void;
}) {
  const [translatedDone, setTranslatedDone] = useState(false);
  const [job, setJob] = useState<admin.DictionaryExportState | null>(null);
  const [error, setError] = useState('');
  const [polling, setPolling] = useState(false);
  const mutation = useAdminMutation(token);
  const close = () => {
    setTranslatedDone(false);
    onClose();
  };
  const busy = mutation.busy || polling;
  const start = () => {
    if (busy || translatedDone) return;
    setError('');
    if (mode === 'translated') {
      void mutation.run(
        () => admin.downloadTranslatedDictionary(token).then((size_bytes) => ({ size_bytes })),
        ({ size_bytes: size }) => {
          setTranslatedDone(true);
          showToast(`已下载全部已翻译词条 · ${Math.ceil(size / 1024)} KiB`, 'success');
        },
        '已翻译词条导出失败',
      );
      return;
    }
    // Creating a job is a one-shot write. If its acknowledgement is lost,
    // do not guess whether the server created the task or repeat the write.
    void mutation.run(
      () =>
        admin.createDictionaryExport(token, {
          keyword: filters.keyword || undefined,
          category: filters.category === 'all' ? undefined : filters.category,
          sort: filters.sort || undefined,
          untranslated: filters.untranslated || undefined,
          wiki_overlap: filters.wiki_overlap || undefined,
          exclude_artist: filters.exclude_artist || undefined,
          exclude_oc: filters.exclude_oc || undefined,
          advanced: filters.advanced || undefined,
          exact: filters.exact || undefined,
        }),
      (created) => {
        setJob({
          id: created.id,
          state: created.state,
          total: null,
          processed: 0,
          size_bytes: null,
          sha256: null,
          error_code: null,
          cancel_requested: false,
          created_at: new Date().toISOString(),
          finished_at: null,
          expires_at: null,
        });
        void poll(created.id);
      },
      '创建导出任务失败',
      { key: 'create' },
    );
  };
  const poll = async (id: string) => {
    setPolling(true);
    setError('');
    try {
      for (;;) {
        const current = await admin.getDictionaryExport(token, id);
        setJob(current);
        if (current.state !== 'queued' && current.state !== 'running') break;
        await sleep(2500);
      }
    } catch (error) {
      setError(apiErrorMessage(error, '读取导出状态失败'));
    } finally {
      setPolling(false);
    }
  };
  const cancel = () => {
    if (
      !job ||
      mutation.isPending('cancel') ||
      mutation.isPending('create') ||
      mutation.isPending('download') ||
      (job.state !== 'queued' && job.state !== 'running')
    )
      return;
    void mutation.run(
      () => admin.cancelDictionaryExport(token, job.id),
      (result) => {
        setJob((current) =>
          current
            ? {
                ...current,
                state: result.state === 'cancelled' ? 'cancelled' : current.state,
                cancel_requested: result.cancel_requested,
              }
            : current,
        );
        if (result.cancel_requested) {
          showToast('已请求安全取消导出', 'info');
          void poll(job.id);
        }
      },
      '取消导出失败',
      { key: 'cancel' },
    );
  };
  const download = () => {
    if (!job || job.state !== 'completed' || busy) return;
    void mutation.run(
      () =>
        admin
          .downloadDictionaryExport(
            token,
            '/editor/dictionary/exports/' + encodeURIComponent(job.id) + '/download',
            `tags_filtered_${job.id}.jsonl`,
          )
          .then((size_bytes) => ({ size_bytes })),
      ({ size_bytes: size }) => showToast(`导出完成 · ${Math.ceil(size / 1024)} KiB`, 'success'),
      '下载导出文件失败',
      { key: 'download' },
    );
  };
  const active = job?.state === 'queued' || job?.state === 'running';
  return (
    <Modal
      isOpen={open}
      title={mode === 'translated' ? '导出全部已翻译' : '导出完整筛选结果'}
      onClose={active || busy ? () => {} : close}
      closeOnEscape={!active && !busy}
      maxWidth="md"
      footer={
        <>
          <Button variant="text" onClick={close} disabled={active || busy}>
            关闭
          </Button>
          {mode === 'filtered' && !job && (
            <Button variant="filled" loading={mutation.pendingKeys.has('create')} onClick={start} disabled={busy}>
              创建后台导出
            </Button>
          )}
          {mode === 'translated' && (
            <Button variant="filled" loading={busy} disabled={translatedDone} onClick={start}>
              下载 JSONL
            </Button>
          )}
          {active && (
            <Button
              variant="danger"
              loading={mutation.pendingKeys.has('cancel')}
              disabled={mutation.pendingKeys.has('cancel')}
              onClick={cancel}
            >
              安全取消
            </Button>
          )}
          {job?.state === 'completed' && (
            <Button variant="filled" loading={mutation.pendingKeys.has('download')} onClick={download}>
              下载 JSONL
            </Button>
          )}
          {job && (job.state === 'failed' || job.state === 'cancelled' || job.state === 'expired') && (
            <Button variant="tonal" disabled={busy} onClick={() => setJob(null)}>
              重新创建
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-4">
        {error && (
          <Card variant="filled" padding="sm">
            <p className="text-body-m text-error wrap-anywhere">{error}</p>
            {job && (
              <Button size="xs" variant="text" disabled={busy} onClick={() => void poll(job.id)}>
                重新查询状态
              </Button>
            )}
          </Card>
        )}
        {mode === 'filtered' && !job && (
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
                {polling && <PageLoadingIndicator size="inline" label="正在更新导出进度…" />}
                {job.cancel_requested && (
                  <p className="text-body-s text-on-surface-variant">正在安全取消，数据库事务可能需要片刻完成。</p>
                )}
              </Card>
            )}
            {job.state === 'completed' && (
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

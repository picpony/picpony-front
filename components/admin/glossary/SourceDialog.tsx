'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { MdCloudUpload, MdPhotoLibrary, MdMenuBook, MdRefresh, MdVerified } from 'react-icons/md';
import { useConfirm } from '@/components/ConfirmDialog';
import Modal from '@/components/Modal';
import Button from '@/components/Button';
import DropZone from '@/components/DropZone';
import ProgressBar from '@/components/ProgressBar';
import Badge from '@/components/Badge';
import { ApiError, apiErrorMessage, isRetryable } from '@/lib/api/errors';
import { sourceDecision, sendSource } from '@/lib/api/admin';
import { formatDateTime } from '@/lib/format';
import { useResource } from '@/lib/resource';
import { sourceJobs } from './resources';
import { useAdminMutation } from '../useAdminMutation';
import { AdminNote } from '../AdminForm';

const labels = {
  uploading: '等待上传',
  queued: '等待校验',
  running: '校验与整理中',
  preview: '待确认发布',
  publishing: '正在发布',
  completed: '已发布',
  failed: '未发布',
  cancelled: '已取消',
};
const names = { tags: '词库', images: '图片索引' };
const metrics: Record<string, string> = {
  created: '新增',
  updated: '更新',
  skipped: '保持不变',
  long: '过长',
  conflicts: '重名冲突',
  images: '图片',
  links: '标签关系',
  excluded: '排除零号关系',
};
const size = (n: number) => (n < 1048576 ? Math.ceil(n / 1024) + ' KiB' : (n / 1048576).toFixed(1) + ' MiB');
export default function SourceDialog({
  token,
  open,
  publication,
  onWatch,
  onClose,
  onPublished,
}: {
  token: string;
  open: boolean;
  publication: string | null;
  onWatch: (id: string | null) => void;
  onClose: () => void;
  onPublished: () => void;
}) {
  const session = useId();
  const [file, setFile] = useState<File | null>(null);
  const [checking, setChecking] = useState(false);
  const [sent, setSent] = useState(0);
  const [fileError, setFileError] = useState('');
  const [nonce, reload] = useState(0);
  const mutation = useAdminMutation(token);
  const { confirmThen, confirmDialog } = useConfirm();
  const published = useRef(onPublished);
  useEffect(() => {
    published.current = onPublished;
  }, [onPublished]);

  // Never enable another decision against the snapshot that preceded a write.
  const {
    data: snapshot,
    error,
    isLoading,
    isPrevious,
    refresh,
  } = useResource(sourceJobs, { token, request: `${session}:${nonce}` }, { keepPrevious: token });
  const latest = snapshot?.jobs[0];
  const job = latest && !['completed', 'failed', 'cancelled'].includes(latest.state) ? latest : undefined;
  const busy = mutation.busy;
  const stale = isLoading || isPrevious || !!error || !snapshot;
  const uploading = mutation.pendingKeys.has('upload');
  const deciding = mutation.pendingKeys.has('decision');
  const canPick = !!snapshot && !publication && (!job || (job.state === 'uploading' && job.mine));

  // Publication is asynchronous. Closing the dialog stops uploads, not observation
  // of an accepted publication. A newer job can become the first row in the meantime.
  useEffect(() => {
    if (busy || isLoading) return;
    if (error) {
      if (!publication || !isRetryable(error)) return;
    } else {
      if (!snapshot || isPrevious) return;
      if (publication) {
        const tracked = snapshot.jobs.find((item) => item.id === publication);
        if (tracked?.state !== 'publishing') {
          onWatch(null);
          if (!tracked || tracked.state === 'completed') published.current();
          return;
        }
      } else if (latest?.state === 'publishing') {
        onWatch(latest.id);
        return;
      } else if (!latest || !['queued', 'running'].includes(latest.state)) return;
    }
    const timer = setTimeout(refresh, error ? 10000 : 2500);
    return () => clearTimeout(timer);
  }, [busy, isLoading, isPrevious, error, snapshot, latest, publication, onWatch, refresh]);
  const close = () => {
    if (!mutation.isPending('decision')) onClose();
  };
  function choose(input: File) {
    const tags = input.name.toLowerCase().endsWith('.ppsync');
    if (!input.size || input.size > (tags ? 512 : 8192) * 1048576 || !/\.(ppdata|ppsync)$/i.test(input.name)) {
      setFile(null);
      setFileError('请选择有效的词库包（最多 512 MiB）或图片索引包（最多 8 GiB）');
      return;
    }
    if (job && (job.size !== input.size || job.kind !== (tags ? 'tags' : 'images'))) {
      setFile(null);
      setFileError('请重新选择原数据包，或取消任务后再上传');
      return;
    }
    setFileError('');
    setSent(0);
    setFile(input);
  }
  function decide(action: 'publish' | 'cancel' | 'rollback', id: string) {
    if (busy || stale || publication) return;
    const message =
      action === 'publish'
        ? job?.kind === 'images'
          ? '切换图片索引，上一版将保留供回退。'
          : '按预览更新图片数量与分类，不改译名或属性。词库发布后无法直接撤销。'
        : action === 'cancel'
          ? '放弃本次暂存数据，当前版本不变。'
          : '切换至上一版图片索引，不影响词库。';
    confirmThen(
      action === 'publish' ? '确认发布数据' : action === 'cancel' ? '取消更新任务' : '回退图片索引',
      message,
      () => {
        void mutation
          .run(
            async () => {
              const answer = await sourceDecision(token, id, action);
              if (answer?.id !== id) throw new ApiError('invalid');
              return answer;
            },
            () => {
              setFile(null);
              setFileError('');
              setSent(0);
            },
            '更新任务失败',
            { key: 'decision' },
          )
          .finally(() => {
            reload((v) => v + 1);
            if (action === 'publish') onWatch(id);
          });
      },
    );
  }
  function start() {
    if (!file || stale || fileError || !canPick || busy) return;
    setChecking(Boolean(job?.received));
    setSent(0);
    void mutation
      .run(
        (current) =>
          sendSource(token, file, job, current, (bytes, verifying) => {
            setSent(bytes);
            setChecking(verifying);
          }),
        () => {
          setFile(null);
          setSent(0);
        },
        '上传结果未确认，请刷新任务状态',
        { key: 'upload' },
      )
      .finally(() => reload((v) => v + 1));
  }
  const progress =
    uploading && file
      ? sent / (checking && job?.received ? job.received : file.size)
      : job?.state === 'uploading'
        ? job.received / job.size
        : job?.total && job.processed < job.total
          ? job.processed / job.total
          : undefined;
  return (
    <>
      <Modal
        isOpen={open}
        title="Derpibooru 数据更新"
        maxWidth="lg"
        onClose={close}
        closeOnEscape={!deciding}
        footer={
          <div className="flex w-full flex-wrap items-center justify-end gap-2">
            {job && job.state !== 'publishing' && !busy && (
              <Button variant="text" disabled={stale || !!publication} onClick={() => decide('cancel', job.id)}>
                取消任务
              </Button>
            )}
            <Button variant="text" disabled={deciding} onClick={close}>
              {uploading ? '暂停并关闭' : '关闭'}
            </Button>
            {canPick && (
              <Button
                variant="filled"
                loading={uploading}
                disabled={!file || busy || stale || !!fileError}
                onClick={start}
              >
                {job ? '核对并续传' : '上传并校验'}
              </Button>
            )}
            {job?.state === 'preview' && job.mine && (
              <Button
                variant="filled"
                loading={busy}
                disabled={stale || !!publication}
                onClick={() => decide('publish', job.id)}
              >
                确认发布
              </Button>
            )}
          </div>
        }
      >
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={snapshot?.ready ? 'success' : 'neutral'}>
                {!snapshot ? '读取中' : snapshot.ready ? '图片索引已就绪' : '索引未就绪'}
              </Badge>
              {snapshot?.active && (
                <span className="font-mono text-body-s text-on-surface-variant">{snapshot.active.slice(0, 8)}</span>
              )}
            </div>
            <Button variant="text" size="xs" icon={<MdRefresh />} disabled={busy} onClick={() => reload((v) => v + 1)}>
              刷新
            </Button>
          </div>
          {!!error && <AdminNote tone="warning">{apiErrorMessage(error, '状态读取失败，请刷新核对')}</AdminNote>}
          {canPick && fileError && <AdminNote tone="warning">{fileError}</AdminNote>}
          {canPick && !uploading && (
            <>
              <DropZone
                accept=".ppsync,.ppdata"
                onFile={choose}
                onReject={choose}
                surface="dialog"
                filled={!!file}
                aria-label="选择 Derpibooru 数据包"
              >
                <div className="flex flex-col items-center gap-2 text-center">
                  <span className="rounded-full bg-secondary-container p-3 text-on-secondary-container">
                    <MdCloudUpload size={26} />
                  </span>
                  <span className="text-title-s wrap-anywhere">
                    {file?.name ?? (job ? '重新选择原数据包' : '选择或拖入数据包')}
                  </span>
                  <span className="text-body-s text-on-surface-variant">
                    {file ? size(file.size) : '先校验并预览，确认后才更新'}
                  </span>
                </div>
              </DropZone>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {(
                  [
                    ['词库 · .ppsync', '更新分类与图片数量，保留本站翻译和标记。', MdMenuBook],
                    ['图片索引 · .ppdata', '更新分级统计样本，不会自动设置限制级。', MdPhotoLibrary],
                  ] as const
                ).map(([name, detail, Icon]) => (
                  <div key={name} className="rounded-xl bg-surface-container-highest p-3">
                    <div className="flex items-center gap-2 text-label-l">
                      <Icon size={18} />
                      {name}
                    </div>
                    <p className="mt-1 text-body-s text-on-surface-variant">{detail}</p>
                  </div>
                ))}
              </div>
            </>
          )}
          {(job || uploading) && (
            <section className="space-y-3 rounded-xl bg-surface-container-low p-4" aria-live="polite">
              <div className="flex items-center justify-between gap-2 text-title-s">
                <span>
                  {uploading
                    ? checking
                      ? '核对已上传分片'
                      : '上传中'
                    : job
                      ? names[job.kind] + ' · ' + labels[job.state]
                      : ''}
                </span>
                {job?.state === 'preview' ? (
                  <MdVerified className="text-secondary" size={22} />
                ) : (
                  progress != null && <span className="tabular-nums">{Math.floor(progress * 100)}%</span>
                )}
              </div>
              {job?.source_dump && (
                <p className="text-body-s wrap-anywhere text-on-surface-variant">{job.source_dump}</p>
              )}
              {job?.state !== 'preview' && (
                <ProgressBar value={progress != null ? progress * 100 : undefined} label="更新进度" />
              )}
              {job?.state === 'running' && job.total > 0 && (
                <p className="text-body-s text-on-surface-variant">
                  {job.processed === job.total
                    ? '正在构建数据索引…'
                    : job.processed.toLocaleString() + ' / ' + job.total.toLocaleString() + ' 条'}
                </p>
              )}
              {job?.report && (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {Object.entries(job.report).map(([k, n]) => (
                    <div key={k} className="rounded-lg bg-surface-container-highest p-3">
                      <p className="text-body-s text-on-surface-variant">{metrics[k] ?? k}</p>
                      <p className="text-title-m tabular-nums wrap-anywhere">{n.toLocaleString()}</p>
                    </div>
                  ))}
                </div>
              )}
              {job?.digest && (
                <details className="text-body-s text-on-surface-variant">
                  <summary className="cursor-pointer">文件摘要 · SHA-256</summary>
                  <p className="mt-1 font-mono break-all">{job.digest}</p>
                </details>
              )}
              {job?.state === 'preview' && (
                <p className="text-body-s text-on-surface-variant">
                  {job.kind === 'tags' ? '跳过过长和重名词条，分类以 Derpibooru 为准。' : '仅切换图片索引，词库不变。'}
                  预览保留 24 小时。
                </p>
              )}
              {job && !job.mine && <AdminNote>任务由另一位管理员发起，请联系发起人继续。</AdminNote>}
            </section>
          )}
          {!!snapshot?.jobs.some((j) => j.id !== job?.id) && (
            <section>
              <div className="flex flex-wrap items-center justify-between">
                <h3 className="text-title-s">最近任务</h3>
                {!job && snapshot.previous && (
                  <Button
                    size="xs"
                    variant="text"
                    disabled={busy || stale || !!publication}
                    onClick={() => decide('rollback', snapshot.previous!)}
                  >
                    回退图片索引
                  </Button>
                )}
              </div>
              <ul className="divide-y divide-outline-variant">
                {snapshot.jobs
                  .filter((j) => j.id !== job?.id)
                  .slice(0, 4)
                  .map((j) => (
                    <li key={j.id} className="py-2">
                      <div className="flex items-center justify-between gap-2 text-body-s">
                        <span className="min-w-0 wrap-anywhere">
                          {names[j.kind]} · {j.source_dump || size(j.size)}
                        </span>
                        <Badge
                          tone={j.state === 'completed' ? 'success' : j.state === 'failed' ? 'warning' : 'neutral'}
                        >
                          {labels[j.state]}
                        </Badge>
                      </div>
                      <p className="text-body-s text-on-surface-variant">
                        {formatDateTime(j.created_at)} · {j.id.slice(0, 8)}
                      </p>
                      {j.report && (
                        <details className="mt-2 text-body-s text-on-surface-variant">
                          <summary className="cursor-pointer">查看校验统计</summary>
                          <dl className="mt-2 grid grid-cols-2 gap-2 rounded-xl bg-surface-container-low p-3">
                            {Object.entries(j.report).map(([k, n]) => (
                              <div key={k} className="min-w-0">
                                <dt>{metrics[k] ?? k}</dt>
                                <dd className="text-label-l tabular-nums wrap-anywhere text-on-surface">
                                  {n.toLocaleString()}
                                </dd>
                              </div>
                            ))}
                          </dl>
                        </details>
                      )}
                      {j.error && <p className="text-body-s text-error">{j.error}</p>}
                    </li>
                  ))}
              </ul>
            </section>
          )}
        </div>
      </Modal>
      {confirmDialog}
    </>
  );
}

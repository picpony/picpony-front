'use client';

import { useState } from 'react';
import { MdClose } from 'react-icons/md';
import Button from '@/components/Button';
import Badge from '@/components/Badge';
import Card from '@/components/Card';
import Chip from '@/components/Chip';
import Checkbox from '@/components/Checkbox';
import IconButton from '@/components/IconButton';
import { Input } from '@/components/Input';
import Modal from '@/components/Modal';
import Pagination from '@/components/Pagination';
import Select from '@/components/Select';
import ToggleSwitch from '@/components/ToggleSwitch';
import { useConfirm } from '@/components/ConfirmDialog';
import { showToast } from '@/components/Toast';
import { ApiError } from '@/lib/api/errors';
import { previewDictionaryBatch, commitDictionaryBatch, type BatchPatch, type BatchPreview } from '@/lib/api/admin';
import { AdminNote } from '../AdminForm';
import { useAdminMutation } from '../useAdminMutation';
import { CATEGORY_FILTERS } from './model';
import { FLAGS, MAX_DELETIONS, blocked, describe, toItem, type Flag, type Selection } from './batchModel';

export type BatchMode = 'selection' | 'attributes' | 'quick' | 'delete';
const TITLES = { selection: '已选词条', attributes: '批量编辑标签', quick: '快速标记', delete: '批量删除标签' };
const OPTIONS = [{ value: '', label: '保持原样' }, ...CATEGORY_FILTERS.slice(1)];
const CHOICES = [
  ['保持原样', undefined],
  ['标记', true],
  ['取消标记', false],
] as const;
const SIZE = 12;
type Props = {
  token: string;
  open: boolean;
  mode: BatchMode;
  admin: boolean;
  rows: Selection[];
  visible: ReadonlySet<number>;
  onRemove: (ids: number[]) => void;
  onClose: () => void;
  onCommitted: (ids: number[]) => void;
  onRefresh: () => void;
};

function BatchLines({
  rows,
  page,
  setPage,
  render,
}: {
  rows: Selection[];
  page: number;
  setPage: (page: number) => void;
  render: (row: Selection) => React.ReactNode;
}) {
  const pages = Math.ceil(rows.length / SIZE);
  const current = Math.min(page, Math.max(1, pages));
  return (
    <div data-pagination-anchor="" className="space-y-3">
      <ul className="divide-y divide-outline-variant">
        {rows.slice((current - 1) * SIZE, current * SIZE).map((row) => (
          <li key={row.id} className="flex min-w-0 items-center gap-3 py-3">
            {render(row)}
          </li>
        ))}
      </ul>
      {pages > 1 && <Pagination currentPage={current} totalPages={pages} onPageChange={setPage} siblings={1} />}
    </div>
  );
}

/** A new, keyed session owns each draft. The final write accepts only the
 * server's plan ID; returning to the draft always discards the preview. */
export default function BatchDialog({
  token,
  open,
  mode,
  admin,
  rows,
  visible,
  onRemove,
  onClose,
  onCommitted,
  onRefresh,
}: Props) {
  const [page, setPage] = useState(1);
  const [patch, setPatch] = useState<BatchPatch>({});
  const [flag, setFlag] = useState<Flag>('original_translation');
  const [edits, setEdits] = useState(new Map<number, BatchPatch>());
  const [note, setNote] = useState('');
  const [preview, setPreview] = useState<BatchPreview | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [notice, setNotice] = useState('');
  const { confirmThen, confirmDialog } = useConfirm();
  const mutation = useAdminMutation(token);
  const { busy } = mutation;
  const flags = FLAGS.filter((item) => admin || item.key !== 'sensitive');
  const deleting = mode === 'delete';
  const quick = mode === 'quick';
  const inspecting = mode === 'selection';
  const dirty = !!note.trim() || edits.size > 0 || Object.values(patch).some((value) => value !== undefined);
  const count = quick ? edits.size : rows.length;
  const offscreen = rows.filter((r) => !visible.has(r.id)).length;
  const byId = new Map(preview?.rows.map((row) => [row.id, row]));
  const problems = preview?.rows.filter(blocked).map((row) => row.id) ?? [];
  const allowed = preview?.batch_id && !problems.length && preview.summary.changed > 0;
  const dismiss = () => {
    if (mutation.isPending('commit') || mutation.isPending('preview')) return;
    if (dirty)
      confirmThen('确认放弃修改', '关闭后将丢弃本次修改，已选词条会保留。', onClose, {
        tone: 'danger',
        confirmLabel: '放弃修改',
      });
    else onClose();
  };
  const back = () => {
    setPage(1);
    setPreview(null);
    setConfirmed(false);
    setNotice('');
  };
  const remove = (ids: number[]) => {
    if (ids.length >= rows.length) onClose();
    onRemove(ids);
    setEdits((previous) => {
      const next = new Map(previous);
      for (const id of ids) next.delete(id);
      return next;
    });
    back();
  };
  const request = () => {
    if (busy || !count || inspecting) return;
    setNotice('');
    const items = quick
      ? rows.filter((row) => edits.has(row.id)).map((row) => toItem(row, edits.get(row.id)))
      : rows.map((row) => toItem(row, deleting ? undefined : patch));
    void mutation.run(
      () => previewDictionaryBatch(token, { operation: deleting ? 'delete' : 'attributes', items, note: note.trim() }),
      (result) => {
        if (result.rows.some(blocked)) onRefresh();
        setPreview(result);
        setPage(1);
        setConfirmed(false);
      },
      '预览失败',
      { key: 'preview' },
    );
  };
  const commit = () => {
    if (busy || !preview?.batch_id || !allowed || (deleting && !confirmed)) return;
    const id = preview.batch_id;
    const ids = preview.rows.map((row) => row.id);
    void mutation.run(
      async (isCurrent) => {
        try {
          return await commitDictionaryBatch(token, id);
        } catch (error) {
          if (isCurrent()) {
            back();
            onRefresh();
            const unknown = !(error instanceof ApiError) || error.kind !== 'http' || (error.status ?? 500) >= 500;
            if (unknown) {
              const message = '提交结果尚未确认，请先核对词库和编辑历史，勿重复提交';
              setNotice(message);
              throw new ApiError('invalid', { message });
            }
            setNotice(error.message);
          }
          throw error;
        }
      },
      (result) => {
        showToast((deleting ? '已删除 ' : '已修改 ') + result.changed + ' 个标签', 'success');
        onClose();
      },
      '批量操作失败',
      { key: 'commit', onCommitted: () => onCommitted(ids) },
    );
  };
  const pager = { page, setPage };
  const previewRows = preview
    ? rows
        .filter((row) => byId.has(row.id))
        .sort((a, b) => Number(blocked(byId.get(b.id)!)) - Number(blocked(byId.get(a.id)!)))
    : [];
  const label = (row: Selection) => (
    <div className="min-w-0 flex-1">
      <p className="font-mono text-label-l-emphasized wrap-anywhere">{row.en}</p>
      <p className="text-body-s text-on-surface-variant wrap-anywhere">
        #{row.id} · {CATEGORY_FILTERS.find((c) => c.value === row.category)?.label ?? row.category}
        {!visible.has(row.id) ? ' · 不在当前页' : ''}
      </p>
    </div>
  );
  return (
    <>
      <Modal
        isOpen={open}
        danger={deleting && !!preview}
        title={preview ? (deleting ? '预览删除' : '预览修改') : TITLES[mode]}
        maxWidth="xl"
        onClose={dismiss}
        closeOnEscape={!busy}
        footer={
          preview ? (
            <>
              <Button variant="text" disabled={busy} onClick={back}>
                返回修改
              </Button>
              {problems.length > 0 ? (
                <Button variant="tonal" onClick={() => remove(problems)}>
                  排除异常项
                </Button>
              ) : (
                <Button
                  variant={deleting ? 'danger' : 'filled'}
                  loading={busy}
                  disabled={!allowed || (deleting && !confirmed)}
                  onClick={commit}
                >
                  {deleting ? '确认删除' : '确认保存'}
                </Button>
              )}
            </>
          ) : (
            <>
              <Button variant="text" onClick={dismiss} disabled={busy}>
                {inspecting ? '完成' : '取消'}
              </Button>
              {!inspecting && (
                <Button
                  variant={deleting ? 'danger' : 'filled'}
                  loading={busy}
                  disabled={
                    !count ||
                    (!deleting && !quick && !Object.values(patch).some((value) => value !== undefined)) ||
                    (deleting && count > MAX_DELETIONS)
                  }
                  onClick={request}
                >
                  {deleting ? '预览删除' : '预览修改'}
                </Button>
              )}
            </>
          )
        }
      >
        <div className="space-y-4">
          {notice && <AdminNote tone="warning">{notice}</AdminNote>}
          {preview ? (
            <>
              <Card variant="filled" padding="sm" className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-title-s">
                    {deleting ? '将删除' : '将修改'} {preview.summary.changed} 个
                  </span>
                  {!!preview.summary.unchanged && <Badge>无需修改 {preview.summary.unchanged}</Badge>}
                  {!!preview.summary.conflicts && (
                    <Badge tone="warning">版本冲突或已删除 {preview.summary.conflicts}</Badge>
                  )}
                  {!!preview.summary.denied && <Badge tone="error">权限不足 {preview.summary.denied}</Badge>}
                </div>
                <p className="text-body-s text-on-surface-variant">
                  {problems.length
                    ? '请排除异常项或重新选择词条，再次预览。'
                    : allowed
                      ? '预览有效期为 10 分钟。提交时将再次核对全部词条的版本。'
                      : '所选词条已经是目标状态，无需保存。'}
                </p>
                {note.trim() && <p className="text-body-m wrap-anywhere">备注：{note.trim()}</p>}
              </Card>
              {deleting && !!allowed && (
                <Checkbox
                  checked={confirmed}
                  onChange={setConfirmed}
                  disabled={busy}
                  label={'确认永久删除 ' + count + ' 个词条，此操作无法撤销'}
                />
              )}
              <BatchLines
                {...pager}
                rows={previewRows}
                render={(row) => {
                  const diff = byId.get(row.id)!;
                  return (
                    <div className="min-w-0 flex-1 space-y-1">
                      {label(row)}
                      <p
                        className={
                          blocked(diff) ? 'text-body-m text-error' : 'text-body-m text-on-surface wrap-anywhere'
                        }
                      >
                        {describe(diff)}
                      </p>
                    </div>
                  );
                }}
              />
            </>
          ) : (
            <>
              <p className="text-body-m text-on-surface-variant">
                已选择 {rows.length} 个词条{offscreen > 0 ? ' · ' + offscreen + ' 个不在当前页' : ''}
                {quick ? ' · 已修改 ' + edits.size + ' 个' : ''}
              </p>
              {deleting && (
                <AdminNote tone="warning">
                  {count > MAX_DELETIONS
                    ? '一次最多删除 200 个，请减少选择。'
                    : '请核对下方词条，确认后将永久删除并通知原译者。'}
                </AdminNote>
              )}
              {mode === 'attributes' && (
                <>
                  <Select
                    label="分类"
                    options={OPTIONS}
                    value={patch.category ?? ''}
                    disabled={busy}
                    onChange={(category) => setPatch({ ...patch, category: category || undefined })}
                  />
                  <div className="divide-y divide-outline-variant">
                    {flags.map(({ key, label }) => (
                      <div key={key} className="flex flex-wrap items-center justify-between gap-3 py-3">
                        <span className="text-label-l">{label}</span>
                        <div className="flex flex-wrap gap-2" role="group" aria-label={label}>
                          {CHOICES.map(([title, value]) => (
                            <Chip
                              key={title}
                              className="max-sm:[&>button]:px-1.5"
                              variant="filter"
                              selected={patch[key] === value}
                              disabled={busy}
                              onClick={() => setPatch({ ...patch, [key]: value })}
                            >
                              {title}
                            </Chip>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}
              {quick && (
                <div className="flex flex-wrap gap-2" role="group" aria-label="选择标记">
                  {flags.map((item) => (
                    <Chip
                      key={item.key}
                      className="max-sm:[&>button]:px-1.5"
                      variant="filter"
                      selected={flag === item.key}
                      disabled={busy}
                      onClick={() => setFlag(item.key)}
                    >
                      {item.label}
                    </Chip>
                  ))}
                </div>
              )}
              {!inspecting && (
                <Input
                  label="操作备注（选填）"
                  maxLength={500}
                  readOnly={busy}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              )}
              {mode !== 'attributes' && (
                <BatchLines
                  {...pager}
                  rows={rows}
                  render={(row) => (
                    <>
                      {label(row)}
                      {quick ? (
                        <>
                          {edits.has(row.id) && <Badge tone="primary">待保存</Badge>}
                          <ToggleSwitch
                            aria-label={'标记 ' + row.en}
                            checked={edits.get(row.id)?.[flag] ?? row[flag]}
                            disabled={busy}
                            onChange={(value) => {
                              const next = new Map(edits);
                              const entry = { ...next.get(row.id) };
                              if (value === row[flag]) delete entry[flag];
                              else entry[flag] = value;
                              if (Object.keys(entry).length) next.set(row.id, entry);
                              else next.delete(row.id);
                              setEdits(next);
                            }}
                          />
                        </>
                      ) : (
                        <IconButton
                          size="sm"
                          icon={<MdClose />}
                          aria-label={'移除 ' + row.en}
                          disabled={busy}
                          onClick={() => remove([row.id])}
                        />
                      )}
                    </>
                  )}
                />
              )}
            </>
          )}
        </div>
      </Modal>
      {confirmDialog}
    </>
  );
}

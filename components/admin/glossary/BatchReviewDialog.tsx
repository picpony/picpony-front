'use client';

import { useState } from 'react';
import Badge from '@/components/Badge';
import Button from '@/components/Button';
import Card from '@/components/Card';
import Checkbox from '@/components/Checkbox';
import EmptyState from '@/components/EmptyState';
import ErrorRetry from '@/components/ErrorRetry';
import { Input, Textarea } from '@/components/Input';
import { PageLoadingIndicator } from '@/components/LoadingIndicator';
import Modal from '@/components/Modal';
import Pagination from '@/components/Pagination';
import Select from '@/components/Select';
import { useConfirm } from '@/components/ConfirmDialog';
import { showToast } from '@/components/Toast';
import { SKIP, useResource } from '@/lib/resource';
import * as api from '@/lib/api/admin';
import { ApiError, apiErrorMessage, isRetryable } from '@/lib/api/errors';
import { AdminNote } from '../AdminForm';
import { useAdminMutation } from '../useAdminMutation';
import { batchRecords, batchDetail } from './resources';
import { historyTime, CATEGORY_FILTERS } from './model';

const OPERATIONS = { attributes: '修改属性', delete: '批量删除', undo: '撤销操作', correction: '纠正译名' };
const METHODS = [
  { value: 'alias', label: '只移除错误别名' },
  { value: 'replace', label: '精确替换译名或别名' },
  { value: 'reset', label: '清空主译名和全部别名' },
];
function display(value: api.ReviewSnapshot) {
  if (value.cn !== undefined) return [value.cn || '未翻译', ...(value.aliases ?? [])].join('、');
  return [
    CATEGORY_FILTERS.find((item) => item.value === value.category)?.label ?? value.category,
    value.original_translation && '原创',
    value.restricted && '限制级',
    value.sensitive && '敏感',
  ]
    .filter(Boolean)
    .join(' · ');
}
function ReviewRows({
  rows,
  checked,
  onChange,
}: {
  rows: api.ReviewRow[];
  checked?: ReadonlySet<number>;
  onChange?: (id: number) => void;
}) {
  const [page, setPage] = useState(1);
  const pages = Math.ceil(rows.length / 12);
  const current = Math.min(page, Math.max(1, pages));
  return (
    <div className="space-y-3" data-pagination-anchor="">
      <ul className="divide-y divide-outline-variant">
        {rows.slice((current - 1) * 12, current * 12).map((row) => (
          <li key={row.id} className="flex items-start gap-3 py-3">
            {checked && onChange && (
              <Checkbox
                aria-label={'纠正 ' + row.before.en}
                checked={checked.has(row.id)}
                onChange={() => onChange(row.id)}
              />
            )}
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-label-l-emphasized wrap-anywhere">{row.before.en}</span>
                {row.primary !== undefined && <Badge>{row.primary ? '主译名匹配' : '别名匹配'}</Badge>}
              </div>
              <p className="text-body-m text-on-surface-variant wrap-anywhere">原值：{display(row.before)}</p>
              <p className="text-body-m text-on-surface wrap-anywhere">
                {row.after ? '改为：' + display(row.after) : '已删除'}
              </p>
            </div>
          </li>
        ))}
      </ul>
      {pages > 1 && <Pagination currentPage={current} totalPages={pages} onPageChange={setPage} siblings={1} />}
    </div>
  );
}
type Props = {
  open: boolean;
  token: string;
  history: boolean;
  onClose: () => void;
  onCommitted: (ids: number[]) => void;
  onRefresh: () => void;
};
export default function BatchReviewDialog({ open, token, history, onClose, onCommitted, onRefresh }: Props) {
  const [live, setLive] = useState(open);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<api.BatchRecord | null>(null);
  const [preview, setPreview] = useState<api.ReviewPreview | null>(null);
  const [method, setMethod] = useState<api.CorrectionMethod>('alias');
  const [text, setText] = useState('');
  const [replacement, setReplacement] = useState('');
  const [note, setNote] = useState('');
  const [exclude, setExclude] = useState<number[]>([]);
  const [checked, setChecked] = useState(new Set<number>());
  const [confirmed, setConfirmed] = useState(false);
  const { confirmThen, confirmDialog } = useConfirm();
  const mutation = useAdminMutation(token);
  const { busy } = mutation;
  const list = useResource(batchRecords, history && live ? { token, page } : SKIP, { keepPrevious: token });
  const detail = useResource(batchDetail, history && live && selected ? { token, id: selected.id } : SKIP);
  const read = selected ? detail : list;
  const pages = Math.ceil((list.data?.total ?? 0) / 12);
  const terms = [
    ...new Set(
      text
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => s && s !== '未翻译' && s.toLowerCase() !== 'untranslated'),
    ),
  ];
  const undoable =
    selected && !selected.undone && (selected.operation === 'attributes' || selected.operation === 'correction');
  const reset = method === 'reset' && !history;
  const partial = preview && !history && checked.size !== preview.rows.length;
  const dismiss = () => {
    if (mutation.isPending()) return;
    if (!history && (text.trim() || note.trim() || replacement.trim()))
      confirmThen('确认放弃纠错', '关闭后将丢弃本次纠错内容。', onClose, { tone: 'danger', confirmLabel: '放弃' });
    else onClose();
  };
  const back = () => {
    if (preview) {
      setPreview(null);
      setExclude([]);
      setConfirmed(false);
    } else setSelected(null);
  };
  const request = (omit: number[] = []) => {
    if (busy) return;
    void mutation.run(
      () =>
        selected
          ? api.previewUndo(token, selected.id)
          : api.previewCorrection(token, {
              method,
              terms,
              replacement: method === 'replace' ? replacement.trim() : undefined,
              note: note.trim(),
              exclude: omit,
            }),
      (result) => {
        setExclude(omit);
        setConfirmed(false);
        setChecked(new Set(result.rows.map((r) => r.id)));
        setPreview(result);
      },
      '预览失败',
    );
  };
  const submit = () => {
    if (busy || !preview?.batch_id || partial || (reset && !confirmed)) return;
    const id = preview.batch_id;
    void mutation.run(
      async (isCurrent) => {
        try {
          return await api.commitDictionaryBatch(token, id);
        } catch (error) {
          if (isCurrent()) {
            onRefresh();
            setPreview(null);
            setConfirmed(false);
            setExclude([]);
            setSelected(null);
            if (!(error instanceof ApiError) || error.kind !== 'http' || (error.status ?? 500) >= 500) {
              throw new ApiError('invalid', { message: '提交结果尚未确认，请先核对操作记录' });
            }
          }
          throw error;
        }
      },
      (result) => {
        showToast((history ? '已撤销 ' : '已纠正 ') + result.changed + ' 个词条', 'success');
        onClose();
      },
      '提交失败',
      { onCommitted: () => onCommitted(preview.rows.map((row) => row.id)) },
    );
  };
  const title = preview
    ? history
      ? '预览撤销'
      : '预览纠错'
    : selected
      ? '批次详情'
      : history
        ? '批量操作记录'
        : '批量纠错';
  return (
    <>
      <Modal
        isOpen={open}
        danger={reset && !!preview}
        onExited={() => setLive(false)}
        title={title}
        onClose={dismiss}
        closeOnEscape={!busy}
        maxWidth="xl"
        footer={
          <>
            <Button variant="text" disabled={busy} onClick={preview || selected ? back : dismiss}>
              {preview || selected ? '返回' : history ? '关闭' : '取消'}
            </Button>
            {preview ? (
              partial ? (
                <Button
                  variant="tonal"
                  loading={busy}
                  disabled={!checked.size}
                  onClick={() =>
                    request([...exclude, ...preview.rows.filter((row) => !checked.has(row.id)).map((row) => row.id)])
                  }
                >
                  重新预览
                </Button>
              ) : (
                <Button
                  variant={reset ? 'danger' : 'filled'}
                  disabled={!preview.batch_id || (reset && !confirmed)}
                  loading={busy}
                  onClick={submit}
                >
                  {history ? '确认撤销' : '确认纠正'}
                </Button>
              )
            ) : history ? (
              undoable && (
                <Button
                  variant="tonal"
                  disabled={!detail.data || !!detail.error}
                  loading={busy}
                  onClick={() => request()}
                >
                  预览撤销
                </Button>
              )
            ) : (
              <Button
                variant="filled"
                disabled={!terms.length || terms.length > 200 || (method === 'replace' && !replacement.trim())}
                loading={busy}
                onClick={() => request()}
              >
                预览纠错
              </Button>
            )}
          </>
        }
      >
        <div className="space-y-4" data-pagination-anchor="">
          {preview ? (
            <>
              <AdminNote tone={partial || reset ? 'warning' : 'neutral'}>
                {history
                  ? '仅当所有词条自该批次后均未被修改时，才能撤销。'
                  : partial
                    ? '已调整范围，请重新预览后再提交。'
                    : '将纠正 ' + preview.rows.length + ' 个词条。取消勾选可排除词条。'}
              </AdminNote>
              {!!preview.missing?.length && (
                <p className="text-body-s text-on-surface-variant wrap-anywhere">
                  未匹配：{preview.missing.join('、')}
                </p>
              )}
              {reset && !!preview.batch_id && !partial && (
                <Checkbox
                  checked={confirmed}
                  onChange={setConfirmed}
                  disabled={busy}
                  label="确认清空这些词条的主译名及全部别名"
                />
              )}
              {preview.rows.length ? (
                <ReviewRows
                  key={preview.batch_id}
                  rows={preview.rows}
                  checked={history ? undefined : checked}
                  onChange={(id) => {
                    if (busy) return;
                    const next = new Set(checked);
                    if (next.has(id)) next.delete(id);
                    else next.add(id);
                    setChecked(next);
                    setConfirmed(false);
                  }}
                />
              ) : (
                <EmptyState size="inline" title="没有需要修改的词条" />
              )}
            </>
          ) : !history ? (
            <>
              <Select
                label="纠错方式"
                disabled={busy}
                value={method}
                options={METHODS}
                onChange={(v) => setMethod(v as api.CorrectionMethod)}
              />
              {reset && (
                <AdminNote tone="warning">
                  命中主译名或任一别名都会将整个词条恢复为未翻译。请在预览中逐条核对。
                </AdminNote>
              )}
              <Textarea
                label="错误译名"
                rows={5}
                readOnly={busy}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="每行一个译名，按完整文本匹配"
                helper={'去重后 ' + terms.length + ' / 200 个，自动跳过空行和未翻译标记'}
              />
              {method === 'replace' && (
                <Input
                  label="替换为"
                  maxLength={300}
                  readOnly={busy}
                  value={replacement}
                  onChange={(e) => setReplacement(e.target.value)}
                />
              )}
              <Input
                label="操作备注（选填）"
                maxLength={500}
                readOnly={busy}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </>
          ) : read.error ? (
            <ErrorRetry
              size="inline"
              title="操作记录加载失败"
              message={apiErrorMessage(read.error)}
              onRetry={isRetryable(read.error) ? read.refresh : undefined}
            />
          ) : !read.data ? (
            <PageLoadingIndicator size="inline" label="正在读取操作记录…" className="min-h-36" />
          ) : selected ? (
            <>
              <p className="text-title-s">
                {OPERATIONS[selected.operation]} · {selected.changed} 个词条
              </p>
              <p className="text-body-s text-on-surface-variant wrap-anywhere">
                {selected.actor ?? '已注销账号'} · {historyTime(selected.at)}
              </p>
              {selected.note && <p className="text-body-m wrap-anywhere">{selected.note}</p>}
              <ReviewRows rows={detail.data?.rows ?? []} />
            </>
          ) : list.data?.batches.length ? (
            <>
              {list.data.batches.map((record) => (
                <Card key={record.id} variant="filled" padding="sm" className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="mr-auto text-title-s">
                      {OPERATIONS[record.operation]} · {record.changed} 个
                    </span>
                    {record.undone && <Badge>已撤销</Badge>}
                    <Button variant="text" size="xs" disabled={list.isPrevious} onClick={() => setSelected(record)}>
                      查看详情
                    </Button>
                  </div>
                  <p className="text-body-s text-on-surface-variant wrap-anywhere">
                    {record.actor ?? '已注销账号'} · {historyTime(record.at)}
                  </p>
                  {record.note && <p className="text-body-m wrap-anywhere">{record.note}</p>}
                </Card>
              ))}
              {pages > 1 && <Pagination currentPage={page} totalPages={pages} onPageChange={setPage} siblings={1} />}
            </>
          ) : (
            <EmptyState size="inline" title="暂无批量操作记录" />
          )}
        </div>
      </Modal>
      {confirmDialog}
    </>
  );
}

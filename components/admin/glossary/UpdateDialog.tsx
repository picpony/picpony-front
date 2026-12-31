'use client';
import { useMemo, useRef, useState } from 'react';
import Button from '@/components/Button';
import Badge from '@/components/Badge';
import Checkbox from '@/components/Checkbox';
import Modal from '@/components/Modal';
import DropZone from '@/components/DropZone';
import { Textarea } from '@/components/Input';
import { useConfirm } from '@/components/ConfirmDialog';
import ErrorRetry from '@/components/ErrorRetry';
import { AdminNote } from '../AdminForm';
import { AdminPager } from '../paging';
import { useAdminMutation } from '../useAdminMutation';
import { apiErrorMessage, ApiError } from '@/lib/api/errors';
import { saveDictionaryTag } from '@/lib/api/picpony';
import { requestUuid } from '@/lib/adminMutations';
import { useResource } from '@/lib/resource';
import { importMatches } from './resources';
import {
  parseUpdates,
  compareUpdate,
  MAX_BYTES,
  PAGE_SIZE,
  updateStatus,
  type ReviewLine,
  type TranslationInput,
} from './translationUpdate';

interface Props {
  token: string;
  onCommitted: (ids: number[]) => void;
  onClose: () => void;
}
type Result = '已更新' | '版本冲突' | '结果未确认' | '请求被拒绝';
const labels = { fill: '可补全', replace: '需确认覆盖', unchanged: '无变化', missing: '未找到', ambiguous: '词库重名' };
type Field = 'cn' | 'aliases' | 'description';
function Diff({
  row,
  selected,
  toggle,
  disabled,
}: {
  row: ReviewLine;
  selected?: ReviewLine;
  toggle: (field: Field, checked: boolean) => void;
  disabled: boolean;
}) {
  const { before, after } = row;
  if (!before || !after) return null;
  return (
    <dl className="space-y-2">
      {(
        [
          ['cn', '主译名'],
          ['aliases', '别名'],
          ['description', '简介'],
        ] as const
      ).map(([key, label]) => {
        if (JSON.stringify(before[key]) === JSON.stringify(after[key])) return null;
        const render = (v: string | string[]) => (Array.isArray(v) ? v.join('、') || '（空）' : v || '（空）');
        return (
          <div key={key} className="space-y-1">
            <dt className="text-label-l">
              {selected?.after ? (
                <Checkbox
                  label={label}
                  checked={JSON.stringify(selected.after[key]) !== JSON.stringify(before[key])}
                  disabled={disabled}
                  onChange={(v) => toggle(key, v)}
                />
              ) : (
                label
              )}
            </dt>
            <dd className="whitespace-pre-wrap wrap-anywhere text-body-s text-on-surface-variant">
              当前：{render(before[key])}
            </dd>
            <dd className="rounded-lg bg-secondary-container p-2 whitespace-pre-wrap wrap-anywhere text-body-m text-on-secondary-container">
              更新为：{render(after[key])}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

export default function UpdateDialog(props: Props) {
  const [text, setText] = useState('');
  const [fileName, setName] = useState('');
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const ticket = useRef(0);
  const [session, setSession] = useState('');
  const parsed = useMemo(() => parseUpdates(text), [text]);
  const blocked = reading || !!error || !!parsed.error || !parsed.tasks.length;
  async function choose(file: File) {
    const id = ++ticket.current;
    setText('');
    setName('');
    setError('');
    setReading(false);
    if (!/\.(json|jsonl)$/i.test(file.name) || !file.size || file.size > MAX_BYTES) {
      setError('请选择非空的 JSON 或 JSONL 文件，最大 900 KiB');
      return;
    }
    setReading(true);
    try {
      const data = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      if (id !== ticket.current) return;
      setText(data);
      setName(file.name);
    } catch {
      if (id === ticket.current) setError('无法读取文件，请检查 UTF-8 编码');
    } finally {
      if (id === ticket.current) setReading(false);
    }
  }
  if (session) return <Review {...props} session={session} tasks={parsed.tasks} back={() => setSession('')} />;
  return (
    <Modal
      isOpen
      title="更新已有翻译"
      maxWidth="xl"
      onClose={props.onClose}
      footer={
        <>
          <Button variant="text" onClick={props.onClose}>
            关闭
          </Button>
          <Button variant="filled" disabled={blocked} onClick={() => setSession(requestUuid())}>
            预览差异（{parsed.tasks.length}）
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <AdminNote>只更新已有标签的主译名、别名和简介。缺失或空白字段保留当前值，不修改分类、热度与标记。</AdminNote>
        <DropZone
          size="sm"
          surface="dialog"
          accept=".json,.jsonl"
          aria-label="选择翻译更新文件"
          onFile={choose}
          onReject={choose}
        >
          <p className="text-body-m wrap-anywhere">
            {reading ? '读取中…' : fileName || '拖入或选择 JSON / JSONL 文件（最多 900 KiB）'}
          </p>
        </DropZone>
        <Textarea
          label="翻译更新数据"
          value={text}
          rows={7}
          onChange={(e) => {
            ++ticket.current;
            setReading(false);
            setName('');
            setError('');
            setText(e.target.value);
          }}
          error={error || parsed.error || undefined}
          helper="支持数组、tags / entries 对象或每行一个 JSON 对象，每次最多 10,000 条。"
          placeholder={'{"en":"pony","cn":"小马","aliases":["小马驹"]}'}
        />
        {parsed.invalid.length > 0 && (
          <AdminNote tone="warning">
            无效行（{parsed.invalid.length}）：{parsed.invalid.slice(0, 20).join('、')}。不会提交。
          </AdminNote>
        )}
        {parsed.duplicates.length > 0 && (
          <AdminNote tone="warning">
            重复行（{parsed.duplicates.length}）：{parsed.duplicates.slice(0, 20).join('、')}。以首次有效记录为准。
          </AdminNote>
        )}
      </div>
    </Modal>
  );
}

function Review({
  tasks,
  session,
  back,
  onClose,
  token,
  onCommitted,
}: Props & { tasks: TranslationInput[]; session: string; back: () => void }) {
  const [page, setPage] = useState(1);
  const [round, setRound] = useState(session);
  const [done, setDone] = useState(new Map<number, Result>());
  const [selected, setSelected] = useState(new Map<number, ReviewLine>());
  const { confirmThen, confirmDialog } = useConfirm();
  const mutation = useAdminMutation(token);
  const [progress, setProgress] = useState(0);
  const current = tasks.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const read = useResource(importMatches, { token, names: current.map((t) => t.en), session: round });
  const rows = read.data?.map((match, i) => compareUpdate(current[i]!, match)) ?? [];
  const busy = mutation.busy;
  const obsolete = rows.some((row) => {
    const old = selected.get(row.source.line);
    return old && (old.before?.revision !== row.before?.revision || old.before?.id !== row.before?.id);
  });
  const disabled = busy || !!read.error || read.isLoading || !read.data;
  const chosen = [...selected.values()];
  const protectedCount = chosen.filter((r) => r.status === 'replace').length;
  const counts = [...done.values()];
  const close = () => {
    if (!mutation.isPending()) onClose();
  };
  const reset = (next: number) => {
    setSelected(new Map());
    setPage(next);
    setRound(requestUuid());
  };
  const navigate = (next: () => void) => {
    if (mutation.isPending()) return;
    if (selected.size)
      confirmThen('放弃本页选择', '尚未提交的勾选将被清除，已更新的标签不受影响。', next, {
        confirmLabel: '放弃选择',
        tone: 'danger',
      });
    else next();
  };
  function commit() {
    if (disabled || obsolete || !chosen.length) return;
    confirmThen(
      '确认更新翻译',
      '本页将逐条更新 ' +
        chosen.length +
        ' 个标签，其中 ' +
        protectedCount +
        ' 个会覆盖已有内容。发生冲突时跳过，不会自动重试。',
      () => {
        setProgress(0);
        void mutation.run(
          async (isCurrent) => {
            const results = new Map<number, Result>();
            const ids: number[] = [];
            for (const row of chosen) {
              if (!isCurrent()) break;
              const t = row.after!;
              const line = row.source.line;
              let stop = false;
              try {
                const answer = await saveDictionaryTag(token, {
                  id: t.id,
                  revision: t.revision,
                  en: t.en,
                  cn: t.cn.trim() || '未翻译',
                  aliases: t.aliases,
                  description: t.description,
                  category: t.category,
                  search_count: t.search_count,
                });
                if (answer?.id !== t.id || answer.revision !== t.revision + 1) throw new ApiError('invalid');
                results.set(line, '已更新');
                ids.push(t.id);
              } catch (err) {
                if (err instanceof ApiError && (err.status === 409 || err.status === 404))
                  results.set(line, '版本冲突');
                else if (err instanceof ApiError && err.kind === 'http' && (err.status ?? 500) < 500) {
                  results.set(line, '请求被拒绝');
                  stop = err.status === 401 || err.status === 403 || err.status === 429;
                } else {
                  results.set(line, '结果未确认');
                  ids.push(t.id);
                  stop = true;
                }
              }
              if (isCurrent()) setProgress(results.size);
              if (stop) break;
            }
            return { results, ids };
          },
          ({ results }) => {
            setDone((prev) => new Map([...prev, ...results]));
            setSelected(new Map());
          },
          '翻译更新失败',
          {
            onCommitted: ({ ids }) => {
              if (ids.length) onCommitted(ids);
            },
          },
        );
      },
      { tone: protectedCount ? 'danger' : 'filled', confirmLabel: '确认更新' },
    );
  }
  return (
    <>
      <Modal
        isOpen
        title="核对翻译差异"
        maxWidth="xl"
        onClose={close}
        closeOnEscape={!busy}
        footer={
          <div className="flex w-full flex-wrap items-center justify-end gap-2">
            <Button variant="text" disabled={busy} onClick={() => navigate(back)}>
              返回编辑
            </Button>
            <Button variant="text" disabled={busy} onClick={close}>
              关闭
            </Button>
            <Button variant="filled" disabled={disabled || obsolete || !selected.size} loading={busy} onClick={commit}>
              更新本页（{selected.size}）
            </Button>
          </div>
        }
      >
        <div className="space-y-3" data-pagination-anchor="">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-title-s">
              共 {tasks.length} 条 · 每页核对 {PAGE_SIZE} 条
            </p>
            <Button
              variant="tonal"
              size="xs"
              disabled={disabled}
              onClick={() =>
                setSelected(
                  new Map(
                    rows.filter((r) => r.status === 'fill' && !done.has(r.source.line)).map((r) => [r.source.line, r]),
                  ),
                )
              }
            >
              只选本页可补全项
            </Button>
          </div>
          <p className="text-body-s text-on-surface-variant">
            勾选词条后可取消不想修改的字段。只提交本页所选内容，未找到或重名的标签不会写入。
          </p>
          {obsolete && (
            <Button size="xs" variant="tonal" disabled={busy} onClick={() => reset(page)}>
              词条已变化，重新核对
            </Button>
          )}
          {busy && (
            <p role="status">
              正在更新 {progress} / {chosen.length}
            </p>
          )}
          {!!done.size && (
            <div role="status" className="flex flex-wrap gap-2">
              {(['已更新', '版本冲突', '请求被拒绝', '结果未确认'] as const).map((label) => (
                <Badge key={label} tone={label === '已更新' ? 'success' : 'warning'}>
                  {label} {counts.filter((v) => v === label).length}
                </Badge>
              ))}
            </div>
          )}
          {counts.includes('结果未确认') && (
            <AdminNote tone="warning">已停止后续提交。请先核对词库，未确认行不会自动重试。</AdminNote>
          )}
          {rows.some((r) => done.get(r.source.line) === '版本冲突') && (
            <Button
              size="xs"
              variant="tonal"
              disabled={busy}
              onClick={() =>
                navigate(() => {
                  setDone((prev) => {
                    const next = new Map(prev);
                    for (const r of rows) if (next.get(r.source.line) === '版本冲突') next.delete(r.source.line);
                    return next;
                  });
                  reset(page);
                })
              }
            >
              重新核对本页冲突
            </Button>
          )}
          {read.error ? (
            <ErrorRetry
              size="inline"
              title="无法核对词库"
              message={apiErrorMessage(read.error)}
              onRetry={() => reset(page)}
            />
          ) : !read.data ? (
            <p role="status">正在核对英文名…</p>
          ) : (
            <ul className="space-y-3">
              {rows.map((row) => {
                const line = row.source.line;
                const result = done.get(line);
                const status = selected.get(line)?.status ?? row.status;
                const selectable = !result && (row.status === 'fill' || row.status === 'replace');
                return (
                  <li key={line} className="min-w-0 space-y-2 rounded-xl bg-surface-container-low p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="min-w-0 font-mono text-title-s wrap-anywhere">
                        {line} · {row.source.en}
                      </span>
                      <Badge
                        tone={result === '已更新' ? 'success' : result || status === 'replace' ? 'warning' : 'neutral'}
                      >
                        {result ?? labels[status]}
                      </Badge>
                    </div>
                    {!result && (
                      <Diff
                        row={row}
                        selected={selected.get(line)}
                        disabled={disabled}
                        toggle={(key, checked) =>
                          setSelected((prev) => {
                            const next = new Map(prev);
                            const chosen = prev.get(line);
                            if (!chosen?.after || !row.after || !row.before) return prev;
                            const after = { ...chosen.after, [key]: checked ? row.after[key] : row.before[key] };
                            if (
                              ['cn', 'aliases', 'description'].every(
                                (k) => JSON.stringify(after[k as Field]) === JSON.stringify(row.before![k as Field]),
                              )
                            )
                              next.delete(line);
                            else next.set(line, { ...chosen, after, status: updateStatus(row.before, after) });
                            return next;
                          })
                        }
                      />
                    )}
                    {selectable && (
                      <Checkbox
                        label={'选择更新 ' + row.source.en}
                        disabled={disabled}
                        checked={selected.has(line)}
                        onChange={(checked) =>
                          setSelected((prev) => {
                            const next = new Map(prev);
                            if (checked) next.set(line, row);
                            else next.delete(line);
                            return next;
                          })
                        }
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          <AdminPager
            page={page}
            totalPages={Math.ceil(tasks.length / PAGE_SIZE)}
            disabled={busy}
            onPageChange={(n) => navigate(() => reset(n))}
          />
        </div>
      </Modal>
      {confirmDialog}
    </>
  );
}

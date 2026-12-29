'use client';

import { formatWikiText, parseWikiText } from './wikiText';
import { useMemo, useRef, useState } from 'react';
import { MdAdd, MdArrowDropDown, MdLock, MdMoreHoriz, MdUploadFile } from 'react-icons/md';
import Badge from '@/components/Badge';
import Button from '@/components/Button';
import Card from '@/components/Card';
import Checkbox from '@/components/Checkbox';
import DataTable, { type Column } from '@/components/DataTable';
import EmptyState from '@/components/EmptyState';
import ErrorRetry from '@/components/ErrorRetry';
import { useConfirm, usePrompt } from '@/components/ConfirmDialog';
import { Textarea } from '@/components/Input';
import Menu from '@/components/Menu';
import Modal from '@/components/Modal';
import SearchInput from '@/components/SearchInput';
import SectionHeader from '@/components/admin/SectionHeader';
import { AdminForm, AdminNote } from '@/components/admin/AdminForm';
import { tableError } from '@/components/admin/queries';
import { AdminPager } from '@/components/admin/paging';
import { useAdminMutation } from '@/components/admin/useAdminMutation';
import { useSettled } from '@/components/admin/useSettled';
import DropZone from '@/components/DropZone';
import { showToast } from '@/components/Toast';
import { ApiError, apiErrorMessage, isRetryable } from '@/lib/api/errors';
import { readToken } from '@/lib/hooks';
import { defineResource, SKIP, useResource } from '@/lib/resource';
import { formatDateTime } from '@/lib/format';
import * as admin from '@/lib/api/admin';
import { dictionaryPage, wikiMatch } from '../glossary/resources';
import type { AdminPanelProps } from '../registry';

type Draft = admin.WikiDraft;
type Wiki = admin.WikiEntry;
const EMPTY: Wiki[] = [];
const SIZE = 50;
const IMPORT_BYTE_LIMIT = admin.WIKI_IMPORT_LIMIT;

function previewWiki(mode: 'json' | 'text', input: string, fillOnly: boolean) {
  const encoder = new TextEncoder();
  if (encoder.encode(input).length > IMPORT_BYTE_LIMIT) return { error: '内容超过 900 KiB，请拆分后导入' };
  let json: unknown[] = [];
  let lines: string[] = [];
  const parsedText = parseWikiText(mode === 'text' ? input : '');
  if (mode === 'json' && input.trim()) {
    try {
      const value = JSON.parse(input);
      const rows = Array.isArray(value) ? value : (value?.entries ?? value?._embedded);
      if (!Array.isArray(rows)) return { error: '请提供数组，或包含 entries、_embedded 数组的对象' };
      json = rows;
    } catch {
      return { error: 'JSON 格式无效，请检查括号和引号' };
    }
  } else if (mode === 'text') {
    if (parsedText.error) return { error: parsedText.error };
    lines = parsedText.lines;
  }
  const count = json.length || lines.filter((line) => line.trim()).length;
  if (count > 10000) return { error: '每次最多导入 10,000 条，请拆分后导入' };
  const body = admin.wikiImportBody(mode, mode === 'json' ? json : lines, fillOnly);
  const bytes = encoder.encode(JSON.stringify(body)).length;
  if (bytes > IMPORT_BYTE_LIMIT) return { error: '补齐字段并编码后请求超过 900 KiB，请拆分后导入' };
  const samples = mode === 'json' ? json.slice(0, 3).map((row) => admin.wikiImportRow(row)) : parsedText.samples;
  return { count, bytes, json, lines, samples };
}

function downloadWiki(rows: Wiki[], page: number, format: 'json' | 'txt') {
  const plain = format === 'txt';
  if (plain && rows.some((row) => /[\r\n]/.test(row.en))) {
    showToast('英文名含换行，请改用 JSON 导出', 'warning');
    return;
  }
  const content = plain ? rows.map(formatWikiText).join('\n') : JSON.stringify(rows.map(admin.wikiImportRow), null, 2);
  const url = URL.createObjectURL(
    new Blob([content], { type: (plain ? 'text/plain' : 'application/json') + ';charset=utf-8' }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = 'wiki_page_' + page + '.' + format;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function signedIn(token: string) {
  if (readToken() !== token) throw new ApiError('http', { status: 401, message: '登录状态已失效，请重新登录' });
}
const wikiEntries = defineResource<
  { token: string; keyword: string; page: number; limit: number },
  { entries: Wiki[]; total_matches: number }
>({
  name: 'admin-wiki-entries',
  key: ({ token, keyword, page, limit }) => [token, keyword, page, limit].join('\n'),
  ttl: 30000,
  maxEntries: 6,
  fetch: ({ token, keyword, page, limit }, signal) => {
    signedIn(token);
    return admin.getWikiEntries(token, { keyword, page, limit }, signal);
  },
});
const wikiDuplicates = defineResource<
  { token: string; page: number; limit: number },
  { entries: Wiki[]; total_matches: number; page: number; limit: number }
>({
  name: 'admin-wiki-duplicates',
  key: ({ token, page, limit }) => [token, page, limit].join('\\n'),
  ttl: 30000,
  maxEntries: 4,
  fetch: ({ token, page, limit }, signal) => {
    signedIn(token);
    return admin.getWikiDuplicates(token, page, limit, signal);
  },
});

function blank(): Draft {
  return {
    en: '',
    alternate: '',
    original_dub: '',
    mandarin_dub: '',
    fan_citation: '',
    official_citation: '',
    description: '',
    locked: false,
  };
}
function draftOf(row: Wiki): Draft {
  return {
    id: row.id,
    expected_revision: row.revision,
    en: row.en,
    alternate: row.alternate,
    original_dub: row.original_dub,
    mandarin_dub: row.mandarin_dub,
    fan_citation: row.fan_citation,
    official_citation: row.official_citation,
    description: row.description,
    locked: row.locked,
  };
}

export default function WikiTab({ token, role, active }: AdminPanelProps) {
  const canEdit = role === 'admin' || role === 'super_admin';
  const [search, setSearch] = useState('');
  const keyword = useSettled(search.trim(), search.trim() ? 350 : 0);
  const [page, setPage] = useState(1);
  const [duplicates, setDuplicates] = useState(false);
  const [entry, setEntry] = useState<{ open: boolean; value: Draft | null; session: number }>({
    open: false,
    value: null,
    session: 0,
  });
  const [selection, setSelection] = useState(new Map<number, Wiki>());
  const [fillOnly, setFillOnly] = useState(true);
  const [importOpen, setImportOpen] = useState(false);
  const [importMode, setImportMode] = useState<'json' | 'text'>('json');
  const [importText, setImportText] = useState('');
  const [importName, setImportName] = useState('');
  const [importError, setImportError] = useState('');
  const [reading, setReading] = useState(false);
  const fileTicket = useRef(0);
  const [report, setReport] = useState('');
  const [toolsOpen, setToolsOpen] = useState(false);

  const mutation = useAdminMutation(token);
  const toolsRef = useRef<HTMLButtonElement>(null);
  const query = { token, page, limit: SIZE };
  const entryRead = useResource(wikiEntries, active && token && !duplicates ? { ...query, keyword } : SKIP, {
    keepPrevious: token + '\n' + keyword,
  });
  const duplicateRead = useResource(wikiDuplicates, active && token && duplicates ? query : SKIP, {
    keepPrevious: token + '\nduplicates',
  });
  const list = duplicates ? duplicateRead : entryRead;
  const rows = list.data?.entries ?? EMPTY;
  const total = list.data?.total_matches ?? 0;
  const pages = Math.max(1, Math.ceil(total / SIZE));
  if (list.data && !list.isPrevious && !list.error && !list.isLoading && page > pages) setPage(pages);
  const { confirmThen, confirmDialog } = useConfirm();
  const { prompt, promptDialog } = usePrompt();
  const refresh = () => {
    wikiEntries.invalidate();
    wikiDuplicates.invalidate();
    wikiMatch.invalidate();
    dictionaryPage.invalidate();
  };
  const openEntry = (value: Draft | null) =>
    setEntry((prev) => ({ open: true, value: value ?? blank(), session: prev.session + 1 }));
  const save = (draft: Draft) => {
    if (!draft.en.trim()) {
      showToast('请填写英文名', 'warning');
      return;
    }
    void mutation.run(
      () => admin.saveWikiEntry(token, draft),
      () => {
        showToast(draft.id ? '已保存百科词条' : '已添加百科词条', 'success');
        setEntry((v) => ({ ...v, open: false }));
      },
      '保存百科词条失败',
      { key: 'save', onCommitted: refresh },
    );
  };
  const remove = (row: Wiki) =>
    confirmThen(
      '确认删除百科词条',
      `确定永久删除「${row.en}」吗？此操作无法恢复。`,
      () => {
        void mutation.run(
          () => admin.deleteWikiEntry(token, row.id, row.revision),
          () => showToast('已删除百科词条', 'success'),
          '删除百科词条失败',
          { key: row.id, onCommitted: refresh },
        );
      },
      { tone: 'danger', confirmLabel: '删除' },
    );
  const runMaintenance = (action: 'merge-alternates' | 'deduplicate' | 'trim-quotes' | 'split-names' | 'clear') => {
    const labels = {
      'merge-alternates': '合并备用英文名',
      deduplicate: '删除重复英文词条',
      'trim-quotes': '清理英文名引号',
      'split-names': '拆分斜杠英文名',
      clear: '清空未锁定百科',
    };
    const execute = (revision?: number) =>
      void mutation.run(
        () => admin.maintainWiki(token, action, revision),
        (result) => {
          const summary =
            action === 'split-names'
              ? '更新 ' + result.updated_count + ' 条，新增 ' + result.inserted_count + ' 条'
              : (action === 'merge-alternates'
                  ? result.merged_count
                  : action === 'trim-quotes'
                    ? result.updated_count
                    : result.deleted_count) + ' 条';
          showToast(
            labels[action] +
              '完成 · ' +
              summary +
              (result.protected_count ? '，保留锁定词条 ' + result.protected_count + ' 条' : ''),
            'success',
          );
        },
        labels[action] + '失败',
        { key: 'maintenance', onCommitted: refresh },
      );
    if (action === 'clear') {
      void prompt({
        title: '清空未锁定百科',
        label: '输入“清空”以确认',
        message: '该操作会永久删除所有未锁定的百科词条，无法撤销。',
        confirmLabel: '永久清空',
      }).then((value) => {
        if (value === '清空') execute();
      });
      return;
    }
    if (action === 'trim-quotes') {
      void mutation.run(
        () => admin.previewWikiTrim(token),
        (preview) => {
          if (!preview.affected_count) {
            showToast('没有需要清理引号的英文名', 'success');
            return;
          }
          confirmThen(
            '确认清理英文名引号',
            <span className="block space-y-2">
              <span className="block">
                仅修改 {preview.affected_count} 条英文名，跳过 {preview.protected_count}{' '}
                条锁定词条。配音、引用和简介等其他内容不变。
              </span>
              {preview.examples.map(({ before, after }, index) => (
                <span key={index} className="block wrap-anywhere">
                  {before} → {after}
                </span>
              ))}
            </span>,
            () => execute(preview.revision),
            { tone: 'filled', confirmLabel: '执行维护' },
          );
        },
        '预览清理范围失败',
        { key: 'maintenance' },
      );
      return;
    }
    const danger = action === 'deduplicate';
    confirmThen(
      '确认' + labels[action],
      `锁定词条不会改动。将对全库执行“${labels[action]}”，操作在事务中完成。${danger ? '请确认已检查查重结果。' : ''}`,
      execute,
      { tone: danger ? 'danger' : 'filled', confirmLabel: '执行维护' },
    );
  };
  const canExport =
    canEdit &&
    active &&
    !!rows.length &&
    !list.isPrevious &&
    !list.isLoading &&
    !list.error &&
    !mutation.busy &&
    (duplicates || keyword === search.trim());
  function resetImport() {
    ++fileTicket.current;
    setReading(false);
    setImportName('');
    setImportError('');
    setReport('');
    setImportText('');
  }
  function closeImport() {
    if (mutation.isPending('import')) return;
    resetImport();
    setImportOpen(false);
    setFillOnly(true);
  }
  async function readFile(file: File) {
    resetImport();
    if (!/\.(txt|json)$/i.test(file.name)) {
      setImportError('只支持 JSON 或 TXT 文件');
      return;
    }
    if (!file.size || file.size > IMPORT_BYTE_LIMIT) {
      setImportError(file.size ? '文件超过 900 KiB，请拆分后导入' : '文件为空，请重新选择');
      return;
    }
    const ticket = fileTicket.current;
    setReading(true);
    try {
      const value = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      if (ticket !== fileTicket.current) return;
      setImportText(value);
      setImportName(file.name);
      setImportMode(file.name.toLowerCase().endsWith('.json') ? 'json' : 'text');
    } catch {
      if (ticket === fileTicket.current) setImportError('请确认文件为 UTF-8 编码后重新选择');
    } finally {
      if (ticket === fileTicket.current) setReading(false);
    }
  }
  const preview = useMemo(() => previewWiki(importMode, importText, fillOnly), [importMode, importText, fillOnly]);
  const importCount = preview.count ?? 0;
  const importBusy = mutation.busy || reading;
  const canImport = canEdit && !importBusy && !importError && !!importCount;
  const startImport = () => {
    if (!canImport || !preview.count) return;
    const { json, lines } = preview;
    confirmThen(
      '确认导入百科',
      '将处理 ' +
        importCount +
        ' 条。已锁定词条会跳过。' +
        (importMode === 'json'
          ? fillOnly
            ? '只补空白字段，不覆盖已有内容。'
            : '未锁定的同名词条将按整条更新，缺失的文本字段会清空。'
          : fillOnly
            ? '仅补空白配音和简介。'
            : '同名词条将更新配音和简介，保留备用名和引用。'),
      () => {
        void mutation.run(
          () =>
            importMode === 'json'
              ? admin.importWikiEntries(token, json, fillOnly)
              : admin.importWikiText(token, lines, fillOnly),
          (result) => {
            const summary =
              '新增 ' +
              result.inserted +
              '，更新 ' +
              result.updated +
              '，跳过 ' +
              result.skipped +
              '，失败 ' +
              result.failed.length;
            if (!result.failed.length) {
              showToast('导入完成：' + summary, 'success');
              resetImport();
              setImportOpen(false);
              setFillOnly(true);
              return;
            }
            setReport(
              summary +
                '。' +
                (importMode === 'json' ? '失败项序号' : '失败行号') +
                '：' +
                result.failed.slice(0, 20).join('、') +
                (result.failed.length > 20 ? '…' : '') +
                '。下方仅保留失败内容，请修正后再导入。',
            );
            setImportName('');
            setImportText(
              importMode === 'json'
                ? JSON.stringify(result.failed.map((n) => json[n - 1]))
                : result.failed.map((n) => lines[n - 1]).join('\n'),
            );
          },
          '百科导入失败',
          { key: 'import', onCommitted: refresh },
        );
      },
      { tone: 'filled', confirmLabel: '开始导入' },
    );
  };
  const chosen = [...selection.values()];
  const frozen = mutation.busy || list.isPrevious || !!list.error || list.isLoading;
  const selectRows = (items: Wiki[], check: boolean) => {
    const next = new Map(selection);
    for (const row of items)
      if (!check) next.delete(row.id);
      else if (!next.has(row.id)) next.set(row.id, row);
    if (next.size > 200) {
      showToast('每次最多选择 200 条', 'warning');
      return;
    }
    setSelection(next);
  };
  function batch(operation: 'lock' | 'unlock' | 'delete') {
    if (!canEdit || !chosen.length || frozen) return;
    const name = { lock: '锁定', unlock: '解锁', delete: '删除' }[operation];
    const hidden = chosen.filter((item) => !rows.some((r) => r.id === item.id)).length;
    confirmThen(
      '确认批量' + name,
      '将' +
        name +
        ' ' +
        chosen.length +
        ' 条百科词条，其中 ' +
        hidden +
        ' 条不在当前页。任一版本冲突将取消整批。' +
        (operation === 'delete' ? '删除后无法恢复。' : ''),
      () => {
        void mutation.run(
          () => admin.batchWiki(token, operation, chosen),
          (answer) => {
            setSelection(new Map());
            showToast('已' + name + ' ' + answer.changed + ' 条，未变化 ' + answer.unchanged + ' 条', 'success');
          },
          '批量操作失败',
          { key: 'batch', onCommitted: refresh },
        );
      },
      { tone: operation === 'lock' ? 'filled' : 'danger', confirmLabel: '确认' + name },
    );
  }
  const columns: Column<Wiki>[] = [
    ...(canEdit
      ? [
          {
            key: 'select',
            header: '选择',
            width: '3rem',
            render: (row: Wiki) => (
              <Checkbox
                aria-label={'选择词条 ' + row.en}
                checked={selection.has(row.id)}
                disabled={frozen}
                onChange={(v) => selectRows([row], v)}
              />
            ),
          },
        ]
      : []),
    {
      key: 'en',
      header: '英文名',
      primary: true,
      width: 'minmax(0,1.5fr)',
      render: (row) => <span className="font-mono text-label-l-emphasized wrap-anywhere">{row.en}</span>,
    },
    {
      key: 'alternate',
      header: '备用名',
      width: 'minmax(0,1fr)',
      render: (row) => <span className="wrap-anywhere">{row.alternate || '—'}</span>,
    },
    {
      key: 'voices',
      header: '配音',
      width: 'minmax(0,1fr)',
      render: (row) => (
        <span className="wrap-anywhere">{[row.original_dub, row.mandarin_dub].filter(Boolean).join(' / ') || '—'}</span>
      ),
    },
    {
      key: 'updated',
      header: '更新',
      width: 'minmax(0,1fr)',
      render: (row) => (
        <span className="text-body-s text-on-surface-variant">
          {row.updated_at ? formatDateTime(row.updated_at) : '—'}
        </span>
      ),
    },
    {
      key: 'state',
      header: '状态',
      render: (row) =>
        row.locked ? (
          <Badge tone="warning">
            <span className="inline-flex items-center gap-1">
              <MdLock />
              已锁定
            </span>
          </Badge>
        ) : (
          <Badge>可编辑</Badge>
        ),
    },
    {
      key: 'actions',
      header: '操作',
      actions: true,
      render: (row) => (
        <div className="flex gap-1">
          <Button size="xs" variant="text" disabled={!canEdit || mutation.busy} onClick={() => openEntry(draftOf(row))}>
            编辑
          </Button>
          {canEdit && (
            <Button size="xs" variant="text" disabled={row.locked || mutation.busy} onClick={() => remove(row)}>
              删除
            </Button>
          )}
        </div>
      ),
    },
  ];
  const maintenanceItems = [
    { value: 'merge-alternates', label: '合并备用英文名' },
    { value: 'deduplicate', label: '按信息完整度删除重复项' },
    { value: 'trim-quotes', label: '清理英文名引号' },
    { value: 'split-names', label: '拆分斜杠英文名' },
    ...(canEdit ? [{ value: 'clear', label: '清空未锁定百科', destructive: true }] : []),
  ];
  return (
    <div className="@container/wiki space-y-4">
      <SectionHeader
        section="wiki"
        subtitle={list.data ? (duplicates ? `${total} 个重复词条` : `共 ${total} 条`) : undefined}
        onRefresh={list.refresh}
        isLoading={list.isLoading && list.data !== undefined}
        actions={
          <>
            {canEdit && (
              <Button variant="surface" icon={<MdUploadFile />} onClick={() => setImportOpen(true)}>
                导入
              </Button>
            )}
            <Button
              ref={toolsRef}
              variant="surface"
              trailingIcon={<MdArrowDropDown />}
              aria-haspopup="menu"
              aria-expanded={toolsOpen}
              onClick={() => setToolsOpen(!toolsOpen)}
            >
              工具
            </Button>
            {canEdit && (
              <Button variant="filled" icon={<MdAdd />} onClick={() => openEntry(null)}>
                添加词条
              </Button>
            )}
          </>
        }
      />
      <Menu
        open={toolsOpen}
        onClose={() => setToolsOpen(false)}
        anchorRef={toolsRef}
        aria-label="百科工具"
        items={[
          { value: 'duplicates', label: duplicates ? '退出查重' : '查重模式' },
          ...(canEdit
            ? [
                { value: 'txt', label: '导出当前页 TXT', disabled: !canExport },
                { value: 'json', label: '导出当前页 JSON', disabled: !canExport },
              ]
            : []),
          ...maintenanceItems.map((item) => ({ ...item, icon: <MdMoreHoriz /> })),
        ]}
        onSelect={(value) => {
          setToolsOpen(false);
          if (value === 'duplicates') {
            setSelection(new Map());
            setDuplicates(!duplicates);
            setPage(1);
          } else if (value === 'txt' || value === 'json') {
            if (canExport && readToken() === token) downloadWiki(rows, page, value);
          } else runMaintenance(value as Parameters<typeof runMaintenance>[0]);
        }}
      />
      <div className="space-y-3">
        <SearchInput
          value={search}
          disabled={duplicates || mutation.busy}
          onChange={(value) => {
            setSelection(new Map());
            setSearch(value);
            setPage(1);
          }}
          placeholder="搜索英文名、备用名或简介…"
          aria-label="搜索百科"
        />
        {duplicates && (
          <Card variant="filled" padding="sm">
            <p className="text-body-s text-on-surface-variant">
              查重按完整英文名忽略大小写。先检查锁定状态和资料完整度，再决定是否执行全库去重。
            </p>
          </Card>
        )}
        {!!list.error && list.data && (
          <ErrorRetry
            size="inline"
            title={duplicates ? '查重读取失败' : '百科读取失败'}
            message={apiErrorMessage(list.error)}
            onRetry={isRetryable(list.error) ? list.refresh : undefined}
          />
        )}
        {canEdit && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl bg-surface-container-low p-3">
            <Checkbox
              label="全选本页"
              checked={!!rows.length && rows.every((r) => selection.has(r.id))}
              disabled={frozen || !rows.length}
              onChange={(v) => selectRows(rows, v)}
            />
            {!!chosen.length && (
              <>
                <Badge>已选 {chosen.length} 条</Badge>
                <Button size="xs" variant="text" onClick={() => setSelection(new Map())} disabled={mutation.busy}>
                  清除选择
                </Button>
                <Button
                  size="xs"
                  variant="tonal"
                  onClick={() => batch('lock')}
                  disabled={frozen || chosen.every((r) => r.locked)}
                >
                  批量锁定
                </Button>
                <Button
                  size="xs"
                  variant="tonal"
                  onClick={() => batch('unlock')}
                  disabled={frozen || chosen.every((r) => !r.locked)}
                >
                  批量解锁
                </Button>
                <Button
                  size="xs"
                  variant="danger-text"
                  onClick={() => batch('delete')}
                  disabled={frozen || chosen.some((r) => r.locked)}
                >
                  批量删除
                </Button>
                {chosen.some((r) => r.locked) && (
                  <span className="text-body-s text-on-surface-variant">已选锁定项，无法批量删除。</span>
                )}
              </>
            )}
          </div>
        )}
        <DataTable<Wiki>
          columns={columns}
          rows={rows}
          rowKey={(row) => row.id}
          listKey={`${duplicates ? 'duplicates' : keyword}\n${page}`}
          loading={!!token && list.data === undefined && !list.error}
          empty={
            duplicates ? (
              <EmptyState size="inline" title="没有重复英文名" />
            ) : keyword ? (
              '没有匹配的百科词条'
            ) : (
              '暂无百科词条'
            )
          }
          {...(list.data === undefined
            ? tableError(
                duplicates ? '百科查重加载失败' : '百科加载失败',
                list.error ? apiErrorMessage(list.error) : '读取失败',
              )
            : {})}
          onRetry={list.error && isRetryable(list.error) ? list.refresh : undefined}
        />
        <AdminPager page={page} totalPages={pages} onPageChange={setPage} disabled={mutation.busy} />
      </div>
      <WikiEditor
        key={entry.session}
        open={entry.open}
        value={entry.value}
        busy={mutation.pendingKeys.has('save')}
        onClose={() => setEntry((v) => ({ ...v, open: false }))}
        onSave={save}
      />
      <Modal
        isOpen={importOpen}
        title="导入百科"
        maxWidth="xl"
        onClose={closeImport}
        closeOnEscape={!mutation.pendingKeys.has('import')}
        footer={
          <>
            <Button variant="text" onClick={closeImport} disabled={mutation.busy}>
              取消
            </Button>
            <Button
              variant="filled"
              onClick={startImport}
              loading={mutation.pendingKeys.has('import')}
              disabled={!canImport}
            >
              预览并导入（{importCount}）
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {(['json', 'text'] as const).map((mode) => (
              <Button
                key={mode}
                disabled={importBusy}
                variant={importMode === mode ? 'filled' : 'text'}
                aria-pressed={importMode === mode}
                onClick={() => {
                  setImportMode(mode);
                  setReport('');
                }}
              >
                {mode === 'json' ? 'JSON' : '文本'}
              </Button>
            ))}
          </div>
          <DropZone
            size="sm"
            surface="dialog"
            accept=".json,.txt,application/json,text/plain"
            aria-label="选择百科导入文件"
            onFile={readFile}
            onReject={readFile}
            disabled={mutation.busy}
          >
            <p className="text-body-m wrap-anywhere">
              {reading ? '读取中…' : importName || '选择或拖入 JSON / TXT 文件（最多 900 KiB）'}
            </p>
          </DropZone>
          {report && (
            <div role="status">
              <AdminNote tone="warning">{report}</AdminNote>
            </div>
          )}
          <Textarea
            readOnly={mutation.busy}
            label={importMode === 'json' ? 'JSON 数据' : '文本数据'}
            rows={7}
            value={importText}
            onChange={(event) => {
              ++fileTicket.current;
              setReading(false);
              setImportError('');
              setImportName('');
              setReport('');
              setImportText(event.target.value);
            }}
            placeholder={importMode === 'json' ? '粘贴数组或 {"entries": [...]}' : '英文名,原配,国语,"可换行的简介"'}
          />
          <Checkbox
            label="只补空白字段，保留已有资料"
            checked={fillOnly}
            disabled={importBusy}
            onChange={setFillOnly}
          />
          {!fillOnly && (
            <AdminNote tone="warning">覆盖模式会替换未锁定的同名词条。JSON 缺少的文本字段将被清空。</AdminNote>
          )}
          {importError && <ErrorRetry size="inline" title="文件无法读取" message={importError} />}
          {preview.error && <AdminNote tone="warning">{preview.error}</AdminNote>}
          {!!preview.count && (
            <section aria-label="导入预览" className="min-w-0 space-y-2 rounded-xl bg-surface-container-low p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-title-s">预览前 {preview.samples.length} 条</h3>
                <Badge>
                  {preview.count} 条 · {Math.ceil(preview.bytes / 1024)} KiB
                </Badge>
              </div>
              <ul className="divide-y divide-outline-variant">
                {preview.samples.map((row, i) => (
                  <li key={i} className="py-2 wrap-anywhere">
                    <p className="text-label-l">
                      {typeof row?.en === 'string' && row.en.trim() && row.en.trim() !== '0'
                        ? row.en.slice(0, 100)
                        : '英文名无效'}
                    </p>
                    <p className="text-body-s text-on-surface-variant">
                      {[row?.original_dub, row?.mandarin_dub]
                        .map((v) => (typeof v === 'string' && v.trim() ? v.slice(0, 80) : '—'))
                        .join(' / ')}
                    </p>
                    {typeof row?.description === 'string' && row.description.trim() && (
                      <p className="mt-1 whitespace-pre-wrap text-body-s wrap-anywhere">
                        {row.description.slice(0, 160)}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
          <AdminNote>
            每次最多 10,000 条，文件和编码后的请求均不超过 900 KiB。
            {importMode === 'json'
              ? '支持数组、entries 和旧版 _embedded。重复英文名以首次有效记录为准，库内重名跳过。'
              : '按英文名、原配、国语、简介分列。含逗号或换行的字段用英文双引号包裹，内部双引号写两次。'}
          </AdminNote>
        </div>
      </Modal>
      {promptDialog}
      {confirmDialog}
    </div>
  );
}

function WikiEditor({
  open,
  value,
  busy,
  onClose,
  onSave,
}: {
  open: boolean;
  value: Draft | null;
  busy: boolean;
  onClose: () => void;
  onSave: (draft: Draft) => void;
}) {
  const [draft, setDraft] = useState<Draft>(value ?? blank());
  const [dirty, setDirty] = useState(false);
  const { confirmThen, confirmDialog } = useConfirm();
  const patch = (next: Partial<Draft>) => {
    setDraft((prev) => ({ ...prev, ...next }));
    setDirty(true);
  };
  const close = () => {
    if (dirty && !busy) {
      confirmThen('确认放弃编辑', '关闭后将丢弃对此百科词条的未保存修改。', onClose, {
        tone: 'danger',
        confirmLabel: '放弃修改',
      });
      return;
    }
    onClose();
  };
  const protectedEntry = !!value?.id && value.locked;
  const save = () => {
    if (!busy && (!protectedEntry || !draft.locked)) onSave(draft);
  };
  return (
    <>
      <Modal
        isOpen={open}
        title={draft.id ? '编辑百科词条' : '添加百科词条'}
        maxWidth="2xl"
        onClose={close}
        closeOnEscape={!busy}
        footer={
          <>
            <Button variant="text" onClick={close} disabled={busy}>
              取消
            </Button>
            <Button
              variant="filled"
              onClick={save}
              loading={busy}
              disabled={!draft.en.trim() || (protectedEntry && draft.locked)}
            >
              {protectedEntry ? '确认解锁' : '保存'}
            </Button>
          </>
        }
      >
        <AdminForm onSubmit={save}>
          {protectedEntry && <AdminNote>已锁定。取消下方勾选并确认解锁后，重新打开词条即可编辑。</AdminNote>}
          <Textarea
            label="英文名"
            required
            rows={2}
            value={draft.en}
            readOnly={busy || protectedEntry}
            onChange={(e) => patch({ en: e.target.value })}
          />
          <Textarea
            label="备用英文名"
            rows={2}
            value={draft.alternate}
            readOnly={busy || protectedEntry}
            onChange={(e) => patch({ alternate: e.target.value })}
          />
          <div className="grid min-w-0 grid-cols-1 gap-3 @lg/form:grid-cols-2">
            <Textarea
              label="原配声优"
              rows={2}
              value={draft.original_dub}
              readOnly={busy || protectedEntry}
              onChange={(e) => patch({ original_dub: e.target.value })}
            />
            <Textarea
              label="国语配音"
              rows={2}
              value={draft.mandarin_dub}
              readOnly={busy || protectedEntry}
              onChange={(e) => patch({ mandarin_dub: e.target.value })}
            />
            <Textarea
              label="同人引用"
              rows={3}
              value={draft.fan_citation}
              readOnly={busy || protectedEntry}
              onChange={(e) => patch({ fan_citation: e.target.value })}
            />
            <Textarea
              label="官方引用"
              rows={3}
              value={draft.official_citation}
              readOnly={busy || protectedEntry}
              onChange={(e) => patch({ official_citation: e.target.value })}
            />
          </div>
          <Textarea
            label="简介"
            rows={6}
            value={draft.description}
            readOnly={busy || protectedEntry}
            onChange={(e) => patch({ description: e.target.value })}
          />
          <Checkbox
            checked={draft.locked}
            disabled={busy}
            onChange={(locked) => patch({ locked })}
            label="锁定此词条，避免导入覆盖"
          />
        </AdminForm>
      </Modal>
      {confirmDialog}
    </>
  );
}

'use client';

import { useState } from 'react';
import { MdArchive, MdDeleteOutline, MdUnarchive } from 'react-icons/md';
import Badge from '@/components/Badge';
import Button from '@/components/Button';
import Checkbox from '@/components/Checkbox';
import DataTable, { type Column } from '@/components/DataTable';
import IconButton from '@/components/IconButton';
import { PageLoadingIndicator } from '@/components/LoadingIndicator';
import Select from '@/components/Select';
import SearchInput from '@/components/SearchInput';
import SectionHeading from '@/components/SectionHeading';
import { useConfirm } from '@/components/ConfirmDialog';
import { showToast } from '@/components/Toast';
import { formatDateTime } from '@/lib/format';
import { modeFields, fieldsPayload, text } from '@/lib/adminSiteTools/model';
import * as api from '@/lib/api/adminSiteTools';
import { semanticQuery } from '@/lib/resources';
import { publishSavedSiteStatus } from '@/lib/siteStatus';
import SectionHeader from '../SectionHeader';
import { AdminNote } from '../AdminForm';
import { useAdminQuery, tableError } from '../queries';
import { useAdminMutation } from '../useAdminMutation';
import { AdminListAnchor, AdminPager, useCursorPages } from '../paging';
import type { AdminPanelProps } from '../registry';
import { ConfigEditor, protectedPanel, ReadState } from './common';
import { semanticModeQuery, feedbackQuery, useToolPage } from './queries';

function useFeedbackState(token: string) {
  const [filter, setFilter] = useState<{ status: api.FeedbackStatus; q: string }>({
    status: 'new',
    q: '',
  });
  const [search, setSearch] = useState('');
  const [selection, setSelection] = useState<{ scope: string; ids: number[] }>({
    scope: '',
    ids: [],
  });
  const pageScope = `${token}:${filter.status}:${filter.q}`;
  /* A cursor list (`before` → `next_cursor`): the pager offers the pages reached so far and the next. */
  const pages = useCursorPages(pageScope);
  const scope = `${pageScope}:${pages.page}`;
  const read = useToolPage(feedbackQuery, token, { ...filter, before: pages.cursor }, `${filter.status}:${filter.q}`);
  if (read.data && !read.isPrevious && !read.error) pages.learn(pages.page, read.data.next);
  if (read.data && !read.isPrevious && !read.isLoading && !read.error && !read.data.rows.length && pages.page > 1)
    pages.setPage(pages.page - 1);
  return { filter, setFilter, search, setSearch, selection, setSelection, pages, scope, read };
}

function Feedback({ token, state }: { token: string; state: ReturnType<typeof useFeedbackState> }) {
  const { filter, setFilter, search, setSearch, selection, setSelection, pages, scope, read } = state;
  const archive = useAdminMutation(token),
    remove = useAdminMutation(token);
  const { confirmThen, confirmDialog } = useConfirm();
  const locked = read.isPrevious || read.isLoading || remove.busy || archive.busy;
  const ids = read.data?.rows.map((r) => r.id) ?? [];
  const selected = selection.scope === scope ? selection.ids.filter((id) => ids.includes(id)) : [];
  const change = (id: number, checked: boolean) =>
    setSelection({ scope, ids: checked ? [...selected, id] : selected.filter((x) => x !== id) });
  const refresh = () => {
    setSelection({ scope, ids: [] });
    feedbackQuery.invalidate();
  };
  const deleteIds = (targets: number[], source: number | 'selection') => {
    if (!targets.length || locked) return;
    confirmThen(
      '确认删除搜索反馈',
      `确定要删除反馈 ${targets.map((id) => `#${id}`).join('、')} 吗？共 ${targets.length} 条，删除后无法恢复。`,
      () =>
        void remove.run(
          () => api.deleteFeedback(token, targets),
          () => showToast('已删除反馈', 'success'),
          '反馈删除失败',
          { key: source, onCommitted: refresh },
        ),
      { tone: 'danger' },
    );
  };
  const columns: Column<api.Feedback>[] = [
    {
      key: 'select',
      header: '选择',
      leading: true,
      render: (r) => (
        <Checkbox
          aria-label={`选择反馈 #${r.id}`}
          checked={selected.includes(r.id)}
          disabled={locked}
          onChange={(v) => change(r.id, v)}
        />
      ),
    },
    {
      key: 'query',
      header: '搜索原句',
      primary: true,
      className: 'whitespace-pre-wrap wrap-anywhere',
      render: (r) => r.query,
    },
    {
      key: 'result',
      header: '模型结果',
      width: 'minmax(0, 2fr)',
      className: 'whitespace-pre-wrap wrap-anywhere',
      render: (r) => r.result || '无结果',
    },
    {
      key: 'who',
      header: '提交信息',
      width: 'minmax(0, 1.5fr)',
      className: 'tabular-nums',
      render: (r) => (
        <span className="inline-flex flex-col items-start gap-1 align-top">
          <span>
            {r.user || '访客'} · {r.engine || '未记录模型'}
          </span>
          <span className="text-body-s text-on-surface-variant">{formatDateTime(r.date)}</span>
          <Badge size="md" tone={r.status === 'archived' ? 'neutral' : 'warning'}>
            {r.status === 'archived' ? '已归档' : '待处理'}
          </Badge>
        </span>
      ),
    },
    {
      key: 'actions',
      header: '操作',
      actions: true,
      render: (r) => (
        <>
          <IconButton
            size="sm"
            icon={r.status === 'archived' ? <MdUnarchive /> : <MdArchive />}
            aria-label={`${r.status === 'archived' ? '恢复' : '归档'}反馈 #${r.id}`}
            disabled={read.isPrevious || remove.busy}
            loading={archive.pendingKeys.has(r.id)}
            onClick={() =>
              void archive.run(
                () => api.archiveFeedback(token, r.id, r.status !== 'archived'),
                () => showToast(r.status === 'archived' ? '已恢复反馈' : '已归档反馈', 'success'),
                '反馈归档失败',
                { key: r.id, onCommitted: refresh },
              )
            }
          />
          <IconButton
            size="sm"
            variant="danger-quiet"
            icon={<MdDeleteOutline />}
            aria-label={`删除反馈 #${r.id}`}
            disabled={locked}
            loading={remove.pendingKeys.has(r.id)}
            onClick={() => deleteIds([r.id], r.id)}
          />
        </>
      ),
    },
  ];
  return (
    <section aria-labelledby="admin-search-feedback-heading" className="@container space-y-4">
      <SectionHeading as="h3" id="admin-search-feedback-heading">
        搜索反馈
      </SectionHeading>
      <form
        role="search"
        aria-label="筛选搜索反馈"
        noValidate
        className="flex flex-col gap-3 @md:flex-row @md:items-center"
        onSubmit={(event) => {
          event.preventDefault();
          setFilter({ ...filter, q: search.trim() });
        }}
      >
        <Select
          size="sm"
          shape="pill"
          aria-label="反馈状态"
          value={filter.status}
          options={[
            { value: 'new', label: '待处理' },
            { value: 'archived', label: '已归档' },
            { value: 'all', label: '全部' },
          ]}
          onChange={(status) => setFilter({ ...filter, status: status as api.FeedbackStatus })}
        />
        <SearchInput value={search} onChange={setSearch} placeholder="搜索反馈…" className="min-w-0 @md:flex-1" />
        <Button type="submit" variant="filled">
          搜索
        </Button>
      </form>
      <div className="flex flex-wrap items-center gap-4">
        <Checkbox
          label="选择本页全部反馈"
          checked={ids.length > 0 && ids.every((id) => selected.includes(id))}
          disabled={locked || !ids.length}
          onChange={(checked) => setSelection({ scope, ids: checked ? ids : [] })}
        />
        <Button
          variant="danger-text"
          className="tabular-nums"
          disabled={!selected.length || locked}
          loading={remove.pendingKeys.has('selection')}
          onClick={() => deleteIds(selected, 'selection')}
        >
          删除所选（{selected.length}）
        </Button>
      </div>
      <AdminListAnchor>
        <DataTable
          columns={columns}
          rows={read.data?.rows ?? []}
          listKey={read.listKey}
          rowKey={(r) => r.id}
          paging={read.isPrevious && read.isLoading}
          loading={read.loading}
          {...tableError(read.isPrevious ? `搜索反馈第 ${pages.page} 页加载失败` : '搜索反馈加载失败', read.message)}
          onRetry={read.retry}
          empty="暂无搜索反馈"
        />
        <AdminPager
          page={pages.page}
          totalPages={pages.totalPages}
          onPageChange={pages.setPage}
          disabled={read.isLoading || archive.busy || remove.busy}
          summary={read.data ? `共 ${read.data.counts[filter.status]} 条反馈` : undefined}
        />
      </AdminListAnchor>
      {confirmDialog}
    </section>
  );
}

function SemanticTab({ token, openTab }: AdminPanelProps) {
  const read = useAdminQuery(semanticModeQuery, token);
  const feedback = useFeedbackState(token);
  const [initialSettled, setInitialSettled] = useState(() => !read.loading && !feedback.read.loading);
  if (!initialSettled && !read.loading && !feedback.read.loading) setInitialSettled(true);
  const initialLoading = !initialSettled && (read.loading || feedback.read.loading);
  return (
    <div className="space-y-6">
      <SectionHeader
        section="semantic"
        refreshLabel="刷新设置"
        onRefresh={() => {
          read.refresh();
          feedbackQuery.invalidate();
        }}
        isLoading={read.refreshing || feedback.read.refreshing}
      />
      {initialLoading ? (
        <PageLoadingIndicator size="pane" holdFooter delay={120} label="正在加载智能搜索设置…" className="min-h-60" />
      ) : (
        <>
          <ReadState
            title="智能搜索设置加载失败"
            loading={read.loading}
            error={read.error}
            retry={read.retryable ? read.refresh : undefined}
          >
            {read.data && (
              <ConfigEditor
                title="搜索解析方式"
                token={token}
                initial={read.data}
                fields={modeFields}
                validate={(v) => fieldsPayload(modeFields, v)}
                save={(v) => api.saveSemanticMode(token, v)}
                refresh={(data) => {
                  publishSavedSiteStatus({ semantic: { mode: text(data.semantic_search_mode) } });
                  semanticModeQuery.invalidate(token);
                  semanticQuery.invalidate();
                }}
                confirmation={() => '确定要修改全站搜索解析方式吗？之后的搜索将使用新规则。'}
                headerActions={
                  <Button variant="text" onClick={() => openTab('ai-assistant')}>
                    前往模型配置
                  </Button>
                }
              >
                <AdminNote>
                  请在「模型配置」的「智能搜索模型」中管理绑定，在「供应商与模型」中测速。未绑定模型或所选模型不可用时，仍可使用本机解析。
                </AdminNote>
              </ConfigEditor>
            )}
          </ReadState>
          <Feedback token={token} state={feedback} />
        </>
      )}
    </div>
  );
}
export default protectedPanel(SemanticTab);

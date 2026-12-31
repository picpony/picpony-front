'use client';

import { useRef, useState } from 'react';
import { scrollAppToElement } from '@/lib/scrollTo';
import {
  MdAdd,
  MdArrowDropDown,
  MdCloudDownload,
  MdContentCopy,
  MdDeleteOutline,
  MdEdit,
  MdExpandLess,
  MdFeedback,
  MdMoreHoriz,
  MdHistory,
  MdFindReplace,
  MdChecklist,
  MdFileDownload,
  MdFileUpload,
  MdSearch,
  MdTranslate,
  MdMenuBook,
  MdTune,
} from 'react-icons/md';
import SourceDialog from './SourceDialog';
import Badge, { CountBadge } from '@/components/Badge';
import Button from '@/components/Button';
import Card from '@/components/Card';
import Checkbox from '@/components/Checkbox';
import Chip from '@/components/Chip';
import DataTable, { type Column } from '@/components/DataTable';
import EmptyState from '@/components/EmptyState';
import ErrorRetry from '@/components/ErrorRetry';
import IconButton from '@/components/IconButton';
import { useRowEditor } from '../useRowEditor';
import Menu from '@/components/Menu';
import Pagination from '@/components/Pagination';
import ProgressBar from '@/components/ProgressBar';
import SearchInput from '@/components/SearchInput';
import SectionHeading from '@/components/SectionHeading';
import Select from '@/components/Select';
import Skeleton from '@/components/Skeleton';
import { showToast } from '@/components/Toast';
import { useConfirm } from '@/components/ConfirmDialog';
import { SKIP, useResource } from '@/lib/resource';
import { tagEntry, tagSuggestions } from '@/lib/resources';
import { clearTagGlossary } from '@/lib/tagTranslations';
import { LS_KEYS } from '@/lib/constants';
import { ApiError, apiErrorMessage, isRetryable } from '@/lib/api/errors';
import { deleteDictionaryTag, saveDictionaryTag, type DictionaryStats } from '@/lib/api/picpony';
import { formatCount } from '@/lib/format';
import { ICON } from '@/lib/icons';
import { tagCategoryChip } from '@/lib/tagCategories';
import * as adminApi from '@/lib/api/admin';
import SectionHeader from '../SectionHeader';
import { useAdminMutation } from '../useAdminMutation';
import { useSettled } from '../useSettled';
import { AdminListAnchor, AdminPager, useShownListKey } from '../paging';
import { tableError } from '../queries';
import type { AdminPanelProps } from '../registry';
import {
  CATEGORY_FILTERS,
  DEFAULT_PAGE_SIZE,
  PAGE_SIZES,
  SORTS,
  exportText,
  isUntranslated,
  pageSizeOf,
  sameTag,
  savedTag,
  tagSavePayload,
  type TagSave,
  translatedShare,
  type DerpiTagRow,
  type GlossaryTag,
  type ImportTask,
  type TagForm,
} from './model';
import BatchReviewDialog from './BatchReviewDialog';
import BatchDialog, { type BatchMode } from './BatchDialog';
import { changeSelection, redundantTags, type Selection } from './batchModel';
import {
  dictionaryPage,
  duplicateTags,
  tagFeedback,
  tagHistory,
  batchRecords,
  batchDetail,
  type DictionaryArgs,
  type Feedback,
} from './resources';
import AdvancedSearch from './AdvancedSearch';
import TranslationProgress from './TranslationProgress';
import TagEditor, { tagEditorId } from './TagEditor';
import CreateTagDialog from './CreateTagDialog';
import BatchImportDialog from './BatchImportDialog';
import UpdateDialog from './UpdateDialog';
import DictionaryExportDialog from './DictionaryExportDialog';
import SyncDialog, { type SyncResult } from './SyncDialog';
import DerpiSearchDialog from './DerpiSearchDialog';
import FeedbackDialog from './FeedbackDialog';
import HistoryDialog from './HistoryDialog';
import CachePolicy from './CachePolicy';

function invalidateGlossary() {
  clearTagGlossary();
  tagEntry.invalidate();
  tagSuggestions.invalidate();
}
const EMPTY: GlossaryTag[] = [];

const PAGE_SIZE_OPTIONS = PAGE_SIZES.map((size) => ({
  value: String(size),
  label: `每页 ${size} 条`,
}));

const TOOLS = [
  { value: 'derpi', label: '搜索 Derpibooru 标签', icon: <MdSearch size={ICON.standard} /> },
  { value: 'import', label: '批量导入', icon: <MdFileUpload size={ICON.standard} /> },
  { value: 'update-json', label: '更新已有翻译', icon: <MdFindReplace size={ICON.standard} /> },
  { value: 'sync', label: '同步 Derpibooru 热门标签', icon: <MdCloudDownload size={ICON.standard} /> },
  { value: 'correct', label: '批量纠错', icon: <MdFindReplace size={ICON.standard} /> },
  { value: 'records', label: '批量操作记录', icon: <MdHistory size={ICON.standard} /> },
  { value: 'export', label: '导出当前页 TXT', icon: <MdFileDownload size={ICON.standard} /> },
  { value: 'export-json', label: '导出当前页 JSON', icon: <MdFileDownload size={ICON.standard} /> },
  { value: 'export-translated', label: '导出全部已翻译', icon: <MdFileDownload size={ICON.standard} /> },
  { value: 'export-filtered', label: '后台导出完整筛选', icon: <MdCloudDownload size={ICON.standard} /> },
];

function storedPageSize(): number {
  try {
    return pageSizeOf(localStorage.getItem(LS_KEYS.itemsPerPage));
  } catch {
    return DEFAULT_PAGE_SIZE;
  }
}

function without(selection: ReadonlyMap<number, Selection>, ids: Iterable<number>) {
  const next = new Map(selection);
  for (const id of ids) next.delete(id);
  return next;
}

/**
 * 词库编辑 — the dictionary of English tags and their Chinese names.
 *
 * One panel built from parts (`components/admin/glossary/*`): the list reads through the
 * resource layer (paged, the previous page held during a turn, failures said in place), an entry
 * is edited under its row, a new one in 添加新标签 with Derpibooru's tags as a combobox, and the
 * batch jobs are each one request a page. The toolbar is three groups — filters, the selection's
 * one action, and a 工具 menu — where it was seven controls in one wrapping row (R9-036).
 */
export default function GlossaryTab({ token, active, role, initialTag = '' }: AdminPanelProps) {
  const admin = role === 'super_admin' || role === 'admin';
  // ---- What is shown ----
  const [target, setTarget] = useState(initialTag);
  const [advanced, setAdvanced] = useState(false);
  const [exact, setExact] = useState(false);
  const [search, setSearch] = useState(initialTag);
  const keyword = useSettled(search.trim(), search.trim() ? 400 : 0);
  const [sort, setSort] = useState('count_desc');
  const [category, setCategory] = useState('all');
  const [wikiOverlap, setWikiOverlap] = useState(false);
  const [excludeArtist, setExcludeArtist] = useState(false);
  const [excludeOc, setExcludeOc] = useState(false);
  const [untranslated, setUntranslated] = useState(false);
  const [duplicates, setDuplicates] = useState(false);
  const [groupBy, setGroupBy] = useState<'en' | 'cn'>('en');
  const [groupPage, setGroupPage] = useState(1);
  const [groupLimit, setGroupLimit] = useState(20);
  const [perPage, setPerPage] = useState(storedPageSize);
  const [page, setPage] = useState({ page: 1, scope: '' });
  const scope = [
    keyword,
    sort,
    category,
    untranslated ? 1 : 0,
    perPage,
    advanced,
    exact,
    target,
    wikiOverlap,
    excludeArtist,
    excludeOc,
  ].join('\n');
  const currentPage = page.scope === scope ? page.page : 1;
  const args: DictionaryArgs = {
    token,
    page: currentPage,
    limit: perPage,
    keyword,
    advanced,
    exact,
    target,
    sort,
    category,
    untranslated,
    wiki_overlap: wikiOverlap,
    exclude_artist: excludeArtist,
    exclude_oc: excludeOc,
  };
  const list = useResource(dictionaryPage, !duplicates && token && (!target || target === keyword) ? args : SKIP, {
    keepPrevious: `${token}\n${scope}`,
  });
  const groupArgs = { token, mode: groupBy, page: groupPage, limit: groupLimit };
  const dupes = useResource(duplicateTags, duplicates && token ? groupArgs : SKIP, {
    keepPrevious: [token, groupBy, groupLimit].join('\n'),
  });
  const read = duplicates ? dupes : list;
  const rows = read.data?.tags ?? EMPTY;
  const stalePage = read.isPrevious || (!duplicates && keyword !== search.trim());
  const unsafeSelection = stalePage || read.isLoading || !!read.error;
  const listKey = useShownListKey(
    duplicates ? ['duplicates', groupBy, groupPage, groupLimit].join('\n') : scope + '\n' + currentPage,
    read.isPrevious,
  );
  const total = duplicates ? (dupes.data?.total_matches ?? 0) : (list.data?.total ?? 0);
  const pagesOfGroups = Math.max(1, Math.ceil((dupes.data?.total_groups ?? 0) / groupLimit));
  if (duplicates && dupes.data && !dupes.isPrevious && !dupes.error && !dupes.isLoading && groupPage > pagesOfGroups)
    setGroupPage(pagesOfGroups);
  const totalPages = duplicates ? 1 : Math.max(1, Math.ceil(total / perPage));
  // Only a settled response may move us off a page emptied by an edit or deletion.
  if (!duplicates && list.data && !list.isPrevious && !list.isLoading && !list.error && currentPage > totalPages) {
    setPage({ page: totalPages, scope });
  }

  /* The last statistics the list carried, kept while 查重 shows a list without them. */
  const [stats, setStats] = useState<DictionaryStats | null>(null);
  if (list.data?.stats && list.data.stats !== stats) setStats(list.data.stats);
  const share = translatedShare(stats);

  // ---- Selection, editing, dialogs ----
  // Never replace a selected version with a newer revision during paging.
  const [selected, setSelected] = useState(() => new Map<number, Selection>());
  const [batch, setBatch] = useState<{ mode: BatchMode; open: boolean; session: number }>({
    mode: 'selection',
    open: false,
    session: 0,
  });
  const [review, setReview] = useState({ history: false, open: false, session: 0 });
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  const refreshAfterClose = useRef(false);
  const [create, setCreate] = useState<{
    open: boolean;
    prefill: Partial<DerpiTagRow> | null;
    session: number;
  }>({ open: false, prefill: null, session: 0 });
  const [duplicate, setDuplicate] = useState<string | null>(null);
  const [importDialog, setImportDialog] = useState({ open: false, session: 0 });
  const [importOutcome, setImportOutcome] = useState<Awaited<
    ReturnType<typeof adminApi.batchImportDictionaryTags>
  > | null>(null);
  const [exportMode, setExportMode] = useState<'translated' | 'filtered'>('filtered');
  const [updating, setUpdating] = useState(false);
  const [sourceOpen, setSourceOpen] = useState(false);
  const [publication, setPublication] = useState<string | null>(null);
  const tools = admin
    ? [
        ...TOOLS,
        { value: 'sensitive-review', label: '敏感标签管理', icon: <MdChecklist size={ICON.standard} /> },
        { value: 'source', label: 'Derpibooru 数据更新', icon: <MdCloudDownload size={ICON.standard} /> },
      ]
    : TOOLS;
  const [exportOpen, setExportOpen] = useState(false);
  const [pendingExport, setPendingExport] = useState<string | null>(null);
  const [exportSession, setExportSession] = useState(0);
  const [syncOpen, setSyncOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [derpiOpen, setDerpiOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const queue = useResource(tagFeedback, active && token ? { token, status: 'pending', keyword: '' } : SKIP);
  const pendingCount = queue.data?.counts?.pending ?? 0;
  const [history, setHistory] = useState<{ tag: GlossaryTag; open: boolean } | null>(null);
  const [toolsOpen, setToolsOpen] = useState(false);
  const toolsRef = useRef<HTMLButtonElement>(null);
  /** The feedback being handled: a save of its tag closes it. */
  const [workOrder, setWorkOrder] = useState<Feedback | null>(null);
  /** A feedback's tag waiting for the filtered list, to open its editor (or 添加新标签). */
  const [pendingTag, setPendingTag] = useState<string | null>(initialTag || null);

  const saveMutation = useAdminMutation(token);
  const deleteMutation = useAdminMutation(token);
  const bulkMutation = useAdminMutation(token);
  const isDeleting = (id: number) => deleteMutation.pendingKeys.has(id);
  const { confirmThen, confirmDialog } = useConfirm();
  const { editing, setEditing, setDirty, openEditor, closeEditor, guard } = useRowEditor(
    confirmThen,
    saveMutation.isPending,
    (id) => {
      const tag = rows.find((row) => row.id === id);
      return tag ? `标签「${tag.en}」` : '该标签';
    },
  );

  /* Replacing the result set unmounts its editor just like opening another row. */
  const changeFilter = (apply: () => void) => {
    guard(() => {
      setEditing(null);
      setPendingTag(null);
      setWorkOrder(null);
      setTarget('');
      apply();
    });
  };

  const refreshLists = () => {
    dictionaryPage.invalidate();
    duplicateTags.invalidate();
  };

  const openCreate = (prefill: Partial<DerpiTagRow> | null) => {
    setDuplicate(null);
    setCreate((current) => ({ open: true, prefill, session: current.session + 1 }));
  };

  if (
    active &&
    pendingTag &&
    target === pendingTag &&
    keyword === target &&
    !duplicates &&
    list.data &&
    !list.isPrevious &&
    !list.error &&
    !list.isLoading
  ) {
    const match = list.data.tags.find((tag) => sameTag(tag.en, pendingTag));
    setPendingTag(null);
    if (match) setEditing({ id: match.id, closing: false });
    else if (workOrder && sameTag(workOrder.tag, pendingTag))
      openCreate({ name: pendingTag, category: 'general', images: 0 });
  }

  // Bind a report to one editing session, not to every future save of
  // the same spelling. Keep it through the discard question but not the exit.
  const linkedCreate =
    workOrder && create.open && create.prefill?.name && sameTag(workOrder.tag, create.prefill.name) ? workOrder : null;
  const linkedEdit =
    workOrder && editing && rows.some((row) => row.id === editing.id && sameTag(row.en, workOrder.tag))
      ? workOrder
      : null;
  if (workOrder && !pendingTag && !linkedEdit && !linkedCreate) setWorkOrder(null);

  const writeTag = async (payload: TagSave, order: Feedback | null, note: string) => {
    if (order && (!Number.isSafeInteger(order.revision) || !sameTag(order.tag, payload.en)))
      throw new ApiError('invalid', { message: '反馈信息已变化，请重新打开反馈' });
    try {
      const saved = await saveDictionaryTag(token, {
        ...payload,
        ...(order && { feedback: { id: order.id, expected_revision: order.revision, note: note.trim() } }),
      });
      if (
        !Number.isSafeInteger(saved?.id) ||
        saved.id <= 0 ||
        !Number.isSafeInteger(saved.revision) ||
        saved.revision < 0 ||
        (payload.id !== undefined && (saved.id !== payload.id || saved.revision !== (payload.revision ?? -1) + 1))
      )
        throw new ApiError('invalid');
      return saved;
    } catch (error) {
      if (order) tagFeedback.invalidate();
      if (!(error instanceof ApiError) || error.kind !== 'http' || (error.status ?? 500) >= 500) {
        invalidateGlossary();
        tagHistory.invalidate();
        throw new ApiError('invalid', { message: '保存结果尚未确认，请刷新词库和编辑历史后核对，勿重复提交' });
      }
      throw error;
    }
  };

  // ---- Writes ----
  const saveEdit = (tag: GlossaryTag, payload: TagSave, note = '') => {
    const listArgs = args;
    const inDuplicates = duplicates;
    void saveMutation.run(
      () => writeTag(payload, linkedEdit, note),
      () => {
        showToast(linkedEdit ? '已保存标签并采纳反馈' : `已保存标签「${tag.en}」`, 'success');
        setEditing((current) => (current?.id === tag.id ? { id: tag.id, closing: true } : current));
      },
      '保存失败',
      {
        key: tag.id,
        onCommitted: (saved) => {
          tagHistory.invalidate({ token, tagId: tag.id });
          tagFeedback.invalidate();
          const revision = saved.revision;
          invalidateGlossary();
          /* The row shows what was saved at once; the list is read again once the editor has
             closed, so a row that no longer matches the filter does not vanish from under it. */
          if (inDuplicates) {
            if (duplicateTags.peek(groupArgs).data) {
              duplicateTags.write(groupArgs, (previous) => ({
                ...previous!,
                tags: (previous?.tags ?? []).map((row) => (row.id === tag.id ? savedTag(row, payload, revision) : row)),
              }));
            }
          } else if (dictionaryPage.peek(listArgs).data) {
            dictionaryPage.write(listArgs, (previous) => ({
              ...(previous as NonNullable<typeof previous>),
              tags: (previous?.tags ?? []).map((row) => (row.id === tag.id ? savedTag(row, payload, revision) : row)),
            }));
          }
          refreshAfterClose.current = true;
        },
      },
    );
  };

  const saveNew = (form: TagForm, note = '') => {
    const payload = tagSavePayload(form, null);
    const en = String(payload.en);
    setDuplicate(null);
    void saveMutation.run(
      async (isCurrent) => {
        const exists = await adminApi.checkTagExists(token, en);
        if (exists) {
          if (isCurrent()) setDuplicate(en);
          return null;
        }
        if (!isCurrent()) return null;
        return writeTag(payload, linkedCreate, note);
      },
      () => {
        showToast(linkedCreate ? '已添加标签并采纳反馈' : `已添加标签「${en}」`, 'success');
        setCreate((current) => ({ ...current, open: false }));
      },
      '添加失败',
      {
        key: 'create',
        onCommitted: () => {
          tagFeedback.invalidate();
          invalidateGlossary();
          refreshLists();
        },
      },
    );
  };

  const afterDelete = (ids: number[]) => {
    invalidateGlossary();
    tagFeedback.invalidate();
    tagHistory.invalidate();
    setSelected((previous) => without(previous, ids));
    setEditing((current) => (current && ids.includes(current.id) ? null : current));
    refreshLists();
  };

  const remove = (tag: GlossaryTag) =>
    confirmThen(
      '确认删除标签',
      `确定要永久删除标签「${tag.en}」吗？此操作无法恢复。`,
      () =>
        void deleteMutation.run(
          async (current) => {
            try {
              await deleteDictionaryTag(token, tag.id, tag.revision);
            } catch (error) {
              if (current() && error instanceof ApiError && (error.status === 409 || error.status === 404))
                refreshLists();
              throw error;
            }
          },
          () => showToast(`已删除标签「${tag.en}」`, 'success'),
          '删除失败',
          {
            key: tag.id,
            onCommitted: () => afterDelete([tag.id]),
          },
        ),
      { tone: 'danger' },
    );

  const batchDisabled = unsafeSelection || saveMutation.busy || deleteMutation.busy || bulkMutation.busy;
  const editSelection = (items: GlossaryTag[], checked: boolean) => {
    const next = changeSelection(selected, items, checked);
    if (next) setSelected(next);
    else showToast('一次最多选择 500 个词条，请先处理当前选择', 'warning');
  };
  const openBatch = (mode: BatchMode) => {
    if (!selected.size || batchDisabled) return;
    const open = () => setBatch((prev) => ({ mode, open: true, session: prev.session + 1 }));
    if (mode === 'selection') open();
    else
      guard(() => {
        setPendingTag(null);
        setWorkOrder(null);
        setEditing(null);
        open();
      });
  };
  const refreshBatch = () => {
    invalidateGlossary();
    tagHistory.invalidate();
    batchRecords.invalidate();
    batchDetail.invalidate();
    tagFeedback.invalidate();
    refreshLists();
  };

  const importTags = (tasks: ImportTask[]) =>
    confirmThen(
      '确认批量导入',
      `确定要导入所列的 ${tasks.length} 个标签吗？词库中已有的标签会自动跳过。`,
      () =>
        void bulkMutation.run(
          (current) => adminApi.batchImportDictionaryTags(token, tasks, current),
          (data) => {
            setImportOutcome(data);
            /* Each tag is one create; uncertain rows are never silently retried. */
            const { created, skipped, failed } = data;
            const parts = [
              `已导入 ${created} 个标签`,
              skipped ? `跳过 ${skipped} 个已有的标签` : null,
              data.remaining ? `${data.remaining} 行未提交` : null,
              data.uncertainIndices.length
                ? `${data.uncertainIndices.length} 行结果未确认`
                : failed
                  ? `${failed} 个导入失败`
                  : null,
            ];
            showToast(parts.filter(Boolean).join('，'), failed ? 'warning' : 'success');
            if (!failed && !data.stopped) setImportDialog((current) => ({ ...current, open: false }));
          },
          '批量导入失败',
          {
            key: 'import',
            onCommitted: (data) => {
              if (data.created || data.uncertainIndices?.length) invalidateGlossary();
              refreshLists();
            },
          },
        ),
      { tone: 'filled' },
    );

  const syncFinished = (result: SyncResult, visible = true) => {
    if (result.created > 0) invalidateGlossary();
    refreshLists();
    if (!visible) return;
    const amount = (n: number) => ` ${n} 个`;
    const tally = [
      `新增${amount(result.created)}`,
      `跳过${amount(result.skipped)}`,
      result.failedTags ? `${result.failedTags} 个失败` : null,
      result.failedPages ? `${result.failedPages} 页失败` : null,
    ]
      .filter(Boolean)
      .join('，');
    const clean = !result.stopped && !result.failedTags && !result.failedPages;
    showToast(`${result.stopped ? '已停止同步' : '已同步'}：${tally}`, clean ? 'success' : 'warning');
    if (clean) setSyncOpen(false);
  };

  const exportPage = () => {
    if (stalePage) return;
    if (rows.length === 0) {
      showToast('当前页没有可导出的标签', 'info');
      return;
    }
    const url = URL.createObjectURL(new Blob([exportText(rows)], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = duplicates ? 'tags_duplicates.txt' : `tags_page_${currentPage}.txt`;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    showToast('已导出当前页 TXT', 'success');
  };

  const exportCurrentJson = () => {
    if (stalePage || !rows.length) return;
    const data = rows.map(
      ({ en, cn, aliases, category, search_count, description, restricted, sensitive, original_translation }) => ({
        en,
        cn,
        aliases,
        category,
        search_count,
        description,
        restricted,
        sensitive,
        original_translation,
      }),
    );
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = duplicates ? 'tags-duplicates.json' : 'tags-page-' + currentPage + '.json';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    showToast('已导出当前页 JSON', 'success');
  };
  const runTool = (value: string) => {
    if (value === 'sensitive-review' && admin)
      changeFilter(() => {
        setSearch('敏感');
        setAdvanced(true);
        setExact(false);
        setCategory('all');
        setUntranslated(false);
        setDuplicates(false);
        setWikiOverlap(false);
        setExcludeArtist(false);
        setExcludeOc(false);
        setSelected(new Map());
        setPage({ page: 1, scope: '' });
      });
    else if (value === 'source' && admin)
      guard(() => {
        setEditing(null);
        setWorkOrder(null);
        setPendingTag(null);
        setSourceOpen(true);
      });
    else if (value === 'derpi') setDerpiOpen(true);
    else if (value === 'update-json')
      guard(() => {
        setEditing(null);
        setPendingTag(null);
        setWorkOrder(null);
        setUpdating(true);
      });
    else if (value === 'import') {
      setImportOutcome(null);
      setImportDialog((current) => ({ session: current.session + 1, open: true }));
    } else if (value === 'sync') setSyncOpen(true);
    else if (value === 'export') exportPage();
    else if (value === 'export-json') exportCurrentJson();
    else if (value === 'export-translated' || value === 'export-filtered') {
      setExportMode(value === 'export-translated' ? 'translated' : 'filtered');
      setExportSession((n) => n + 1);
      setExportOpen(true);
    } else if (value === 'correct' || value === 'records')
      guard(() => {
        setPendingTag(null);
        setWorkOrder(null);
        setEditing(null);
        setReview((prev) => ({ history: value === 'records', session: prev.session + 1, open: true }));
      });
  };

  const handleFeedback = (feedback: Feedback) => {
    const tag = feedback.tag.trim();
    setFeedbackOpen(false);
    setWorkOrder(feedback);
    setDuplicates(false);
    setUntranslated(false);
    setWikiOverlap(false);
    setExcludeArtist(false);
    setExcludeOc(false);
    setCategory('all');
    setPage({ page: 1, scope: '' });
    setAdvanced(false);
    setExact(false);
    setSearch(tag);
    setTarget(tag);
    setPendingTag(tag);
  };

  // ---- The editor under a row ----

  const finishClose = (id: number) => {
    setEditing((current) => (current?.id === id && current.closing ? null : current));
    if (refreshAfterClose.current) {
      refreshAfterClose.current = false;
      refreshLists();
    }
  };

  const renderEditor = (tag: GlossaryTag) => {
    if (editing?.id !== tag.id) return null;
    const current = rows.find((row) => row.id === tag.id) ?? tag;
    return (
      <TagEditor
        token={token}
        key={tag.id + ':' + (linkedEdit?.id ?? '')}
        tag={current}
        compareWiki={wikiOverlap && !duplicates}
        admin={admin}
        closing={editing.closing}
        saving={saveMutation.pendingKeys.has(tag.id)}
        deleting={isDeleting(tag.id)}
        workOrder={linkedEdit}
        onSave={(payload, note) => saveEdit(current, payload, note)}
        onCancel={closeEditor}
        onExitComplete={() => finishClose(tag.id)}
        onDirtyChange={setDirty}
        onHistory={() => setHistory({ tag: current, open: true })}
      />
    );
  };

  // ---- The list ----
  const pageIds = rows.map((tag) => tag.id);
  const suggested = duplicates && groupBy === 'en' ? redundantTags(rows, selected) : [];
  const visibleIds = new Set(pageIds);
  const offscreen = [...selected.keys()].filter((id) => !visibleIds.has(id)).length;
  const allSelected = pageIds.length > 0 && pageIds.every((id) => selected.has(id));

  const columns: Column<GlossaryTag>[] = [
    {
      key: 'select',
      leading: true,
      header: '选择',
      render: (tag) => (
        <Checkbox
          checked={selected.has(tag.id)}
          disabled={unsafeSelection}
          onChange={() => editSelection([tag], !selected.has(tag.id))}
          aria-label={`选择 ${tag.en}`}
        />
      ),
    },
    {
      key: 'cn',
      header: '中文翻译',
      primary: true,
      width: 'minmax(0, 1.5fr)',
      render: (tag) =>
        isUntranslated(tag.cn) ? (
          <Badge tone="warning" size="md">
            未翻译
          </Badge>
        ) : (
          <span className="min-w-0">
            <span className="block text-body-m-emphasized text-on-surface wrap-anywhere">{tag.cn}</span>
            {tag.aliases.length > 0 && (
              <span className="block text-body-s text-on-surface-variant wrap-anywhere">{`别名：${tag.aliases.join('、')}`}</span>
            )}
          </span>
        ),
    },
    {
      key: 'en',
      header: '英文标签',
      width: 'minmax(0, 1.8fr)',
      className: 'flex items-start @2xl/table:block',
      render: (tag) => (
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          {duplicates && tag.duplicate_size && <Badge tone="primary">{tag.duplicate_size} 条同名</Badge>}
          <Badge colors={tagCategoryChip(tag.category)}>{tag.category || 'general'}</Badge>
          {tag.original_translation && <Badge tone="success">原创</Badge>}
          {tag.sensitive && <Badge tone="warning">敏感</Badge>}
          {tag.restricted && <Badge>限制级</Badge>}
          <a
            href={`/search?q=${encodeURIComponent(tag.en)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="prose-link font-mono text-body-m wrap-anywhere focus-visible:outline-hidden focus-visible:ring-2 focus-ring"
          >
            {tag.en}
          </a>
          <span className="text-body-s tabular-nums text-on-surface-variant">
            {tag.search_count > 0 ? `Derpibooru（${formatCount(tag.search_count)} 图）` : '本地标签'}
          </span>
        </span>
      ),
    },
    {
      key: 'description',
      header: '标签简介',
      width: 'minmax(0, 1.5fr)',
      className: 'flex basis-full items-start @2xl/table:block',
      render: (tag) =>
        tag.description ? (
          <span className="line-clamp-2 text-on-surface-variant" title={tag.description}>
            {tag.description}
          </span>
        ) : (
          <span className="text-on-surface-variant">暂无简介</span>
        ),
    },
    {
      key: 'actions',
      header: '操作',
      actions: true,
      render: (tag) => {
        const open = editing?.id === tag.id && !editing.closing;
        return (
          <>
            <IconButton
              size="sm"
              icon={open ? <MdExpandLess /> : <MdEdit />}
              selected={open}
              tooltip={open ? '收起编辑' : undefined}
              aria-label={`编辑标签 ${tag.en}`}
              aria-expanded={open}
              aria-controls={tagEditorId(tag.id)}
              disabled={stalePage || isDeleting(tag.id)}
              onClick={(event) => {
                if (open) closeEditor();
                else {
                  if (editing?.closing && linkedEdit) setWorkOrder(null);
                  openEditor(tag, event.currentTarget);
                }
              }}
            />
            <IconButton
              size="sm"
              variant="danger-quiet"
              icon={<MdDeleteOutline />}
              aria-label={`删除标签 ${tag.en}`}
              loading={deleteMutation.pendingKeys.has(tag.id)}
              disabled={
                unsafeSelection ||
                isDeleting(tag.id) ||
                saveMutation.pendingKeys.has(tag.id) ||
                (!admin && !!tag.sensitive)
              }
              onClick={() => remove(tag)}
            />
          </>
        );
      },
    },
  ];

  const failure = read.error ? apiErrorMessage(read.error) : undefined;
  const turnFailed = !duplicates && list.isPrevious && Boolean(list.error);

  return (
    <div className="@container/glossary space-y-4">
      <SectionHeader
        section="glossary"
        subtitle={
          read.data !== undefined ? (
            duplicates ? (
              `${dupes.data?.total_groups ?? 0} 组 · 共 ${total} 条`
            ) : (
              `共 ${total} 条`
            )
          ) : token && !read.error ? (
            <Skeleton className="my-0.5 inline-block h-4 w-20 align-middle" />
          ) : undefined
        }
        onRefresh={read.refresh}
        isLoading={read.isLoading && read.data !== undefined}
        actions={
          <>
            <span className="relative inline-flex">
              <Button
                type="button"
                variant="surface"
                responsiveLabel
                icon={<MdFeedback />}
                trailingIcon={
                  pendingCount ? <CountBadge count={pendingCount} label={pendingCount + ' 条待处理'} /> : undefined
                }
                onClick={() => setFeedbackOpen(true)}
              >
                用户反馈
              </Button>
              {pendingCount > 0 && (
                <span className="pointer-events-none absolute -top-1 -right-1 sm:hidden">
                  <CountBadge count={pendingCount} label={pendingCount + ' 条待处理'} />
                </span>
              )}
            </span>
            <Button
              ref={toolsRef}
              type="button"
              variant="surface"
              trailingIcon={<MdArrowDropDown />}
              aria-haspopup="menu"
              aria-expanded={toolsOpen}
              onClick={() => setToolsOpen((value) => !value)}
            >
              工具
            </Button>
            <Button type="button" variant="filled" icon={<MdAdd />} onClick={() => openCreate(null)}>
              添加新标签
            </Button>
          </>
        }
      />
      <Menu
        open={toolsOpen}
        onClose={() => setToolsOpen(false)}
        anchorRef={toolsRef}
        items={tools.map((tool) => ({
          ...tool,
          disabled:
            (stalePage && tool.value.startsWith('export')) ||
            (tool.value === 'export-filtered' && (duplicates || !!target || !!read.error)),
        }))}
        onSelect={runTool}
        aria-label="词库工具"
      />
      {admin && <CachePolicy token={token} />}

      <div className="space-y-3">
        <div className="flex flex-col gap-3 @xl/glossary:flex-row @xl/glossary:items-center">
          <div className="min-w-0 @xl/glossary:flex-1">
            <SearchInput
              value={search}
              disabled={duplicates || saveMutation.busy}
              onChange={(value) => changeFilter(() => setSearch(value))}
              placeholder={advanced ? '例如：en:oc:* AND 未翻译' : '搜索英文标签或中文翻译…'}
              aria-label="搜索标签"
            />
          </div>
          <div className="grid grid-cols-[1.25fr_1fr] gap-3 @xs/glossary:grid-cols-2 @xl/glossary:flex @xl/glossary:shrink-0 @xl/glossary:items-center">
            <Select
              size="sm"
              shape="pill"
              value={sort}
              options={SORTS}
              disabled={duplicates || saveMutation.busy}
              aria-label="排序方式"
              onChange={(value) => changeFilter(() => setSort(value))}
            />
            <Select
              size="sm"
              shape="pill"
              value={category}
              options={CATEGORY_FILTERS}
              disabled={duplicates || saveMutation.busy}
              aria-label="分类筛选"
              onChange={(value) => changeFilter(() => setCategory(value))}
            />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Chip
            variant="filter"
            selected={untranslated}
            disabled={duplicates || saveMutation.busy}
            icon={<MdTranslate />}
            onClick={() => changeFilter(() => setUntranslated((value) => !value))}
          >
            只看未翻译
          </Chip>
          <Chip
            variant="filter"
            selected={wikiOverlap && !duplicates}
            disabled={duplicates || saveMutation.busy}
            icon={<MdMenuBook />}
            onClick={() =>
              changeFilter(() => {
                setWikiOverlap(!wikiOverlap);
                setSelected(new Map());
                setPage({ page: 1, scope: '' });
              })
            }
          >
            百科校对
          </Chip>
          <Chip
            variant="filter"
            selected={excludeArtist && !duplicates}
            disabled={duplicates || saveMutation.busy}
            onClick={() => changeFilter(() => setExcludeArtist(!excludeArtist))}
          >
            排除画师
          </Chip>
          <Chip
            variant="filter"
            selected={excludeOc && !duplicates}
            disabled={duplicates || saveMutation.busy}
            onClick={() => changeFilter(() => setExcludeOc(!excludeOc))}
          >
            排除 OC
          </Chip>
          <Chip
            variant="filter"
            selected={advanced}
            aria-expanded={advanced && !duplicates}
            aria-controls="dictionary-advanced"
            icon={<MdTune />}
            disabled={duplicates || saveMutation.busy}
            onClick={() =>
              changeFilter(() => {
                setAdvanced(!advanced);
                setExact(false);
              })
            }
          >
            高级搜索
          </Chip>
          <Chip
            variant="filter"
            selected={duplicates}
            disabled={saveMutation.busy}
            icon={<MdContentCopy />}
            onClick={() =>
              changeFilter(() => {
                setDuplicates((value) => !value);
                setGroupPage(1);
                setSelected(new Map());
              })
            }
          >
            查重模式
          </Chip>
          <div className="ml-auto flex items-center">
            <Checkbox
              checked={allSelected}
              disabled={unsafeSelection || pageIds.length === 0}
              onChange={() => editSelection(rows, !allSelected)}
              label="全选本页标签"
            />
          </div>
        </div>
        {admin && advanced && !duplicates && keyword === '敏感' && (
          <div className="space-y-1 rounded-xl bg-surface-container-low p-3">
            <h3 className="text-title-s">敏感标签管理{list.data && !list.error ? ' · ' + total + ' 条' : ''}</h3>
            <p className="text-body-s text-on-surface-variant">
              敏感标签不参与公开查词和联想。可选中多条调整标记，提交前请核对差异。
            </p>
            <Button
              size="xs"
              variant="text"
              onClick={() =>
                changeFilter(() => {
                  setSearch('');
                  setAdvanced(false);
                  setSelected(new Map());
                })
              }
            >
              退出敏感管理
            </Button>
          </div>
        )}
        {wikiOverlap && !duplicates && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl bg-surface-container-low p-3">
            <Badge tone="info">
              百科同名{!stalePage && list.data && !list.error ? ' · ' + formatCount(total) + ' 个' : ''}
            </Badge>
            <p className="min-w-0 text-body-s text-on-surface-variant">
              按完整英文名匹配，不区分大小写。展开标签可对照百科，保存前不会改动词库。
            </p>
          </div>
        )}
        {duplicates && (
          <div className="space-y-2 rounded-lg bg-surface-container-low p-3">
            <div className="flex flex-wrap items-center gap-2">
              {(['en', 'cn'] as const).map((mode) => (
                <Chip
                  key={mode}
                  variant="filter"
                  selected={groupBy === mode}
                  disabled={saveMutation.busy}
                  onClick={() => {
                    if (mode !== groupBy)
                      changeFilter(() => {
                        setGroupBy(mode);
                        setGroupPage(1);
                        setSelected(new Map());
                      });
                  }}
                >
                  {mode === 'en' ? '按英文查重' : '按中文查重'}
                </Chip>
              ))}
              <Select
                size="sm"
                shape="pill"
                aria-label="每页组数"
                value={String(groupLimit)}
                options={[1, 5, 10, 20].map((n) => ({ value: String(n), label: '每页 ' + n + ' 组' }))}
                onChange={(value) =>
                  changeFilter(() => {
                    setGroupPage(1);
                    setGroupLimit(Number(value));
                  })
                }
              />
              {groupBy === 'en' && (
                <Button
                  size="xs"
                  variant="tonal"
                  disabled={batchDisabled || suggested.length === 0}
                  onClick={() => editSelection(suggested, true)}
                >
                  智能勾选（{suggested.length}）
                </Button>
              )}
            </div>
            <p className="text-body-s text-on-surface-variant">
              {groupBy === 'en'
                ? '仅勾选本页重复组中无译名、无别名和简介且标记一致的多余词条，不会自动删除。'
                : '只比较主译名。中文同名不一定是重复词条，请逐条核对。'}
            </p>
          </div>
        )}
        {selected.size > 0 && (
          <div
            className="flex flex-wrap items-center gap-2 rounded-lg bg-surface-container-low p-3"
            role="group"
            aria-label="批量操作"
          >
            <div className="mr-auto min-w-0">
              <span className="text-label-l-emphasized tabular-nums">已选择 {selected.size} 个</span>
              {offscreen > 0 && (
                <span className="ml-2 text-body-s text-on-surface-variant">{offscreen} 个不在当前页</span>
              )}
            </div>
            <Button variant="text" size="xs" onClick={() => openBatch('selection')} disabled={batchDisabled}>
              查看已选
            </Button>
            <div className="flex w-full flex-wrap items-center justify-between gap-2 @2xl/glossary:w-auto">
              <Button variant="text" size="xs" onClick={() => setSelected(new Map())}>
                取消选择
              </Button>
              <div className="flex items-center gap-2">
                <Button
                  variant="filled"
                  size="xs"
                  icon={<MdEdit />}
                  disabled={batchDisabled}
                  onClick={() => openBatch('attributes')}
                >
                  批量编辑
                </Button>
                <IconButton
                  ref={moreRef}
                  icon={<MdMoreHoriz />}
                  aria-label="更多批量操作"
                  size="sm"
                  aria-haspopup="menu"
                  aria-expanded={moreOpen}
                  disabled={batchDisabled}
                  onClick={() => setMoreOpen(!moreOpen)}
                />
              </div>
            </div>
            <Menu
              open={moreOpen}
              onClose={() => setMoreOpen(false)}
              anchorRef={moreRef}
              aria-label="更多批量操作"
              items={[
                { value: 'quick', label: '快速标记', icon: <MdChecklist size={ICON.standard} /> },
                {
                  value: 'delete',
                  label: '批量删除',
                  destructive: true,
                  icon: <MdDeleteOutline size={ICON.standard} />,
                },
              ]}
              onSelect={(value) => openBatch(value === 'quick' ? 'quick' : 'delete')}
            />
          </div>
        )}
      </div>

      {target && !duplicates && (
        <div className="flex flex-wrap items-center gap-2 text-body-s text-on-surface-variant">
          <span className="min-w-0 flex-1 wrap-anywhere">精确定位 · {target}</span>
          <Button variant="text" size="xs" onClick={() => changeFilter(() => setSearch(''))}>
            返回全部词条
          </Button>
        </div>
      )}
      <AdvancedSearch
        admin={admin}
        open={advanced && !duplicates}
        disabled={saveMutation.busy}
        search={search}
        exact={exact}
        onExact={() => changeFilter(() => setExact(!exact))}
        onSearch={(value) => changeFilter(() => setSearch(value))}
      />
      <AdminListAnchor>
        {read.data !== undefined && Boolean(read.error) && (
          <ErrorRetry
            size="inline"
            title={turnFailed ? `词库第 ${currentPage} 页加载失败` : duplicates ? '查重结果刷新失败' : '词库刷新失败'}
            message={failure}
            onRetry={isRetryable(read.error) ? read.refresh : undefined}
          />
        )}
        <DataTable<GlossaryTag>
          columns={columns}
          rows={rows}
          listKey={listKey}
          rowKey={(tag) => tag.id}
          paging={!duplicates && list.isPrevious && list.isLoading}
          expandedRow={renderEditor}
          loading={Boolean(token) && read.data === undefined && !read.error}
          {...(read.data === undefined ? tableError(duplicates ? '查重结果加载失败' : '词库加载失败', failure) : {})}
          onRetry={read.error && isRetryable(read.error) ? read.refresh : undefined}
          empty={
            duplicates ? (
              <EmptyState
                size="inline"
                title={groupBy === 'en' ? '没有发现重复的英文标签' : '没有发现重复的中文译名'}
              />
            ) : keyword || untranslated || category !== 'all' ? (
              '没有符合条件的标签'
            ) : (
              '暂无标签'
            )
          }
        />
        {duplicates && (
          <AdminPager
            page={groupPage}
            totalPages={pagesOfGroups}
            guardPageChange={guard}
            disabled={saveMutation.busy}
            onPageChange={(next) => {
              setEditing(null);
              setGroupPage(next);
            }}
          />
        )}
        {!duplicates && (
          <div className="flex flex-col items-center gap-3 @lg/glossary:flex-row @lg/glossary:justify-between">
            <Select
              size="sm"
              shape="pill"
              value={String(perPage)}
              options={PAGE_SIZE_OPTIONS}
              aria-label="每页条数"
              disabled={saveMutation.busy}
              onChange={(value) =>
                changeFilter(() => {
                  const size = pageSizeOf(value);
                  setPerPage(size);
                  try {
                    localStorage.setItem(LS_KEYS.itemsPerPage, String(size));
                  } catch {
                    /* A preference that cannot be kept is still applied. */
                  }
                })
              }
            />
            {totalPages > 1 && (
              <div className="w-full min-w-0 @lg/glossary:w-auto @lg/glossary:flex-1">
                <Pagination
                  currentPage={currentPage}
                  totalPages={totalPages}
                  guardPageChange={guard}
                  disabled={saveMutation.busy}
                  onPageChange={(next) => {
                    setEditing(null);
                    setPage({ page: next, scope });
                  }}
                  siblings={1}
                  className="mt-0 w-full @lg/glossary:justify-end"
                />
              </div>
            )}
          </div>
        )}
      </AdminListAnchor>

      {share !== null && stats && (
        <Card variant="elevated" className="space-y-3">
          {/* The console's heading primitive, its figures as the heading's aside (G4-016: a hand-set
              title-s h3 beside every other h3 here being `SectionHeading`). `mb-3` is the card's own
              12px rhythm — a bare zero would cancel `space-y-3` rather than stand in for it. */}
          <SectionHeading
            as="h3"
            className="mb-3"
            aside={
              <>
                {'已翻译 '}
                <span className="tabular-nums text-on-surface">{formatCount(stats.translated)}</span>
                {' / 共 '}
                <span className="tabular-nums text-on-surface">{formatCount(stats.total)}</span>
                {` 个标签（${share.toFixed(2)}%）`}
              </>
            }
          >
            词库翻译进度
          </SectionHeading>
          <ProgressBar value={share} label="词库翻译进度" />
          <TranslationProgress
            stats={stats}
            onTranslator={(name) =>
              changeFilter(() => {
                setDuplicates(false);
                setUntranslated(false);
                setWikiOverlap(false);
                setExcludeArtist(false);
                setExcludeOc(false);
                setAdvanced(false);
                setExact(false);
                setCategory('all');
                setPage({ page: 1, scope: '' });
                setSelected(new Map());
                setSearch('译者:' + name);
                requestAnimationFrame(() => {
                  const input = document.querySelector<HTMLInputElement>('input[aria-label="搜索标签"]');
                  input?.focus({ preventScroll: true });
                  if (input) scrollAppToElement(input);
                });
              })
            }
          />
        </Card>
      )}

      {review.session > 0 && (
        <BatchReviewDialog
          key={'review-' + review.session}
          history={review.history}
          open={review.open}
          token={token}
          onClose={() => setReview((prev) => ({ ...prev, open: false }))}
          onCommitted={(ids) => {
            setSelected((prev) => without(prev, ids));
            refreshBatch();
          }}
          onRefresh={refreshBatch}
        />
      )}
      {batch.session > 0 && (
        <BatchDialog
          key={batch.session}
          admin={admin}
          token={token}
          open={batch.open}
          mode={batch.mode}
          rows={[...selected.values()]}
          visible={visibleIds}
          onRemove={(ids) => setSelected((prev) => without(prev, ids))}
          onClose={() => setBatch((prev) => ({ ...prev, open: false }))}
          onRefresh={refreshBatch}
          onCommitted={(ids) => {
            setSelected((prev) => without(prev, ids));
            refreshBatch();
          }}
        />
      )}
      <CreateTagDialog
        key={`create-${create.session}`}
        open={create.open}
        prefill={create.prefill}
        saving={saveMutation.pendingKeys.has('create')}
        workOrder={linkedCreate}
        duplicate={duplicate}
        onClose={() => {
          if (saveMutation.isPending('create')) return;
          setCreate((current) => ({ ...current, open: false }));
        }}
        onSave={saveNew}
      />
      <BatchImportDialog
        key={`import-${importDialog.session}`}
        open={importDialog.open}
        importing={bulkMutation.pendingKeys.has('import')}
        onClose={() => {
          if (bulkMutation.isPending('import')) return;
          setImportDialog((current) => ({ ...current, open: false }));
        }}
        onImport={importTags}
        outcome={importOutcome}
        canImportSensitive={role === 'admin' || role === 'super_admin'}
        onOutcomeClear={() => setImportOutcome(null)}
      />
      {updating && active && (
        <UpdateDialog
          key={token}
          token={token}
          onClose={() => setUpdating(false)}
          onCommitted={(ids) => {
            setSelected((prev) => without(prev, ids));
            refreshBatch();
          }}
        />
      )}
      {admin && ((sourceOpen && active) || publication) && (
        <SourceDialog
          key={token}
          token={token}
          open={sourceOpen && active}
          publication={publication}
          onWatch={setPublication}
          onClose={() => setSourceOpen(false)}
          onPublished={refreshBatch}
        />
      )}
      <DictionaryExportDialog
        key={exportMode + ':' + exportSession}
        open={exportOpen}
        mode={exportMode}
        token={token}
        filters={args}
        resume={exportMode === 'filtered' ? pendingExport : null}
        onClose={(pending) => {
          if (exportMode === 'filtered') setPendingExport(pending);
          setExportOpen(false);
        }}
      />
      <SyncDialog
        open={syncOpen}
        token={token}
        onClose={() => {
          if (!syncing) setSyncOpen(false);
        }}
        onRunningChange={setSyncing}
        onFinished={syncFinished}
      />
      <DerpiSearchDialog
        open={derpiOpen}
        onClose={() => setDerpiOpen(false)}
        onImport={(tag) => {
          setDerpiOpen(false);
          openCreate(tag);
        }}
      />
      <FeedbackDialog
        open={feedbackOpen}
        token={token}
        onClose={() => setFeedbackOpen(false)}
        onHandle={(feedback) => changeFilter(() => handleFeedback(feedback))}
      />
      <HistoryDialog
        key={`history-${history?.tag.id ?? 0}`}
        token={token}
        tag={history?.tag ?? null}
        open={Boolean(history?.open)}
        onClose={() => setHistory((current) => (current ? { ...current, open: false } : current))}
      />
      {confirmDialog}
    </div>
  );
}

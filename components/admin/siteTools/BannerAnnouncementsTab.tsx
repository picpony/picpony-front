'use client';

import { useRef, useState } from 'react';
import { MdDeleteOutline, MdEdit } from 'react-icons/md';
import Badge, { type BadgeTone } from '@/components/Badge';
import Button from '@/components/Button';
import DataTable, { type Column } from '@/components/DataTable';
import IconButton from '@/components/IconButton';
import { Input, Textarea } from '@/components/Input';
import SectionHeading from '@/components/SectionHeading';
import Select, { type SelectOption } from '@/components/Select';
import ToggleSwitch from '@/components/ToggleSwitch';
import { useConfirm } from '@/components/ConfirmDialog';
import { showToast } from '@/components/Toast';
import { formatDateTime } from '@/lib/format';
import { scrollAppToElement } from '@/lib/scrollTo';
import * as adminApi from '@/lib/api/admin';
import { bannerAnnouncements } from '@/lib/resources';
import type { AdminBannerAnnouncement, BannerTone } from '@/lib/types/message';
import { AdminForm, AdminNote, FormActions, FormGrid } from '../AdminForm';
import { AdminListAnchor } from '../paging';
import { defineAdminQuery, tableError, type useAdminQuery } from '../queries';
import { useAdminMutation } from '../useAdminMutation';

export const bannerAnnouncementsQuery = defineAdminQuery('banner-announcements', (token, signal) =>
  adminApi.adminGetBannerAnnouncements(token, signal),
);

const TONE_OPTIONS: SelectOption<BannerTone>[] = [
  { value: 'info', label: '信息（默认）' },
  { value: 'success', label: '成功' },
  { value: 'warning', label: '警告' },
  { value: 'error', label: '错误' },
];
const TONE_LABEL: Record<BannerTone, string> = {
  info: '信息',
  success: '成功',
  warning: '警告',
  error: '错误',
};
const TONE_BADGE: Record<BannerTone, BadgeTone> = {
  info: 'primary',
  success: 'success',
  warning: 'warning',
  error: 'error',
};
const EMPTY_ROWS: AdminBannerAnnouncement[] = [];

interface Draft {
  title: string;
  content: string;
  tone: BannerTone;
  linkUrl: string;
  linkText: string;
  active: boolean;
}

const EMPTY_DRAFT: Draft = {
  title: '',
  content: '',
  tone: 'info',
  linkUrl: '',
  linkText: '',
  active: true,
};

function draftOf(row: AdminBannerAnnouncement): Draft {
  return {
    title: row.title,
    content: row.content,
    tone: row.tone,
    linkUrl: row.link_url ?? '',
    linkText: row.link_text,
    active: row.active,
  };
}

function validate(draft: Draft): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!draft.title.trim()) errors.title = '请填写标题';
  if (!draft.content.trim()) errors.content = '请填写内容';
  const link = draft.linkUrl.trim();
  if (link && !/^https?:\/\/\S+$/i.test(link)) errors.linkUrl = '链接须以 http:// 或 https:// 开头';
  if (draft.linkText.length > 100) errors.linkText = '链接文字最多 100 个字符';
  return errors;
}

function payload(draft: Draft): adminApi.BannerAnnouncementBody {
  const link = draft.linkUrl.trim();
  return {
    title: draft.title.trim(),
    content: draft.content.trim(),
    tone: draft.tone,
    link_url: link || null,
    link_text: link ? draft.linkText.trim() : '',
    active: draft.active,
  };
}

function BannerAnnouncementsPane({
  token,
  read,
}: {
  token: string;
  read: ReturnType<typeof useAdminQuery<AdminBannerAnnouncement[]>>;
}) {
  const rows = read.data ?? EMPTY_ROWS;
  const createMutation = useAdminMutation(token);
  const updateMutation = useAdminMutation(token);
  const deleteMutation = useAdminMutation(token);
  const { confirmThen, confirmDialog } = useConfirm();
  const formRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [editing, setEditing] = useState<AdminBannerAnnouncement | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const busy = createMutation.busy || updateMutation.busy;

  const refresh = () => {
    read.refresh();
    bannerAnnouncements.invalidate();
  };
  const reset = () => {
    setEditing(null);
    setDraft(EMPTY_DRAFT);
    setErrors({});
  };

  const submit = () => {
    if (busy) return;
    const found = validate(draft);
    if (Object.keys(found).length > 0) {
      setErrors(found);
      return;
    }
    setErrors({});
    const body = payload(draft);
    if (editing) {
      void updateMutation.run(
        () => adminApi.adminUpdateBannerAnnouncement(token, editing.id, editing.revision, body),
        () => {
          showToast('已保存横幅公告', 'success');
          reset();
        },
        '横幅公告保存失败',
        { key: editing.id, onCommitted: refresh },
      );
    } else {
      void createMutation.run(
        () => adminApi.adminCreateBannerAnnouncement(token, body),
        () => {
          showToast('已添加横幅公告', 'success');
          reset();
        },
        '横幅公告添加失败',
        { onCommitted: refresh },
      );
    }
  };

  const edit = (row: AdminBannerAnnouncement) => {
    setEditing(row);
    setDraft(draftOf(row));
    setErrors({});
    titleRef.current?.focus({ preventScroll: true });
    scrollAppToElement(formRef.current, { offset: 16 });
  };

  const remove = (row: AdminBannerAnnouncement) => {
    confirmThen(
      '确认删除横幅公告',
      `确定要删除横幅公告「${row.title}」吗？删除后无法恢复。`,
      () =>
        void deleteMutation.run(
          () => adminApi.adminDeleteBannerAnnouncement(token, row.id, row.revision),
          () => {
            showToast('已删除横幅公告', 'success');
            if (editing?.id === row.id) reset();
          },
          '横幅公告删除失败',
          { key: row.id, onCommitted: refresh },
        ),
      { tone: 'danger' },
    );
  };

  const columns: Column<AdminBannerAnnouncement>[] = [
    {
      key: 'title',
      header: '公告',
      primary: true,
      render: (row) => (
        <span className="min-w-0">
          <span className="block truncate text-body-m-emphasized text-on-surface">{row.title}</span>
          <span className="block truncate text-body-s text-on-surface-variant">{row.content}</span>
        </span>
      ),
    },
    {
      key: 'tone',
      header: '样式',
      width: 'auto',
      render: (row) => <Badge tone={TONE_BADGE[row.tone] ?? 'primary'}>{TONE_LABEL[row.tone] ?? row.tone}</Badge>,
    },
    {
      key: 'active',
      header: '状态',
      width: 'auto',
      render: (row) => <Badge tone={row.active ? 'success' : 'neutral'}>{row.active ? '显示中' : '已停用'}</Badge>,
    },
    {
      key: 'link',
      header: '链接',
      width: 'auto',
      render: (row) =>
        row.link_url ? (
          <a
            href={row.link_url}
            target="_blank"
            rel="noopener noreferrer"
            className="prose-link focus-visible:outline-hidden focus-visible:ring-2 focus-ring"
          >
            {row.link_text || '查看详情'}
          </a>
        ) : (
          <span className="text-on-surface-variant">—</span>
        ),
    },
    {
      key: 'updated',
      header: '更新于',
      width: 'auto',
      className: 'tabular-nums',
      render: (row) => formatDateTime(row.updated_at),
    },
    {
      key: 'actions',
      header: '操作',
      actions: true,
      render: (row) => (
        <>
          <IconButton
            size="sm"
            icon={<MdEdit />}
            selected={editing?.id === row.id}
            aria-label={`编辑横幅公告「${row.title}」`}
            disabled={busy || deleteMutation.pendingKeys.has(row.id)}
            onClick={() => edit(row)}
          />
          <IconButton
            size="sm"
            variant="danger-quiet"
            icon={<MdDeleteOutline />}
            aria-label={`删除横幅公告「${row.title}」`}
            loading={deleteMutation.pendingKeys.has(row.id)}
            disabled={busy}
            onClick={() => remove(row)}
          />
        </>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <div ref={formRef}>
        <AdminForm panel aria-label="横幅公告表单" onSubmit={submit}>
          <SectionHeading as="h3">{editing ? `编辑「${editing.title}」` : '添加横幅公告'}</SectionHeading>
          <AdminNote>
            横幅公告显示在全站页面顶部，访客可关闭；关闭状态按版本记住，修改后会重新显示。内容为纯文本。
          </AdminNote>
          <FormGrid from="sm" className="@xl/form:grid-cols-3">
            <Input
              ref={titleRef}
              fieldClassName="@xl/form:col-span-2"
              label="标题"
              required
              autoComplete="off"
              value={draft.title}
              error={errors.title}
              readOnly={busy}
              maxLength={200}
              onChange={(event) => {
                setDraft({ ...draft, title: event.target.value });
                setErrors({});
              }}
            />
            <Select<BannerTone>
              label="样式"
              value={draft.tone}
              options={TONE_OPTIONS}
              disabled={busy}
              onChange={(tone) => setDraft({ ...draft, tone })}
            />
            <Input
              label="链接地址"
              fieldClassName="@xl/form:col-span-2"
              helper="可选，http:// 或 https:// 地址"
              autoComplete="off"
              spellCheck={false}
              value={draft.linkUrl}
              error={errors.linkUrl}
              readOnly={busy}
              onChange={(event) => {
                setDraft({ ...draft, linkUrl: event.target.value });
                setErrors({});
              }}
            />
            <Input
              label="链接文字"
              helper="留空时显示「查看详情」"
              autoComplete="off"
              value={draft.linkText}
              error={errors.linkText}
              readOnly={busy || !draft.linkUrl.trim()}
              maxLength={100}
              onChange={(event) => {
                setDraft({ ...draft, linkText: event.target.value });
                setErrors({});
              }}
            />
          </FormGrid>
          <Textarea
            label="内容"
            required
            rows={3}
            className="resize-none"
            value={draft.content}
            error={errors.content}
            readOnly={busy}
            maxLength={2000}
            onChange={(event) => {
              setDraft({ ...draft, content: event.target.value });
              setErrors({});
            }}
          />
          <ToggleSwitch
            layout="row"
            label="启用"
            description="关闭后不在页面顶部显示"
            checked={draft.active}
            onChange={(active) => setDraft({ ...draft, active })}
            disabled={busy}
          />
          {errors.form && (
            <p role="alert" className="text-body-s text-error">
              {errors.form}
            </p>
          )}
          <FormActions>
            {editing && (
              <Button type="button" variant="text" onClick={reset} disabled={busy}>
                取消编辑
              </Button>
            )}
            <Button type="submit" variant="filled" loading={busy}>
              {editing ? '保存修改' : '添加公告'}
            </Button>
          </FormActions>
        </AdminForm>
      </div>
      <AdminListAnchor>
        <SectionHeading as="h3">横幅公告列表</SectionHeading>
        <DataTable<AdminBannerAnnouncement>
          columns={columns}
          rows={rows}
          rowKey={(row) => row.id}
          loading={read.loading}
          {...tableError('横幅公告加载失败', read.error)}
          onRetry={read.retryable ? read.refresh : undefined}
          empty="暂无横幅公告"
        />
      </AdminListAnchor>
      {confirmDialog}
    </div>
  );
}

export default BannerAnnouncementsPane;

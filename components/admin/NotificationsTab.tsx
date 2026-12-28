'use client';

import { useState } from 'react';
import { MdDeleteOutline, MdSend } from 'react-icons/md';
import Badge from '@/components/Badge';
import Button from '@/components/Button';
import Collapse from '@/components/Collapse';
import DataTable, { type Column } from '@/components/DataTable';
import IconButton from '@/components/IconButton';
import { Input } from '@/components/Input';
import MarkdownEditor from '@/components/MarkdownEditor';
import Radio from '@/components/Radio';
import SearchInput from '@/components/SearchInput';
import SectionHeading from '@/components/SectionHeading';
import Select from '@/components/Select';
import ToggleSwitch from '@/components/ToggleSwitch';
import { showToast } from '@/components/Toast';
import { useConfirm } from '@/components/ConfirmDialog';
import { formatDateTime } from '@/lib/format';
import { readToken } from '@/lib/hooks';
import { defineResource, SKIP, useResource } from '@/lib/resource';
import { userProfile } from '@/lib/resources';
import { apiErrorMessage, isNotFound, isRetryable } from '@/lib/api/errors';
import * as adminApi from '@/lib/api/admin';
import SectionHeader from './SectionHeader';
import { AdminForm, FormActions } from './AdminForm';
import { AdminListAnchor, AdminPager, useCursorPages, useShownListKey } from './paging';
import { tableError } from './queries';
import { useAdminMutation } from './useAdminMutation';
import { useSettled } from './useSettled';
import type { AdminPanelProps } from './registry';

type NotificationItem = adminApi.AdminNotification;

interface NotificationPage {
  rows: NotificationItem[];
  next: number | null;
}

type Filter = 'all' | 'broadcast' | 'personal';
type Audience = 'user' | 'all';

/** The original console's page size for this history. */
const PAGE_SIZE = 20;

/** Paged on the server by cursor (`before` → `next_cursor`), newest first. */
const notificationsQuery = defineResource<
  { token: string; filter: Filter; before?: number; keyword: string },
  NotificationPage
>({
  name: 'admin-notifications',
  key: ({ token, filter, before, keyword }) => `${token}:${filter}:${before ?? ''}:${keyword}`,
  ttl: 60_000,
  maxEntries: 12,
  fetch: async ({ token, filter, before, keyword }, signal) => {
    if (readToken() !== token) throw new Error('登录状态已失效，请重新登录');
    const data = await adminApi.adminGetNotifications(
      token,
      { scope: filter, before, limit: PAGE_SIZE, keyword },
      signal,
    );
    return { rows: data.notifications, next: data.next };
  },
});

const FILTERS: { value: Filter; label: string }[] = [
  { value: 'all', label: '全部通知' },
  { value: 'broadcast', label: '全站广播' },
  { value: 'personal', label: '单独推送' },
];

/** A positive account id typed into a field, or `null`. */
function accountId(text: string): number | null {
  const value = Number(text.trim());
  return text.trim() && Number.isSafeInteger(value) && value > 0 ? value : null;
}

/**
 * 通知管理: send a system notification, and read back what was sent.
 *
 * **A broadcast is never the default** (R9-011). The form used to open with 接收用户 ID 0 — a
 * notification to every account — and sent it without asking. Now it opens with no audience
 * chosen; 全站广播 is a choice of its own, and every send confirms, naming the audience (the
 * original console confirmed every send too). The recipient's name is looked up as the id is
 * typed, so the confirm can say whose inbox this is.
 */
export default function NotificationsTab({ token }: AdminPanelProps) {
  const { confirmThen, confirmDialog } = useConfirm();
  const sendMutation = useAdminMutation(token);
  const deleteMutation = useAdminMutation(token);

  // ---- The send form ----
  const [audience, setAudience] = useState<Audience | null>(null);
  const [recipient, setRecipient] = useState('');
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [uploading, setUploading] = useState(false);
  const [important, setImportant] = useState(false);
  const [errors, setErrors] = useState<{
    audience?: string;
    recipient?: string;
    title?: string;
    content?: string;
  }>({});
  const sending = sendMutation.busy;

  const typedId = accountId(recipient);
  const settledId = useSettled(typedId, typedId ? 400 : 0);
  const lookup = useResource(userProfile, audience === 'user' && settledId ? { id: String(settledId) } : SKIP);
  const lookupCurrent = settledId === typedId;
  const recipientName = lookupCurrent ? lookup.data?.username : undefined;
  const recipientMissing = lookupCurrent && lookup.error !== undefined && isNotFound(lookup.error);

  const recipientHelper = (() => {
    if (audience !== 'user' || !typedId) return undefined;
    if (!lookupCurrent || (lookup.data === undefined && lookup.error === undefined)) return '正在查找该用户…';
    if (recipientName) return `将发送给「${recipientName}」`;
    if (lookup.error !== undefined && !recipientMissing) return '暂时无法确认该用户';
    return undefined;
  })();

  const clear = (field: keyof typeof errors) => setErrors((previous) => ({ ...previous, [field]: undefined }));

  const send = () => {
    if (uploading || sendMutation.isPending()) return;
    const next: typeof errors = {};
    if (!audience) next.audience = '请选择发送对象';
    if (audience === 'user') {
      if (!typedId) next.recipient = '请输入有效的用户 ID';
      else if (recipientMissing) next.recipient = `没有 ID 为 ${typedId} 的用户`;
    }
    if (!title.trim()) next.title = '请填写通知标题';
    if (!content.trim()) next.content = '请填写通知正文';
    setErrors(next);
    if (Object.values(next).some(Boolean)) return;

    const broadcast = audience === 'all';
    const who = broadcast
      ? '全站所有用户'
      : recipientName
        ? `用户「${recipientName}」（#${typedId}）`
        : `ID 为 ${typedId} 的用户`;
    const mail = important
      ? broadcast
        ? '\n通知还会以邮件发给所有用户，耗时较长。'
        : '\n通知还会以邮件发给该用户。'
      : '';
    confirmThen(
      broadcast ? '确认全站广播' : '确认发送通知',
      `确定要向${who}发送此通知吗？${mail}`,
      () =>
        void sendMutation.run(
          () =>
            adminApi.adminSendNotification(token, {
              recipient_id: broadcast ? null : (typedId as number),
              title: title.trim(),
              content: content.trim(),
              important,
            }),
          () => {
            showToast(broadcast ? '已发送全站广播' : '已发送通知', 'success');
            setAudience(null);
            setRecipient('');
            setTitle('');
            setContent('');
            setImportant(false);
          },
          '发送失败',
          { onCommitted: () => notificationsQuery.invalidate() },
        ),
      { tone: broadcast ? 'danger' : 'filled' },
    );
  };

  // ---- The history ----
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const keyword = useSettled(search.trim(), search.trim() ? 400 : 0);
  const scope = `${filter}:${keyword}`;
  const pages = useCursorPages(scope);
  const currentPage = pages.page;
  const history = useResource(notificationsQuery, token ? { token, filter, before: pages.cursor, keyword } : SKIP, {
    keepPrevious: `${token}:${scope}`,
  });
  const rows = history.data?.rows ?? [];
  const paging = history.isPrevious && history.isLoading;
  const totalPages = pages.totalPages;
  if (history.data && !history.isPrevious && !history.error) {
    /* A page emptied by deletions (its last notice removed) steps back to the one before it, as it
       used to on page N of N−1 (review P6-F5). */
    if (rows.length === 0 && currentPage > 1 && !history.isLoading) pages.setPage(currentPage - 1);
    else pages.learn(currentPage, history.data.next);
  }
  const listKey = useShownListKey(
    `${scope}
${currentPage}`,
    history.isPrevious,
  );

  const remove = (item: NotificationItem) => {
    confirmThen(
      '确认删除通知',
      `确定要删除通知「${item.title}」吗？删除后接收者将无法在信箱中查看该通知。`,
      () =>
        void deleteMutation.run(
          () => adminApi.adminDeleteNotification(token, item.id),
          () => showToast('已删除通知', 'success'),
          '删除失败',
          { key: item.id, onCommitted: () => notificationsQuery.invalidate() },
        ),
      { tone: 'danger' },
    );
  };

  const columns: Column<NotificationItem>[] = [
    {
      key: 'title',
      header: '标题',
      primary: true,
      render: (item) => <span className="text-body-m-emphasized text-on-surface">{item.title}</span>,
    },
    {
      key: 'content',
      header: '内容',
      width: 'minmax(0, 3fr)',
      className: 'whitespace-pre-wrap wrap-anywhere',
      render: (item) => <span className="text-on-surface-variant">{item.content}</span>,
    },
    {
      key: 'target',
      header: '接收者',
      width: 'auto',
      render: (item) =>
        item.recipient_id === null ? (
          <Badge tone="primary" size="md">
            {item.kind === 'announcement' ? '公告推送' : '全站广播'}
          </Badge>
        ) : (
          <span>
            {item.username || '用户'}
            <span className="tabular-nums text-on-surface-variant">（#{item.recipient_id}）</span>
          </span>
        ),
    },
    {
      key: 'created',
      header: '时间',
      width: 'auto',
      className: 'tabular-nums',
      render: (item) => <span className="text-on-surface-variant">{formatDateTime(item.created_at)}</span>,
    },
    {
      key: 'actions',
      header: '操作',
      actions: true,
      render: (item) => (
        <IconButton
          size="sm"
          variant="danger-quiet"
          icon={<MdDeleteOutline />}
          aria-label={`删除通知「${item.title}」`}
          disabled={history.isPrevious}
          loading={deleteMutation.pendingKeys.has(item.id)}
          onClick={() => remove(item)}
        />
      ),
    },
  ];

  const historyError = history.error
    ? tableError(
        history.isPrevious ? `通知记录第 ${currentPage} 页加载失败` : '通知记录加载失败',
        apiErrorMessage(history.error),
      )
    : {};

  return (
    <div className="@container space-y-6">
      <SectionHeader section="notifications" />

      <AdminForm panel onSubmit={send} aria-labelledby="notifications-send-heading">
        <SectionHeading as="h3" id="notifications-send-heading">
          发送通知
        </SectionHeading>
        <fieldset
          className="min-w-0 border-0 p-0"
          aria-describedby={errors.audience ? 'notifications-audience-error' : undefined}
        >
          <legend className="mb-2 text-label-l text-on-surface-variant">发送对象</legend>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            <Radio
              name="notification-audience"
              value="user"
              label="单个用户"
              checked={audience === 'user'}
              tone={errors.audience ? 'error' : 'neutral'}
              disabled={sending}
              onChange={() => {
                setAudience('user');
                clear('audience');
              }}
            />
            <Radio
              name="notification-audience"
              value="all"
              label="全站广播"
              checked={audience === 'all'}
              tone={errors.audience ? 'error' : 'neutral'}
              disabled={sending}
              onChange={() => {
                setAudience('all');
                clear('audience');
                clear('recipient');
              }}
            />
          </div>
          {errors.audience && (
            <p id="notifications-audience-error" role="alert" className="mt-2 text-body-s text-error">
              {errors.audience}
            </p>
          )}
          <Collapse open={audience === 'user'}>
            <div className="pt-4">
              <Input
                label="接收用户 ID"
                inputMode="numeric"
                autoComplete="off"
                value={recipient}
                readOnly={sending}
                error={errors.recipient}
                helper={recipientHelper}
                fieldWidth="medium"
                onChange={(event) => {
                  setRecipient(event.target.value);
                  clear('recipient');
                }}
              />
            </div>
          </Collapse>
        </fieldset>
        <Input
          label="通知标题"
          value={title}
          readOnly={sending}
          error={errors.title}
          placeholder="例如：你的稿件已通过审核"
          onChange={(event) => {
            setTitle(event.target.value);
            clear('title');
          }}
        />
        <div>
          <p id="notification-content-label" className="mb-2 text-body-m text-on-surface">
            通知正文
          </p>
          <MarkdownEditor
            size="compact"
            label="通知正文"
            value={content}
            disabled={sending}
            onUploadingChange={setUploading}
            invalid={Boolean(errors.content)}
            describedBy={errors.content ? 'notification-content-error' : 'notification-content-label'}
            placeholder="通知的详细内容…"
            onChange={(next) => {
              setContent(next);
              clear('content');
            }}
          />
          {errors.content && (
            <p id="notification-content-error" role="alert" className="mt-2 text-body-s text-error">
              {errors.content}
            </p>
          )}
        </div>
        <ToggleSwitch
          layout="row"
          checked={important}
          disabled={sending}
          onChange={setImportant}
          label="同时发送邮件"
          description="开启全站广播时将向所有用户发送邮件，耗时较长"
        />
        <FormActions>
          <Button
            type="submit"
            variant="filled"
            icon={<MdSend />}
            loading={sending || uploading}
            aria-description={uploading ? '正在上传图片…' : undefined}
          >
            发送通知
          </Button>
        </FormActions>
      </AdminForm>

      <section aria-labelledby="admin-sent-notifications-heading" className="space-y-4">
        <SectionHeading as="h3" id="admin-sent-notifications-heading">
          已发送的通知
        </SectionHeading>
        <div className="flex flex-col gap-3 @md:flex-row @md:items-center">
          <SearchInput
            value={search}
            onChange={setSearch}
            placeholder="搜索标题、正文或接收者…"
            className="min-w-0 @md:flex-1"
          />
          <Select
            size="sm"
            shape="pill"
            value={filter}
            options={FILTERS}
            aria-label="通知类型"
            onChange={(value) => setFilter(value)}
          />
        </div>
        <AdminListAnchor>
          <DataTable<NotificationItem>
            columns={columns}
            rows={rows}
            listKey={listKey}
            rowKey={(item) => item.id}
            paging={paging}
            loading={history.data === undefined && !history.error}
            {...historyError}
            onRetry={history.error && isRetryable(history.error) ? history.refresh : undefined}
            empty={keyword ? '没有匹配的通知' : '暂无通知记录'}
          />
          <AdminPager page={currentPage} totalPages={totalPages} onPageChange={pages.setPage} disabled={paging} />
        </AdminListAnchor>
      </section>
      {confirmDialog}
    </div>
  );
}

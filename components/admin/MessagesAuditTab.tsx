'use client';

import { useState } from 'react';
import { MdPublic, MdSearch } from 'react-icons/md';
import Badge from '@/components/Badge';
import Button from '@/components/Button';
import DataTable, { type Column } from '@/components/DataTable';
import SearchInput from '@/components/SearchInput';
import { formatDateTime } from '@/lib/format';
import { readToken } from '@/lib/hooks';
import { defineResource, SKIP, useResource } from '@/lib/resource';
import { apiErrorMessage, isRetryable } from '@/lib/api/errors';
import * as adminApi from '@/lib/api/admin';
import SectionHeader from './SectionHeader';
import { AdminNote } from './AdminForm';
import { AdminListAnchor, AdminPager, useCursorPages, useShownListKey } from './paging';
import { tableError } from './queries';
import type { AdminPanelProps } from './registry';

type AuditMessage = adminApi.AuditMessageRow;
type AuditQuery = { token: string; userId?: number };

const PAGE_SIZE = 50;

/** One page of the audit, newest first, read by cursor; every read is itself audited by the backend. */
const messagesQuery = defineResource<AuditQuery & { before?: number }, { rows: AuditMessage[]; next: number | null }>({
  name: 'admin-message-audit',
  key: ({ token, userId, before }) => `${token}:${userId ?? 'all'}:${before ?? ''}`,
  ttl: 60_000,
  maxEntries: 8,
  fetch: async ({ token, userId, before }, signal) => {
    if (readToken() !== token) throw new Error('登录状态已失效，请重新登录');
    const data = await adminApi.adminGetAllMessages(token, { userId, before, limit: PAGE_SIZE }, signal);
    return { rows: data.messages, next: data.next };
  },
});

const person = (name: string | undefined, id: number | undefined) => (
  <span>
    {name || '用户'}
    {id ? <span className="tabular-nums text-on-surface-variant">{`（#${id}）`}</span> : null}
  </span>
);

/* The message leads the row — the one column an auditor reads — and wraps rather than being cut
   to one line; who sent it to whom and when are its context. */
const COLUMNS: Column<AuditMessage>[] = [
  {
    key: 'content',
    header: '私信内容',
    primary: true,
    width: 'minmax(0, 3fr)',
    className: 'whitespace-pre-wrap wrap-anywhere',
    render: (message) => <span className="text-on-surface">{message.content}</span>,
  },
  {
    key: 'sender',
    header: '发送方',
    render: (message) => person(message.sender_name, message.sender_id),
  },
  {
    key: 'receiver',
    header: '接收方',
    render: (message) => person(message.receiver_name, message.receiver_id),
  },
  {
    key: 'state',
    header: '状态',
    width: 'auto',
    render: (message) => (
      <Badge tone={message.read_at ? 'neutral' : 'primary'} size="md">
        {message.read_at ? '已读' : '未读'}
      </Badge>
    ),
  },
  {
    key: 'created',
    header: '时间',
    width: 'auto',
    className: 'tabular-nums',
    render: (message) => <span className="text-on-surface-variant">{formatDateTime(message.created_at)}</span>,
  },
];

/**
 * 私信审计. Nothing is read until the administrator asks: a user's messages by id (Enter or
 * 检索), or the whole site's with its own button. The header's refresh exists only once there is
 * a query to repeat — before one, it was itself a site-wide read nobody had asked for (R9-013).
 */
export default function MessagesAuditTab({ token }: AdminPanelProps) {
  const [draft, setDraft] = useState('');
  const [draftError, setDraftError] = useState<string | null>(null);
  const [query, setQuery] = useState<AuditQuery | null>(null);
  const activeQuery = query?.token === token ? query : null;
  const pageScope = activeQuery ? `${activeQuery.userId ?? 'all'}` : '';
  const pages = useCursorPages(pageScope);
  const read = useResource(messagesQuery, activeQuery ? { ...activeQuery, before: pages.cursor } : SKIP, {
    keepPrevious: `${token}:${pageScope}`,
  });
  const rows = read.data?.rows ?? [];
  if (read.data && !read.isPrevious && !read.error) pages.learn(pages.page, read.data.next);
  const shownPage = useShownListKey(String(pages.page), read.isPrevious);

  const ask = (userId?: number) => {
    if (readToken() !== token) return;
    if (activeQuery && activeQuery.userId === userId) read.refresh();
    else setQuery({ token, userId });
  };

  const search = () => {
    const text = draft.trim();
    const id = Number(text);
    if (!/^\d+$/.test(text) || !Number.isSafeInteger(id) || id < 1) {
      setDraftError('请输入有效的用户 ID');
      return;
    }
    ask(id);
  };

  const scope = activeQuery ? (activeQuery.userId ? `用户 #${activeQuery.userId} 收发的私信` : '全站私信') : null;

  return (
    <div className="@container space-y-4">
      <SectionHeader
        section="messages"
        onRefresh={activeQuery ? read.refresh : undefined}
        isLoading={read.isLoading && read.data !== undefined}
      />
      <AdminNote tone="warning">私信内容涉及用户隐私，仅限排查违规交易、辱骂或诈骗时查阅。</AdminNote>
      <form
        role="search"
        aria-label="检索私信"
        noValidate
        className="flex flex-col gap-3 @lg:flex-row @lg:items-start"
        onSubmit={(event) => {
          event.preventDefault();
          search();
        }}
      >
        <SearchInput
          inputMode="numeric"
          autoComplete="off"
          aria-label="审计用户 ID"
          placeholder="输入用户 ID"
          value={draft}
          error={draftError ?? undefined}
          className="min-w-0 @lg:flex-1"
          onChange={(value) => {
            setDraft(value);
            setDraftError(null);
          }}
        />
        <div className="flex flex-wrap justify-end gap-3">
          <Button type="submit" variant="filled" icon={<MdSearch />}>
            检索
          </Button>
          <Button
            type="button"
            variant="tonal"
            icon={<MdPublic />}
            onClick={() => {
              setDraft('');
              setDraftError(null);
              ask();
            }}
          >
            查看全站私信
          </Button>
        </div>
      </form>
      <AdminListAnchor>
        {scope && read.data !== undefined && (
          <p className="text-body-m tabular-nums text-on-surface-variant">{`${scope}：第 ${shownPage} 页`}</p>
        )}
        <DataTable<AuditMessage>
          columns={COLUMNS}
          rows={rows}
          listKey={`${pageScope}\n${shownPage}`}
          rowKey={(message) => message.id}
          paging={read.isPrevious && read.isLoading}
          loading={activeQuery !== null && read.data === undefined && !read.error}
          {...tableError(
            read.isPrevious ? `私信记录第 ${pages.page} 页加载失败` : '私信记录加载失败',
            read.error ? apiErrorMessage(read.error) : undefined,
          )}
          onRetry={read.error && isRetryable(read.error) ? read.refresh : undefined}
          empty={activeQuery ? '没有找到相关的私信记录' : '输入用户 ID 检索，或查看全站私信'}
        />
        <AdminPager
          page={pages.page}
          totalPages={pages.totalPages}
          onPageChange={pages.setPage}
          disabled={read.isLoading}
        />
      </AdminListAnchor>
    </div>
  );
}

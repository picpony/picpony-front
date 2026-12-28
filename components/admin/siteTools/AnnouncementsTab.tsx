'use client';

import { useState, type CSSProperties } from 'react';
import { MdDeleteOutline, MdVisibility } from 'react-icons/md';
import Button from '@/components/Button';
import DataTable, { type Column } from '@/components/DataTable';
import IconButton from '@/components/IconButton';
import { Input } from '@/components/Input';
import MarkdownEditor from '@/components/MarkdownEditor';
import AnnouncementBody from '@/components/AnnouncementBody';
import Modal from '@/components/Modal';
import SectionHeading from '@/components/SectionHeading';
import Tabs from '@/components/Tabs';
import { TabPane, TabPanes } from '@/components/TabPanes';
import { useConfirm } from '@/components/ConfirmDialog';
import { showToast } from '@/components/Toast';
import { formatDateTime } from '@/lib/format';
import type { Announcement } from '@/lib/types/message';
import { announcementPayload, type Values } from '@/lib/adminSiteTools/model';
import * as adminApi from '@/lib/api/admin';
import { announcementHistory } from '@/lib/resources';
import { AdminForm, AdminNote, FormActions, FormGrid } from '../AdminForm';
import SectionHeader from '../SectionHeader';
import { AdminListAnchor, AdminPager } from '../paging';
import { tableError, useAdminQuery } from '../queries';
import { useAdminMutation } from '../useAdminMutation';
import type { AdminPanelProps } from '../registry';
import { fieldErrors, protectedPanel } from './common';
import { announcementsQuery, useToolPage } from './queries';
import BannerAnnouncementsPane, { bannerAnnouncementsQuery } from './BannerAnnouncementsTab';

type NoticeView = 'notice' | 'banner';

function AnnouncementsTab({ token }: AdminPanelProps) {
  const [view, setView] = useState<NoticeView>('notice');
  const [bannerVisited, setBannerVisited] = useState(false);
  const banners = useAdminQuery(bannerAnnouncementsQuery, bannerVisited ? token : '');
  const [draft, setDraft] = useState<Values>({ version: '', title: '', content: '' });
  const [uploading, setUploading] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [page, setPage] = useState(1);
  /* The previewed notice stays put while its dialog leaves: closing clears `open` alone, so the
     title and the body hold through the exit rather than turning into 公告 and an empty panel in
     the commit that closes it (M1-009). The next preview replaces it. */
  const [preview, setPreview] = useState<{ announcement: Announcement; open: boolean } | null>(null);
  const history = useToolPage(announcementsQuery, token, { page }, 'history');
  if (history.data && !history.isPrevious && !history.isLoading && !history.error && page > history.data.totalPages)
    setPage(history.data.totalPages);
  const publish = useAdminMutation(token),
    remove = useAdminMutation(token);
  const { confirmThen, confirmDialog } = useConfirm();
  const refresh = () => {
    announcementsQuery.invalidate();
    announcementHistory.invalidate();
    bannerAnnouncementsQuery.invalidate();
  };
  const current = view === 'banner' ? banners : history;
  const submit = () => {
    if (uploading || publish.isPending()) return;
    let payload: ReturnType<typeof announcementPayload>;
    try {
      payload = announcementPayload(draft);
    } catch (error) {
      setErrors(fieldErrors(error));
      return;
    }
    setErrors({});
    confirmThen(
      '确认发布公告',
      `确定要向全站用户发布「${payload.title}」（${payload.version}）吗？发布后会提醒所有用户。`,
      () =>
        void publish.run(
          () => adminApi.saveAnnouncement(token, payload),
          () => {
            setDraft({ ...draft, content: '' });
            showToast('已发布公告', 'success');
          },
          '公告发布失败',
          { onCommitted: refresh },
        ),
      { tone: 'filled' },
    );
  };
  const columns: Column<Announcement>[] = [
    { key: 'title', header: '标题', primary: true, render: (r) => r.title },
    {
      key: 'version',
      header: '版本',
      width: 'auto',
      className: 'tabular-nums',
      render: (r) => r.version,
    },
    {
      key: 'date',
      header: '时间',
      width: 'auto',
      className: 'tabular-nums',
      render: (r) => formatDateTime(r.date),
    },
    {
      key: 'actions',
      header: '操作',
      actions: true,
      render: (r) => (
        <>
          <IconButton
            size="sm"
            icon={<MdVisibility />}
            aria-label={`查看公告「${r.title}」`}
            onClick={() => setPreview({ announcement: r, open: true })}
          />
          <IconButton
            size="sm"
            variant="danger-quiet"
            icon={<MdDeleteOutline />}
            aria-label={`删除公告「${r.title}」`}
            disabled={history.isPrevious}
            loading={remove.pendingKeys.has(r.id)}
            onClick={() =>
              confirmThen(
                '确认删除公告',
                `确定要删除公告「${r.title}」（#${r.id}）吗？删除后无法恢复。`,
                () =>
                  void remove.run(
                    () => adminApi.adminDeleteAnnouncement(token, Number(r.id)),
                    () => showToast('已删除公告', 'success'),
                    '公告删除失败',
                    { key: r.id, onCommitted: refresh },
                  ),
                { tone: 'danger' },
              )
            }
          />
        </>
      ),
    },
  ];
  return (
    <div className="space-y-4">
      <SectionHeader section="announcement" onRefresh={current.refresh} isLoading={current.refreshing} />
      <Tabs<NoticeView>
        activation="manual"
        label="公告类型"
        value={view}
        onChange={(next) => {
          if (next === 'banner') setBannerVisited(true);
          setView(next);
        }}
        tabs={[
          { value: 'notice', label: '公告' },
          { value: 'banner', label: '横幅公告' },
        ]}
      />
      <TabPanes<NoticeView> value={view}>
        <TabPane value="notice">
          <div className="space-y-6">
            <AdminForm panel aria-label="发布公告" onSubmit={submit}>
              <SectionHeading as="h3">发布公告</SectionHeading>
              <AdminNote>正文支持 Markdown，换行会保留；发布后将推送至全站用户信箱。</AdminNote>
              <FormGrid>
                {['version', 'title'].map((key) => (
                  <Input
                    key={key}
                    label={key === 'version' ? '版本' : '标题'}
                    value={String(draft[key])}
                    error={errors[key]}
                    readOnly={publish.busy}
                    onChange={(e) => {
                      setDraft({ ...draft, [key]: e.target.value });
                      setErrors({});
                    }}
                  />
                ))}
              </FormGrid>
              <div>
                <p id="announcement-content-label" className="mb-2 text-body-m text-on-surface">
                  公告正文
                </p>
                <MarkdownEditor
                  size="post"
                  label="公告正文"
                  value={String(draft.content)}
                  disabled={publish.busy}
                  onUploadingChange={setUploading}
                  invalid={Boolean(errors.content)}
                  describedBy={errors.content ? 'announcement-content-error' : 'announcement-content-label'}
                  onChange={(content) => {
                    setDraft({ ...draft, content });
                    setErrors({});
                  }}
                />
                {errors.content && (
                  <p id="announcement-content-error" role="alert" className="mt-2 text-body-s text-error">
                    {errors.content}
                  </p>
                )}
              </div>
              <FormActions>
                <Button
                  type="submit"
                  variant="filled"
                  loading={publish.busy || uploading}
                  aria-description={uploading ? '正在上传图片…' : undefined}
                >
                  发布公告
                </Button>
              </FormActions>
            </AdminForm>
            <AdminListAnchor>
              <SectionHeading as="h3">已发布的公告</SectionHeading>
              <DataTable
                columns={columns}
                rows={history.data?.announcements ?? []}
                listKey={history.listKey}
                rowKey={(r) => r.id}
                paging={history.isPrevious && history.isLoading}
                loading={history.loading}
                {...tableError(
                  history.isPrevious ? `公告记录第 ${page} 页加载失败` : '公告记录加载失败',
                  history.message,
                )}
                onRetry={history.retry}
                empty="暂无公告"
              />
              <AdminPager
                page={page}
                totalPages={history.data?.totalPages ?? 1}
                onPageChange={setPage}
                disabled={history.isLoading}
              />
            </AdminListAnchor>
          </div>
        </TabPane>
        <TabPane value="banner">{bannerVisited && <BannerAnnouncementsPane token={token} read={banners} />}</TabPane>
      </TabPanes>
      {/* The same treatment the readers get (`AnnouncementBody`): this is the only tool for
        proofreading a site-wide notice. `--rt-quote-surface` comes with it because this preview is
        also inside a `Modal`, the quote's own default step. Markdown as written, HTML sanitised at
        read (`sanitizeAnnouncements`). */}
      <Modal
        maxWidth="lg"
        isOpen={Boolean(preview?.open)}
        onClose={() => setPreview((current) => current && { ...current, open: false })}
        title={preview?.announcement.title ?? '公告'}
      >
        {preview && (
          <div
            className="text-body-m text-on-surface-variant"
            style={
              {
                '--rt-quote-surface': 'var(--md-sys-color-surface-container-highest)',
              } as CSSProperties
            }
          >
            <AnnouncementBody content={preview.announcement.content} />
          </div>
        )}
      </Modal>
      {confirmDialog}
    </div>
  );
}
export default protectedPanel(AnnouncementsTab);

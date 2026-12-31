'use client';
import { useState } from 'react';
import { MdAdd } from 'react-icons/md';
import Button from '@/components/Button';
import DataTable, { type Column } from '@/components/DataTable';
import FadeInImage from '@/components/FadeInImage';
import { Input, Textarea } from '@/components/Input';
import Modal from '@/components/Modal';
import Skeleton from '@/components/Skeleton';
import ToggleSwitch from '@/components/ToggleSwitch';
import { useConfirm } from '@/components/ConfirmDialog';
import { showToast } from '@/components/Toast';
import { MEDIA_SIZES } from '@/lib/mediaSize';
import { getAssetUrl } from '@/lib/utils';
import * as api from '@/lib/api/adminCatalogTools';
import { mascotPayload, mascotProblems, tipCount, type Mascot } from '@/lib/adminCatalogTools/model';
import { mascotConfig } from '@/lib/mascot/queries';
import type { AdminPanelProps } from '../registry';
import SectionHeader from '../SectionHeader';
import { AdminForm } from '../AdminForm';
import { defineAdminQuery, useAdminQuery, tableError } from '../queries';
import { AdminListAnchor, AdminPager, usePagedRows } from '../paging';
import { useCatalogMutation } from './useCatalogMutation';
import MutationResult from './MutationResult';
import CatalogImageInput from './CatalogImageInput';

const query = defineAdminQuery('catalog-mascots', api.getMascots);
const committed = (token: string) => {
  query.expire(token);
  mascotConfig.expire();
};
export default function MascotsTab({ token }: AdminPanelProps) {
  const read = useAdminQuery(query, token);
  const paged = usePagedRows(read.data?.mascots ?? [], token);
  const mutation = useCatalogMutation(token);
  const globalMutation = useCatalogMutation(token);
  const [editing, setEditing] = useState<Mascot | 'new' | null>(null);
  /* Two pieces of state, not one: `editing` drives `isOpen` and `shown` keeps the row the editor was
     opened for *while it leaves*, so closing plays `Modal`'s own exit instead of unmounting the panel
     between two frames. `shown` also keys the instance, so opening a different row starts from that
     row's values rather than the previous one's. */
  const [shown, setShown] = useState<Mascot | 'new' | null>(null);
  const open = (item: Mascot | 'new') => {
    setShown(item);
    setEditing(item);
  };
  const { confirmThen, confirmDialog } = useConfirm();
  /* Every mascot write names the revision it was made against (`expected_revision`); a stale one
     answers 409 and the operator refreshes. */
  const revision = read.data?.revision ?? 0;
  const columns: Column<Mascot>[] = [
    {
      key: 'name',
      header: '吉祥物',
      primary: true,
      render: (row) => (
        <span className="flex min-w-0 items-center gap-3">
          <span className="relative block size-14 shrink-0">
            <FadeInImage
              src={getAssetUrl(row.image_url)}
              alt=""
              unoptimized
              fill
              sizes={MEDIA_SIZES.micro}
              className="object-contain"
            />
          </span>
          <span className="min-w-0 wrap-anywhere">{row.name}</span>
        </span>
      ),
    },
    {
      key: 'tips',
      header: '台词',
      width: 'auto',
      className: 'tabular-nums',
      render: (row) => `${tipCount(row.tips)} 条`,
    },
    /* The column header supplies the visible label. Keep the toggle's accessible name stable;
       aria-checked reports its state (docs/design/primitives.md#buttons-icons-and-semantics). */
    {
      key: 'active',
      header: '展示',
      width: 'auto',
      render: (row) => (
        <ToggleSwitch
          checked={row.is_active}
          aria-label={`展示 ${row.name}`}
          disabled={mutation.busy || mutation.uncertain}
          onChange={(enabled) =>
            void mutation.run(
              () => api.toggleMascot(token, revision, row.id, enabled),
              () => showToast('已更新展示状态', 'success'),
              () => committed(token),
            )
          }
        />
      ),
    },
    {
      key: 'actions',
      header: '操作',
      actions: true,
      render: (row) => (
        <>
          <Button size="xs" variant="text" disabled={mutation.busy} onClick={() => open(row)}>
            编辑
          </Button>
          <Button
            size="xs"
            variant="danger-text"
            loading={mutation.busyRow === row.id}
            disabled={mutation.busy || mutation.uncertain}
            onClick={() =>
              confirmThen(
                '确认删除吉祥物',
                `确定要删除吉祥物「${row.name}」及其 ${tipCount(row.tips)} 条台词吗？此操作无法恢复。`,
                () =>
                  void mutation.run(
                    () => api.deleteMascot(token, revision, row.id),
                    () => showToast('已删除吉祥物', 'success'),
                    () => committed(token),
                    row.id,
                  ),
                { tone: 'danger' },
              )
            }
          >
            删除
          </Button>
        </>
      ),
    },
  ];
  return (
    <div className="space-y-4">
      <SectionHeader
        section="mascots"
        onRefresh={read.refresh}
        isLoading={read.refreshing}
        actions={
          <Button type="button" variant="filled" icon={<MdAdd />} onClick={() => open('new')}>
            添加吉祥物
          </Button>
        }
      />
      {read.loading && !read.data && (
        <div className="flex h-8 items-center justify-between gap-4" aria-hidden="true">
          <Skeleton className="h-5 w-28" />
          <Skeleton className="h-8 w-13 shrink-0 rounded-full" />
        </div>
      )}
      {read.data && (
        <ToggleSwitch
          layout="row"
          label="全局展示吉祥物"
          description="关闭后，全站将不再展示吉祥物"
          checked={read.data.enabled}
          disabled={globalMutation.busy || globalMutation.uncertain}
          onChange={(enabled) =>
            confirmThen(
              enabled ? '确认开启吉祥物' : '确认关闭吉祥物',
              `确定要${enabled ? '开启' : '关闭'}全站吉祥物展示吗？`,
              () =>
                void globalMutation.run(
                  () => api.saveMascotSwitch(token, revision, enabled),
                  () => showToast('已保存吉祥物设置', 'success'),
                  () => committed(token),
                ),
              { tone: 'filled' },
            )
          }
        />
      )}
      <MutationResult mutation={globalMutation} />
      <MutationResult mutation={mutation} />
      <AdminListAnchor>
        <DataTable
          columns={columns}
          rows={paged.rows}
          listKey={paged.listKey}
          rowKey={(row) => row.id}
          loading={read.loading}
          {...tableError('吉祥物加载失败', read.error)}
          onRetry={read.retryable ? read.refresh : undefined}
          empty="暂无吉祥物"
        />
        <AdminPager page={paged.page} totalPages={paged.totalPages} onPageChange={paged.setPage} />
      </AdminListAnchor>
      {shown && (
        <MascotEditor
          key={shown === 'new' ? 'new' : shown.id}
          isOpen={editing !== null}
          token={token}
          revision={revision}
          item={shown === 'new' ? undefined : shown}
          onClose={() => setEditing(null)}
          onSaved={() => setEditing(null)}
        />
      )}
      {confirmDialog}
    </div>
  );
}
function MascotEditor({
  isOpen,
  token,
  revision,
  item,
  onClose,
  onSaved,
}: {
  isOpen: boolean;
  token: string;
  revision: number;
  item?: Mascot;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(item?.name ?? '');
  const [image, setImage] = useState(item?.image_url ?? '');
  const [tips, setTips] = useState(item?.tips ?? '');
  const [problems, setProblems] = useState<ReturnType<typeof mascotProblems>>({});
  const [uploading, setUploading] = useState(false);
  const mutation = useCatalogMutation(token);
  const busy = mutation.busy || uploading;
  /* Validate first, then send: a refusal belongs on the field, not in `MutationResult`, which is
     for the outcome of a request that was actually made. */
  const submit = () => {
    if (busy) return;
    const found = mascotProblems(name, image, tips);
    setProblems(found);
    if (Object.keys(found).length) return;
    void mutation.run(
      () => api.saveMascot(token, revision, mascotPayload(name, image, tips), item?.id),
      () => {
        showToast('已保存吉祥物', 'success');
        onSaved();
      },
      () => committed(token),
    );
  };
  return (
    <Modal
      isOpen={isOpen}
      title={item ? `编辑吉祥物 · ${item.name}` : '添加吉祥物'}
      onClose={() => {
        if (!busy) onClose();
      }}
      closeOnEscape={!busy}
      footer={
        <>
          <Button variant="text" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button
            type="submit"
            form="mascot-editor"
            variant="filled"
            loading={mutation.busy}
            disabled={uploading || mutation.uncertain}
          >
            保存吉祥物
          </Button>
        </>
      }
    >
      <AdminForm id="mascot-editor" className="max-w-none" aria-label="吉祥物资料" onSubmit={submit}>
        <Input
          label="吉祥物名称"
          value={name}
          maxLength={200}
          readOnly={busy}
          error={problems.name}
          onChange={(event) => {
            setName(event.target.value);
            setProblems({ ...problems, name: undefined });
          }}
        />
        <Input
          label="图片链接"
          value={image}
          maxLength={2048}
          readOnly={busy}
          error={problems.image}
          onChange={(event) => {
            setImage(event.target.value);
            setProblems({ ...problems, image: undefined });
          }}
        />
        <CatalogImageInput
          token={token}
          kind="mascot"
          disabled={mutation.busy}
          onBusy={setUploading}
          onUploaded={(url) => {
            setImage(url);
            setProblems({ ...problems, image: undefined });
          }}
        />
        <Textarea
          label="角色台词"
          helper="每行一条，合计最多 500 个字符"
          rows={6}
          className="resize-none"
          count={{ value: Array.from(tips).length, max: 500 }}
          value={tips}
          readOnly={busy}
          error={problems.tips}
          onChange={(event) => {
            setTips(event.target.value);
            setProblems({ ...problems, tips: undefined });
          }}
        />
        <MutationResult mutation={mutation} />
      </AdminForm>
    </Modal>
  );
}

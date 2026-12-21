'use client';

import { useEffect, useState } from 'react';
import { MdCardGiftcard, MdDeleteOutline, MdEdit, MdExpandLess, MdToll } from 'react-icons/md';
import Badge from '@/components/Badge';
import Button from '@/components/Button';
import Checkbox from '@/components/Checkbox';
import DataTable, { type Column } from '@/components/DataTable';
import FadeInImage from '@/components/FadeInImage';
import IconButton from '@/components/IconButton';
import InlineEditorPanel from '@/components/InlineEditorPanel';
import { useRowEditor } from './useRowEditor';
import { Input, Textarea } from '@/components/Input';
import SectionHeading from '@/components/SectionHeading';
import { showToast } from '@/components/Toast';
import { useConfirm } from '@/components/ConfirmDialog';
import { ICON } from '@/lib/icons';
import { MEDIA_SIZES } from '@/lib/mediaSize';
import { getAssetUrl } from '@/lib/utils';
import { shopItems } from '@/lib/resources';
import * as adminApi from '@/lib/api/admin';
import SectionHeader from './SectionHeader';
import RecordListHeader from './RecordListHeader';
import { AdminForm, AdminNote, FormActions, FormGrid } from './AdminForm';
import { AdminListAnchor, AdminPager, usePagedRows } from './paging';
import { defineAdminQuery, useAdminQuery, tableError } from './queries';
import { useAdminMutation } from './useAdminMutation';
import type { AdminPanelProps } from './registry';
import { shopForm, shopPayload, type ShopFormErrors, type ShopFormValues, type ShopItemRow } from './shop';
import { figureText } from './figures';
import Tabs from '@/components/Tabs';
import TabPanes, { TabPane } from '@/components/TabPanes';
import PurchasesPane from './catalogTools/PurchasesPane';

const EMPTY: ShopItemRow[] = [];
const itemsQuery = defineAdminQuery<ShopItemRow[]>('shop', (token, signal) =>
  adminApi.adminGetShopItems(token, signal),
);

function shopEditorId(itemId: number) {
  return `shop-inline-${itemId}-editor`;
}

/**
 * The item's picture at 56dp, requested at 56 (R9-023: it was asked for at 40 and drawn at 56).
 * Item pictures come from `/api/v1/media/...` or explicit external URLs (neither is in
 * `images.remotePatterns`), so they render unoptimized directly.
 */
function ItemThumb({ url }: { url?: string | null }) {
  const src = url ? getAssetUrl(url) : '';
  return (
    <span className="relative grid size-14 shrink-0 place-items-center overflow-hidden rounded-sm bg-surface-container-highest text-on-surface-variant">
      {src ? (
        <FadeInImage src={src} unoptimized alt="" fill sizes={MEDIA_SIZES.micro} className="object-cover" />
      ) : (
        <MdCardGiftcard size={ICON.standard} aria-hidden="true" />
      )}
    </span>
  );
}

/**
 * 小商店 — the items the shop sells. A new item is added in the form above the list; an existing
 * one is edited under its own row (R9-021: editing filled the form at the top of the tab, 1,375px
 * above the row pressed). Price is a number with a coin glyph in the surface ink — a severity
 * colour on a price was decoration (R9-023).
 */
type ShopTabValue = 'shop-items' | 'shop-purchases' | 'shop-legacy';
export default function ShopTab({ token }: AdminPanelProps) {
  const [tab, setTab] = useState<ShopTabValue>('shop-items');
  const [visited, setVisited] = useState<ShopTabValue[]>(['shop-items']);
  if (!visited.includes(tab)) setVisited([...visited, tab]);
  const read = useAdminQuery(itemsQuery, token);
  const items = read.data ?? EMPTY;
  const paged = usePagedRows(items, null);
  const addMutation = useAdminMutation(token);
  const saveMutation = useAdminMutation(token);
  const deleteMutation = useAdminMutation(token);
  const { confirmThen, confirmDialog } = useConfirm();
  const { editing, setEditing, setDirty, openEditor, closeEditor, guard } = useRowEditor(
    confirmThen,
    saveMutation.isPending,
    (id) => {
      const item = items.find((row) => row.id === id);
      return item ? `商品「${item.name}」` : '该商品';
    },
  );
  const [addSession, setAddSession] = useState(0);

  /* The shop page reads its own list; a write here makes that one stale too. */
  const committed = () => {
    read.refresh();
    shopItems.invalidate();
  };

  const add = (payload: adminApi.ShopItemBody) =>
    void addMutation.run(
      () => adminApi.adminSaveShopItem(token, payload),
      () => {
        showToast(`已添加商品「${String(payload.name)}」`, 'success');
        setAddSession((session) => session + 1);
      },
      '添加失败',
      { onCommitted: committed },
    );

  const save = (item: ShopItemRow, payload: adminApi.ShopItemBody) =>
    void saveMutation.run(
      () => adminApi.adminSaveShopItem(token, payload, { id: item.id, revision: item.revision }),
      () => {
        showToast(`已保存商品「${String(payload.name)}」`, 'success');
        setEditing((current) => (current?.id === item.id ? { id: item.id, closing: true } : current));
      },
      '保存失败',
      { key: item.id, onCommitted: committed },
    );

  const remove = (item: ShopItemRow) =>
    confirmThen(
      '确认删除商品',
      `确定要删除商品「${item.name}」吗？删除后商店中将不再出售该商品。`,
      () =>
        void deleteMutation.run(
          () => adminApi.adminDeleteShopItem(token, item.id),
          () => showToast(`已删除商品「${item.name}」`, 'success'),
          '删除失败',
          {
            key: item.id,
            onCommitted: () => {
              setEditing((current) => (current?.id === item.id ? null : current));
              itemsQuery.write(token, (previous) => previous?.filter((row) => row.id !== item.id) ?? []);
              committed();
            },
          },
        ),
      { tone: 'danger' },
    );

  const columns: Column<ShopItemRow>[] = [
    {
      key: 'item',
      header: '商品',
      primary: true,
      render: (item) => (
        <span className="flex min-w-0 items-center gap-3">
          <ItemThumb url={item.image_url} />
          <span className="min-w-0">
            <span className="block text-body-m-emphasized text-on-surface">{item.name}</span>
            {item.description && (
              <span className="line-clamp-2 text-body-s text-on-surface-variant">{item.description}</span>
            )}
          </span>
        </span>
      ),
    },
    {
      key: 'id',
      header: 'ID',
      width: 'auto',
      className: 'tabular-nums',
      render: (item) => `#${item.id}`,
    },
    {
      key: 'price',
      header: '价格',
      width: 'auto',
      render: (item) => (
        <span className="inline-flex items-center gap-1 tabular-nums text-on-surface">
          <MdToll size={ICON.dense} aria-hidden="true" className="text-on-surface-variant" />
          {figureText(item.price)}
        </span>
      ),
    },
    {
      key: 'stock',
      header: '库存',
      width: 'auto',
      render: (item) => <span className="tabular-nums">{figureText(item.stock)}</span>,
    },
    {
      key: 'state',
      header: '状态',
      width: 'auto',
      render: (item) => (
        <Badge tone={item.active ? 'success' : 'neutral'} size="md">
          {item.active ? '上架中' : '已下架'}
        </Badge>
      ),
    },
    {
      key: 'actions',
      header: '操作',
      actions: true,
      render: (item) => {
        const open = editing?.id === item.id && !editing.closing;
        const busy = saveMutation.pendingKeys.has(item.id) || deleteMutation.pendingKeys.has(item.id);
        return (
          <>
            <IconButton
              size="sm"
              icon={open ? <MdExpandLess /> : <MdEdit />}
              selected={open}
              tooltip={open ? '收起编辑' : undefined}
              aria-label={`编辑商品 ${item.name}`}
              aria-expanded={open}
              aria-controls={shopEditorId(item.id)}
              disabled={busy && !open}
              onClick={(event) => {
                if (open) closeEditor();
                else openEditor(item, event.currentTarget);
              }}
            />
            <IconButton
              size="sm"
              variant="danger-text"
              icon={<MdDeleteOutline />}
              aria-label={`删除商品 ${item.name}`}
              loading={deleteMutation.pendingKeys.has(item.id)}
              disabled={saveMutation.pendingKeys.has(item.id)}
              onClick={() => remove(item)}
            />
          </>
        );
      },
    },
  ];

  const renderEditor = (item: ShopItemRow) => {
    if (editing?.id !== item.id) return null;
    const current = items.find((row) => row.id === item.id) ?? item;
    return (
      <InlineEditorPanel
        key={item.id}
        id={shopEditorId(item.id)}
        label={`编辑商品 ${current.name}`}
        isClosing={editing.closing}
        onExitComplete={() => setEditing((state) => (state?.id === item.id && state.closing ? null : state))}
        onEscape={saveMutation.pendingKeys.has(item.id) ? undefined : closeEditor}
      >
        <ShopItemForm
          item={current}
          submitLabel="保存修改"
          busy={saveMutation.pendingKeys.has(item.id)}
          onSubmit={(payload) => save(current, payload)}
          onCancel={closeEditor}
          onDirtyChange={setDirty}
        />
      </InlineEditorPanel>
    );
  };

  return (
    <div className="space-y-4">
      <SectionHeader
        section="shop"
        onRefresh={tab === 'shop-items' ? read.refresh : undefined}
        isLoading={read.refreshing}
      />
      <Tabs
        value={tab}
        onChange={setTab}
        activation="manual"
        label="商店管理分区"
        tabs={[
          { value: 'shop-items', label: '商品管理' },
          { value: 'shop-purchases', label: '消费记录' },
          { value: 'shop-legacy', label: '旧版流水' },
        ]}
      />
      <TabPanes value={tab}>
        <TabPane inertWhenInactive value="shop-items">
          <section aria-labelledby="admin-shop-items-heading" className="space-y-4">
            <RecordListHeader id="admin-shop-items-heading" title="商品列表" addLabel="添加商品">
              <ShopItemForm
                key={addSession}
                heading="添加商品"
                submitLabel="添加商品"
                busy={addMutation.busy}
                onSubmit={add}
              />
            </RecordListHeader>
            <AdminListAnchor>
              <DataTable<ShopItemRow>
                columns={columns}
                rows={paged.rows}
                listKey={paged.listKey}
                rowKey={(item) => item.id}
                expandedRow={renderEditor}
                loading={read.loading}
                {...tableError('商品加载失败', read.error)}
                onRetry={read.retryable ? read.refresh : undefined}
                empty="暂无商品"
              />
              <AdminPager
                page={paged.page}
                totalPages={paged.totalPages}
                disabled={saveMutation.busy}
                guardPageChange={guard}
                onPageChange={(page) => {
                  setEditing(null);
                  paged.setPage(page);
                }}
                summary={read.data ? `共 ${paged.total} 件商品` : undefined}
              />
            </AdminListAnchor>
          </section>
        </TabPane>
        <TabPane inertWhenInactive value="shop-purchases">
          {visited.includes('shop-purchases') && (
            <PurchasesPane token={token} onRefund={() => itemsQuery.expire(token)} />
          )}
        </TabPane>
        <TabPane inertWhenInactive value="shop-legacy">
          {visited.includes('shop-legacy') && <PurchasesPane token={token} legacy />}
        </TabPane>
      </TabPanes>
      {confirmDialog}
    </div>
  );
}

/** One item's fields: the add form above the list and the editor under a row are this one form. */
function ShopItemForm({
  item,
  heading,
  submitLabel,
  busy,
  onSubmit,
  onCancel,
  onDirtyChange,
}: {
  item?: ShopItemRow;
  heading?: string;
  submitLabel: string;
  busy: boolean;
  onSubmit: (payload: adminApi.ShopItemBody) => void;
  onCancel?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  // A retained form must never submit an old stock count against a newer list revision.
  const [original] = useState(item);
  const stale = original?.revision !== item?.revision;
  const [values, setValues] = useState<ShopFormValues>(() => shopForm(original));
  const [errors, setErrors] = useState<ShopFormErrors>({});
  const prefix = item ? `shop-${item.id}` : 'shop-new';

  const initial = shopForm(original);
  const dirty = (Object.keys(initial) as (keyof ShopFormValues)[]).some((key) => initial[key] !== values[key]);
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const set = <K extends keyof ShopFormValues>(field: K, value: ShopFormValues[K]) => {
    setValues((previous) => ({ ...previous, [field]: value }));
    if (field in errors) setErrors((previous) => ({ ...previous, [field]: undefined }));
  };

  const submit = () => {
    if (busy || stale) return;
    const result = shopPayload(values);
    if (result.errors) {
      setErrors(result.errors);
      return;
    }
    onSubmit(result.payload);
  };

  return (
    /* Above the list this form is the region, named by its heading; under a row the editor's panel
       is (`InlineEditorPanel`'s label), so the form inside it is not a second landmark (G4-031). */
    <AdminForm
      panel={!item}
      className={item ? 'max-w-none' : undefined}
      onSubmit={submit}
      aria-labelledby={item ? undefined : `${prefix}-heading`}
    >
      {stale && !busy && <AdminNote tone="warning">商品已更新。请保留需要的改动，收起后重新编辑。</AdminNote>}
      {heading && (
        <SectionHeading as="h3" id={`${prefix}-heading`}>
          {heading}
        </SectionHeading>
      )}
      <FormGrid>
        <Input
          id={`${prefix}-name`}
          label="商品名称"
          required
          autoComplete="off"
          placeholder="例如：专属头像框"
          value={values.name}
          readOnly={busy}
          error={errors.name}
          onChange={(event) => set('name', event.target.value)}
        />
        <Input
          id={`${prefix}-image`}
          label="图片链接"
          autoComplete="off"
          spellCheck={false}
          value={values.imageUrl}
          readOnly={busy}
          helper="留空则显示礼物图标"
          error={errors.imageUrl}
          onChange={(event) => set('imageUrl', event.target.value)}
        />
      </FormGrid>
      <FormGrid from="xs">
        <Input
          id={`${prefix}-price`}
          label="价格（金币）"
          inputMode="numeric"
          autoComplete="off"
          value={values.price}
          readOnly={busy}
          error={errors.price}
          onChange={(event) => set('price', event.target.value)}
        />
        <Input
          id={`${prefix}-stock`}
          label="库存"
          inputMode="numeric"
          autoComplete="off"
          value={values.stock}
          readOnly={busy}
          error={errors.stock}
          onChange={(event) => set('stock', event.target.value)}
        />
      </FormGrid>
      <Textarea
        id={`${prefix}-description`}
        label="商品简介"
        rows={3}
        className="resize-none"
        value={values.description}
        readOnly={busy}
        onChange={(event) => set('description', event.target.value)}
      />
      <Checkbox
        checked={values.active}
        disabled={busy}
        onChange={(checked) => set('active', checked)}
        label="上架展示"
      />
      <FormActions>
        {onCancel && (
          <Button type="button" variant="text" onClick={onCancel} disabled={busy}>
            取消
          </Button>
        )}
        <Button type="submit" variant="filled" disabled={stale} loading={busy}>
          {submitLabel}
        </Button>
      </FormActions>
    </AdminForm>
  );
}

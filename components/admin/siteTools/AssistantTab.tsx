'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { MdAdd, MdDeleteOutline, MdEdit, MdExpandLess, MdSpeed, MdSync } from 'react-icons/md';
import Badge from '@/components/Badge';
import Button from '@/components/Button';
import Card from '@/components/Card';
import Collapse from '@/components/Collapse';
import DataTable from '@/components/DataTable';
import ErrorRetry from '@/components/ErrorRetry';
import FollowHeight from '@/components/FollowHeight';
import IconButton from '@/components/IconButton';
import { Field, Input } from '@/components/Input';
import { PageLoadingIndicator } from '@/components/LoadingIndicator';
import SectionHeading from '@/components/SectionHeading';
import Select from '@/components/Select';
import Tabs from '@/components/Tabs';
import TabPanes, { TabPane } from '@/components/TabPanes';
import ToggleSwitch from '@/components/ToggleSwitch';
import { useConfirm } from '@/components/ConfirmDialog';
import { showToast } from '@/components/Toast';
import { MOTION_SPEED_SCALE, motionTier } from '@/lib/appearance';
import { formatDateTime } from '@/lib/format';
import { getAppScroller } from '@/lib/appScroller';
import { scrollAppToElement } from '@/lib/scrollTo';
import {
  coerceThinkingForProvider,
  compactionStatusSummary,
  fieldsPayload,
  GATEWAY,
  harnessFieldsFor,
  harnessPayload,
  MAX_OUTPUT_K,
  MAX_TIMEOUT_SECONDS,
  modelPayload,
  modelProviderOptionLabel,
  modelStatusBadge,
  modelValues,
  normalizeProviderType,
  providerFieldsFor,
  providerPayload,
  providerValues,
  quotaFields,
  storageFieldsFor,
  storagePayload,
  storageStatusBadge,
  storageStatusSummary,
  thinkingOptionsFor,
  thinkingSummary,
  TOKENS_PER_K,
  type Values,
} from '@/lib/adminSiteTools/model';
import * as api from '@/lib/api/adminSiteTools';
import { assistantQuota, assistantRuntime } from '@/lib/assistant/queries';
import { AdminForm, AdminNote, FormActions, FormGrid } from '../AdminForm';
import SectionHeader from '../SectionHeader';
import { retryError, useAdminQuery } from '../queries';
import { useAdminMutation } from '../useAdminMutation';
import { AdminListAnchor, AdminPager, usePagedRows } from '../paging';
import type { AdminPanelProps } from '../registry';
import { ConfigEditor, protectedPanel, SettingsFields, fieldErrors } from './common';
import ModelCatalogField from './ModelCatalogField';
import { assistantQuery, assistantStorageQuery, quotaQuery } from './queries';

type Config = Awaited<ReturnType<typeof api.readAssistantConfig>>;

interface ModelPrefill {
  key: number;
  providerId: string;
  model: string;
}

const PROVIDER_EDITOR_ID = 'admin-assistant-provider-editor';
const MODEL_EDITOR_ID = 'admin-assistant-model-editor';
const COLLAPSE_WATCHDOG_MS = Math.ceil(1000 * MOTION_SPEED_SCALE.slow);

/** Both editors follow their entire table (up to 32 models). Enter the form without
 * opening a mobile keyboard. Return only when focus still belongs to that editor. */
function useEditorNavigation(id: string, session: string | null) {
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!session) return;
    const panel = document.getElementById(id);
    if (!panel || panel.closest('[inert]')) return;
    const active = document.activeElement;
    opener.current =
      active instanceof HTMLButtonElement && active.closest('[data-tab-pane=ai-models]')
        ? active
        : document.querySelector<HTMLElement>(`[aria-controls="${id}"][aria-expanded="true"]`);
    panel.focus({ preventScroll: true });
    const reveal = () => {
      if (document.activeElement !== panel || panel.closest('[inert]')) return;
      const view = getAppScroller()?.getBoundingClientRect();
      const box = panel.getBoundingClientRect();
      if (view && (box.top < view.top || box.top + Math.min(box.height, 128) > view.bottom))
        scrollAppToElement(panel, { offset: 16 });
    };
    // The last form initially has no scroll range below it. Measure once the grid has opened.
    const opening = panel
      .getAnimations()
      .find((a) => a instanceof CSSTransition && a.transitionProperty === 'grid-template-rows');
    if (!opening) {
      reveal();
      return;
    }
    opening.addEventListener('finish', reveal);
    return () => opening.removeEventListener('finish', reveal);
  }, [id, session]);

  return () => {
    const target = opener.current;
    if (
      !target?.isConnected ||
      target.closest('[inert]') ||
      !document.getElementById(id)?.contains(document.activeElement)
    )
      return;
    target.focus({ preventScroll: true });
    const view = getAppScroller()?.getBoundingClientRect();
    const box = target.getBoundingClientRect();
    if (view && (box.top < view.top || box.bottom > view.bottom))
      scrollAppToElement(target, { align: 'comfortable', offset: 16 });
  };
}

/**
 * Optimistically advance the unified snapshot's shared `revision` (and optional discovered
 * catalogue) before invalidating so rapid back-to-back writes or probes never collide with a
 * stale-revision 409.
 */
function advanceSnapshotRevision(
  token: string,
  revision: number | undefined,
  discovered?: { providerId: string; models: string[] },
) {
  const current = assistantQuery.peek(token).data;
  if (current && typeof revision === 'number') {
    assistantQuery.write(token, {
      ...current,
      revision,
      providers: discovered
        ? current.providers.map((item) =>
            item.id === discovered.providerId ? { ...item, model_catalog: discovered.models } : item,
          )
        : current.providers,
    });
  }
  assistantQuery.invalidate(token);
}

/**
 * Layer 1 form: one vendor's connection, credentials, and cached model catalogue. Discovery runs
 * against the **saved** address and key only — the backend takes no URL or key on a discovery call.
 */
function ProviderEditor({
  token,
  config,
  provider,
  onDone,
  onQuickCreateModel,
}: {
  token: string;
  config: Config;
  provider: api.Provider | null;
  onDone: () => void;
  onQuickCreateModel: (providerId: string, model: string) => void;
}) {
  const [values, setValues] = useState<Values>(() => providerValues(provider));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState('');
  const discoverAbortRef = useRef<AbortController | null>(null);
  const save = useAdminMutation(token);
  const discover = useAdminMutation(token);
  const { confirmThen, confirmDialog } = useConfirm();
  const busy = save.busy || discover.busy;
  const providerType = normalizeProviderType(values.provider_type);
  const boundModels = provider ? config.models.filter((m) => m.provider_id === provider.id) : [];
  const lockType = Boolean(provider && (provider.model_count > 0 || boundModels.length > 0));
  const fields = providerFieldsFor({ lockType, showClearKey: Boolean(provider?.has_key) });
  const catalog = provider ? provider.model_catalog : [];
  const configuredModels = new Set(boundModels.map((m) => m.model));
  const catalogRows = usePagedRows(
    catalog.map((name) => ({ name })),
    provider?.id ?? 'new',
    20,
  );
  const keyReady = Boolean(provider?.has_key && provider.key_available);
  const baseUrlValue = typeof values.base_url === 'string' ? values.base_url.trim() : '';
  const unsaved =
    !provider ||
    providerType !== provider.provider_type ||
    baseUrlValue !== provider.base_url ||
    Boolean(values.api_key) ||
    values.clear_key === true;
  const urlChangedWithKey = Boolean(
    provider?.has_key && baseUrlValue !== provider.base_url && !values.api_key && values.clear_key !== true,
  );

  useEffect(
    () => () => {
      discoverAbortRef.current?.abort();
      discoverAbortRef.current = null;
    },
    [token, provider?.id],
  );

  const change = (next: Values) => {
    setValues(next);
    setErrors({});
    setNotice('');
  };

  const submit = () => {
    if (busy) return;
    let draft: ReturnType<typeof providerPayload>;
    try {
      draft = providerPayload(values);
      setErrors({});
    } catch (error) {
      setErrors(fieldErrors(error));
      return;
    }
    const enabledChildren = boundModels.filter((m) => m.enabled);
    const affectsCompaction = boundModels.some((m) => m.id === config.harness.compactionModelId);
    const extraWarning = draft.clear_key
      ? `已保存的密钥将被清除${boundModels.length > 0 ? `，其下 ${boundModels.length} 个模型将无法调用` : ''}。`
      : provider && provider.enabled && !draft.enabled && enabledChildren.length > 0
        ? `停用后其下 ${enabledChildren.length} 个已启用模型将不可用${affectsCompaction ? '（包含当前上下文压缩模型）' : ''}。`
        : '';
    confirmThen(
      '确认保存供应商',
      `确定要保存供应商「${draft.name}」吗？${extraWarning}`,
      () =>
        void save.run(
          () => api.saveAssistantProvider(token, config.revision, draft, provider?.id),
          () => {
            showToast('已保存供应商', 'success');
            onDone();
          },
          '供应商保存失败',
          {
            onCommitted: (d) => {
              assistantQuery.write(token, d.config);
              assistantQuota.invalidate({ token });
              assistantRuntime.invalidate({ token });
            },
          },
        ),
      { tone: draft.clear_key ? 'danger' : 'filled' },
    );
  };

  const runDiscover = () => {
    if (busy || !provider) return;
    discoverAbortRef.current?.abort();
    const abortController = new AbortController();
    discoverAbortRef.current = abortController;
    const providerId = provider.id;
    void discover.run(
      () => api.discoverProviderModels(token, providerId, config.revision, abortController.signal),
      (d) => setNotice(d.ok ? `已获取 ${d.result.models?.length ?? 0} 个可用模型` : `拉取模型目录失败：${d.failure}`),
      '模型目录拉取失败',
      {
        key: 'discover',
        onCommitted: (d) => {
          advanceSnapshotRevision(
            token,
            d.revision,
            d.ok && Array.isArray(d.result.models) ? { providerId, models: d.result.models } : undefined,
          );
        },
      },
    );
  };

  const presetGateway = () =>
    change({
      ...values,
      name: String(values.name ?? '').trim() ? values.name : '绘云彩彩中转站',
      provider_type: lockType ? providerType : 'openai_compatible',
      base_url: GATEWAY,
    });

  return (
    <AdminForm
      panel
      aria-label={provider ? `编辑供应商 ${provider.name}` : '添加供应商'}
      onSubmit={submit}
      className={provider ? 'max-w-none' : undefined}
    >
      <div className="@container/form max-w-2xl space-y-4">
        <SectionHeading as="h3">{provider ? `编辑供应商 · ${provider.name}` : '添加供应商'}</SectionHeading>
        <AdminNote>
          {provider?.has_key
            ? `已保存 API Key${provider.key_hint ? `（${provider.key_hint}）` : ''}，留空即可保留。${provider.key_available ? '' : '当前服务器无法解密该密钥，请重新填写。'}`
            : '尚未保存 API Key。'}
        </AdminNote>
        {urlChangedWithKey && (
          <AdminNote tone="warning">修改服务地址时须同时重新填写 API Key，或勾选清除已保存的密钥。</AdminNote>
        )}
        {!(lockType && provider?.provider_type === 'gemini') && (
          <div>
            <Button type="button" variant="tonal" onClick={presetGateway} disabled={busy}>
              使用绘云彩彩中转站
            </Button>
          </div>
        )}
        <SettingsFields fields={fields} values={values} onChange={change} busy={busy} errors={errors} />
      </div>
      {provider && (
        <div className="space-y-4">
          <SectionHeading as="h3" aside={catalog.length > 0 ? `共 ${catalog.length} 个` : undefined}>
            可用模型目录
          </SectionHeading>
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              variant="tonal"
              loading={discover.pendingKeys.has('discover')}
              disabled={busy || unsaved || !keyReady}
              onClick={() =>
                confirmThen(
                  '确认拉取模型目录',
                  `确定要使用已保存的地址与密钥拉取「${provider.name}」的模型目录吗？`,
                  runDiscover,
                  { tone: 'filled' },
                )
              }
            >
              拉取模型目录
            </Button>
            {provider.catalog_checked_at && (
              <span className="text-body-s tabular-nums text-on-surface-variant">
                上次拉取：{formatDateTime(provider.catalog_checked_at)}
              </span>
            )}
          </div>
          {unsaved ? (
            <p className="text-body-s text-on-surface-variant">请先保存当前供应商配置再拉取模型目录。</p>
          ) : !keyReady ? (
            <p className="text-body-s text-on-surface-variant">
              {provider.has_key ? '密钥无法解密，请重新填写并保存。' : '请先保存 API Key 再拉取模型目录。'}
            </p>
          ) : null}
          <AdminListAnchor>
            <DataTable
              rows={catalogRows.rows}
              listKey={catalogRows.listKey}
              rowKey={(r) => r.name}
              empty="尚未拉取模型目录"
              columns={[
                {
                  key: 'name',
                  header: '模型 ID',
                  primary: true,
                  className: 'wrap-anywhere',
                  render: (r) => (
                    <span className="inline-flex flex-wrap items-center gap-2">
                      <span className="font-mono">{r.name}</span>
                      {configuredModels.has(r.name) && (
                        <Badge tone="neutral" size="sm">
                          已配置
                        </Badge>
                      )}
                    </span>
                  ),
                },
                {
                  key: 'actions',
                  header: '操作',
                  actions: true,
                  render: (r) => (
                    <Button
                      type="button"
                      size="xs"
                      variant="tonal"
                      disabled={busy || config.models.length >= api.MODEL_LIMIT}
                      onClick={() => onQuickCreateModel(provider.id, r.name)}
                    >
                      添加到模型配置
                    </Button>
                  ),
                },
              ]}
            />
            <AdminPager
              page={catalogRows.page}
              totalPages={catalogRows.totalPages}
              onPageChange={catalogRows.setPage}
            />
          </AdminListAnchor>
        </div>
      )}
      {errors.form && (
        <p role="alert" className="text-body-s text-error">
          {errors.form}
        </p>
      )}
      {notice && (
        <p role="status" className="text-body-m tabular-nums">
          {notice}
        </p>
      )}
      <FormActions>
        <Button type="button" variant="text" disabled={busy} onClick={onDone}>
          收起
        </Button>
        <Button type="submit" variant="filled" loading={save.busy} disabled={discover.busy}>
          保存供应商
        </Button>
      </FormActions>
      {confirmDialog}
    </AdminForm>
  );
}

/** Layer 1 table + collapsible editor. */
function ProvidersSection({
  token,
  config,
  onQuickCreateModel,
}: {
  token: string;
  config: Config;
  onQuickCreateModel: (providerId: string, model: string) => void;
}) {
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [shownEditing, setShownEditing] = useState<string | 'new' | null>(null);
  const [cachedProvider, setCachedProvider] = useState<api.Provider | null>(null);
  const remove = useAdminMutation(token);
  const discover = useAdminMutation(token);
  const discoverAbortRef = useRef<AbortController | null>(null);
  const { confirmThen, confirmDialog } = useConfirm();

  const liveShownProvider =
    shownEditing && shownEditing !== 'new' ? (config.providers.find((p) => p.id === shownEditing) ?? null) : null;
  const shownProvider =
    shownEditing && shownEditing !== 'new'
      ? (liveShownProvider ?? (cachedProvider?.id === shownEditing ? cachedProvider : null))
      : null;
  const editorOpen = Boolean(editing && (editing === 'new' || config.providers.some((p) => p.id === editing)));
  const restoreEditorFocus = useEditorNavigation(PROVIDER_EDITOR_ID, editorOpen ? editing : null);

  const openOrToggle = (target: string | 'new') => {
    if (editing === target) {
      setEditing(null);
      if (motionTier('list') === 'off') {
        setShownEditing(null);
        setCachedProvider(null);
      }
      return;
    }
    const found = target === 'new' ? null : (config.providers.find((p) => p.id === target) ?? null);
    setCachedProvider(found);
    setShownEditing(target);
    setEditing(target);
  };

  const closeEditor = () => {
    restoreEditorFocus();
    setEditing(null);
    if (motionTier('list') === 'off') {
      setShownEditing(null);
      setCachedProvider(null);
    }
  };

  useEffect(
    () => () => {
      discoverAbortRef.current?.abort();
      discoverAbortRef.current = null;
    },
    [token],
  );

  useEffect(() => {
    if (editorOpen || !shownEditing) return;
    if (motionTier('list') === 'off') {
      const frame = requestAnimationFrame(() => {
        setShownEditing(null);
        setCachedProvider(null);
      });
      return () => cancelAnimationFrame(frame);
    }
    const timer = setTimeout(() => {
      setShownEditing(null);
      setCachedProvider(null);
    }, COLLAPSE_WATCHDOG_MS);
    return () => clearTimeout(timer);
  }, [editorOpen, shownEditing]);

  const discoverRow = (p: api.Provider) => {
    if (remove.busy || discover.busy) return;
    confirmThen(
      '确认拉取模型目录',
      `确定要使用已保存的地址与密钥拉取「${p.name}」的模型目录吗？`,
      () => {
        discoverAbortRef.current?.abort();
        const abortController = new AbortController();
        discoverAbortRef.current = abortController;
        void discover.run(
          () => api.discoverProviderModels(token, p.id, config.revision, abortController.signal),
          (d) =>
            showToast(
              d.ok
                ? `已从「${p.name}」获取 ${d.result.models?.length ?? 0} 个模型`
                : `拉取「${p.name}」模型目录失败：${d.failure}`,
              d.ok ? 'success' : 'error',
            ),
          '模型目录拉取失败',
          {
            key: p.id,
            onCommitted: (d) => {
              advanceSnapshotRevision(
                token,
                d.revision,
                d.ok && Array.isArray(d.result.models) ? { providerId: p.id, models: d.result.models } : undefined,
              );
            },
          },
        );
      },
      { tone: 'filled' },
    );
  };

  const deleteRow = (p: api.Provider) => {
    const bound = config.models.filter((m) => m.provider_id === p.id);
    const boundCount = Math.max(p.model_count, bound.length);
    if (boundCount > 0) {
      const preview = bound
        .slice(0, 3)
        .map((m) => m.name)
        .join('、');
      const names = preview ? `（${preview}${bound.length > 3 ? ' 等' : ''}）` : '';
      showToast(
        `供应商「${p.name}」仍关联 ${boundCount} 个模型配置${names}，请先删除或改绑模型后再删除供应商`,
        'warning',
      );
      return;
    }
    confirmThen(
      '确认删除供应商',
      `确定要删除供应商「${p.name}」吗？此供应商已保存的 API Key 将一并清除，此操作无法恢复。`,
      () =>
        void remove.run(
          () => api.removeAssistantProvider(token, config.revision, p.id),
          () => {
            showToast('已删除供应商', 'success');
            if (editing === p.id) closeEditor();
          },
          '供应商删除失败',
          {
            key: p.id,
            onCommitted: (d) => {
              assistantQuery.write(token, d);
              assistantQuota.invalidate({ token });
              assistantRuntime.invalidate({ token });
            },
          },
        ),
      { tone: 'danger' },
    );
  };

  return (
    <section className="space-y-4" aria-labelledby="admin-assistant-providers-heading">
      <SectionHeading
        as="h3"
        id="admin-assistant-providers-heading"
        aside={`${config.providers.length} / ${api.PROVIDER_LIMIT}`}
      >
        供应商
      </SectionHeading>
      <AdminNote>{`同一供应商可复用服务地址与 API Key 挂载多个模型配置；最多 ${api.PROVIDER_LIMIT} 个供应商。删除或更改协议前须先移除其下模型。`}</AdminNote>
      <DataTable
        rows={config.providers}
        rowKey={(p) => p.id}
        empty="尚未添加供应商"
        columns={[
          {
            key: 'name',
            header: '供应商',
            primary: true,
            className: 'wrap-anywhere',
            render: (p) => (
              <span className="inline-flex flex-col items-start gap-1">
                <span className="inline-flex flex-wrap items-center gap-2">
                  <span>{p.name}</span>
                  <Badge tone="neutral" size="sm">
                    {p.provider_type === 'gemini' ? 'Gemini' : 'OpenAI'}
                  </Badge>
                </span>
                <span className="text-body-s text-on-surface-variant">{p.base_url}</span>
              </span>
            ),
          },
          {
            key: 'credentials',
            header: '密钥与目录',
            width: 'auto',
            className: 'tabular-nums',
            render: (p) => (
              <span className="inline-flex flex-col items-start gap-0.5">
                <span>
                  {p.has_key
                    ? p.key_available
                      ? p.key_hint
                        ? `已保存（${p.key_hint}）`
                        : '已保存密钥'
                      : '密钥不可用'
                    : '未配置密钥'}
                </span>
                <span className="text-body-s text-on-surface-variant">
                  {`目录 ${p.model_catalog.length} 个 · 已挂 ${p.model_count} 个模型`}
                </span>
              </span>
            ),
          },
          {
            key: 'state',
            header: '状态',
            width: 'auto',
            render: (p) => {
              const tone = !p.enabled ? 'neutral' : !p.has_key ? 'warning' : !p.key_available ? 'error' : 'success';
              const label = !p.enabled
                ? '已停用'
                : !p.has_key
                  ? '未配密钥'
                  : !p.key_available
                    ? '密钥不可用'
                    : '已启用';
              return (
                <Badge size="md" tone={tone}>
                  {label}
                </Badge>
              );
            },
          },
          {
            key: 'updated',
            header: '更新时间',
            width: 'auto',
            className: 'tabular-nums',
            render: (p) => formatDateTime(p.updated_at),
          },
          {
            key: 'actions',
            header: '操作',
            actions: true,
            render: (p) => (
              <>
                <IconButton
                  size="sm"
                  icon={<MdSync />}
                  aria-label={`拉取 ${p.name} 模型目录`}
                  loading={discover.pendingKeys.has(p.id)}
                  disabled={remove.busy || discover.busy || !p.has_key || !p.key_available}
                  onClick={() => discoverRow(p)}
                />
                <IconButton
                  size="sm"
                  icon={editing === p.id ? <MdExpandLess /> : <MdEdit />}
                  selected={editing === p.id}
                  tooltip={editing === p.id ? '收起编辑' : undefined}
                  aria-label={`编辑供应商 ${p.name}`}
                  aria-expanded={editing === p.id}
                  aria-controls={PROVIDER_EDITOR_ID}
                  disabled={remove.busy}
                  onClick={() => openOrToggle(p.id)}
                />
                <IconButton
                  size="sm"
                  variant="danger-text"
                  icon={<MdDeleteOutline />}
                  aria-label={`删除供应商 ${p.name}`}
                  loading={remove.pendingKeys.has(p.id)}
                  disabled={remove.busy || discover.busy}
                  onClick={() => deleteRow(p)}
                />
              </>
            ),
          },
        ]}
      />
      <div>
        <Button
          variant="tonal"
          icon={editing === 'new' ? <MdExpandLess /> : <MdAdd />}
          aria-expanded={editing === 'new'}
          aria-controls={PROVIDER_EDITOR_ID}
          disabled={config.providers.length >= api.PROVIDER_LIMIT && editing !== 'new'}
          onClick={() => openOrToggle('new')}
        >
          {editing === 'new' ? '收起表单' : '添加供应商'}
        </Button>
        <Collapse
          id={PROVIDER_EDITOR_ID}
          role="region"
          aria-label="供应商表单"
          tabIndex={-1}
          open={editorOpen}
          onTransitionEnd={(event) => {
            if (event.target === event.currentTarget && event.propertyName === 'grid-template-rows' && !editorOpen) {
              setShownEditing(null);
              setCachedProvider(null);
            }
          }}
        >
          {shownEditing && (shownEditing === 'new' || shownProvider) && (
            <div className="pt-4">
              <FollowHeight watch={shownEditing}>
                <ProviderEditor
                  key={shownEditing}
                  token={token}
                  config={config}
                  provider={shownProvider}
                  onDone={closeEditor}
                  onQuickCreateModel={onQuickCreateModel}
                />
              </FollowHeight>
            </div>
          )}
        </Collapse>
      </div>
      {confirmDialog}
    </section>
  );
}

/**
 * Layer 2 form: one model configuration bound to a parent provider. Model IDs auto-populate from
 * the selected provider's discovered `model_catalog`, while also allowing manual entry.
 */
function ModelEditor({
  token,
  config,
  model,
  prefill,
  onDone,
}: {
  token: string;
  config: Config;
  model: api.AssistantModel | null;
  prefill: ModelPrefill | null;
  onDone: () => void;
}) {
  const [values, setValues] = useState<Values>(() => {
    if (model) {
      return modelValues(model, model.provider_id, model.provider_type);
    }
    const defaultProvider =
      (prefill ? config.providers.find((p) => p.id === prefill.providerId) : null) ??
      config.providers.find((p) => p.enabled && p.has_key && p.key_available) ??
      config.providers[0] ??
      null;
    const base = modelValues(null, defaultProvider?.id ?? '', defaultProvider?.provider_type ?? 'openai_compatible');
    if (prefill) {
      return {
        ...base,
        provider_id: defaultProvider?.id ?? prefill.providerId,
        model: prefill.model,
        name: prefill.model.slice(0, 80),
      };
    }
    return base;
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState('');
  const benchmarkAbortRef = useRef<AbortController | null>(null);
  const save = useAdminMutation(token);
  const benchmark = useAdminMutation(token);
  const { confirmThen, confirmDialog } = useConfirm();
  const busy = save.busy || benchmark.busy;

  const selectedProviderId = typeof values.provider_id === 'string' ? values.provider_id : '';
  const selectedProvider = config.providers.find((p) => p.id === selectedProviderId) ?? null;
  const providerType = selectedProvider ? selectedProvider.provider_type : normalizeProviderType(model?.provider_type);
  const isPrimary = values.is_primary === true;
  const parentKeyReady = Boolean(selectedProvider && selectedProvider.has_key && selectedProvider.key_available);
  const parentReady = Boolean(selectedProvider?.enabled && parentKeyReady);
  const providerOptions = config.providers.map((p) => ({
    value: p.id,
    label: modelProviderOptionLabel(p),
  }));
  const thinkingOptions = thinkingOptionsFor(providerType);

  const selectedModelText = typeof values.model === 'string' ? values.model.trim() : '';
  const savedModelValues = model ? modelValues(model, model.provider_id, model.provider_type) : null;
  const unsavedModel =
    !model ||
    !savedModelValues ||
    selectedProviderId !== model.provider_id ||
    selectedModelText !== model.model ||
    values.thinking !== savedModelValues.thinking ||
    String(values.max_tokens_k ?? '').trim() !== savedModelValues.max_tokens_k ||
    String(values.timeout_seconds ?? '').trim() !== savedModelValues.timeout_seconds;

  useEffect(
    () => () => {
      benchmarkAbortRef.current?.abort();
      benchmarkAbortRef.current = null;
    },
    [token, model?.id],
  );

  const change = (patch: Values) => {
    const next: Values = { ...values, ...patch };
    if (typeof patch.provider_id === 'string' && patch.provider_id !== selectedProviderId) {
      const nextParent = config.providers.find((p) => p.id === patch.provider_id);
      if (nextParent) {
        next.thinking = coerceThinkingForProvider(nextParent.provider_type, next.thinking);
      }
    }
    if (patch.is_primary === true) {
      next.chat_enabled = true;
    }
    setValues(next);
    setErrors({});
    setNotice('');
  };

  const submit = () => {
    if (busy) return;
    let draft: ReturnType<typeof modelPayload>;
    try {
      draft = modelPayload(values, config.providers, providerType);
      setErrors({});
    } catch (error) {
      setErrors(fieldErrors(error));
      return;
    }
    const notes: string[] = [];
    if (draft.is_primary) notes.push('该模型将设为主模型，原主模型改为备用。');
    if (model && model.enabled && !draft.enabled && config.harness.compactionModelId === model.id) {
      notes.push('该模型当前被指定为上下文压缩模型，停用后触发上下文压缩将会失败。');
    }
    if (model && model.chat_enabled && !draft.chat_enabled) {
      notes.push('关闭参与对话路由后，该模型将不再参与对话主备回退。');
    }
    confirmThen(
      '确认保存模型配置',
      `确定要保存模型配置「${draft.name}」吗？${notes.join('')}`,
      () =>
        void save.run(
          () => api.saveAssistantModel(token, config.revision, draft, model?.id),
          () => {
            showToast('已保存模型配置', 'success');
            onDone();
          },
          '模型配置保存失败',
          {
            onCommitted: (d) => {
              assistantQuery.write(token, d.config);
              assistantQuota.invalidate({ token });
              assistantRuntime.invalidate({ token });
            },
          },
        ),
      { tone: 'filled' },
    );
  };

  const runBenchmark = () => {
    if (busy || !model) return;
    benchmarkAbortRef.current?.abort();
    const abortController = new AbortController();
    benchmarkAbortRef.current = abortController;
    const modelId = model.id;
    const modelName = model.model;
    void benchmark.run(
      () => api.benchmarkAssistantModel(token, modelId, config.revision, undefined, abortController.signal),
      (d) =>
        setNotice(
          d.ok ? `${modelName} 连接正常，耗时 ${d.result.latency_ms} 毫秒` : `测试 ${modelName} 失败：${d.failure}`,
        ),
      '模型连通测速失败',
      {
        key: 'benchmark',
        onCommitted: (d) => {
          advanceSnapshotRevision(token, d.revision);
        },
      },
    );
  };

  return (
    <AdminForm panel aria-label={model ? `编辑模型配置 ${model.name}` : '添加模型配置'} onSubmit={submit}>
      <SectionHeading as="h3">{model ? `编辑模型 · ${model.name}` : '添加模型配置'}</SectionHeading>
      {selectedProvider && !parentReady && (
        <AdminNote tone="warning">
          {!selectedProvider.has_key
            ? `所属供应商「${selectedProvider.name}」尚未配置 API Key，请先在上方供应商中填写密钥。`
            : !selectedProvider.key_available
              ? `所属供应商「${selectedProvider.name}」的 API Key 当前无法解密，请重新填写并保存。`
              : `所属供应商「${selectedProvider.name}」当前已停用，启用供应商后此模型方可对外响应。`}
        </AdminNote>
      )}
      <FormGrid>
        <div className="min-w-0">
          <Input
            label="配置名称"
            value={String(values.name ?? '')}
            onChange={(e) => change({ name: e.target.value })}
            readOnly={busy}
            maxLength={80}
            helper="后台展示名称，例如「主力对话」「快速压缩」"
            error={errors.name}
          />
        </div>
        <div className="min-w-0">
          <Field helper="修改所属供应商会自动同步候选模型目录与思考等级" error={errors.provider_id}>
            <Select
              label="所属供应商"
              value={selectedProviderId}
              options={providerOptions}
              onChange={(nextId) => change({ provider_id: nextId })}
              disabled={busy}
            />
          </Field>
        </div>
        <div className="min-w-0 @lg/form:col-span-2">
          <ModelCatalogField
            value={String(values.model ?? '')}
            onChange={(nextModel) => change({ model: nextModel })}
            onPick={(picked) =>
              change({
                model: picked,
                ...(String(values.name ?? '').trim() ? {} : { name: picked.slice(0, 80) }),
              })
            }
            catalog={selectedProvider?.model_catalog ?? []}
            providerName={selectedProvider?.name ?? ''}
            error={errors.model}
            readOnly={busy}
          />
        </div>
        <div className="min-w-0">
          <Field error={errors.thinking}>
            <Select
              label="思考等级"
              value={String(values.thinking ?? '')}
              options={thinkingOptions}
              onChange={(nextThinking) => change({ thinking: nextThinking })}
              disabled={busy}
            />
          </Field>
        </div>
        <div className="min-w-0">
          <Input
            label="备用顺序"
            value={String(values.fallback_rank ?? '')}
            onChange={(e) => change({ fallback_rank: e.target.value })}
            readOnly={busy}
            inputMode="numeric"
            helper="数字越小越优先（0～100）"
            error={errors.fallback_rank}
          />
        </div>
        <div className="min-w-0">
          <Input
            label="最大输出长度（K）"
            value={String(values.max_tokens_k ?? '')}
            onChange={(e) => change({ max_tokens_k: e.target.value })}
            readOnly={busy}
            inputMode="numeric"
            helper={`1～${MAX_OUTPUT_K}K（含思考输出）`}
            error={errors.max_tokens_k}
          />
        </div>
        <div className="min-w-0">
          <Input
            label="请求超时（秒）"
            value={String(values.timeout_seconds ?? '')}
            onChange={(e) => change({ timeout_seconds: e.target.value })}
            readOnly={busy}
            inputMode="numeric"
            helper={`1～${MAX_TIMEOUT_SECONDS} 秒`}
            error={errors.timeout_seconds}
          />
        </div>
        <div className="min-w-0 @lg/form:col-span-2">
          <ToggleSwitch
            layout="row"
            label="启用此模型"
            description="需所属供应商已启用且密钥可用"
            checked={values.enabled === true}
            onChange={(checked) => change({ enabled: checked })}
            disabled={busy}
          />
        </div>
        <div className="min-w-0 @lg/form:col-span-2">
          <ToggleSwitch
            layout="row"
            label="参与对话路由"
            description={isPrimary ? '主模型始终参与对话路由' : '关闭后不参与对话主备回退，适合作为专用压缩模型'}
            checked={isPrimary || values.chat_enabled === true}
            onChange={(checked) => change({ chat_enabled: checked })}
            disabled={busy || isPrimary}
          />
          {errors.chat_enabled && (
            <p role="alert" className="mt-1 text-body-s text-error">
              {errors.chat_enabled}
            </p>
          )}
        </div>
        <div className="min-w-0 @lg/form:col-span-2">
          <ToggleSwitch
            layout="row"
            label="设为主模型"
            description="开启后将自动参与对话路由，并将原主模型转为备用"
            checked={isPrimary}
            onChange={(checked) => change({ is_primary: checked })}
            disabled={busy}
          />
        </div>
      </FormGrid>
      {model && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              variant="surface"
              icon={<MdSpeed />}
              loading={benchmark.pendingKeys.has('benchmark')}
              disabled={busy || unsavedModel || !parentKeyReady}
              onClick={() =>
                confirmThen(
                  '确认连通测速',
                  `确定要向「${model.name}」（${model.model}）发送一次测试请求吗？测试可能消耗服务额度。`,
                  runBenchmark,
                  { tone: 'filled' },
                )
              }
            >
              连通测速
            </Button>
          </div>
          {unsavedModel ? (
            <p className="text-body-s text-on-surface-variant">模型参数已变更，请先保存后再测速。</p>
          ) : !parentKeyReady ? (
            <p className="text-body-s text-on-surface-variant">所属供应商尚未配置可用密钥，请先保存密钥再测速。</p>
          ) : null}
        </div>
      )}
      {errors.form && (
        <p role="alert" className="text-body-s text-error">
          {errors.form}
        </p>
      )}
      {notice && (
        <p role="status" className="text-body-m tabular-nums">
          {notice}
        </p>
      )}
      <FormActions>
        <Button type="button" variant="text" disabled={busy} onClick={onDone}>
          收起
        </Button>
        <Button type="submit" variant="filled" loading={save.busy} disabled={benchmark.busy}>
          保存模型配置
        </Button>
      </FormActions>
      {confirmDialog}
    </AdminForm>
  );
}

/** Layer 2 table + collapsible editor. */
function ModelsSection({
  token,
  config,
  editing,
  prefill,
  onOpenChange,
  onClearPrefill,
}: {
  token: string;
  config: Config;
  editing: string | 'new' | null;
  prefill: ModelPrefill | null;
  onOpenChange: (next: string | 'new' | null) => void;
  onClearPrefill: () => void;
}) {
  const [shownEditing, setShownEditing] = useState<string | 'new' | null>(editing);
  const [cachedModel, setCachedModel] = useState<api.AssistantModel | null>(null);
  const remove = useAdminMutation(token);
  const benchmark = useAdminMutation(token);
  const benchmarkAbortRef = useRef<AbortController | null>(null);
  const { confirmThen, confirmDialog } = useConfirm();

  const editorOpen = Boolean(
    editing && (editing === 'new' ? config.providers.length > 0 : config.models.some((m) => m.id === editing)),
  );
  /* Mirror external opens (e.g. "添加到模型配置" from ProviderEditor) during render so Collapse
     immediately mounts the new form on the same commit. */
  if (editorOpen && editing !== shownEditing) {
    setShownEditing(editing);
    setCachedModel(editing === 'new' ? null : (config.models.find((m) => m.id === editing) ?? null));
  }

  const liveShownModel =
    shownEditing && shownEditing !== 'new' ? (config.models.find((m) => m.id === shownEditing) ?? null) : null;
  const shownModel =
    shownEditing && shownEditing !== 'new'
      ? (liveShownModel ?? (cachedModel?.id === shownEditing ? cachedModel : null))
      : null;

  const openOrToggle = (target: string | 'new') => {
    if (editing === target) {
      onOpenChange(null);
      if (motionTier('list') === 'off') {
        setShownEditing(null);
        setCachedModel(null);
        onClearPrefill();
      }
      return;
    }
    const found = target === 'new' ? null : (config.models.find((m) => m.id === target) ?? null);
    setCachedModel(found);
    setShownEditing(target);
    onClearPrefill();
    onOpenChange(target);
  };

  const restoreEditorFocus = useEditorNavigation(
    MODEL_EDITOR_ID,
    editorOpen ? (prefill ? `new:${prefill.key}` : editing) : null,
  );
  const closeEditor = () => {
    restoreEditorFocus();
    onOpenChange(null);
    if (motionTier('list') === 'off') {
      setShownEditing(null);
      setCachedModel(null);
      onClearPrefill();
    }
  };

  useEffect(
    () => () => {
      benchmarkAbortRef.current?.abort();
      benchmarkAbortRef.current = null;
    },
    [token],
  );

  useEffect(() => {
    if (editorOpen || !shownEditing) return;
    if (motionTier('list') === 'off') {
      const frame = requestAnimationFrame(() => {
        setShownEditing(null);
        setCachedModel(null);
        onClearPrefill();
      });
      return () => cancelAnimationFrame(frame);
    }
    const timer = setTimeout(() => {
      setShownEditing(null);
      setCachedModel(null);
      onClearPrefill();
    }, COLLAPSE_WATCHDOG_MS);
    return () => clearTimeout(timer);
  }, [editorOpen, shownEditing, onClearPrefill]);

  const benchmarkRow = (m: api.AssistantModel) => {
    if (remove.busy || benchmark.busy) return;
    confirmThen(
      '确认连通测速',
      `确定要向「${m.name}」（${m.model}）发送一次测试请求吗？测试可能消耗服务额度。`,
      () => {
        benchmarkAbortRef.current?.abort();
        const abortController = new AbortController();
        benchmarkAbortRef.current = abortController;
        void benchmark.run(
          () => api.benchmarkAssistantModel(token, m.id, config.revision, undefined, abortController.signal),
          (d) =>
            showToast(
              d.ok ? `${m.name} 连接正常，耗时 ${d.result.latency_ms} 毫秒` : `测试 ${m.name} 失败：${d.failure}`,
              d.ok ? 'success' : 'error',
            ),
          '模型连通测速失败',
          {
            key: m.id,
            onCommitted: (d) => {
              advanceSnapshotRevision(token, d.revision);
            },
          },
        );
      },
      { tone: 'filled' },
    );
  };

  const compactionModelId = config.harness.compactionModelId;

  const deleteRow = (m: api.AssistantModel) => {
    const warnings: string[] = [];
    if (compactionModelId === m.id) {
      warnings.push('该模型当前被指定为上下文压缩模型，删除后将自动解绑并暂停上下文压缩，需重新指定其他模型。');
    }
    if (m.is_primary) {
      const hasReplacement = config.models.some((other) => other.id !== m.id && other.chat_enabled && other.ready);
      warnings.push(
        hasReplacement
          ? '该模型当前为主模型，删除后将自动切换至下一顺位可用对话模型。'
          : '该模型是当前唯一可用的对话主模型，删除后彩彩 AI 将暂时无法响应用户对话。',
      );
    }
    confirmThen(
      '确认删除模型配置',
      `确定要删除模型配置「${m.name}」（${m.model}）吗？此操作无法恢复。${warnings.join('')}`,
      () =>
        void remove.run(
          () => api.removeAssistantModel(token, config.revision, m.id),
          () => {
            showToast('已删除模型配置', 'success');
            if (editing === m.id) closeEditor();
          },
          '模型配置删除失败',
          {
            key: m.id,
            onCommitted: (d) => {
              assistantQuery.write(token, d);
              assistantQuota.invalidate({ token });
              assistantRuntime.invalidate({ token });
            },
          },
        ),
      { tone: 'danger' },
    );
  };

  const editorKey = shownEditing === 'new' && prefill ? `new:${prefill.key}` : (shownEditing ?? 'closed');

  return (
    <section className="space-y-4" aria-labelledby="admin-assistant-models-heading">
      <SectionHeading
        as="h3"
        id="admin-assistant-models-heading"
        aside={`${config.models.length} / ${api.MODEL_LIMIT}`}
      >
        模型配置
      </SectionHeading>
      <AdminNote>{`主模型不可用时按备用顺序依次尝试参与对话路由的模型；关闭「参与对话路由」可配置专用上下文压缩模型。最多 ${api.MODEL_LIMIT} 个模型配置。`}</AdminNote>
      <DataTable
        rows={config.models}
        rowKey={(m) => m.id}
        empty="尚未添加模型配置"
        columns={[
          {
            key: 'name',
            header: '模型配置',
            primary: true,
            className: 'wrap-anywhere',
            render: (m) => (
              <span className="inline-flex flex-col items-start gap-1">
                <span className="inline-flex flex-wrap items-center gap-2">
                  <span>{m.name}</span>
                  <Badge tone="neutral" size="sm">
                    {m.provider_type === 'gemini' ? 'Gemini' : 'OpenAI'}
                  </Badge>
                </span>
                <span className="text-body-s tabular-nums text-on-surface-variant">
                  {`${m.model} · 思考 ${thinkingSummary(m.provider_type, m.thinking)} · ${Math.round(m.max_tokens / TOKENS_PER_K)}K / ${Math.round(m.timeout_ms / 1000)}s`}
                </span>
              </span>
            ),
          },
          {
            key: 'provider',
            header: '所属供应商',
            width: 'auto',
            render: (m) => (
              <span>
                {m.provider_name}
                {!m.provider_enabled && <span className="text-body-s text-on-surface-variant">（已停用）</span>}
              </span>
            ),
          },
          {
            key: 'role',
            header: '角色',
            width: 'auto',
            className: 'tabular-nums',
            render: (m) => {
              const isCompaction = compactionModelId === m.id;
              return (
                <span className="inline-flex flex-wrap items-center gap-1.5">
                  {m.is_primary ? (
                    <Badge tone="success" size="md">
                      主模型
                    </Badge>
                  ) : m.chat_enabled ? (
                    <Badge tone="neutral" size="md">{`备用 #${m.fallback_rank}`}</Badge>
                  ) : !isCompaction ? (
                    <Badge tone="neutral" size="md">
                      仅非对话
                    </Badge>
                  ) : null}
                  {isCompaction && (
                    <Badge tone="primary" size={m.chat_enabled ? 'sm' : 'md'}>
                      压缩模型
                    </Badge>
                  )}
                </span>
              );
            },
          },
          {
            key: 'state',
            header: '状态',
            width: 'auto',
            render: (m) => {
              const badge = modelStatusBadge(m.status);
              return (
                <Badge size="md" tone={badge.tone}>
                  {badge.label}
                </Badge>
              );
            },
          },
          {
            key: 'updated',
            header: '更新时间',
            width: 'auto',
            className: 'tabular-nums',
            render: (m) => formatDateTime(m.updated_at),
          },
          {
            key: 'actions',
            header: '操作',
            actions: true,
            render: (m) => (
              <>
                <IconButton
                  size="sm"
                  icon={<MdSpeed />}
                  aria-label={`测速模型 ${m.name}`}
                  loading={benchmark.pendingKeys.has(m.id)}
                  disabled={
                    remove.busy || benchmark.busy || m.status === 'key_missing' || m.status === 'key_unavailable'
                  }
                  onClick={() => benchmarkRow(m)}
                />
                <IconButton
                  size="sm"
                  icon={editing === m.id ? <MdExpandLess /> : <MdEdit />}
                  selected={editing === m.id}
                  tooltip={editing === m.id ? '收起编辑' : undefined}
                  aria-label={`编辑模型 ${m.name}`}
                  aria-expanded={editing === m.id}
                  aria-controls={MODEL_EDITOR_ID}
                  disabled={remove.busy}
                  onClick={() => openOrToggle(m.id)}
                />
                <IconButton
                  size="sm"
                  variant="danger-text"
                  icon={<MdDeleteOutline />}
                  aria-label={`删除模型 ${m.name}`}
                  loading={remove.pendingKeys.has(m.id)}
                  disabled={remove.busy || benchmark.busy}
                  onClick={() => deleteRow(m)}
                />
              </>
            ),
          },
        ]}
      />
      <div className="space-y-2">
        <Button
          variant="tonal"
          icon={editing === 'new' ? <MdExpandLess /> : <MdAdd />}
          aria-expanded={editing === 'new'}
          aria-controls={MODEL_EDITOR_ID}
          disabled={config.providers.length === 0 || (config.models.length >= api.MODEL_LIMIT && editing !== 'new')}
          onClick={() => openOrToggle('new')}
        >
          {editing === 'new' ? '收起表单' : '添加模型配置'}
        </Button>
        {config.providers.length === 0 && (
          <p className="text-body-s text-on-surface-variant">请先在上方添加至少一个供应商，再创建模型配置。</p>
        )}
        <Collapse
          id={MODEL_EDITOR_ID}
          role="region"
          aria-label="模型配置表单"
          tabIndex={-1}
          open={editorOpen}
          onTransitionEnd={(event) => {
            if (event.target === event.currentTarget && event.propertyName === 'grid-template-rows' && !editorOpen) {
              setShownEditing(null);
              setCachedModel(null);
              onClearPrefill();
            }
          }}
        >
          {shownEditing && (shownEditing === 'new' || shownModel) && (
            <div className="pt-4">
              <FollowHeight watch={editorKey}>
                <ModelEditor
                  key={editorKey}
                  token={token}
                  config={config}
                  model={shownModel}
                  prefill={shownEditing === 'new' ? prefill : null}
                  onDone={closeEditor}
                />
              </FollowHeight>
            </div>
          )}
        </Collapse>
      </div>
      {confirmDialog}
    </section>
  );
}

/** Layer 4 form: Cloudflare R2 object storage for retained chat attachments + live connection probe. */
function StorageSection({ token, storage }: { token: string; storage: api.AssistantStorageConfig }) {
  const [draft, setDraft] = useState<{ values: Values; savedFrom?: Values } | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [probeResult, setProbeResult] = useState<api.AssistantStorageProbe | null>(null);
  const [shownProbeResult, setShownProbeResult] = useState<api.AssistantStorageProbe | null>(null);
  const save = useAdminMutation(token);
  const probe = useAdminMutation(token);
  const { confirmThen, confirmDialog } = useConfirm();
  const heading = useId();
  const values = draft && (!draft.savedFrom || draft.savedFrom === storage.values) ? draft.values : storage.values;
  const busy = save.busy || probe.busy;
  const fields = storageFieldsFor({ showClearSecret: storage.hasSecret });
  const statusBadge = storageStatusBadge(storage.status);
  const statusSummary = storageStatusSummary(storage.status, {
    hasSecret: storage.hasSecret,
    secretHint: storage.secretHint,
  });

  const endpointValue = typeof values.endpoint === 'string' ? values.endpoint.trim() : '';
  const bucketValue = typeof values.bucket === 'string' ? values.bucket.trim() : '';
  const publicBaseUrlValue = typeof values.public_base_url === 'string' ? values.public_base_url.trim() : '';
  const keyPrefixValue = typeof values.key_prefix === 'string' ? values.key_prefix.trim() : '';
  const accessKeyIdValue = typeof values.access_key_id === 'string' ? values.access_key_id.trim() : '';
  const unsaved =
    values.enabled !== storage.enabled ||
    endpointValue !== storage.endpoint ||
    bucketValue !== storage.bucket ||
    publicBaseUrlValue !== storage.publicBaseUrl ||
    keyPrefixValue !== storage.keyPrefix ||
    accessKeyIdValue !== storage.accessKeyId ||
    Boolean(values.secret_access_key) ||
    values.clear_secret === true;
  const endpointChangedWithSecret = Boolean(
    storage.hasSecret &&
    endpointValue !== storage.endpoint &&
    !values.secret_access_key &&
    values.clear_secret !== true,
  );
  const canProbeConfig = Boolean(
    storage.endpoint &&
    storage.bucket &&
    storage.publicBaseUrl &&
    storage.accessKeyId &&
    storage.hasSecret &&
    storage.secretAvailable,
  );

  useEffect(() => {
    if (probeResult || !shownProbeResult) return;
    if (motionTier('list') === 'off') {
      const frame = requestAnimationFrame(() => setShownProbeResult(null));
      return () => cancelAnimationFrame(frame);
    }
    const timer = setTimeout(() => setShownProbeResult(null), COLLAPSE_WATCHDOG_MS);
    return () => clearTimeout(timer);
  }, [probeResult, shownProbeResult]);

  const clearProbeResult = () => {
    setProbeResult(null);
    if (motionTier('list') === 'off') setShownProbeResult(null);
  };

  const change = (next: Values) => {
    setDraft({ values: next });
    setErrors({});
    if (probeResult) clearProbeResult();
  };

  const submit = () => {
    if (busy) return;
    let parsed: ReturnType<typeof storagePayload>;
    try {
      parsed = storagePayload(values);
    } catch (error) {
      setErrors(fieldErrors(error));
      return;
    }
    if (endpointChangedWithSecret) {
      setErrors({ secret_access_key: '修改 Endpoint 时请重新填写 Secret Access Key，或勾选清除已保存的密钥' });
      return;
    }
    if (parsed.enabled && !parsed.secret_access_key && !(storage.hasSecret && storage.secretAvailable)) {
      setErrors({
        secret_access_key: storage.hasSecret
          ? '已保存的密钥当前无法解密，启用前请重新填写 Secret Access Key'
          : '启用对象存储前请先填写 Secret Access Key',
      });
      return;
    }
    setErrors({});
    const snapshot = { ...values };
    const confirmation = parsed.clear_secret
      ? '确定要保存图片对象存储设置吗？已保存的 Secret Access Key 将被清除，图片对象存储将停用直至重新配置密钥。'
      : parsed.enabled
        ? '确定要保存并启用 Cloudflare R2 图片对象存储吗？保留轮数内的聊天图片将上传至 R2 并通过自定义域名展示。'
        : '确定要保存图片对象存储设置吗？当前处于停用状态，新发送的聊天图片不会上传至 R2。';
    confirmThen(
      '确认保存图片对象存储',
      confirmation,
      () =>
        void save.run(
          () => api.saveAssistantStorageConfig(token, storage.revision, snapshot),
          (saved) => {
            setDraft({ values: saved.values, savedFrom: saved.values });
            clearProbeResult();
            showToast('已保存图片对象存储设置', 'success');
          },
          '图片对象存储保存失败',
          {
            onCommitted: (saved) => {
              assistantStorageQuery.write(token, saved);
              assistantStorageQuery.invalidate(token);
              assistantRuntime.invalidate({ token });
            },
          },
        ),
      { tone: parsed.clear_secret ? 'danger' : 'filled' },
    );
  };

  const runProbe = () => {
    if (busy || unsaved || !canProbeConfig) return;
    void probe.run(
      () => api.probeAssistantStorage(token, storage.revision),
      (result) => {
        setShownProbeResult(result);
        setProbeResult(result);
      },
      '对象存储连接测试失败',
      { key: 'storage-probe' },
    );
  };

  return (
    <>
      <AdminForm panel onSubmit={submit} aria-labelledby={heading}>
        <SectionHeading
          as="h3"
          id={heading}
          aside={
            <Badge size="sm" tone={statusBadge.tone}>
              {statusBadge.label}
            </Badge>
          }
        >
          图片对象存储（Cloudflare R2）
        </SectionHeading>
        <AdminNote tone={statusSummary.tone}>{statusSummary.text}</AdminNote>
        {endpointChangedWithSecret && (
          <AdminNote tone="warning">
            修改 S3 API Endpoint 时须同时重新填写 Secret Access Key，或勾选清除已保存的密钥。
          </AdminNote>
        )}
        <SettingsFields fields={fields} values={values} onChange={change} busy={busy} errors={errors} />
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              variant="tonal"
              loading={probe.pendingKeys.has('storage-probe')}
              disabled={busy || unsaved || !canProbeConfig}
              onClick={() =>
                confirmThen(
                  '确认测试对象存储连接',
                  '确定要使用已保存的配置向 R2 写入并读取一个临时测试文件（完成后自动删除）吗？',
                  runProbe,
                  { tone: 'filled' },
                )
              }
            >
              测试连接
            </Button>
            {storage.updatedAt && (
              <span className="text-body-s tabular-nums text-on-surface-variant">
                上次更新：{formatDateTime(storage.updatedAt)}
              </span>
            )}
          </div>
          {unsaved ? (
            <p className="text-body-s text-on-surface-variant">配置已变更，请先保存后再测试连接。</p>
          ) : !canProbeConfig ? (
            <p className="text-body-s text-on-surface-variant">
              {storage.hasSecret && !storage.secretAvailable
                ? '已保存的 Secret Access Key 无法解密，请重新填写并保存后再测试连接。'
                : '请先填写并保存完整的 Endpoint、存储桶、自定义公开域名与访问密钥后再测试连接。'}
            </p>
          ) : null}
          <Collapse
            open={Boolean(probeResult)}
            onTransitionEnd={(event) => {
              if (event.target === event.currentTarget && event.propertyName === 'grid-template-rows' && !probeResult) {
                setShownProbeResult(null);
              }
            }}
          >
            {shownProbeResult && (
              <div className="pt-1">
                <Card variant="filled" padding="sm" className="space-y-2">
                  <p role="status" className="text-body-m tabular-nums">
                    {shownProbeResult.ok
                      ? `连接正常，耗时 ${shownProbeResult.latency_ms} 毫秒`
                      : `连接测试未通过，耗时 ${shownProbeResult.latency_ms} 毫秒`}
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge size="sm" tone={shownProbeResult.put_ok ? 'success' : 'error'}>
                      {shownProbeResult.put_ok ? 'PUT 上传通过' : 'PUT 上传失败'}
                    </Badge>
                    <Badge size="sm" tone={shownProbeResult.public_read_ok ? 'success' : 'error'}>
                      {shownProbeResult.public_read_ok ? '自定义域名读取通过' : '自定义域名读取失败'}
                    </Badge>
                    <Badge size="sm" tone={shownProbeResult.delete_ok ? 'success' : 'error'}>
                      {shownProbeResult.delete_ok ? 'DELETE 清理通过' : 'DELETE 清理失败'}
                    </Badge>
                  </div>
                  {shownProbeResult.error && (
                    <p role="alert" className="text-body-s text-error wrap-anywhere">
                      {shownProbeResult.error}
                    </p>
                  )}
                </Card>
              </div>
            )}
          </Collapse>
        </div>
        {errors.form && (
          <p role="alert" className="text-body-s text-error">
            {errors.form}
          </p>
        )}
        <FormActions>
          <Button type="submit" variant="filled" loading={save.busy} disabled={probe.busy}>
            保存图片对象存储
          </Button>
        </FormActions>
      </AdminForm>
      {confirmDialog}
    </>
  );
}

type AssistantView = 'ai-models' | 'ai-harness' | 'ai-storage' | 'ai-quota';

function AssistantTab({ token }: AdminPanelProps) {
  const [active, setActive] = useState<AssistantView>('ai-models');
  const [visited, setVisited] = useState(() => new Set<AssistantView>(['ai-models']));
  const assistant = useAdminQuery(assistantQuery, token);
  const storage = useAdminQuery(assistantStorageQuery, visited.has('ai-storage') ? token : '');
  const quota = useAdminQuery(quotaQuery, visited.has('ai-quota') ? token : '');
  const current = active === 'ai-storage' ? storage : active === 'ai-quota' ? quota : assistant;
  const [editingModel, setEditingModel] = useState<string | 'new' | null>(null);
  const [modelPrefill, setModelPrefill] = useState<ModelPrefill | null>(null);
  const prefillSeq = useRef(0);

  const config = assistant.data;
  const harness = config?.harness ?? null;
  const compactionSummary = harness
    ? compactionStatusSummary(
        harness.compactionStatus,
        harness.compactionModelName,
        harness.compactionModel,
        harness.compactionProviderName,
      )
    : null;

  const clearModelPrefill = useCallback(() => setModelPrefill(null), []);

  const quickCreateModel = (providerId: string, model: string) => {
    prefillSeq.current += 1;
    setModelPrefill({ key: prefillSeq.current, providerId, model });
    setEditingModel('new');
  };

  const loading = (
    <PageLoadingIndicator size="pane" holdFooter delay={120} label="正在加载彩彩 AI 设置…" className="min-h-60" />
  );

  return (
    <div className="space-y-4">
      <SectionHeader
        section="ai-assistant"
        onRefresh={current.refresh}
        refreshLabel="刷新设置"
        isLoading={current.refreshing}
      />
      <Tabs<AssistantView>
        value={active}
        activation="manual"
        label="彩彩 AI 设置分区"
        tabs={[
          { value: 'ai-models', label: '供应商与模型' },
          { value: 'ai-harness', label: '提示词与策略' },
          { value: 'ai-storage', label: '图片存储' },
          { value: 'ai-quota', label: '额度规则' },
        ]}
        onChange={(next) => {
          setVisited((seen) => (seen.has(next) ? seen : new Set(seen).add(next)));
          setActive(next);
        }}
      />
      {/* A read may fail after a switch. Keep one failure per request, even for the shared models/policy snapshot. */}
      {[
        { title: '供应商、模型与对话策略加载失败', read: assistant },
        { title: '图片对象存储配置加载失败', read: storage },
        { title: '额度规则加载失败', read: quota },
      ].map(({ title, read }) =>
        read.error ? (
          <ErrorRetry
            key={title}
            size="inline"
            {...retryError(title, read.error)}
            onRetry={read.retryable ? read.refresh : undefined}
          />
        ) : null,
      )}
      <TabPanes value={active}>
        <TabPane value="ai-models" inertWhenInactive>
          {assistant.loading && loading}
          {config && (
            <div className="space-y-6">
              <ProvidersSection token={token} config={config} onQuickCreateModel={quickCreateModel} />
              <ModelsSection
                token={token}
                config={config}
                editing={editingModel}
                prefill={modelPrefill}
                onOpenChange={setEditingModel}
                onClearPrefill={clearModelPrefill}
              />
              {compactionSummary?.tone === 'warning' && <AdminNote tone="warning">{compactionSummary.text}</AdminNote>}
            </div>
          )}
        </TabPane>
        <TabPane value="ai-harness" inertWhenInactive>
          {visited.has('ai-harness') && assistant.loading && loading}
          {visited.has('ai-harness') && config && harness && (
            <ConfigEditor
              title="全局提示词与对话策略"
              token={token}
              initial={harness.values}
              fields={harnessFieldsFor(config.models, harness.compactionModelId)}
              validate={(v) => harnessPayload(v, config.models)}
              save={(v) => api.saveAssistantHarnessConfig(token, config.revision, v, config.models)}
              refresh={(saved) => {
                assistantQuery.write(token, (current) => ({
                  ...(current ?? config),
                  revision: saved.revision,
                  harness: saved,
                }));
                assistantQuery.invalidate(token);
                assistantRuntime.invalidate({ token });
              }}
              confirmation={(v) =>
                v.compaction_model_id
                  ? '确定要保存全局提示词与对话策略吗？全局角色提示词将应用于所有对话模型，达到轮数或 Token 数上限时将仅使用所选压缩模型执行上下文压缩。'
                  : '确定要保存全局提示词与对话策略吗？当前未指定压缩模型，上下文压缩将处于关闭状态。'
              }
            >
              <AdminNote>
                {`全局角色提示词统一应用于所有对话模型。达到最大轮数或最大 Token 数任一上限时即触发上下文压缩，且仅使用所选压缩模型（失败仅重试，不回退到其他模型，也不会静默截断）。单次最大工具轮数同时决定跨确认累计上限（当前 ${harness.maxCumulativeRounds} 轮）。`}
              </AdminNote>
              {compactionSummary && <AdminNote tone={compactionSummary.tone}>{compactionSummary.text}</AdminNote>}
            </ConfigEditor>
          )}
        </TabPane>
        <TabPane value="ai-storage" inertWhenInactive>
          {storage.loading && loading}
          {storage.data && <StorageSection token={token} storage={storage.data} />}
        </TabPane>
        <TabPane value="ai-quota" inertWhenInactive>
          {quota.loading && loading}
          {quota.data && (
            <ConfigEditor
              title="额度规则"
              token={token}
              initial={quota.data.values}
              fields={quotaFields}
              validate={(v) => fieldsPayload(quotaFields, v)}
              save={(v) => api.saveAiQuota(token, quota.data!.revision, v)}
              refresh={() => {
                quotaQuery.invalidate();
                assistantQuota.invalidate({ token });
                assistantRuntime.invalidate({ token });
              }}
              confirmation={() => '确定要修改全站彩彩 AI 额度规则吗？每日赠送与金币兑换比例将使用新规则。'}
            >
              <AdminNote>成功回复扣 1 点，成功任务共扣 2 点；每日赠送于北京时间零点重置，兑换余额长期保留。</AdminNote>
            </ConfigEditor>
          )}
        </TabPane>
      </TabPanes>
    </div>
  );
}

export default protectedPanel(AssistantTab);

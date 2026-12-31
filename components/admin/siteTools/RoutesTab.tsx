'use client';

import { useId, useRef, useState } from 'react';
import { scrollAppToElement } from '@/lib/scrollTo';
import Button from '@/components/Button';
import Collapse from '@/components/Collapse';
import { MdExpandMore } from '@/components/icons/common';
import { applySavedRoutePolicy, refreshRoutePolicy } from '@/lib/route';
import { isApiError } from '@/lib/api/errors';
import { readToken } from '@/lib/hooks';
import * as api from '@/lib/api/adminSiteTools';
import { galleryRouteFields, mediaControlPatch, routePayload } from '@/lib/adminSiteTools/model';
import type { SiteStatusResponse } from '@/lib/types/site';
import SectionHeading from '@/components/SectionHeading';
import { AdminNote } from '../AdminForm';
import SectionHeader from '../SectionHeader';
import { useAdminQuery } from '../queries';
import type { AdminPanelProps } from '../registry';
import { ConfigEditor, ReadState, protectedPanel, SettingsFields, type EditorFields } from './common';
import SchedulerPanel from './SchedulerPanel';
import MediaFields, { describeMedia } from './MediaControl';
import { routesQuery } from './queries';

const POLICY_LABELS = Object.fromEntries((galleryRouteFields[0].options ?? []).map((o) => [o.value, o.label]));
/** How many of the latest automatic switches the panel lists. */
const HISTORY_SHOWN = 5;

const PRIMARY_FIELDS = galleryRouteFields.slice(0, 1);
const BACKUP_FIELDS = galleryRouteFields.slice(1, 2);
const KEY_FIELD = galleryRouteFields.slice(2);

function BackupFields(editor: EditorFields) {
  const panel = useId();
  const [editing, setEditing] = useState(false);
  const required = editor.values.policy === 'third_party' || !!editor.errors.third_party_urls;
  const open = required || editing;
  return (
    <div>
      {!required && (
        <Button
          size="xs"
          variant="text"
          aria-expanded={open}
          aria-controls={panel}
          disabled={editor.busy}
          trailingIcon={
            <MdExpandMore className={`transition-[rotate] spring-fast-spatial ${open ? 'rotate-180' : 'rotate-0'}`} />
          }
          onClick={() => setEditing(!editing)}
        >
          第三方备用线路
        </Button>
      )}
      <Collapse id={panel} open={open}>
        <div className={required ? undefined : 'pt-3'}>
          <SettingsFields fields={BACKUP_FIELDS} {...editor} />
        </div>
      </Collapse>
      {editor.values.policy === 'third_party' ? (
        <div className="pt-3">
          <SettingsFields fields={KEY_FIELD} {...editor} />
        </div>
      ) : (
        <AdminNote>仅选择第三方线路时，才可允许旧版客户端转发自行提供的 API Key。</AdminNote>
      )}
    </div>
  );
}

/**
 * 全站线路: the stored API line and the independent media override. The relay's origin alert
 * switches only the API line to a third-party candidate and back.
 * A save is applied to this browser at once from the answer (its `global_*` keys are the patch
 * `applySavedRoutePolicy` takes).
 */
function RoutesTab({ token }: AdminPanelProps) {
  const routes = useAdminQuery(routesQuery, token);
  const applied = (data: Record<string, unknown>) => {
    /* `applySavedRoutePolicy` takes only the `global_*` keys it knows, each checked for its type. */
    applySavedRoutePolicy(data as Partial<SiteStatusResponse>);
    routesQuery.invalidate(token);
  };
  const data = routes.data;
  const target = useRef<HTMLDivElement>(null);
  const forwards = data?.api.policy === 'third_party' && data.api.third_party_pass_api_key === true;
  const keySettings = data && (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-surface-container-low p-4">
      <div className="min-w-0 flex-1 space-y-1">
        <div className="text-title-s">旧版客户端 API Key 透传 · {forwards ? '已开启' : '已关闭'}</div>
        <p className="text-body-s text-on-surface-variant wrap-anywhere">
          {forwards ? `当前第三方地址：${data.currentUrl || '等待分配'}。` : ''}
          仅适用于旧版客户端自行提供的密钥。本站绑定的 API Key 不会发给第三方。
        </p>
      </div>
      <Button
        size="xs"
        variant="tonal"
        onClick={() => {
          target.current?.focus({ preventScroll: true });
          scrollAppToElement(target.current, { align: 'top' });
        }}
      >
        管理透传
      </Button>
    </div>
  );
  return (
    <div className="space-y-6">
      <SectionHeader
        section="routes"
        onRefresh={routes.refresh}
        isLoading={routes.refreshing}
        refreshLabel="刷新用量"
      />
      {keySettings}
      <SchedulerPanel token={token} />
      <ReadState
        title="全站线路加载失败"
        loading={routes.loading}
        error={routes.error}
        retry={routes.retryable ? routes.refresh : undefined}
      >
        {data && (
          <>
            <div
              ref={target}
              tabIndex={-1}
              className="space-y-3 rounded-lg focus-visible:outline-hidden focus-visible:ring-2 focus-ring"
            >
              <SectionHeading as="h3">基础线路与媒体加速</SectionHeading>
              <ConfigEditor
                key={`${data.revision}:${data.media?.version}:${data.media?.untilMs}`}
                title="线路设置"
                token={token}
                initial={data.api}
                fields={PRIMARY_FIELDS}
                extraFields={(editor) => (
                  <>
                    <BackupFields {...editor} />
                    <MediaFields {...editor} media={data.media} />
                  </>
                )}
                validate={(v) => {
                  routePayload(v);
                  if (data.media) mediaControlPatch(data.media, v);
                }}
                save={async (v) => {
                  try {
                    return await api.saveApiRoute(token, v, data.media);
                  } catch (error) {
                    // A receipt may already have changed the public policy or the local pin.
                    // Reconcile both reads without replaying the write or changing accounts.
                    if (
                      isApiError(error) &&
                      error.status === 409 &&
                      error.code?.startsWith('MEDIA_') &&
                      readToken() === token
                    ) {
                      void refreshRoutePolicy();
                      routesQuery.invalidate(token);
                    }
                    throw error;
                  }
                }}
                refresh={applied}
                confirmation={(v) =>
                  `确定要保存全站线路设置吗？图库 API：${POLICY_LABELS[String(v.policy)]}。` +
                  (data.previousPolicy ? '手动保存将取消本轮自动切回。' : '') +
                  describeMedia(v, data.media) +
                  (v.policy === 'third_party' && v.third_party_pass_api_key
                    ? `仅允许旧版客户端将自行提供的 API Key 发往首选地址 ${String(routePayload(v).third_party_urls).split('\n')[0]}。自动换站后将关闭透传，不影响本站绑定的密钥。`
                    : '')
                }
              >
                {(data.currentUrl || data.previousPolicy) && (
                  <AdminNote>
                    {data.currentUrl ? `当前使用的第三方地址：${data.currentUrl}。` : ''}
                    {data.previousPolicy
                      ? `Derpibooru 恢复后将切回「${POLICY_LABELS[data.previousPolicy] ?? data.previousPolicy}」。手动保存将取消本轮自动切回。`
                      : ''}
                  </AdminNote>
                )}
              </ConfigEditor>
            </div>
            {data.history.length > 0 && (
              <section className="space-y-4" aria-labelledby="admin-route-history-heading">
                <SectionHeading as="h3" id="admin-route-history-heading">
                  自动切换记录
                </SectionHeading>
                <ul className="space-y-1 text-body-s tabular-nums text-on-surface-variant">
                  {data.history
                    .slice(-HISTORY_SHOWN)
                    .reverse()
                    .map((h, i) => (
                      <li key={`${h.time}:${i}`} className="wrap-anywhere">
                        {h.time ? `${h.time}（北京时间）` : '时间未记录'} · {h.url || '未记录地址'}
                        {h.reason ? ` · ${h.reason}` : ''}
                      </li>
                    ))}
                </ul>
              </section>
            )}
          </>
        )}
      </ReadState>
    </div>
  );
}
export default protectedPanel(RoutesTab);

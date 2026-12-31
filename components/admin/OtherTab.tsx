'use client';

import { useState, type ReactNode } from 'react';
import { MdBarChart, MdSave, MdWarning } from 'react-icons/md';
import Button from '@/components/Button';
import Card from '@/components/Card';
import AdminMetric from './AdminMetric';
import ErrorRetry from '@/components/ErrorRetry';
import { Textarea } from '@/components/Input';
import SectionHeading from '@/components/SectionHeading';
import Skeleton from '@/components/Skeleton';
import ToggleSwitch from '@/components/ToggleSwitch';
import { showToast } from '@/components/Toast';
import { useConfirm } from '@/components/ConfirmDialog';
import { formatDateTime } from '@/lib/format';
import { ICON } from '@/lib/icons';
import { publishSavedSiteStatus } from '@/lib/siteStatus';
import * as adminApi from '@/lib/api/admin';
import { collectSiteStats } from '@/lib/api/adminSiteTools';
import SectionHeader from './SectionHeader';
import RefreshButton from './RefreshButton';
import { defineAdminQuery, retryError, useAdminQuery } from './queries';
import { siteStatusQuery as statusQuery } from './sharedQueries';
import { useAdminMutation } from './useAdminMutation';
import type { AdminPanelProps } from './registry';

type SiteStats = adminApi.SiteStats;

const STAT_FIELDS = [
  { key: 'images', label: '图片总数' },
  { key: 'tags', label: '标签总数' },
  { key: 'comments', label: '评论总数' },
] as const;

const statsQuery = defineAdminQuery<SiteStats>('site-stats', (_token, signal) => adminApi.getSiteStats(signal));

/** The longest notice the maintenance screen shows; the server cuts anything past it. */
const MESSAGE_MAX = 500;
/* By Unicode scalar value (matching Rust `str::chars().count()`, same as the profile bio). */
const messageLength = (text: string) => Array.from(text).length;

/**
 * A settings row while its value is unknown: the row's own shape, the switch's slot a placeholder.
 * Only the placeholder is hidden from assistive tech (`Skeleton` hides itself): the label and its
 * description are the row's real words, and hiding the whole row left a screen reader with nothing
 * where the two switches are (G4-021).
 */
function RowSkeleton({ icon, label, description }: { icon: ReactNode; label: string; description: string }) {
  return (
    <div className="flex items-center gap-4">
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2 text-label-l text-on-surface">
          {icon} {label}
        </p>
        <p className="mt-0.5 text-body-s text-on-surface-variant">{description}</p>
      </div>
      <Skeleton className="h-8 w-13 shrink-0 rounded-full" />
    </div>
  );
}

const MAINTENANCE_COPY = '开启后，普通用户与访客仅可见维护提示页面；管理员仍可正常访问网站。';

/** Maintenance mode and public statistics. */
export default function OtherTab({ token }: AdminPanelProps) {
  const status = useAdminQuery(statusQuery, token);
  const statistics = useAdminQuery(statsQuery, token);
  const maintenanceMutation = useAdminMutation(token);
  const syncMutation = useAdminMutation(token);
  const { confirmThen, confirmDialog } = useConfirm();
  const [draft, setDraft] = useState<string | null>(null);

  const current = status.data;
  const message = draft ?? current?.maintenanceMessage ?? '';
  const messageError = messageLength(message) > MESSAGE_MAX ? `提示文字最多 ${MESSAGE_MAX} 个字符` : undefined;

  const commitMaintenance = (enabled: boolean) => {
    if (!current || messageError) return;
    void maintenanceMutation.run(
      () =>
        adminApi.adminToggleMaintenance(token, {
          maintenance_mode: enabled,
          maintenance_message: message,
        }),
      () => {
        setDraft(null);
        showToast(
          enabled === current.maintenanceMode ? '已保存维护提示' : enabled ? '已开启维护模式' : '已关闭维护模式',
          'success',
        );
      },
      '维护设置保存失败',
      {
        onCommitted: () => {
          publishSavedSiteStatus({ maintenance: enabled });
          statusQuery.write(token, (previous) => ({
            ...(previous ?? current),
            maintenanceMode: enabled,
            maintenanceMessage: message,
          }));
          status.refresh();
        },
      },
    );
  };

  const toggleMaintenance = (enabled: boolean) => {
    if (!current) return;
    if (!enabled) {
      commitMaintenance(false);
      return;
    }
    confirmThen(
      '确认开启维护模式',
      '确定要开启维护模式吗？访客和普通用户打开页面时将只能看到维护提示，无法使用网站。',
      () => commitMaintenance(true),
      { tone: 'filled' },
    );
  };

  const stats = statistics.data;

  return (
    <div className="space-y-6">
      <SectionHeader section="other" />

      <section aria-label="站点开关" aria-busy={!current && !status.error ? true : undefined} className="space-y-4">
        <Card variant="elevated" className="space-y-4">
          {current ? (
            <ToggleSwitch
              layout="row"
              checked={current.maintenanceMode}
              onChange={toggleMaintenance}
              disabled={maintenanceMutation.busy}
              label={
                <span className="flex items-center gap-2">
                  <MdWarning size={ICON.control} aria-hidden="true" /> 维护模式
                </span>
              }
              description={MAINTENANCE_COPY}
            />
          ) : status.error ? (
            <ErrorRetry
              size="inline"
              {...retryError('站点状态加载失败', status.error)}
              onRetry={status.retryable ? status.refresh : undefined}
            />
          ) : (
            <RowSkeleton
              icon={<MdWarning size={ICON.control} aria-hidden="true" />}
              label="维护模式"
              description={MAINTENANCE_COPY}
            />
          )}
          {current ? (
            <div className="space-y-3">
              <Textarea
                id="other-maintenance-message"
                label="维护提示文字"
                rows={2}
                className="resize-none"
                value={message}
                readOnly={maintenanceMutation.busy}
                error={messageError}
                count={{ value: messageLength(message), max: MESSAGE_MAX }}
                helper="留空则显示默认的维护提示"
                placeholder="例如：服务器正在升级维护，预计一小时后恢复…"
                onChange={(event) => setDraft(event.target.value)}
              />
              <div className="flex justify-end">
                <Button
                  type="button"
                  variant="tonal"
                  icon={<MdSave />}
                  loading={maintenanceMutation.busy}
                  disabled={message === current.maintenanceMessage || Boolean(messageError)}
                  onClick={() => commitMaintenance(current.maintenanceMode)}
                >
                  保存提示文字
                </Button>
              </div>
            </div>
          ) : !status.error ? (
            <div className="space-y-3" aria-hidden="true">
              <Skeleton className="h-24 w-full rounded-sm" delay={40} />
              <div className="flex justify-end">
                <Skeleton className="h-10 w-32 rounded-full" delay={80} />
              </div>
            </div>
          ) : null}
        </Card>
      </section>

      <section aria-labelledby="admin-site-statistics-heading" className="@container space-y-4">
        <SectionHeading
          as="h3"
          icon={<MdBarChart size={ICON.control} />}
          actions={<RefreshButton onClick={statistics.refresh} label="刷新统计" loading={statistics.refreshing} />}
        >
          <span id="admin-site-statistics-heading">全站数据统计</span>
        </SectionHeading>
        {statistics.error && stats && (
          <ErrorRetry
            size="inline"
            {...retryError('全站统计加载失败', statistics.error)}
            onRetry={statistics.retryable ? statistics.refresh : undefined}
          />
        )}
        {statistics.error && !stats ? (
          <ErrorRetry
            size="inline"
            {...retryError('全站统计加载失败', statistics.error)}
            onRetry={statistics.retryable ? statistics.refresh : undefined}
          />
        ) : (
          <>
            <dl className="grid grid-cols-1 gap-3 @md:grid-cols-3">
              {STAT_FIELDS.map(({ key, label }) => (
                <AdminMetric key={key} label={label} value={stats?.[key]} />
              ))}
            </dl>
            {stats ? (
              <p className="text-body-s tabular-nums text-on-surface-variant">
                {stats.updated_at ? `统计更新于 ${formatDateTime(stats.updated_at)}` : '暂无统计更新时间'}
              </p>
            ) : (
              <Skeleton className="h-4.5 w-44" />
            )}
          </>
        )}
        <Button
          variant="tonal"
          loading={syncMutation.busy}
          onClick={() =>
            confirmThen(
              '确认同步全站统计',
              '确定要从 Derpibooru 同步图片、标签与评论总数吗？',
              () =>
                void syncMutation.run(
                  async (isCurrent) => {
                    const counts = await collectSiteStats(token, isCurrent);
                    return counts && isCurrent() ? adminApi.adminSyncSiteStats(token, counts) : null;
                  },
                  () => showToast('已同步全站统计', 'success'),
                  '全站统计同步失败',
                  { onCommitted: () => statsQuery.invalidate() },
                ),
              { tone: 'filled' },
            )
          }
        >
          同步全站统计
        </Button>
      </section>
      {confirmDialog}
    </div>
  );
}

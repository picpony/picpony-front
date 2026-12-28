'use client';

import DataTable from '@/components/DataTable';
import AdminMetric from '../AdminMetric';
import { formatCount, formatDate } from '@/lib/format';
import SectionHeader from '../SectionHeader';
import { AdminNote } from '../AdminForm';
import { useAdminQuery, tableError } from '../queries';
import type { AdminPanelProps } from '../registry';
import { protectedPanel } from './common';
import { statisticsQuery } from './queries';

/**
 * 访问统计: per Beijing day, new accounts (`GET /admin/metrics/registrations`) beside distinct
 * visitors and page hits (`GET /admin/metrics/visitors`), newest first; and who was seen in the
 * last 30 minutes, accounts and anonymous visitors counted apart.
 */
function StatisticsTab({ token }: AdminPanelProps) {
  const stats = useAdminQuery(statisticsQuery, token);
  const data = stats.data;
  const optional = (value: number | null) => (value === null ? '—' : formatCount(value));
  return (
    <div className="@container space-y-6">
      <SectionHeader
        section="statistics"
        refreshLabel="刷新统计"
        onRefresh={stats.refresh}
        isLoading={stats.refreshing}
      />
      <dl className="grid grid-cols-2 gap-3 @xl:grid-cols-4">
        <AdminMetric label="今日新用户" value={data?.todayNewUsers} failed={Boolean(stats.error)} />
        <AdminMetric label="今日访客" value={data?.todayVisitors} failed={Boolean(stats.error)} />
        <AdminMetric label="在线用户" value={data?.onlineUsers} failed={Boolean(stats.error)} />
        <AdminMetric label="在线访客" value={data?.onlineVisitors} failed={Boolean(stats.error)} />
      </dl>
      <AdminNote>在线人数为最近 30 分钟内活跃的账号与访客；访客按浏览器去重，按北京时间计日。</AdminNote>
      <DataTable
        rows={data?.days ?? []}
        rowKey={(r) => r.date}
        columns={[
          {
            key: 'date',
            header: '日期',
            primary: true,
            className: 'tabular-nums',
            render: (r) => formatDate(r.date),
          },
          {
            key: 'count',
            header: '新用户',
            className: 'tabular-nums',
            render: (r) => formatCount(r.newUsers),
          },
          {
            key: 'visitors',
            header: '访客',
            className: 'tabular-nums',
            render: (r) => optional(r.visitors),
          },
          {
            key: 'hits',
            header: '访问次数',
            className: 'tabular-nums',
            render: (r) => optional(r.hits),
          },
        ]}
        loading={stats.loading}
        {...tableError('访问统计加载失败', stats.error)}
        onRetry={stats.retryable ? stats.refresh : undefined}
        empty="最近 30 天暂无统计记录"
      />
    </div>
  );
}
export default protectedPanel(StatisticsTab);

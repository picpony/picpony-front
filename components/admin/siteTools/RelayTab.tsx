'use client';

import { useState } from 'react';
import { useBackgroundSearchParams } from '@/components/BackgroundLocation';
import Button from '@/components/Button';
import DataTable from '@/components/DataTable';
import SectionHeading from '@/components/SectionHeading';
import Select from '@/components/Select';
import Tabs from '@/components/Tabs';
import { TabPane, TabPanes } from '@/components/TabPanes';
import { formatCount, formatDateTime } from '@/lib/format';
import RefreshButton from '../RefreshButton';
import { dateValue, fieldsPayload, relayFields } from '@/lib/adminSiteTools/model';
import * as api from '@/lib/api/adminSiteTools';
import SectionHeader from '../SectionHeader';
import { AdminForm, AdminNote, FormGrid } from '../AdminForm';
import { Input } from '@/components/Input';
import { AdminListAnchor, AdminPager } from '../paging';
import { tableError, useAdminQuery } from '../queries';
import type { AdminPanelProps } from '../registry';
import { ConfigEditor, ReadState, protectedPanel } from './common';
import { relayConfigQuery, relayStatsQuery, relayErrorsQuery, useToolPage } from './queries';
import ServiceChecks from './ServiceChecks';

function RelayConfig({ token }: { token: string }) {
  const read = useAdminQuery(relayConfigQuery, token);
  const refresh = <RefreshButton onClick={read.refresh} label="刷新设置" loading={read.refreshing} />;
  return (
    <div className="space-y-6">
      <ReadState
        title="中转服务设置加载失败"
        loading={read.loading}
        error={read.error}
        retry={read.retryable ? read.refresh : undefined}
      >
        {read.data ? (
          <ConfigEditor
            title="中转服务设置"
            headerActions={refresh}
            token={token}
            initial={read.data.values}
            fields={relayFields}
            validate={(v) => fieldsPayload(relayFields, v)}
            save={(v) => api.saveRelayConfig(token, v)}
            refresh={() => relayConfigQuery.invalidate()}
            confirmation={() => '确定要修改全站中转服务设置吗？并发上限、自动切回及白名单将一并更新。'}
          >
            <AdminNote>
              自动切回本轮已尝试 <span className="tabular-nums">{read.data.attempts}</span> 次，最多 3 次。
            </AdminNote>
          </ConfigEditor>
        ) : (
          <div className="flex justify-end">{refresh}</div>
        )}
      </ReadState>
    </div>
  );
}
function RelayStats({ token }: { token: string }) {
  const [args, setArgs] = useState<api.RelayStatsArgs>({
    range: '1',
    date: '',
    page: 1,
    sort: 'total',
    order: 'desc',
  });
  const [date, setDate] = useState(''),
    [dateError, setDateError] = useState('');
  const read = useToolPage(relayStatsQuery, token, args, `${args.range}:${args.date}:${args.sort}:${args.order}`);
  if (read.data && !read.isPrevious && !read.isLoading && !read.error && args.page > read.data.totalPages)
    setArgs({ ...args, page: read.data.totalPages });
  return (
    <div className="space-y-6">
      <AdminForm
        panel
        aria-label="筛选中转统计"
        onSubmit={() => {
          try {
            dateValue(date);
            setDateError('');
            setArgs({ ...args, range: '1', date, page: 1 });
          } catch {
            setDateError('请输入有效的日期');
          }
        }}
      >
        <SectionHeading
          as="h3"
          actions={<RefreshButton onClick={read.refresh} label="刷新统计" loading={read.refreshing} />}
        >
          请求统计
        </SectionHeading>
        <FormGrid>
          <Select
            label="统计范围"
            value={args.range}
            options={[
              { value: '1', label: '单日' },
              { value: '7', label: '最近 7 天' },
              { value: '30', label: '最近 30 天' },
            ]}
            onChange={(range) => setArgs({ ...args, range, date: '', page: 1 })}
          />
          <Select
            label="排序"
            value={`${args.sort}:${args.order}`}
            options={[
              { value: 'total:desc', label: '请求数从多到少' },
              { value: 'total:asc', label: '请求数从少到多' },
              { value: 'last_seen:desc', label: '最近请求优先' },
              { value: 'last_seen:asc', label: '最早请求优先' },
            ]}
            onChange={(value) => {
              const [sort, order] = value.split(':');
              setArgs({ ...args, sort, order, page: 1 });
            }}
          />
          <Input
            type="date"
            label="指定日期"
            value={date}
            error={dateError || undefined}
            onChange={(e) => setDate(e.target.value)}
            helper="留空查看今天"
          />
          <div className="flex items-start">
            <Button type="submit" size="lg" variant="filled">
              查看日期
            </Button>
          </div>
        </FormGrid>
      </AdminForm>
      <AdminListAnchor>
        <DataTable
          rows={read.data?.rows ?? []}
          listKey={read.listKey}
          rowKey={(r, i) => `${r.ip}:${r.username}:${i}`}
          paging={read.isPrevious && read.isLoading}
          loading={read.loading}
          {...tableError(read.isPrevious ? `中转统计第 ${args.page} 页加载失败` : '中转统计加载失败', read.message)}
          onRetry={read.retry}
          empty="暂无中转请求"
          columns={[
            {
              key: 'ip',
              header: 'IP 地址',
              primary: true,
              width: 'minmax(0, 1.5fr)',
              className: 'font-mono tabular-nums wrap-anywhere',
              render: (r) => r.ip,
            },
            {
              key: 'user',
              header: '用户',
              width: 'minmax(0, 1.2fr)',
              render: (r) => r.username || '访客',
            },
            {
              key: 'total',
              header: '总请求',
              width: 'auto',
              className: 'tabular-nums',
              render: (r) => formatCount(r.total),
            },
            {
              key: 'search',
              header: '搜索请求',
              width: 'auto',
              className: 'tabular-nums',
              render: (r) => formatCount(r.search),
            },
            {
              key: 'normal',
              header: '其他请求',
              width: 'auto',
              className: 'tabular-nums',
              render: (r) => formatCount(r.normal),
            },
            {
              key: 'last',
              header: '最后请求',
              width: 'auto',
              className: 'tabular-nums',
              render: (r) =>
                r.last_seen === null
                  ? '—'
                  : typeof r.last_seen === 'string'
                    ? r.last_seen
                    : formatDateTime(r.last_seen),
            },
          ]}
        />
        <AdminPager
          page={args.page}
          totalPages={read.data?.totalPages ?? 1}
          onPageChange={(page) => setArgs({ ...args, page })}
          disabled={read.isLoading}
          summary={read.data ? `共 ${read.data.total} 条` : undefined}
        />
      </AdminListAnchor>
    </div>
  );
}
function RelayErrors({ token }: { token: string }) {
  const [args, setArgs] = useState({ date: '', page: 1 });
  const read = useToolPage(relayErrorsQuery, token, args, args.date);
  if (read.data && !read.isPrevious && !read.isLoading && !read.error && args.page > read.data.totalPages)
    setArgs({ ...args, page: read.data.totalPages });
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Select
          size="sm"
          shape="pill"
          aria-label="日志日期"
          value={args.date}
          options={[
            { value: '', label: '全部日期' },
            ...(read.data?.dates ?? []).map((date) => ({ value: date, label: date })),
          ]}
          onChange={(date) => setArgs({ date, page: 1 })}
        />
        <RefreshButton onClick={read.refresh} label="刷新日志" loading={read.refreshing} />
      </div>
      <AdminNote>
        {read.data?.available === false ? '尚无错误日志。' : '仅展示最近 5,000 条 Derpibooru 错误记录。'}
      </AdminNote>
      <AdminListAnchor>
        <DataTable
          rows={read.data?.rows ?? []}
          listKey={read.listKey}
          rowKey={(r) => r.key}
          paging={read.isPrevious && read.isLoading}
          loading={read.loading}
          {...tableError(read.isPrevious ? `中转日志第 ${args.page} 页加载失败` : '中转日志加载失败', read.message)}
          onRetry={read.retry}
          empty="暂无 Derpibooru 错误记录"
          columns={[
            {
              key: 'reason',
              header: '原因',
              primary: true,
              width: 'minmax(0, 2fr)',
              className: 'wrap-anywhere',
              render: (r) => r.reason || (r.status === null ? '未收到 Derpibooru 响应' : `Derpibooru 返回 ${r.status}`),
            },
            {
              key: 'status',
              header: '状态',
              width: 'auto',
              className: 'tabular-nums',
              render: (r) => `Derpibooru ${r.status ?? '—'} · 中转 ${r.relay ?? '—'}`,
            },
            {
              key: 'target',
              header: '目标',
              width: 'minmax(0, 1.5fr)',
              className: 'wrap-anywhere',
              render: (r) => `${r.method} ${r.target}`,
            },
            {
              key: 'time',
              header: '时间与耗时',
              width: 'auto',
              className: 'tabular-nums',
              render: (r) => (
                <>
                  {formatDateTime(r.time)}
                  <br />
                  {r.duration === null ? '耗时未记录' : `${r.duration} 毫秒`} · {r.phase || '阶段未记录'}
                </>
              ),
            },
          ]}
        />
        <AdminPager
          page={args.page}
          totalPages={read.data?.totalPages ?? 1}
          onPageChange={(page) => setArgs({ ...args, page })}
          disabled={read.isLoading}
          summary={read.data ? `共 ${read.data.total} 条` : undefined}
        />
      </AdminListAnchor>
    </div>
  );
}
const tabs = [
  { value: 'relay-config', label: '设置' },
  { value: 'relay-stats', label: '请求统计' },
  { value: 'relay-errors', label: '错误日志' },
  { value: 'relay-checks', label: '线路检测' },
];
function RelayTab({ token }: AdminPanelProps) {
  const initial = useBackgroundSearchParams().get('view') === 'errors' ? 'relay-errors' : 'relay-config';
  const [active, setActive] = useState<string>(initial);
  const [visited, setVisited] = useState(new Set([initial]));
  return (
    <div className="space-y-4">
      <SectionHeader section="relay" />
      <Tabs
        tabs={tabs}
        value={active}
        label="中转服务分区"
        activation="manual"
        onChange={(value) => {
          setVisited(new Set([...visited, value]));
          setActive(value);
        }}
      />
      <TabPanes value={active}>
        <TabPane value="relay-config">{visited.has('relay-config') && <RelayConfig token={token} />}</TabPane>
        <TabPane value="relay-stats">{visited.has('relay-stats') && <RelayStats token={token} />}</TabPane>
        <TabPane value="relay-errors">{visited.has('relay-errors') && <RelayErrors token={token} />}</TabPane>
        <TabPane value="relay-checks">{visited.has('relay-checks') && <ServiceChecks token={token} />}</TabPane>
      </TabPanes>
    </div>
  );
}
export default protectedPanel(RelayTab);

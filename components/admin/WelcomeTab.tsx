'use client';

import type { MouseEvent, ReactNode } from 'react';
import { MdArrowForward, MdFeedback, MdReport, MdSettings, MdTranslate } from 'react-icons/md';
import Card from '@/components/Card';
import ProgressBar from '@/components/ProgressBar';
import Skeleton from '@/components/Skeleton';
import SectionHeading from '@/components/SectionHeading';
import { ICON } from '@/lib/icons';
import { SKIP, useResource } from '@/lib/resource';
import { formatCount } from '@/lib/format';
import SectionHeader from './SectionHeader';
import { useAdminQuery } from './queries';
import { reportsQuery, siteStatusQuery } from './sharedQueries';
import { dictionaryPage, tagFeedback } from './glossary/resources';
import { translatedShare } from './glossary/model';
import { adminHref, adminTabsFor, canAccess, type AdminPanelProps, type AdminTabId } from './registry';

const SHORTCUTS: readonly AdminTabId[] = ['users', 'notifications', 'announcement', 'shop', 'statistics', 'routes'];

/** Preserve native open-in-new-tab gestures while ordinary presses switch panes in place. */
function sectionLink(tab: AdminTabId, openTab: AdminPanelProps['openTab']) {
  return {
    href: adminHref(tab),
    onClick: (event: MouseEvent<HTMLAnchorElement>) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
      event.preventDefault();
      openTab(tab);
    },
  };
}

function Tile({
  icon,
  tab,
  label,
  value,
  caption,
  openTab,
  children,
}: {
  tab: AdminTabId;
  icon: ReactNode;
  label: string;
  /** `undefined` while the read is in flight. */
  value: ReactNode | undefined;
  caption: string;
  openTab: (tab: AdminTabId) => void;
  children?: ReactNode;
}) {
  return (
    <Card as="a" interactive variant="elevated" {...sectionLink(tab, openTab)} className="flex min-w-0 flex-col gap-2">
      <span className="flex items-center gap-2 text-label-l text-on-surface-variant">
        <span className="shrink-0 text-primary-ink" aria-hidden="true">
          {icon}
        </span>
        {label}
        <MdArrowForward size={ICON.dense} className="ml-auto hidden shrink-0 @md:block" aria-hidden="true" />
      </span>
      <div className="text-headline-s-emphasized tabular-nums text-on-surface wrap-anywhere">
        {value === undefined ? <Skeleton className="h-8 w-20 max-w-full" /> : value}
      </div>
      {children}
      <span className="mt-auto text-body-s tabular-nums text-on-surface-variant">{caption}</span>
    </Card>
  );
}

/**
 * 概览 — where the console opens: what is waiting, built from reads the sections already make, so
 * the figures cost no request the sections would not (R9-002: one heading and 「请从左侧菜单选择」,
 * where on a phone or tablet the menu is above the panel). An editor sees the glossary's tiles;
 * an administrator the moderation queue and the maintenance switch too.
 */
export default function WelcomeTab({ token, role, openTab }: AdminPanelProps) {
  const admin = canAccess('admin', role);
  const reports = useAdminQuery(reportsQuery, admin ? token : '');
  const status = useAdminQuery(siteStatusQuery, admin ? token : '');
  /* The glossary feedback queue's own first page — the same key the feedback dialog opens on. The
     backend counts nothing, so a full first page with a next one reads 「40+」. */
  const feedback = useResource(tagFeedback, token ? { token, status: 'pending', keyword: '' } : SKIP);
  /* A one-row page: the statistics ride on any dictionary read. */
  const dictionary = useResource(
    dictionaryPage,
    token
      ? {
          token,
          page: 1,
          limit: 1,
          keyword: '',
          sort: 'count_desc',
          category: 'all',
          untranslated: false,
        }
      : SKIP,
  );

  const pendingReports = reports.data?.filter((report) => report.status === 'pending').length;
  const stats = dictionary.data?.stats ?? null;
  const share = translatedShare(stats);
  const shortcuts = adminTabsFor(role).filter(({ id }) => SHORTCUTS.includes(id));
  const failed = <span className="text-body-m text-error">加载失败</span>;

  return (
    <div className="@container space-y-6">
      <SectionHeader section="welcome" subtitle="待处理的事项与站点状态" />
      <ul className="grid grid-cols-1 gap-3 @xs:grid-cols-2" aria-label="待办事项">
        {admin && (
          <li className="grid">
            <Tile
              tab="reports"
              icon={<MdReport size={ICON.control} />}
              label="待处理的举报"
              value={reports.error ? failed : pendingReports === undefined ? undefined : formatCount(pendingReports)}
              caption="前往举报处理"
              openTab={openTab}
            />
          </li>
        )}
        <li className="grid">
          <Tile
            tab="glossary"
            icon={<MdFeedback size={ICON.control} />}
            label="待处理的词库反馈"
            value={
              feedback.error && !feedback.data
                ? failed
                : feedback.data
                  ? `${formatCount(feedback.data.rows.length)}${feedback.data.next === null ? '' : '+'}`
                  : undefined
            }
            caption="前往词库编辑"
            openTab={openTab}
          />
        </li>
        <li className="grid">
          <Tile
            tab="glossary"
            icon={<MdTranslate size={ICON.control} />}
            label="词库翻译进度"
            value={
              dictionary.error && !dictionary.data
                ? failed
                : dictionary.data
                  ? share === null
                    ? '暂无标签'
                    : `${share.toFixed(2)}%`
                  : undefined
            }
            caption={
              stats ? `已翻译 ${formatCount(stats.translated)} / 共 ${formatCount(stats.total)} 个标签` : '前往词库编辑'
            }
            openTab={openTab}
          >
            {dictionary.data === undefined && !dictionary.error ? (
              <Skeleton className="my-1 h-1 w-full rounded-full" />
            ) : share !== null ? (
              <ProgressBar value={share} label="词库翻译进度" className="my-1" />
            ) : null}
          </Tile>
        </li>
        {admin && (
          <li className="grid">
            <Tile
              tab="other"
              icon={<MdSettings size={ICON.control} />}
              label="维护模式"
              value={
                status.error && !status.data
                  ? failed
                  : status.data
                    ? status.data.maintenanceMode
                      ? '已开启'
                      : '未开启'
                    : undefined
              }
              caption={status.data?.maintenanceMode ? '访客现在只能看到维护提示' : '前往其他功能'}
              openTab={openTab}
            />
          </li>
        )}
      </ul>
      {shortcuts.length > 0 && (
        <section aria-labelledby="admin-shortcuts">
          <SectionHeading as="h3" id="admin-shortcuts">
            常用入口
          </SectionHeading>
          <div className="grid grid-cols-2 gap-3 @xl:grid-cols-3">
            {shortcuts.map(({ id, icon, label }) => (
              <Card
                key={id}
                as="a"
                interactive
                variant="outlined"
                padding="sm"
                {...sectionLink(id, openTab)}
                className="flex min-h-14 min-w-0 items-center gap-3 text-label-l"
              >
                <span aria-hidden="true" className="shrink-0 text-primary-ink">
                  {icon}
                </span>
                {label}
                <MdArrowForward
                  size={ICON.dense}
                  aria-hidden="true"
                  className="ml-auto hidden text-on-surface-variant @lg:block"
                />
              </Card>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

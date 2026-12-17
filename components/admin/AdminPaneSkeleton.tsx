'use client';

import { PageLoadingIndicator } from '@/components/LoadingIndicator';

/**
 * Centred M3E loading indicator while a lazy admin panel chunk arrives. Admin tabs span
 * overview tiles, forms, charts and tables, so a single multi-row silhouette rarely matches
 * the arriving panel. `data-page-loading` marks the pending pane for scroll restoration.
 */
export default function AdminPaneSkeleton({ label = '正在加载管理面板…' }: { label?: string }) {
  return <PageLoadingIndicator size="pane" holdFooter delay={160} label={label} className="min-h-80" />;
}

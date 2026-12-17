import { PageLoadingIndicator } from '@/components/LoadingIndicator';

/**
 * Placeholder while an inbox list's row count and item heights are unknown.
 * Match the 11rem track in MessagesScreen while this is the only content.
 */
export function ListRowsSkeleton() {
  return (
    <PageLoadingIndicator size="pane" indicatorSize="lg" holdFooter label="正在加载消息列表…" className="min-h-44" />
  );
}

/**
 * Placeholder while the contact list is unknown. `flow` marks a pending page on narrow
 * layouts; collapsed rails switch to a compact indicator so it fits the icon-only column.
 */
export function ContactRowsSkeleton({ flow, faded }: { flow: boolean; faded?: boolean }) {
  return (
    <PageLoadingIndicator
      size="inline"
      indicatorSize={faded ? 'sm' : 'md'}
      showLabel={!faded}
      holdFooter={flow}
      label="正在加载联系人…"
      className="min-h-48"
    />
  );
}

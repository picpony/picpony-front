import Card from '@/components/Card';
import Skeleton from '@/components/Skeleton';
import { formatCount } from '@/lib/format';

/** Fixed geometry for a counter inside a dashboard description list. */
export default function AdminMetric({
  label,
  value,
  failed = false,
}: {
  label: string;
  value?: number;
  failed?: boolean;
}) {
  return (
    <Card variant="elevated" className="min-w-0 space-y-1">
      <dt className="text-label-l text-on-surface-variant">{label}</dt>
      <dd className="text-title-l tabular-nums text-on-surface wrap-anywhere">
        {value !== undefined ? formatCount(value) : failed ? '—' : <Skeleton className="h-7 w-20 max-w-full" />}
      </dd>
    </Card>
  );
}

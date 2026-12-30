'use client';
import { useId, useState } from 'react';
import Button from '@/components/Button';
import type { RatingSamples } from '@/lib/api/admin';
import { apiErrorMessage } from '@/lib/api/errors';
import { SKIP, useResource } from '@/lib/resource';
import { ratingAdvice } from './resources';

function summary(data: RatingSamples) {
  if (!data.available) return '图片索引未就绪';
  if (!data.found) return '当前索引没有匹配图片';
  const advice = data.restricted ? '建议标记为限制级，请人工核对。' : '未达到限制级建议条件。';
  return `共 ${data.total.toLocaleString()} 张，样本中 ${data.safe_count} / ${data.sample_size} 标为 safe（${(data.ratio * 100).toFixed(1)}%）。${advice}`;
}

export default function RatingAdvice({ token, tag }: { token: string; tag: string }) {
  const session = useId();
  const [request, setRequest] = useState(0);
  const { data, error, isLoading } = useResource(
    ratingAdvice,
    request ? { token, tag, request: `${session}:${request}` } : SKIP,
  );
  const message = error ? apiErrorMessage(error, '统计读取失败') : data ? summary(data) : '仅供参考，不改变开关';
  return (
    <div className="flex flex-wrap items-center gap-2 text-body-s text-on-surface-variant">
      <Button type="button" size="xs" variant="tonal" loading={isLoading} onClick={() => setRequest((n) => n + 1)}>
        查看分级建议
      </Button>
      <span role="status">{message}</span>
    </div>
  );
}

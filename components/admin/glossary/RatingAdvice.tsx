'use client';
import { useEffect, useState } from 'react';
import Button from '@/components/Button';
import { ratingSamples } from '@/lib/api/admin';

export default function RatingAdvice({ token, tag }: { token: string; tag: string }) {
  const [message, setMessage] = useState('');
  const [request, setRequest] = useState(0);
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    void ratingSamples(token, tag, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        setMessage(
          !data.available
            ? '图片索引未就绪'
            : !data.found
              ? '当前索引没有匹配图片'
              : '共 ' +
                data.total.toLocaleString() +
                ' 张，样本中 ' +
                data.safe_count +
                ' / ' +
                data.sample_size +
                ' 标为 safe（' +
                (data.ratio * 100).toFixed(1) +
                '%）。' +
                (data.restricted ? '建议标记为限制级，请人工核对。' : '未达到限制级建议条件。'),
        );
      })
      .catch(() => {
        if (!controller.signal.aborted) setMessage('统计读取失败，请重试');
      });
    return () => controller.abort();
  }, [request, tag, token]);
  return (
    <div className="flex flex-wrap items-center gap-2 text-body-s text-on-surface-variant">
      <Button
        type="button"
        size="xs"
        variant="tonal"
        loading={!!request && !message}
        onClick={() => {
          setMessage('');
          setRequest((n) => n + 1);
        }}
      >
        查看分级建议
      </Button>
      <span role="status">{message || '仅供参考，不改变开关'}</span>
    </div>
  );
}

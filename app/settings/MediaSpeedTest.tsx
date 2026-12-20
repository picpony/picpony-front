'use client';

import { useEffect, useRef, useState } from 'react';
import Badge from '@/components/Badge';
import Button from '@/components/Button';
import ProgressBar from '@/components/ProgressBar';
import type { MediaMethod } from '@/lib/mediaRoute';
import {
  compareMediaSpeed,
  MEDIA_TEST_LINES,
  MEDIA_TEST_MB,
  MEDIA_TEST_ROUNDS,
  testMediaSpeed,
  type MediaSpeedProgress,
  type MediaSpeedResult,
} from '@/lib/mediaSpeed';
import { SettingsRow } from './SettingsRow';

const LABELS = { direct: '原站直连', worker: 'Worker A', relay: '香港服务器中转' };

function summary(result: MediaSpeedResult) {
  const comparison = compareMediaSpeed(result);
  if (!comparison) return '完成测速的线路不足两条，无法对比';
  const { best, saved, close } = comparison;
  if (close.length === MEDIA_TEST_LINES.length) return '三条线路用时接近';
  if (close.length > 1) return `${LABELS[close[0]]} 和 ${LABELS[close[1]]} 用时接近`;
  return `本次最快：${LABELS[best]}，比第二名少用 ${saved}% 时间`;
}

function speed(bytes: number) {
  return bytes >= 1e6 ? `${(bytes / 1e6).toFixed(2)} MB/s` : `${Math.round(bytes / 1000)} KB/s`;
}

export default function MediaSpeedTest({ accelerated, method }: { accelerated: boolean; method: MediaMethod }) {
  const current = accelerated ? method : 'direct';
  const active = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState<MediaSpeedProgress | null>(null);
  const [result, setResult] = useState<MediaSpeedResult | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function toggle() {
    if (active.current) {
      active.current.abort();
      active.current = null;
      setProgress(null);
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setResult(null);
    const measured = await testMediaSpeed(controller.signal, setProgress);
    if (controller.signal.aborted) return;
    active.current = null;
    setProgress(null);
    setResult(measured);
  }

  return (
    <SettingsRow
      label="媒体线路测速"
      badge={
        !result && (
          <Badge tone="primary" size="sm">
            当前：{LABELS[current]}
          </Badge>
        )
      }
      supporting={
        <>
          <span role="status">
            {progress
              ? `第 ${progress.round}/${MEDIA_TEST_ROUNDS} 轮，正在测试：${LABELS[progress.line]}`
              : result
                ? summary(result)
                : `原站直连、Worker A 和香港服务器中转各测 ${MEDIA_TEST_ROUNDS} 轮`}
          </span>
          。完整测速共下载约 {MEDIA_TEST_MB} MB，中转流量计入本月额度。
        </>
      }
      action={
        <Button variant="tonal" onClick={toggle}>
          {progress ? '取消测速' : result ? '重新测速' : '开始测速'}
        </Button>
      }
    >
      {progress && <ProgressBar label="媒体测速进度" value={progress.percent} />}
      {result && (
        <dl className="grid gap-4 tabular-nums @lg/row:grid-cols-3">
          {MEDIA_TEST_LINES.map((line) => {
            const reading = result[line];
            return (
              <div key={line} className="flex min-w-0 items-center justify-between gap-2 @lg/row:block">
                <dt className="text-label-m text-on-surface-variant flex min-h-5 shrink-0 flex-wrap items-center gap-2">
                  {LABELS[line]}
                  {line === current && (
                    <Badge tone="primary" size="sm">
                      当前
                    </Badge>
                  )}
                </dt>
                {'error' in reading ? (
                  <dd className="text-body-s text-error min-w-0 text-right wrap-anywhere @lg/row:mt-1 @lg/row:text-left">
                    {reading.error}
                  </dd>
                ) : (
                  <dd className="text-title-m text-on-surface min-w-0 text-right wrap-anywhere @lg/row:mt-1 @lg/row:text-left">
                    {speed(reading.bytesPerSecond)}
                    <span className="text-body-s text-on-surface-variant block">
                      平均用时 {(reading.ms / 1000).toFixed(2)} 秒
                    </span>
                    {reading.connections?.map((observed) => (
                      <span key={observed} className="text-body-s text-on-surface-variant block">
                        {observed}
                      </span>
                    ))}
                  </dd>
                )}
              </div>
            );
          })}
        </dl>
      )}
    </SettingsRow>
  );
}

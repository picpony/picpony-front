'use client';

import { useEffect, useRef, useState } from 'react';
import Badge from '@/components/Badge';
import Button from '@/components/Button';
import ProgressBar from '@/components/ProgressBar';
import {
  MEDIA_TEST_MB,
  MEDIA_TEST_ROUNDS,
  testMediaSpeed,
  type MediaSpeedProgress,
  type MediaSpeedResult,
} from '@/lib/mediaSpeed';
import { SettingsRow } from './SettingsRow';

const LABELS = { direct: '直连', accelerated: '加速' };

function summary({ direct, accelerated }: MediaSpeedResult) {
  if ('error' in direct || 'error' in accelerated) return '未能完成对比';
  const saved = 100 * (1 - Math.min(direct.ms, accelerated.ms) / Math.max(direct.ms, accelerated.ms));
  if (saved < 5) return '本次两条线路用时接近';
  return `本次${accelerated.ms < direct.ms ? '加速' : '直连'}用时少 ${Math.floor(saved)}%`;
}

function speed(bytes: number) {
  return bytes >= 1e6 ? `${(bytes / 1e6).toFixed(2)} MB/s` : `${Math.round(bytes / 1000)} KB/s`;
}

export default function MediaSpeedTest({ accelerated }: { accelerated: boolean }) {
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
      supporting={
        <span role="status">
          {progress
            ? `第 ${progress.round}/${MEDIA_TEST_ROUNDS} 轮，正在测试${LABELS[progress.line]}线路`
            : `${result ? summary(result) : `直连和加速各测 ${MEDIA_TEST_ROUNDS} 轮`}，每次约用 ${MEDIA_TEST_MB} MB 流量`}
        </span>
      }
      action={
        <Button variant="tonal" onClick={toggle}>
          {progress ? '取消测速' : result ? '重新测速' : '开始测速'}
        </Button>
      }
    >
      {progress && <ProgressBar label="媒体测速进度" value={progress.percent} />}
      {result && (
        <dl className="grid grid-cols-2 gap-4 tabular-nums">
          {(['direct', 'accelerated'] as const).map((line) => {
            const reading = result[line];
            return (
              <div key={line} className="min-w-0">
                <dt className="text-label-m text-on-surface-variant flex min-h-5 flex-wrap items-center gap-2">
                  {LABELS[line]}
                  {accelerated === (line === 'accelerated') && (
                    <Badge tone="primary" size="sm">
                      当前
                    </Badge>
                  )}
                </dt>
                {'error' in reading ? (
                  <dd className="text-body-s text-error mt-1">{reading.error}</dd>
                ) : (
                  <dd className="text-title-m text-on-surface mt-1 wrap-anywhere">
                    {speed(reading.bytesPerSecond)}
                    <span className="text-body-s text-on-surface-variant block">
                      平均用时 {(reading.ms / 1000).toFixed(2)} 秒
                    </span>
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

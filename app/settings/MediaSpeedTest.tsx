'use client';

import { useEffect, useId, useRef, useState } from 'react';
import Badge from '@/components/Badge';
import Button from '@/components/Button';
import Collapse from '@/components/Collapse';
import FollowHeight from '@/components/FollowHeight';
import { MdExpandMore } from '@/components/icons/common';
import ProgressBar from '@/components/ProgressBar';
import Spinner from '@/components/Spinner';
import SwapContent from '@/components/SwapContent';
import { MEDIA_METHOD_LABELS } from '@/lib/mediaControl';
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

const LABELS = { direct: 'Derpibooru 直连', ...MEDIA_METHOD_LABELS };
const LINE_COUNT = MEDIA_TEST_LINES.length === 4 ? '四条线路' : '三条线路';

function summary(result: MediaSpeedResult) {
  const comparison = compareMediaSpeed(result);
  if (!comparison) return '完成测速的线路不足两条，无法比较';
  const { best, saved, close } = comparison;
  if (close.length === MEDIA_TEST_LINES.length) return `${LINE_COUNT}用时接近`;
  if (close.length > 1) return `${close.map((line) => LABELS[line]).join('、')} 用时接近`;
  return `${LABELS[best]} 最快，比第二名省时 ${saved}%`;
}

function speed(bytes: number) {
  return bytes >= 1e6 ? `${(bytes / 1e6).toFixed(2)} MB/s` : `${Math.round(bytes / 1000)} KB/s`;
}

function Results({ result }: { result: MediaSpeedResult }) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const connections = result.worker && 'connections' in result.worker ? result.worker.connections : undefined;

  return (
    <div className="pt-3">
      <dl
        className={`grid gap-3 tabular-nums @lg/row:gap-4 ${MEDIA_TEST_LINES.length === 4 ? '@lg/row:grid-cols-4' : '@lg/row:grid-cols-3'}`}
      >
        {MEDIA_TEST_LINES.map((line) => {
          const reading = result[line];
          if (!reading) return null;
          return (
            <div key={line} className="flex min-w-0 items-center justify-between gap-3 @lg/row:block">
              <dt className="shrink-0 text-label-m text-on-surface-variant">{LABELS[line]}</dt>
              {'error' in reading ? (
                <dd className="min-w-0 text-right text-body-s wrap-anywhere text-error @lg/row:mt-1 @lg/row:text-left">
                  {reading.error}
                </dd>
              ) : (
                <dd className="min-w-0 text-right text-title-m wrap-anywhere text-on-surface @lg/row:mt-1 @lg/row:text-left">
                  {speed(reading.bytesPerSecond)}
                  <span className="block text-body-s text-on-surface-variant">
                    平均用时 {(reading.ms / 1000).toFixed(2)} 秒
                  </span>
                </dd>
              )}
            </div>
          );
        })}
      </dl>
      {connections && (
        <div className="pt-3">
          <Button
            size="xs"
            variant="text"
            aria-expanded={open}
            aria-controls={detailsId}
            onClick={() => setOpen((value) => !value)}
            trailingIcon={
              <MdExpandMore className={`transition-[rotate] spring-fast-spatial ${open ? 'rotate-180' : 'rotate-0'}`} />
            }
          >
            连接详情
          </Button>
          <Collapse open={open} id={detailsId}>
            <div className="flex flex-wrap gap-x-4 gap-y-1 pt-2 text-body-s text-on-surface-variant">
              <span className="text-label-m">{LABELS.worker}</span>
              <ul className="min-w-0 tabular-nums wrap-anywhere">
                {connections.map((observed) => (
                  <li key={observed}>{observed}</li>
                ))}
              </ul>
            </div>
          </Collapse>
        </div>
      )}
    </div>
  );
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

  const phase = progress ? 'testing' : result ? 'result' : 'idle';
  const costId = useId();

  return (
    <SettingsRow
      label="媒体线路测速"
      badge={<Badge tone="primary">当前：{LABELS[current]}</Badge>}
      supporting={
        <span id={costId}>
          {LINE_COUNT}各测 {MEDIA_TEST_ROUNDS} 轮，共约 {MEDIA_TEST_MB} MB
        </span>
      }
      action={
        <Button variant="tonal" aria-describedby={progress ? undefined : costId} onClick={toggle}>
          {progress ? '取消测速' : result ? '重新测速' : '开始测速'}
        </Button>
      }
    >
      {/* Let the content own the gap so the idle row has no empty footer. Only phase changes
          move the panel; a new sample or byte count updates the running view in place. */}
      <FollowHeight className="-mt-4" watch={phase}>
        <div role="status">
          <SwapContent contentKey={progress?.line ?? phase}>
            {progress ? (
              <p className="flex items-center gap-2 pt-4 text-body-s tabular-nums text-on-surface-variant">
                <span aria-hidden="true">
                  <Spinner size="sm" />
                </span>
                第 {progress.round}/{MEDIA_TEST_ROUNDS} 轮 · 正在测试：{LABELS[progress.line]}
              </p>
            ) : result ? (
              <p className="pt-4 text-label-l text-on-surface">{summary(result)}</p>
            ) : null}
          </SwapContent>
        </div>
        <SwapContent contentKey={phase}>
          {progress ? (
            <div className="pt-2">
              <ProgressBar label="媒体测速进度" value={progress.percent} />
            </div>
          ) : result ? (
            <Results result={result} />
          ) : null}
        </SwapContent>
      </FollowHeight>
    </SettingsRow>
  );
}

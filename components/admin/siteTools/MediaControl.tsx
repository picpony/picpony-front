'use client';

import { useId } from 'react';
import Button from '@/components/Button';
import Badge from '@/components/Badge';
import Collapse from '@/components/Collapse';
import { Input } from '@/components/Input';
import { MdExpandMore } from '@/components/icons/common';
import ProgressBar from '@/components/ProgressBar';
import Radio from '@/components/Radio';
import SectionHeading from '@/components/SectionHeading';
import SwapContent from '@/components/SwapContent';
import ToggleSwitch from '@/components/ToggleSwitch';
import { MEDIA_GB, mediaControlPatch, type Values } from '@/lib/adminSiteTools/model';
import { formatMonthDay } from '@/lib/format';
import { MEDIA_METHOD_LABELS, type MediaControl } from '@/lib/mediaControl';
import { AdminNote, FormGrid } from '../AdminForm';
import type { EditorFields } from './common';

const METHODS = { ...MEDIA_METHOD_LABELS, user: '用户自选' };

/** Keep all nine decimal places for editing without scientific notation. */
function gbInput(bytes: number) {
  return (bytes / MEDIA_GB).toFixed(9).replace(/\.?0+$/, '');
}

/** Unlike a file size this is a decimal, not a binary, allowance. */
function traffic(bytes: number) {
  if (!bytes) return '0 GB';
  if (bytes >= MEDIA_GB) return `${Number((bytes / MEDIA_GB).toFixed(2))} GB`;
  if (bytes >= 1e6) return `${Number((bytes / 1e6).toFixed(2))} MB`;
  if (bytes >= 1e3) return `${Number((bytes / 1e3).toFixed(2))} KB`;
  return `${bytes} B`;
}

export function describeMedia(values: Values, media: MediaControl | null) {
  if (!media) return '';
  const { method, limitBytes, usage } = mediaControlPatch(media, values);
  const line = !values.force_media_acceleration
    ? '按个人设置'
    : method
      ? `全站使用${method === 'worker' ? ' ' : ''}${MEDIA_METHOD_LABELS[method]}`
      : '全站开启，线路自选';
  const parts = [`媒体加速：${line}。`];
  if (limitBytes !== undefined)
    parts.push(limitBytes === 0 ? '暂停香港中转。' : `每月额度改为 ${gbInput(limitBytes)} GB。`);
  if (usage) parts.push(`将本月已用从 ${traffic(usage.from)} 校准为 ${gbInput(usage.to)} GB，保留此后新增的流量。`);
  const limit = limitBytes ?? media.limitBytes;
  if ((usage || limitBytes !== undefined || method === 'relay') && limit > 0 && (usage?.to ?? media.usedBytes) >= limit)
    parts.push('中转额度已用完，将直连原站。');
  if (!limit && method === 'relay') parts.push('中转暂停期间将直连原站。');
  return parts.join('');
}

export default function MediaFields({
  media,
  values,
  onChange,
  busy,
  errors,
}: EditorFields & { media: MediaControl | null }) {
  const panel = useId();
  if (!media) return <AdminNote tone="warning">暂时无法读取媒体线路和流量，请刷新后再试。</AdminNote>;
  const { usedBytes, limitBytes } = media;
  const forced = values.force_media_acceleration === true;
  const editing = values.adjust_traffic === true;
  const exhausted = usedBytes >= limitBytes;
  const set = (patch: Values) => onChange({ ...values, ...patch });
  const pct = limitBytes ? Math.min(100, (usedBytes * 100) / limitBytes) : 0;
  return (
    <>
      <section aria-label="媒体加速" className="border-t border-outline-variant pt-4">
        <ToggleSwitch
          layout="row"
          label="强制使用媒体加速线路"
          description="开启后全站加速，关闭后恢复个人设置"
          checked={forced}
          disabled={busy}
          onChange={(on) => set({ force_media_acceleration: on })}
        />
        <Collapse open={forced}>
          <fieldset disabled={busy} className="min-w-0 pt-3">
            <legend className="sr-only">全站媒体加速线路</legend>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-body-m @sm/form:gap-x-6 @sm/form:px-2">
              {Object.entries(METHODS).map(([method, label]) => (
                <Radio
                  key={method}
                  name="forced-media-method"
                  value={method}
                  label={label}
                  disabled={busy}
                  checked={values.media_method === method}
                  onChange={() => set({ media_method: method })}
                />
              ))}
            </div>
          </fieldset>
        </Collapse>
      </section>
      <section aria-label="香港中转流量" className="space-y-3">
        <SectionHeading
          as="h3"
          actions={
            <Button
              size="xs"
              variant="tonal"
              aria-expanded={editing}
              aria-controls={panel}
              disabled={busy}
              trailingIcon={
                <MdExpandMore
                  className={`transition-[rotate] spring-fast-spatial ${editing ? 'rotate-180' : 'rotate-0'}`}
                />
              }
              onClick={() => set({ adjust_traffic: !editing, limit_gb: gbInput(limitBytes), used_gb: '' })}
            >
              {editing ? '取消调整' : '调整流量'}
            </Button>
          }
        >
          香港中转
        </SectionHeading>
        <div className="space-y-2 tabular-nums">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <SwapContent contentKey={`${usedBytes}/${limitBytes}`} distance={8}>
              <p className="text-body-m text-on-surface-variant">
                本月已用 <strong className="text-title-l text-on-surface">{traffic(usedBytes)}</strong>
                {limitBytes > 0 && ` / ${traffic(limitBytes)}`}
              </p>
            </SwapContent>
            {exhausted ? (
              <Badge tone="warning">{limitBytes === 0 ? '已暂停' : '额度已用完'}</Badge>
            ) : (
              <span className="text-label-l text-on-surface-variant">剩余 {traffic(limitBytes - usedBytes)}</span>
            )}
          </div>
          <ProgressBar value={pct} label="本月中转流量使用比例" tone={exhausted ? 'warning' : 'secondary'} />
          <p className="text-body-s text-on-surface-variant">
            上行与下行合计 · 北京时间 {formatMonthDay(media.untilMs)} 重置
          </p>
        </div>
        <Collapse open={editing} id={panel}>
          <FormGrid className="pt-1">
            <Input
              label="每月额度（GB）"
              inputMode="decimal"
              autoComplete="off"
              readOnly={busy}
              value={String(values.limit_gb ?? '')}
              onChange={(event) => set({ limit_gb: event.target.value })}
              error={errors.limit_gb}
              helper="设为 0 暂停中转"
            />
            <Input
              label="校准本月已用（GB）"
              inputMode="decimal"
              autoComplete="off"
              readOnly={busy}
              value={String(values.used_gb ?? '')}
              onChange={(event) => set({ used_gb: event.target.value })}
              error={errors.used_gb}
              helper="留空不修改，填 0 清零"
            />
          </FormGrid>
        </Collapse>
      </section>
    </>
  );
}

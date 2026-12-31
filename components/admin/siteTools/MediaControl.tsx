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
import {
  MEDIA_GB,
  mediaControlPatch,
  trafficFields,
  type TrafficMethod,
  type Values,
} from '@/lib/adminSiteTools/model';
import { formatMonthDay } from '@/lib/format';
import { MEDIA_METHOD_LABELS, type MediaControl, type MediaTraffic, type MediaTrafficPatch } from '@/lib/mediaControl';
import { isMediaMethod, REMOTE_RELAY_ORIGIN, REMOTE_RELAY_METHOD } from '@/lib/mediaRoute';
import { cn } from '@/lib/utils';
import { AdminNote, FormGrid } from '../AdminForm';
import type { EditorFields } from './common';

const METHODS = Object.entries({ ...MEDIA_METHOD_LABELS, user: '用户自选' }).filter(
  ([method]) => method === 'user' || isMediaMethod(method),
);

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
  const patch = mediaControlPatch(media, values);
  const { method } = patch;
  const policy = !values.force_media_acceleration
    ? '按个人设置'
    : method
      ? `全站使用${method === 'worker' ? ' ' : ''}${MEDIA_METHOD_LABELS[method]}`
      : '全站开启，线路自选';
  const parts = [`媒体加速：${policy}。`];
  function describeTraffic(line: TrafficMethod, meter: MediaTraffic | null | undefined, change?: MediaTrafficPatch) {
    const { limitBytes, usage } = change ?? {};
    if (method !== line && limitBytes === undefined && !usage) return;
    const label = MEDIA_METHOD_LABELS[line];
    if (!meter) {
      parts.push(`暂时无法读取${label}流量。`);
      return;
    }
    if (limitBytes !== undefined)
      parts.push(limitBytes === 0 ? `暂停${label}。` : `${label}每月额度改为 ${gbInput(limitBytes)} GB。`);
    if (usage)
      parts.push(`将${label}本月已用从 ${traffic(usage.from)} 校准为 ${gbInput(usage.to)} GB，保留此后新增的流量。`);
    const limit = limitBytes ?? meter.limitBytes;
    if (limit > 0 && (usage?.to ?? meter.usedBytes) >= limit) parts.push(`${label}额度已用完，将直连 Derpibooru。`);
    if (!limit && method === line) parts.push(`${label}暂停期间将直连 Derpibooru。`);
  }
  describeTraffic('relay', media, patch);
  describeTraffic(REMOTE_RELAY_METHOD, media.taiwan, patch.taiwan);
  return parts.join('');
}

export default function MediaFields({ media, ...editor }: EditorFields & { media: MediaControl | null }) {
  if (!media) return <AdminNote tone="warning">暂时无法读取媒体线路和流量，请刷新后再试。</AdminNote>;
  const { values, busy, onChange } = editor;
  const forced = values.force_media_acceleration === true;
  return (
    <>
      <section aria-label="媒体加速" className="border-t border-outline-variant pt-4">
        <ToggleSwitch
          layout="row"
          label="强制使用媒体加速线路"
          description="开启后全站加速，关闭后恢复个人设置"
          checked={forced}
          disabled={busy}
          onChange={(on) => onChange({ ...values, force_media_acceleration: on })}
        />
        <Collapse open={forced}>
          <fieldset disabled={busy} className="min-w-0 pt-3">
            <legend className="sr-only">全站媒体加速线路</legend>
            <div
              className={cn(
                'items-center gap-x-2 gap-y-1 text-body-m @sm/form:px-2',
                REMOTE_RELAY_ORIGIN ? 'grid grid-cols-2 @lg/form:grid-cols-4' : 'flex flex-wrap @sm/form:gap-x-6',
              )}
            >
              {METHODS.map(([method, label]) => (
                <Radio
                  key={method}
                  name="forced-media-method"
                  value={method}
                  label={label}
                  disabled={busy}
                  checked={values.media_method === method}
                  onChange={() => onChange({ ...values, media_method: method })}
                />
              ))}
            </div>
          </fieldset>
        </Collapse>
      </section>
      <TrafficFields {...editor} method="relay" meter={media} />
      {REMOTE_RELAY_ORIGIN && <TrafficFields {...editor} method={REMOTE_RELAY_METHOD} meter={media.taiwan} />}
    </>
  );
}

function TrafficFields({
  method,
  meter,
  values,
  onChange,
  busy,
  errors,
}: EditorFields & { method: TrafficMethod; meter?: MediaTraffic | null }) {
  const panel = useId();
  const label = MEDIA_METHOD_LABELS[method];
  if (!meter)
    return (
      <section aria-label={`${label}流量`}>
        <AdminNote tone="warning">暂时无法读取{label}流量，请刷新后再试。</AdminNote>
      </section>
    );
  const { usedBytes, limitBytes } = meter;
  const keys = trafficFields(method, meter);
  const editing = values[keys.adjust] === keys.token;
  const action = editing ? '取消调整' : '调整流量';
  const exhausted = usedBytes >= limitBytes;
  const set = (patch: Values) => onChange({ ...values, ...patch });
  const pct = limitBytes ? Math.min(100, (usedBytes * 100) / limitBytes) : 0;
  return (
    <section aria-label={`${label}流量`} className="space-y-3">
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
            onClick={() =>
              set({ [keys.adjust]: editing ? false : keys.token, [keys.limit]: gbInput(limitBytes), [keys.used]: '' })
            }
            aria-label={`${action}（${label}）`}
          >
            {action}
          </Button>
        }
      >
        {label}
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
        <ProgressBar value={pct} label={`本月${label}流量使用比例`} tone={exhausted ? 'warning' : 'secondary'} />
        <p className="text-body-s text-on-surface-variant">
          上行与下行合计 · 北京时间 {formatMonthDay(meter.untilMs)} 重置
        </p>
      </div>
      <Collapse open={editing} id={panel}>
        <FormGrid className="pt-1">
          <Input
            label="每月额度（GB）"
            aria-label={`${label}每月额度（GB）`}
            inputMode="decimal"
            autoComplete="off"
            readOnly={busy}
            value={String(values[keys.limit] ?? '')}
            onChange={(event) => set({ [keys.limit]: event.target.value })}
            error={errors[keys.limit]}
            helper="设为 0 暂停中转"
          />
          <Input
            label="校准本月已用（GB）"
            aria-label={`${label}校准本月已用（GB）`}
            inputMode="decimal"
            autoComplete="off"
            readOnly={busy}
            value={String(values[keys.used] ?? '')}
            onChange={(event) => set({ [keys.used]: event.target.value })}
            error={errors[keys.used]}
            helper="留空不修改，填 0 清零"
          />
        </FormGrid>
      </Collapse>
    </section>
  );
}

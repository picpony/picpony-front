'use client';

import { useId, useState } from 'react';
import { MdAutoAwesome, MdRestartAlt } from 'react-icons/md';
import Badge, { type BadgeTone } from '@/components/Badge';
import Button from '@/components/Button';
import Card from '@/components/Card';
import { useConfirm } from '@/components/ConfirmDialog';
import EmptyState from '@/components/EmptyState';
import { Input } from '@/components/Input';
import PaletteTileFace from '@/components/PaletteTileFace';
import Select, { type SelectOption } from '@/components/Select';
import { showToast } from '@/components/Toast';
import {
  PALETTES,
  applySeasonalThemeSnapshot,
  reconcileSeasonalThemes,
  usePaletteHues,
  useScheme,
} from '@/lib/appearance';
import * as adminApi from '@/lib/api/admin';
import { ApiError } from '@/lib/api/errors';
import { formatDateTime, formatExactCount } from '@/lib/format';
import { THEME_FACES } from '@/lib/generated/themeFaces';
import { sessionUser } from '@/lib/resources';
import type { SeasonalThemeAdmin, SeasonalThemeMode } from '@/lib/types/site';
import { AdminForm, AdminNote, FormGrid } from '../AdminForm';
import { figureText } from '../figures';
import { defineAdminQuery, useAdminQuery } from '../queries';
import type { AdminPanelProps } from '../registry';
import SectionHeader from '../SectionHeader';
import { useAdminMutation } from '../useAdminMutation';
import { ReadState, protectedPanel } from './common';

export const seasonalThemesQuery = defineAdminQuery('seasonal-themes', (token, signal) =>
  adminApi.adminGetSeasonalThemes(token, signal),
);

const DAY_MS = 86_400_000;
const MAX_RANGE_DAYS = 366;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

const MODE_OPTIONS: SelectOption<SeasonalThemeMode>[] = [
  { value: 'auto', label: '自动按节日时间' },
  { value: 'enabled', label: '手动启用（不自动切换用户）' },
  { value: 'disabled', label: '手动关闭（隐藏并恢复用户原主题）' },
];

const MODE_HELPER: Record<SeasonalThemeMode, string> = {
  auto: '在自动生效日期内展示该主题，并为全站用户与访客自动切换一次并记录原主题',
  enabled: '立即在设置页开放选择，但不会自动切换用户；如需全站切换请点击「全部生效」',
  disabled: '立即在设置页隐藏该主题，并将当前使用该主题的用户恢复至此前使用的主题',
};

interface Draft {
  mode: SeasonalThemeMode;
  startDate: string;
  endDate: string;
}

interface DraftErrors {
  startDate?: string;
  endDate?: string;
}

function draftOf(theme: SeasonalThemeAdmin): Draft {
  return {
    mode: theme.mode,
    startDate: theme.start_date ?? '',
    endDate: theme.end_date ?? '',
  };
}

/** Parse a strict `YYYY-MM-DD` calendar date to UTC midnight ms, rejecting rolled dates like Feb 30. */
function parseIsoDateMs(value: string): number | null {
  const match = ISO_DATE.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const ms = Date.UTC(year, month - 1, day);
  const date = new Date(ms);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return ms;
}

function validateDraft(draft: Draft): DraftErrors {
  const start = draft.startDate.trim();
  const end = draft.endDate.trim();
  if (!start && !end) return {};
  const errors: DraftErrors = {};
  if (!start) errors.startDate = '请同时填写开始日期与结束日期';
  if (!end) errors.endDate = '请同时填写开始日期与结束日期';
  if (errors.startDate || errors.endDate) return errors;

  const startMs = parseIsoDateMs(start);
  const endMs = parseIsoDateMs(end);
  if (startMs === null) errors.startDate = '请输入有效的日期（YYYY-MM-DD）';
  if (endMs === null) errors.endDate = '请输入有效的日期（YYYY-MM-DD）';
  if (startMs === null || endMs === null) return errors;

  if (endMs < startMs) {
    errors.endDate = '结束日期不能早于开始日期';
    return errors;
  }
  if ((endMs - startMs) / DAY_MS > MAX_RANGE_DAYS) {
    errors.endDate = `日期跨度不能超过 ${MAX_RANGE_DAYS} 天`;
  }
  return errors;
}

function statusBadgeOf(theme: SeasonalThemeAdmin): { tone: BadgeTone; label: string } {
  if (theme.mode === 'disabled') return { tone: 'warning', label: '已手动关闭' };
  if (theme.active && theme.mode === 'enabled') return { tone: 'primary', label: '生效中 · 手动启用' };
  if (theme.active) return { tone: 'success', label: '生效中 · 自动' };
  return { tone: 'neutral', label: '未生效 · 等待自动启用' };
}

function defaultOffsetText(theme: SeasonalThemeAdmin): string {
  if (theme.default_days_before === theme.default_days_after) {
    return `默认前后 ${theme.default_days_before} 天`;
  }
  return `默认前 ${theme.default_days_before} 天至后 ${theme.default_days_after} 天`;
}

function willDraftBeActive(theme: SeasonalThemeAdmin, draft: Draft, serverDate: string): boolean {
  if (draft.mode === 'enabled') return true;
  if (draft.mode === 'disabled') return false;
  const start = draft.startDate.trim() || theme.default_start_date;
  const end = draft.endDate.trim() || theme.default_end_date;
  return serverDate >= start && serverDate <= end;
}

/** Kept outside components so React Compiler compiles handlers without `try/catch` bailouts. */
async function withConflictRefresh<T>(request: () => Promise<T>, onConflict: () => void): Promise<T> {
  try {
    return await request();
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) onConflict();
    throw error;
  }
}

function SeasonalThemePreview({ id }: { id: string }) {
  const scheme = useScheme();
  const hues = usePaletteHues();
  const entry = PALETTES.find((palette) => palette.id === id);
  if (!entry) return null;
  const face = THEME_FACES[entry.id][scheme];
  return (
    <span
      aria-hidden="true"
      className="forced-boundary forced-color-adjust-auto relative isolate block h-16 w-28 shrink-0 overflow-hidden rounded-sm"
    >
      <PaletteTileFace
        tone={entry[scheme]}
        face={face}
        hues={hues}
        size="featured"
        season={'limited' in entry ? entry.id : undefined}
      />
    </span>
  );
}

function SeasonalThemeCard({
  token,
  theme,
  serverDate,
  onSynced,
}: {
  token: string;
  theme: SeasonalThemeAdmin;
  serverDate: string;
  onSynced: (updated: SeasonalThemeAdmin) => void;
}) {
  const headingId = useId();
  const [draftState, setDraftState] = useState<{ values: Draft; revision: number } | null>(null);
  const [errors, setErrors] = useState<DraftErrors>({});
  const saveMutation = useAdminMutation(token);
  const applyMutation = useAdminMutation(token);
  const { confirmThen, confirmDialog } = useConfirm();

  const base = draftOf(theme);
  const draft = draftState && draftState.revision === theme.revision ? draftState.values : base;
  const busy = saveMutation.busy || applyMutation.busy;
  const isDirty =
    draft.mode !== base.mode || draft.startDate.trim() !== base.startDate || draft.endDate.trim() !== base.endDate;
  const hasCustomDates = Boolean(draft.startDate.trim() || draft.endDate.trim());
  const status = statusBadgeOf(theme);
  const offsetLabel = defaultOffsetText(theme);

  const updateDraft = (patch: Partial<Draft>) => {
    setDraftState({ values: { ...draft, ...patch }, revision: theme.revision });
    setErrors({});
  };

  const handleSave = () => {
    if (busy || !isDirty) return;
    const nextErrors = validateDraft(draft);
    if (nextErrors.startDate || nextErrors.endDate) {
      setErrors(nextErrors);
      return;
    }
    setErrors({});
    const start = draft.startDate.trim() || null;
    const end = draft.endDate.trim() || null;
    const body = {
      mode: draft.mode,
      start_date: start,
      end_date: end,
      expected_revision: theme.revision,
    };
    const commit = () =>
      void saveMutation.run(
        () =>
          withConflictRefresh(
            () => adminApi.adminUpdateSeasonalTheme(token, theme.id, body),
            () => seasonalThemesQuery.invalidate(token),
          ),
        (result) => {
          setDraftState(null);
          if (result.restored_users_count > 0) {
            showToast(`已保存设置，已恢复 ${formatExactCount(result.restored_users_count)} 位用户的原主题`, 'success');
          } else {
            showToast('已保存设置', 'success');
          }
        },
        '节日主题设置保存失败',
        { onCommitted: (result) => onSynced(result.theme) },
      );

    const willActive = willDraftBeActive(theme, draft, serverDate);
    if (!willActive && (theme.active || theme.active_users_count > 0 || draft.mode === 'disabled')) {
      const targetState = draft.mode === 'disabled' ? '手动关闭' : '当前未生效';
      confirmThen(
        draft.mode === 'disabled' ? '确认关闭节日主题' : '确认保存节日主题设置',
        `确定要将此节日主题 ${theme.label} 设为${targetState}状态吗？保存后该主题将在设置页隐藏，当前使用此主题的用户（${figureText(theme.active_users_count)} 人）将恢复至此前使用的主题。`,
        commit,
        { tone: 'filled' },
      );
      return;
    }
    commit();
  };

  const handleApplyAll = () => {
    if (busy || !theme.active) return;
    confirmThen(
      '确认全部生效',
      `确定要将所有用户的主题切换为 ${theme.label} 吗？系统会记录每位用户当前使用的非限定主题，以便该主题关闭或过期后自动恢复；已在使用该主题的用户原主题记录不会被覆盖。`,
      () =>
        void applyMutation.run(
          () =>
            withConflictRefresh(
              () => adminApi.adminApplySeasonalThemeAll(token, theme.id, theme.revision),
              () => seasonalThemesQuery.invalidate(token),
            ),
          (result) => {
            if (result.already_applied) {
              showToast('已全部生效', 'success');
            } else {
              showToast(`已全部生效，共切换 ${formatExactCount(result.applied_users_count)} 位用户`, 'success');
            }
          },
          '全部生效执行失败',
          { onCommitted: (result) => onSynced(result.theme) },
        ),
      { tone: 'filled' },
    );
  };

  return (
    <>
      <Card variant="elevated" padding="lg" className="@container/theme max-w-2xl space-y-5">
        <div className="flex flex-col gap-3 @md/theme:flex-row @md/theme:items-center @md/theme:gap-4">
          <SeasonalThemePreview id={theme.id} />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 id={headingId} className="text-title-m text-on-surface">
                {theme.label}
              </h3>
              <Badge size="sm" tone={status.tone}>
                {status.label}
              </Badge>
            </div>
            <p className="text-body-s text-on-surface-variant tabular-nums">
              {theme.holiday_name}：{theme.holiday_date}，{offsetLabel}：{theme.default_start_date} 至{' '}
              {theme.default_end_date}
            </p>
            <p className="text-body-s text-on-surface-variant tabular-nums">
              当前自动窗口（{theme.start_date && theme.end_date ? '自定义' : '默认'}）：{theme.effective_start} 至{' '}
              {theme.effective_end}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2 @lg/theme:grid-cols-3">
          <div className="forced-boundary rounded-sm bg-surface-container-high px-3 py-2.5">
            <p className="text-label-s text-on-surface-variant">当前使用人数</p>
            <p className="mt-1 text-title-s-emphasized text-on-surface tabular-nums">
              {figureText(theme.active_users_count)} 人
            </p>
          </div>
          <div className="forced-boundary rounded-sm bg-surface-container-high px-3 py-2.5">
            <p className="text-label-s text-on-surface-variant">上次全部生效</p>
            <p className="mt-1 text-label-m text-on-surface tabular-nums">
              {theme.last_applied_at ? formatDateTime(theme.last_applied_at) : '尚未执行'}
            </p>
            {theme.last_applied_at && (
              <p className="mt-0.5 text-label-s text-on-surface-variant tabular-nums">
                切换 {figureText(theme.last_applied_count)} 人
              </p>
            )}
          </div>
          <div className="forced-boundary rounded-sm bg-surface-container-high px-3 py-2.5">
            <p className="text-label-s text-on-surface-variant">上次恢复原主题</p>
            <p className="mt-1 text-label-m text-on-surface tabular-nums">
              {theme.last_restored_at ? formatDateTime(theme.last_restored_at) : '尚未执行'}
            </p>
            {theme.last_restored_at && (
              <p className="mt-0.5 text-label-s text-on-surface-variant tabular-nums">
                恢复 {figureText(theme.last_restored_count)} 人
              </p>
            )}
          </div>
        </div>

        <AdminForm onSubmit={handleSave} aria-labelledby={headingId} className="max-w-full">
          <Select
            label="启用模式"
            fieldWidth="medium"
            helper={MODE_HELPER[draft.mode]}
            value={draft.mode}
            options={MODE_OPTIONS}
            disabled={busy}
            onChange={(mode) => updateDraft({ mode: mode as SeasonalThemeMode })}
          />

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-label-l text-on-surface">自定义自动生效日期</p>
              <Button
                type="button"
                variant="text"
                size="xs"
                icon={<MdRestartAlt />}
                disabled={busy || !hasCustomDates}
                onClick={() => updateDraft({ startDate: '', endDate: '' })}
              >
                {theme.default_days_before === theme.default_days_after
                  ? `恢复默认（前后 ${theme.default_days_before} 天）`
                  : '恢复默认日期'}
              </Button>
            </div>
            <FormGrid>
              <Input
                type="date"
                label="开始日期"
                value={draft.startDate}
                onChange={(event) => updateDraft({ startDate: event.target.value })}
                readOnly={busy}
                error={errors.startDate}
                helper={draft.startDate ? undefined : `留空使用默认：${theme.default_start_date}`}
              />
              <Input
                type="date"
                label="结束日期"
                value={draft.endDate}
                onChange={(event) => updateDraft({ endDate: event.target.value })}
                readOnly={busy}
                error={errors.endDate}
                helper={draft.endDate ? undefined : `留空使用默认：${theme.default_end_date}`}
              />
            </FormGrid>
            {draft.mode !== 'auto' && (
              <p className="text-body-s text-on-surface-variant">
                自定义日期仅在「自动按节日时间」模式下生效，当前模式下保存仍会保留所填日期。
              </p>
            )}
          </div>

          <div className="flex flex-col gap-3 border-t border-outline-variant pt-4 @lg/form:flex-row @lg/form:items-center">
            <p className="min-w-0 @lg/form:flex-1 text-body-s text-on-surface-variant">
              {!theme.active
                ? '主题当前未生效，需先启用并保存后方可执行「全部生效」。'
                : isDirty
                  ? '有未保存的设置更改；「全部生效」将按当前已生效状态执行。'
                  : '「全部生效」会立即为全站用户与在线访客切换一次该主题。'}
            </p>
            <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
              <Button
                type="button"
                variant="tonal"
                icon={<MdAutoAwesome />}
                disabled={!theme.active || busy}
                loading={applyMutation.busy}
                onClick={handleApplyAll}
              >
                全部生效
              </Button>
              <Button type="submit" variant="filled" disabled={!isDirty || busy} loading={saveMutation.busy}>
                保存设置
              </Button>
            </div>
          </div>
        </AdminForm>
      </Card>
      {confirmDialog}
    </>
  );
}

/**
 * 节日主题管理 — controls seasonal limited-edition theme visibility, automatic Beijing-time
 * windows (`mode = 'auto'`), manual open/close, and independent bulk application (`全部生效`).
 * On every write, updates the local seasonal snapshot and runs `reconcileSeasonalThemes()` so
 * the administrator's own live tab reflects visibility and palette restoration immediately.
 */
function SeasonalThemesTab({ token }: AdminPanelProps) {
  const read = useAdminQuery(seasonalThemesQuery, token);
  const data = read.data;

  const handleSynced = (updated: SeasonalThemeAdmin) => {
    applySeasonalThemeSnapshot(updated);
    reconcileSeasonalThemes();
    seasonalThemesQuery.invalidate(token);
    sessionUser.invalidate();
  };

  return (
    <div className="space-y-6">
      <SectionHeader
        refreshLabel="刷新设置"
        section="seasonal-themes"
        subtitle={data?.server_date ? `北京时间：${data.server_date}` : undefined}
        onRefresh={read.refresh}
        isLoading={read.refreshing}
      />
      <AdminNote>
        自动生效日期以各主题标注的北京时间为准。自动生效时会为全站用户与访客切换主题并记录原主题。手动启用仅开放选择，点击「全部生效」可推送给所有人。关闭或过期后，系统会隐藏主题并恢复原主题。
      </AdminNote>
      <ReadState
        title="节日主题加载失败"
        loading={read.loading}
        error={read.error}
        retry={read.retryable ? read.refresh : undefined}
      >
        {data &&
          (data.themes.length === 0 ? (
            <EmptyState size="pane" title="暂无节日主题" />
          ) : (
            <div className="space-y-4">
              {data.themes.map((theme) => (
                <SeasonalThemeCard
                  key={theme.id}
                  token={token}
                  theme={theme}
                  serverDate={data.server_date}
                  onSynced={handleSynced}
                />
              ))}
            </div>
          ))}
      </ReadState>
    </div>
  );
}

export default protectedPanel(SeasonalThemesTab);

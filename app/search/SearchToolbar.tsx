'use client';

import { useId, useRef, useState, type ReactNode } from 'react';
import { MdArrowDownward, MdExpandMore } from 'react-icons/md';
import Button from '@/components/Button';
import Card from '@/components/Card';
import Chip from '@/components/Chip';
import Collapse from '@/components/Collapse';
import { Input } from '@/components/Input';
import Select from '@/components/Select';
import {
  NO_SEARCH_FILTERS,
  countSearchFilters,
  type AspectFilter,
  type FilterComparison,
  type MediaFilter,
  type SearchFilters,
  type SinceFilter,
} from '@/lib/searchQuery';
import { useChipRemovalFocus } from '@/lib/useChipRemovalFocus';
import { useScrollFade } from '@/lib/useScrollFade';

/**
 * Every option is a real Philomena sort field (热度 was not, and returned the newest pictures).
 * 相关性 is `_score`, offered only while the query gives something to rank by — for a plain tag
 * query every match scores the same (C9).
 */
const SORT_OPTIONS = [
  { value: 'created_at', label: '上传时间' },
  { value: 'updated_at', label: '更新时间' },
  { value: 'score', label: '评分高低' },
  { value: '_score', label: '相关性' },
  { value: 'wilson_score', label: 'Wilson 评分' },
  { value: 'width', label: '像素宽' },
  { value: 'height', label: '像素高' },
  { value: 'size', label: '文件大小' },
  { value: 'random', label: '随机' },
];

const COMPARISON_OPTIONS: { value: FilterComparison; label: string }[] = [
  { value: 'gte', label: '至少' },
  { value: 'lt', label: '低于' },
];

type FilterLabel = { label: string; shortLabel?: string };
export const ASPECT_LABELS: Record<AspectFilter, FilterLabel> = {
  portrait: { label: '竖图' },
  square: { label: '正方形' },
  landscape: { label: '横图' },
  ultrawide: { label: '超宽屏壁纸', shortLabel: '超宽' },
};
export const MEDIA_LABELS: Record<MediaFilter, Required<FilterLabel>> = {
  animated: { label: '动态内容', shortLabel: '动态' },
  still: { label: '静态图片', shortLabel: '静态' },
  video: { label: '仅限视频', shortLabel: '视频' },
};
export const SINCE_LABELS: Record<SinceFilter, string> = {
  day: '过去 24 小时',
  week: '过去 1 周',
  month: '过去 1 个月',
  year: '过去 1 年',
};

const SINCE_SHORT: Record<SinceFilter, string> = {
  day: '近1天',
  week: '近1周',
  month: '近1月',
  year: '近1年',
};

/** One active condition as the words a chip says. */
export function filterChipLabels(filters: SearchFilters): { key: keyof SearchFilters; label: string }[] {
  const out: { key: keyof SearchFilters; label: string }[] = [];
  const sign = (op: FilterComparison) => (op === 'gte' ? '≥' : '<');
  if (filters.upvotes)
    out.push({
      key: 'upvotes',
      label: `点赞数 ${sign(filters.upvotes.op)} ${filters.upvotes.value}`,
    });
  if (filters.score) out.push({ key: 'score', label: `净得分 ${sign(filters.score.op)} ${filters.score.value}` });
  if (filters.aspect) out.push({ key: 'aspect', label: ASPECT_LABELS[filters.aspect].label });
  if (filters.media) out.push({ key: 'media', label: MEDIA_LABELS[filters.media].label });
  if (filters.since) out.push({ key: 'since', label: SINCE_LABELS[filters.since] });
  return out;
}

/** The panel's editable form of a condition set: numbers as typed text, choices as keys. */
interface Draft {
  upvotesOp: FilterComparison;
  upvotes: string;
  scoreOp: FilterComparison;
  score: string;
  aspect: AspectFilter | '';
  media: MediaFilter | '';
  since: SinceFilter | '';
}

function draftOf(filters: SearchFilters): Draft {
  return {
    upvotesOp: filters.upvotes?.op ?? 'gte',
    upvotes: filters.upvotes ? String(filters.upvotes.value) : '',
    scoreOp: filters.score?.op ?? 'gte',
    score: filters.score ? String(filters.score.value) : '',
    aspect: filters.aspect ?? '',
    media: filters.media ?? '',
    since: filters.since ?? '',
  };
}

function filtersOf(draft: Draft): SearchFilters {
  const count = (text: string, op: FilterComparison) => (/^-?\d{1,9}$/.test(text) ? { op, value: Number(text) } : null);
  return {
    upvotes: count(draft.upvotes, draft.upvotesOp),
    score: count(draft.score, draft.scoreOp),
    aspect: draft.aspect || null,
    media: draft.media || null,
    since: draft.since || null,
  };
}

const filtersKey = (filters: SearchFilters) => JSON.stringify(filters);

interface SearchToolbarProps {
  shortcutButton: ReactNode;
  sortBy: string;
  sortDir: 'asc' | 'desc';
  defaultSort: string;
  /** Whether 相关性 can mean anything for this query. */
  canRank: boolean;
  onSort: (sort: string) => void;
  onDirection: (direction: 'asc' | 'desc') => void;
  onResetSort: () => void;
  /** The conditions the committed query holds. */
  filters: SearchFilters;
  /**
   * New conditions: from the panel (applied to what is in the field) or from a chip / 清除筛选
   * (applied to the search on screen).
   */
  onApplyFilters: (filters: SearchFilters, from: 'panel' | 'chip') => void;
}

/**
 * Sort, direction and the advanced conditions — **between the field and the results**, where
 * every search app keeps them: under fifty pictures and the pager they were found only by
 * scrolling past everything they reorder. They stay whatever the search came back with, empty
 * and failed included, since the condition that emptied a list is the one to loosen.
 *
 * The conditions are the query's (`parseSearchFilters`): the panel opens on what the query
 * holds, 应用并搜索 writes them back in place, and each active one is also a chip that removes it.
 */
export default function SearchToolbar({
  shortcutButton,
  sortBy,
  sortDir,
  defaultSort,
  canRank,
  onSort,
  onDirection,
  onResetSort,
  filters,
  onApplyFilters,
}: SearchToolbarProps) {
  const advancedId = useId();
  const [showAdvanced, setShowAdvanced] = useState(false);
  /* The draft follows the committed query — during render, so the panel never shows a frame of
     the previous search's conditions. Edits stay local until 应用并搜索. */
  const committedKey = filtersKey(filters);
  const [draftFor, setDraftFor] = useState(committedKey);
  const [draft, setDraft] = useState<Draft>(() => draftOf(filters));
  if (draftFor !== committedKey) {
    setDraftFor(committedKey);
    setDraft(draftOf(filters));
  }
  const edit = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }));

  const chips = filterChipLabels(filters);
  const advancedRef = useRef<HTMLButtonElement>(null);
  const removalFocus = useChipRemovalFocus(() => advancedRef.current?.focus());
  const chipRowRef = useRef<HTMLDivElement>(null);
  useScrollFade(chipRowRef, chips.length > 0, 'removable');
  const pending = filtersOf(draft);
  const invalidCount = Boolean(countProblem(draft.upvotes) || countProblem(draft.score));
  const draftChanged = !invalidCount && filtersKey(pending) !== committedKey;
  const draftEmpty =
    !invalidCount && countSearchFilters(pending) === 0 && draft.scoreOp === 'gte' && draft.upvotesOp === 'gte';

  const sortOptions = canRank ? SORT_OPTIONS : SORT_OPTIONS.filter((option) => option.value !== '_score');

  return (
    <div className="@container">
      <div className="flex flex-wrap items-center justify-center gap-2 @max-[19rem]:justify-start">
        <div className="flex min-w-0 max-w-full items-center gap-2">
          <Select
            value={sortBy}
            onChange={onSort}
            size="sm"
            shape="pill"
            aria-label="排序方式"
            options={sortOptions}
            className="compact:px-3"
          />
          {sortBy !== 'random' && (
            <Button
              variant="surface"
              responsiveLabel
              onClick={() => onDirection(sortDir === 'desc' ? 'asc' : 'desc')}
              aria-label={sortDir === 'desc' ? '当前降序，切换为升序' : '当前升序，切换为降序'}
              icon={
                <MdArrowDownward
                  className={`transition-transform spring-fast-spatial ${sortDir === 'asc' ? 'rotate-180' : ''}`}
                />
              }
            >
              {sortDir === 'desc' ? '降序' : '升序'}
            </Button>
          )}
        </div>
        <div className="flex max-w-full flex-wrap items-center justify-center gap-2">
          {/* This discloses a panel; it does not select a filter value. */}
          <Button
            ref={advancedRef}
            variant={showAdvanced ? 'tonal' : 'surface'}
            className="compact:px-2"
            onClick={() => setShowAdvanced((open) => !open)}
            aria-expanded={showAdvanced}
            aria-controls={advancedId}
            trailingIcon={
              <MdExpandMore
                className={`transition-transform spring-fast-spatial ${showAdvanced ? 'rotate-180' : 'rotate-0'}`}
              />
            }
          >
            高级筛选
          </Button>
          {shortcutButton}
          {(sortBy !== defaultSort || sortDir !== 'desc') && (
            <Button variant="surface" onClick={onResetSort}>
              重置排序
            </Button>
          )}
        </div>
      </div>

      {/* Reserve one animated row when filters arrive or the last chip goes away. */}
      <Collapse open={chips.length > 0}>
        <div className="flex min-w-0 items-center gap-2 pt-1">
          <div
            ref={chipRowRef}
            {...removalFocus}
            role="list"
            aria-label="已应用的筛选条件"
            className="m3-filter-chips scrollbar-hide flex min-h-12 min-w-0 flex-1 items-center gap-2 overflow-x-auto"
          >
            {chips.map((chip) => (
              <span
                role="listitem"
                key={chip.key}
                className="shrink-0"
                onFocus={(event) => {
                  const row = chipRowRef.current;
                  const target = event.currentTarget;
                  if (!row) return;
                  const bounds = row.getBoundingClientRect(),
                    item = target.getBoundingClientRect();
                  if (item.left < bounds.left) row.scrollLeft += item.left - bounds.left;
                  else if (item.right > bounds.right) row.scrollLeft += item.right - bounds.right;
                }}
              >
                <Chip
                  variant="input"
                  className="tabular-nums"
                  onRemove={() => onApplyFilters({ ...filters, [chip.key]: null }, 'chip')}
                  removeLabel={`移除 ${chip.label}`}
                >
                  {chip.label}
                </Chip>
              </span>
            ))}
          </div>
          <span
            data-filter-total=""
            aria-hidden="true"
            className="hidden shrink-0 text-label-m text-on-surface-variant tabular-nums"
          >
            共 {chips.length} 项
          </span>
        </div>
      </Collapse>

      {/* The form expands from the toolbar's own surface; everything under it re-places to
          follow its edge on the layout spring (`Collapse`). */}
      <Collapse id={advancedId} role="region" aria-label="高级筛选条件" open={showAdvanced}>
        <Card
          variant="elevated"
          padding="none"
          className="m3-search-filters mx-auto mt-3 max-w-2xl px-3 py-4 @xs:px-4 @xl:p-5"
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!invalidCount) onApplyFilters(pending, 'panel');
            }}
          >
            <div className="grid grid-cols-1 gap-3 @[35rem]:grid-cols-2 @[35rem]:gap-4 @2xl:gap-6">
              <CountCondition
                label="点赞数"
                op={draft.upvotesOp}
                value={draft.upvotes}
                allowNegative={false}
                placeholder="例如 100"
                onOp={(upvotesOp) => edit({ upvotesOp })}
                onValue={(upvotes) => edit({ upvotes })}
              />
              <CountCondition
                label="净得分"
                op={draft.scoreOp}
                value={draft.score}
                allowNegative
                placeholder="例如 50"
                onOp={(scoreOp) => edit({ scoreOp })}
                onValue={(score) => edit({ score })}
              />
            </div>
            <div className="mt-4 grid grid-cols-3 gap-2 @xs:gap-3">
              <Select
                size="sm"
                label="宽高比"
                value={draft.aspect}
                onChange={(aspect) => edit({ aspect: aspect as Draft['aspect'] })}
                options={[
                  { value: '', label: '不限比例', shortLabel: '不限' },
                  ...(Object.keys(ASPECT_LABELS) as AspectFilter[]).map((value) => ({
                    value,
                    ...ASPECT_LABELS[value],
                  })),
                ]}
              />
              <Select
                size="sm"
                label="媒体类型"
                value={draft.media}
                onChange={(media) => edit({ media: media as Draft['media'] })}
                options={[
                  { value: '', label: '全部' },
                  ...(Object.keys(MEDIA_LABELS) as MediaFilter[]).map((value) => ({
                    value,
                    label: MEDIA_LABELS[value].shortLabel,
                  })),
                ]}
              />
              <Select
                size="sm"
                label="上传时间"
                value={draft.since}
                onChange={(since) => edit({ since: since as Draft['since'] })}
                options={[
                  { value: '', label: '不限时间', shortLabel: '不限' },
                  ...(Object.keys(SINCE_LABELS) as SinceFilter[]).map((value) => ({
                    value,
                    label: SINCE_LABELS[value],
                    shortLabel: SINCE_SHORT[value],
                  })),
                ]}
              />
            </div>
            <div className="mt-4 flex items-center justify-between gap-3">
              <Button
                type="button"
                variant="text"
                disabled={draftEmpty && countSearchFilters(filters) === 0}
                onClick={() => {
                  setDraft(draftOf(NO_SEARCH_FILTERS));
                  if (countSearchFilters(filters) > 0) onApplyFilters(NO_SEARCH_FILTERS, 'chip');
                }}
              >
                清除筛选
              </Button>
              <Button type="submit" variant="filled" disabled={!draftChanged}>
                应用并搜索
              </Button>
            </div>
          </form>
        </Card>
      </Collapse>
    </div>
  );
}

function countProblem(value: string) {
  if (value === '-') return '请补全负数';
  return value.replace(/^-/, '').length > 9 ? '最多输入 9 位数字' : undefined;
}

function CountCondition({
  label,
  op,
  value,
  allowNegative,
  placeholder,
  onOp,
  onValue,
}: {
  label: string;
  op: FilterComparison;
  value: string;
  allowNegative: boolean;
  placeholder: string;
  onOp: (op: FilterComparison) => void;
  onValue: (value: string) => void;
}) {
  const id = useId();
  const [editing, setEditing] = useState(false);
  const problem = editing && value === '-' ? undefined : countProblem(value);
  return (
    <div role="group" aria-labelledby={`${id}-label`} className="flex min-w-0 items-start gap-3">
      <label id={`${id}-label`} htmlFor={id} className="flex h-10 shrink-0 items-center text-label-l text-on-surface">
        {label}
      </label>
      <div className="m3-field-pair" data-filter-set={value ? '' : undefined}>
        <Select
          size="sm"
          placeholder=""
          aria-label={`${label}比较方式`}
          value={op}
          onChange={onOp}
          options={COMPARISON_OPTIONS}
        />
        <Input
          size="sm"
          id={id}
          aria-label={`${label}数值`}
          type="text"
          /* Several phone number pads have no minus key. */
          inputMode={allowNegative ? 'text' : 'numeric'}
          onFocus={() => setEditing(true)}
          onBlur={() => setEditing(false)}
          error={problem}
          value={value}
          onChange={(event) => {
            const digits = event.target.value
              .normalize('NFKC')
              .replace(/−/g, '-')
              .replace(allowNegative ? /[^\d-]/g : /\D/g, '');
            onValue(allowNegative ? digits.replace(/(?!^)-/g, '') : digits);
          }}
          placeholder={placeholder}
          autoComplete="off"
        />
      </div>
    </div>
  );
}

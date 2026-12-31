import type { BatchDiff, BatchItem, BatchPatch, BatchState } from '@/lib/api/admin';
import { CATEGORY_FILTERS, type GlossaryTag } from './model';

export const MAX_SELECTION = 500;
export const MAX_DELETIONS = 200;
export type Selection = BatchState;
export const FLAGS = [
  { key: 'original_translation', label: '原创翻译' },
  { key: 'restricted', label: '限制级' },
  { key: 'sensitive', label: '敏感标签' },
] as const;
export type Flag = (typeof FLAGS)[number]['key'];
export function snapshot(row: GlossaryTag): Selection {
  return {
    id: row.id,
    en: row.en,
    revision: row.revision,
    category: row.category,
    original_translation: !!row.original_translation,
    restricted: row.restricted,
    sensitive: !!row.sensitive,
  };
}
export function changeSelection(current: ReadonlyMap<number, Selection>, rows: GlossaryTag[], checked: boolean) {
  const next = new Map(current);
  for (const row of rows) {
    if (!checked) next.delete(row.id);
    else if (!next.has(row.id)) next.set(row.id, snapshot(row));
  }
  return next.size > MAX_SELECTION ? null : next;
}
export function toItem(row: Selection, patch?: BatchPatch): BatchItem {
  return { id: row.id, expected_revision: row.revision, ...(patch ? { patch } : {}) };
}
export function blocked(diff: BatchDiff) {
  return diff.status === 'conflict' || diff.status === 'missing' || diff.status === 'denied';
}
export function describe(diff: BatchDiff) {
  if (diff.status === 'conflict') return '词条已更新，请重新选择';
  if (diff.status === 'missing') return '词条已被删除';
  if (diff.status === 'denied') return '仅管理员可删除敏感标签';
  if (diff.status === 'unchanged') return '无需修改';
  const { before, after } = diff;
  if (!before || !after) return '永久删除';
  const label = (value: string) => CATEGORY_FILTERS.find((option) => option.value === value)?.label ?? value;
  const changes: string[] = [];
  if (before.category !== after.category) changes.push(label(before.category) + ' → ' + label(after.category));
  for (const { key, label } of FLAGS)
    if (before[key] !== after[key]) changes.push((after[key] ? '标记' : '取消') + label);
  return changes.join(' · ');
}

/** Suggestions never delete. A group with incomplete membership or a
 * manually selected keeper is left entirely to the operator. */
export function redundantTags(rows: GlossaryTag[], selected: ReadonlyMap<number, Selection>) {
  const groups = new Map<string, GlossaryTag[]>();
  for (const row of rows) {
    if (!row.duplicate_key) continue;
    const members = groups.get(row.duplicate_key) ?? [];
    members.push(row);
    groups.set(row.duplicate_key, members);
  }
  const translated = (row: GlossaryTag) => !['', '未翻译', 'untranslated'].includes(row.cn.trim().toLowerCase());
  const candidates: GlossaryTag[] = [];
  for (const [key, members] of groups) {
    if (
      members.length < 2 ||
      members.some((row) => row.duplicate_size !== members.length || row.en.trim().toLowerCase() !== key)
    )
      continue;
    const [keeper, ...others] = members.sort(
      (a, b) => Number(translated(b)) - Number(translated(a)) || b.search_count - a.search_count || a.id - b.id,
    );
    if (!keeper || selected.has(keeper.id)) continue;
    for (const row of others) {
      if (
        translated(row) ||
        row.aliases.length ||
        row.description.trim() ||
        row.sensitive ||
        row.original_translation ||
        row.restricted ||
        row.category !== keeper.category ||
        row.sensitive !== keeper.sensitive ||
        row.restricted !== keeper.restricted ||
        row.original_translation !== keeper.original_translation ||
        selected.has(row.id)
      )
        continue;
      candidates.push(row);
    }
  }
  return candidates;
}

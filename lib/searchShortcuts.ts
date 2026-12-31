import { MAX_TAG_GROUPS, tagTerm, type TagGroup } from './api/tagGroups';
import { normalizeSearchText, splitQueryTerms } from './searchQuery';
import { normalizeTag } from './tagInput';

export const MAX_QUICK_TAGS = 50;
export const MAX_QUICK_TAG_LENGTH = 256;

export function groupIds(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return [...new Set<number>(value.filter((id) => Number.isSafeInteger(id) && id > 0))].slice(0, MAX_TAG_GROUPS);
}

export function quickTags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const tags = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string' || /[,，、\n\0]/.test(item)) continue;
    const tag = normalizeTag(item);
    if (tag && tag.length <= MAX_QUICK_TAG_LENGTH) tags.add(tag);
    if (tags.size === MAX_QUICK_TAGS) break;
  }
  return [...tags];
}

/** Group positions are counts of preceding labels, not copies of their names or contents. */
export function shortcutOrder(
  tags: readonly string[],
  pinned: readonly number[],
  offsets: Record<number, number> = {},
) {
  const order: string[] = [];
  let i = 0;
  for (const id of pinned) {
    const count = offsets[id] ?? 0;
    while (i < tags.length && i < count) order.push(`tag:${tags[i++]}`);
    order.push(`group:${id}`);
  }
  return order.concat(tags.slice(i).map((tag) => `tag:${tag}`));
}

/** A filtered drag replaces only its own slots, including when some pinned groups have not loaded. */
export function reorderShortcuts(order: readonly string[], keys: readonly string[]): string[] {
  const live = new Set(order);
  const visible = new Set(keys.filter((key) => live.has(key)));
  const next = [...visible];
  let i = 0;
  return order.map((key) => (visible.has(key) ? next[i++] : key));
}

/** Project a trusted mixed sequence back onto both legacy lists and the small placement map. */
export function splitShortcutOrder(order: readonly string[]) {
  const pinned: number[] = [];
  const tags: string[] = [];
  const groupOffsets: Record<number, number> = {};
  for (const key of order) {
    if (key.startsWith('tag:')) tags.push(key.slice(4));
    else {
      const id = Number(key.slice(6));
      pinned.push(id);
      if (tags.length) groupOffsets[id] = tags.length;
    }
  }
  return { tags, pinned, groupOffsets };
}

/** Only ids are preferences. Edits, imports and deletions come from the live account list. */
export function orderedGroups(groups: readonly TagGroup[], order: readonly number[], pinnedOnly = false): TagGroup[] {
  const remaining = new Map(groups.map((group) => [group.id, group]));
  const result: TagGroup[] = [];
  for (const id of order) {
    const group = remaining.get(id);
    if (!group) continue;
    remaining.delete(id);
    if (!pinnedOnly || group.tags.length) result.push(group);
  }
  if (!pinnedOnly) result.push(...remaining.values());
  return result;
}

/** Preserve the search shelf’s independent order and discard ids missing from the account. */
export function toggleGroupPin(groups: readonly TagGroup[], pinned: readonly number[], id: number): number[] {
  const live = new Set(groups.map((group) => group.id));
  const kept = pinned.filter((item) => item !== id && live.has(item));
  return pinned.includes(id) || !live.has(id) ? kept : [...kept, id];
}

/** Append to the draft, not the committed URL. Leave operators and filters in the draft intact. */
export function fillSearchTags(value: string, tags: readonly string[]) {
  const base = normalizeSearchText(value);
  const seen = new Set(splitQueryTerms(base).map((term) => term.toLowerCase()));
  const added: string[] = [];
  for (const tag of tags) {
    const name = tag.trim();
    const term = tagTerm(name);
    const key = term.toLowerCase();
    if (!term || seen.has(key) || seen.has(name.toLowerCase()) || seen.has(`"${key}"`)) continue;
    seen.add(key);
    added.push(term);
  }
  const prefix = base ? `${base}, ` : '';
  return { prefix, added, text: added.length ? prefix + added.join(', ') : value };
}

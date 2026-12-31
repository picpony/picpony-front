import { MAX_TAG_GROUPS } from './api/tagGroups';
import { groupIds, MAX_QUICK_TAGS, quickTags, shortcutOrder, splitShortcutOrder } from './searchShortcuts';
import { tagCategory } from './tagCategories';

export const MAX_QUICK_FOLDERS = 12;
export const MAX_FOLDER_NAME = 20;
export const ALL = '全部';
export const UNFILED = '未分组';

export type QuickTagFolder = { name: string; tags: string[]; groupIds?: number[] };
export type QuickTagPlacement = 'above' | 'below';
export type QuickTagLayout = {
  folders: QuickTagFolder[];
  placement: QuickTagPlacement;
  groupOffsets?: Record<number, number>;
  /** Dictionary category IDs for picked tags, never palette values or translated labels. */
  categories?: Record<string, string>;
};

export function normalizeFolderName(name: string): string {
  return name.includes('\0') ? '' : name.replace(/\s+/g, ' ').trim();
}

export function parseStoredShortcut(raw: string | null): unknown {
  try {
    return JSON.parse(raw ?? 'null');
  } catch {
    return null;
  }
}

// /me/preferences validates every object key, including dictionary names. A tag
// can still be saved as a value when its optional category cannot be a key.
function canCacheCategory(name: string) {
  if (name === '__proto__' || name === 'constructor' || name === 'prototype' || /\p{Cc}/u.test(name)) return false;
  // Each UTF-16 code unit accounts for at most three UTF-8 bytes.
  return name.length * 3 <= 128 || new TextEncoder().encode(name).length <= 128;
}

/** First folder wins. The tag and pin lists determine which shortcuts exist and in what order. */
export function quickTagLayout(value: unknown, order?: readonly string[], pinned?: readonly number[]): QuickTagLayout {
  const layout = value as Partial<QuickTagLayout> | null;
  const folders: QuickTagFolder[] = [];
  const names = new Set<string>([ALL, UNFILED]);
  const owners = new Map<string, QuickTagFolder>();
  const groupOwners = new Map<number, QuickTagFolder>();
  for (const item of Array.isArray(layout?.folders) ? layout.folders : []) {
    if (typeof item?.name !== 'string') continue;
    const name = normalizeFolderName(item.name);
    const key = name.toLowerCase();
    if (!name || name.length > MAX_FOLDER_NAME || names.has(key)) continue;
    names.add(key);
    const folder: QuickTagFolder = { name, tags: [] };
    folders.push(folder);
    for (const tag of quickTags(item.tags)) if (!owners.has(tag)) owners.set(tag, folder);
    for (const id of groupIds(item.groupIds)) if (!groupOwners.has(id)) groupOwners.set(id, folder);
    if (folders.length === MAX_QUICK_FOLDERS) break;
  }
  for (const tag of order ?? owners.keys()) owners.get(tag)?.tags.push(tag);
  for (const id of pinned ?? groupOwners.keys()) {
    const owner = groupOwners.get(id);
    if (owner) (owner.groupIds ??= []).push(id);
  }
  const result: QuickTagLayout = { folders, placement: layout?.placement === 'above' ? 'above' : 'below' };
  const categories = layout?.categories;
  if (categories && typeof categories === 'object' && !Array.isArray(categories)) {
    const known = [];
    for (const name of order ?? quickTags(Object.keys(categories))) {
      if (!Object.hasOwn(categories, name) || !canCacheCategory(name)) continue;
      const raw = categories[name];
      if (typeof raw !== 'string' || !tagCategory(raw).hue || tagCategory(null, name).hue) continue;
      known.push([name, raw.trim().toLowerCase().replaceAll('_', '-')]);
    }
    if (known.length) result.categories = Object.fromEntries(known);
  }
  const raw = layout?.groupOffsets;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const offsets: Record<number, number> = {};
    const max = order?.length ?? MAX_QUICK_TAGS;
    for (const id of pinned ?? groupIds(Object.keys(raw).map(Number))) {
      const count = raw[id];
      if (max && Number.isInteger(count) && count > 0 && count <= MAX_QUICK_TAGS) offsets[id] = Math.min(count, max);
    }
    if (Object.keys(offsets).length) result.groupOffsets = offsets;
  }
  return result;
}

export function folderKeys(folder: QuickTagFolder) {
  return shortcutOrder(folder.tags, folder.groupIds ?? []);
}

/** Use typed keys in the editor. Persist the legacy tag names and optional numeric IDs,
 * never a display name or a copy of the tags in a saved group. */
function folderFromKeys(name: string, keys: string[]): QuickTagFolder {
  const { tags, pinned } = splitShortcutOrder(keys);
  return pinned.length ? { name, tags, groupIds: pinned } : { name, tags };
}

type Collection = Pick<QuickTagLayout, 'folders' | 'categories'> & {
  tags: string[];
  pinned: number[];
  order: string[];
};

/** Undo only missing items, preserving later additions, moves and folder edits. */
export function restoreShortcuts(current: Collection, before: Collection, removed: string[]): Collection | null {
  const missing = new Set(removed.filter((key) => !current.order.includes(key)));
  const order = [...current.order];
  let slot = 0;
  for (const key of before.order) {
    if (missing.has(key)) order.splice(slot, 0, key);
    else if (!current.order.includes(key)) continue;
    slot++;
  }
  const { tags, pinned } = splitShortcutOrder(order);
  if (tags.length > MAX_QUICK_TAGS || pinned.length > MAX_TAG_GROUPS) return null;
  const folders = current.folders.map((folder) => {
    const previous = before.folders.find((item) => item.name === folder.name);
    if (!previous) return folder;
    return folderFromKeys(folder.name, [
      ...folderKeys(folder),
      ...folderKeys(previous).filter((key) => missing.has(key)),
    ]);
  });
  const restored = Object.entries(before.categories ?? {}).filter(([name]) => missing.has(`tag:${name}`));
  const categories = { ...current.categories, ...Object.fromEntries(restored) };
  return { tags, pinned, folders, order, categories };
}

export function moveShortcuts(
  folders: readonly QuickTagFolder[],
  keys: readonly string[],
  target: string | null,
): QuickTagFolder[] {
  if (target !== null && !folders.some((folder) => folder.name === target)) return [...folders];
  const moving = new Set(keys);
  return folders.map((folder) => {
    const previous = folderKeys(folder);
    return folderFromKeys(
      folder.name,
      folder.name === target ? [...new Set([...previous, ...moving])] : previous.filter((key) => !moving.has(key)),
    );
  });
}

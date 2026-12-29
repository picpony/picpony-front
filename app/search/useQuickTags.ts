'use client';

import { LS_KEYS } from '@/lib/constants';
import { readToken, useStoredValue } from '@/lib/hooks';
import {
  moveShortcuts,
  parseStoredShortcut,
  quickTagLayout,
  UNFILED,
  type QuickTagLayout,
} from '@/lib/quickTagFolders';
import { groupIds, quickTags, reorderShortcuts, shortcutOrder, splitShortcutOrder } from '@/lib/searchShortcuts';
import { changeShortcutSettings, readSyncedSetting, useSyncedSetting, writeShortcutStorage } from '@/lib/settingsSync';
import { showToast } from '@/lib/toast';

type Collection = Pick<QuickTagLayout, 'folders' | 'placement' | 'categories'> & {
  tags: string[];
  pinned: number[];
  order: string[];
};
type QuickTagPatch = Partial<Collection> | ((current: Collection) => Partial<Collection>);

/** Apply only the requested fields to the latest snapshot, even across a modal or consecutive saves. */
function changes(tags: string[], pinned: number[], stored: QuickTagLayout, update: QuickTagPatch) {
  const current = quickTagLayout(stored, tags, pinned);
  const order = shortcutOrder(tags, pinned, current.groupOffsets);
  const patch = typeof update === 'function' ? update({ ...current, tags, pinned, order }) : update;
  const edited = patch.tags && quickTags(patch.tags);
  const pins = patch.pinned && groupIds(patch.pinned);
  // Remove missing slots first. Add new shortcuts at the end regardless of their kind,
  // then project a filtered reorder (or an undo) onto the surviving slots.
  const live = new Set(shortcutOrder(edited ?? tags, pins ?? pinned));
  const kept = order.filter((key) => live.delete(key));
  const mixed = reorderShortcuts([...kept, ...live], patch.order ?? []);
  const sorted = splitShortcutOrder(mixed);
  const nextTags = patch.order ? sorted.tags : edited;
  const nextPins = patch.order ? sorted.pinned : pins;
  const next = quickTagLayout(
    { ...current, ...patch, groupOffsets: sorted.groupOffsets },
    nextTags ?? tags,
    nextPins ?? pinned,
  );
  return {
    tags: nextTags,
    pinned: nextPins,
    layout: !nextPins && JSON.stringify(next) === JSON.stringify(stored) ? undefined : next,
  };
}

function saveAccount(patch: QuickTagPatch) {
  const { tags, pinned, layout } = changes(
    readSyncedSetting('searchQuickTags'),
    readSyncedSetting('searchGroupIds'),
    readSyncedSetting('searchQuickLayout'),
    patch,
  );
  return changeShortcutSettings({ searchQuickTags: tags, searchGroupIds: pinned, searchQuickLayout: layout });
}

function saveGuest(patch: QuickTagPatch) {
  try {
    const { tags, layout } = changes(
      quickTags(parseStoredShortcut(localStorage.getItem(LS_KEYS.guestQuickTags))),
      [],
      quickTagLayout(parseStoredShortcut(localStorage.getItem(LS_KEYS.guestQuickLayout))),
      patch,
    );
    const entries: [string, string][] = [];
    if (tags) entries.push([LS_KEYS.guestQuickTags, JSON.stringify(tags)]);
    if (layout) entries.push([LS_KEYS.guestQuickLayout, JSON.stringify(layout)]);
    if (!writeShortcutStorage(entries)) return false;
    window.dispatchEvent(new Event('settings_updated'));
    return true;
  } catch {
    return false;
  }
}

export function useQuickTags(token: string | null, ready: boolean) {
  const accountTags = useSyncedSetting('searchQuickTags');
  const accountPins = useSyncedSetting('searchGroupIds');
  const accountLayout = useSyncedSetting('searchQuickLayout');
  const guestTags = useStoredValue(LS_KEYS.guestQuickTags);
  const guestLayout = useStoredValue(LS_KEYS.guestQuickLayout);
  const tags = !ready ? [] : token ? accountTags : quickTags(parseStoredShortcut(guestTags));
  const pinned = ready && token ? accountPins : [];
  const { folders, placement, groupOffsets, categories } = quickTagLayout(
    !ready ? null : token ? accountLayout : parseStoredShortcut(guestLayout),
    tags,
    pinned,
  );
  const order = shortcutOrder(tags, pinned, groupOffsets);

  function save(patch: QuickTagPatch): boolean {
    if (!ready || readToken() !== token) return false;
    const saved = token ? saveAccount(patch) : saveGuest(patch);
    if (!saved) showToast('无法保存快捷标签，请检查浏览器存储权限', 'error');
    return saved;
  }

  function reorder(keys: string[]) {
    save({ order: keys });
  }

  /** A folder drop and its optional insertion order are one edit. Ignore stale targets. */
  function fileShortcut(key: string, target: string, order?: string[]) {
    let valid = false;
    const saved = save(({ order: live, folders }) => {
      const name = target === UNFILED ? null : target;
      if (!live.includes(key) || (name !== null && !folders.some((folder) => folder.name === name))) return {};
      valid = true;
      return { folders: moveShortcuts(folders, [key], name), order };
    });
    return valid && saved;
  }

  return { tags, folders, placement, categories, save, pinned, order, reorder, fileShortcut };
}

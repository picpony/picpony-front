'use client';

import { useId, useLayoutEffect, useRef, useState } from 'react';
import { MdAdd, MdCheck, MdEdit, MdFolderOpen, MdOutlineBookmarks, MdOutlineLocalOffer } from 'react-icons/md';
import Button from '@/components/Button';
import ButtonLink from '@/components/ButtonLink';
import Chip from '@/components/Chip';
import ErrorRetry from '@/components/ErrorRetry';
import FollowHeight from '@/components/FollowHeight';
import TagComboField, { type TagComboFieldHandle } from '@/components/groups/TagComboField';
import { PageLoadingIndicator } from '@/components/LoadingIndicator';
import PresenceList from '@/components/PresenceList';
import SectionHeading from '@/components/SectionHeading';
import { useTagLabels } from '@/components/subscriptions/useTagNames';
import { showToast } from '@/components/Toast';
import { apiErrorMessage, isRetryable } from '@/lib/api/errors';
import type { TagSuggestion } from '@/lib/api/semantic';
import { ICON } from '@/lib/icons';
import { ALL, UNFILED, folderKeys, moveShortcuts, restoreShortcuts } from '@/lib/quickTagFolders';
import { SKIP, useResource } from '@/lib/resource';
import { tagGroups } from '@/lib/resources';
import { isSingleTagQuery, isSemanticText, splitQueryTerms } from '@/lib/searchQuery';
import {
  MAX_QUICK_TAG_LENGTH,
  MAX_QUICK_TAGS,
  orderedGroups,
  quickTags,
  splitShortcutOrder,
  toggleGroupPin,
} from '@/lib/searchShortcuts';
import { useSyncedSetting } from '@/lib/settingsSync';
import { tagCategory } from '@/lib/tagCategories';
import { normalizeTag } from '@/lib/tagInput';
import { cn } from '@/lib/utils';
import FolderFilter, { trackFolderDrop } from './FolderFilter';
import { FolderActions, ShortcutOptions, type QuickTags } from './ShortcutEditor';
import { useShortcutEdit } from './shortcutMotion';
import ShortcutList, { shortcutKey, type ShortcutActions } from './ShortcutList';

interface Props extends ShortcutActions {
  token: string | null;
  ready: boolean;
  quick: QuickTags;
}

/** Browsing edits the search draft. Editing here only changes the shortcut collection. */
export default function SearchShortcuts({ token, ready, quick, selection, onToggle }: Props) {
  const { tags, folders, save, pinned, categories } = quick;
  const order = useSyncedSetting('tagGroupOrder');
  const [editing, setEditing] = useState(false);
  const [filter, setFilter] = useState(ALL);
  const [preview, setPreview] = useState<{ name: string; key: string } | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState<string>();
  const trigger = useRef<HTMLButtonElement>(null);
  const rail = useRef<HTMLDivElement>(null);
  const field = useRef<TagComboFieldHandle>(null);
  const savedCategory = (name: string) =>
    categories && Object.hasOwn(categories, name) ? categories[name] : undefined;
  // Restore plain, older or manually entered tags in a single cached dictionary batch.
  // Natural-language searches and explicit ratings/namespaces do not need a lookup.
  const { categoryOf } = useTagLabels(
    tags.filter((tag) => !savedCategory(tag) && !tagCategory(null, tag).hue && isSingleTagQuery(tag)),
  );
  const editor = useId();
  const needsGroups = token && (editing || pinned.length > 0);
  const read = useResource(tagGroups, needsGroups ? { token } : SKIP);
  const groups = orderedGroups(read.data ?? [], pinned, true);
  const available = orderedGroups(read.data ?? [], order).filter((g) => g.tags.length && !pinned.includes(g.id));
  const entries = new Map([...groups, ...tags].map((item) => [shortcutKey(item), item]));
  const owner = new Map(folders.flatMap((folder) => folderKeys(folder).map((key) => [key, folder.name] as const)));
  const keys = quick.order.filter((key) => entries.has(key));
  const unfiled = keys.filter((key) => !owner.has(key));
  const names = [ALL, ...folders.map((folder) => folder.name), ...(unfiled.length ? [UNFILED] : [])];
  const current = folders.length && names.includes(filter) ? filter : ALL;
  if (current !== filter) {
    setFilter(current);
    setSelected([]);
  }
  const active = folders.find((folder) => folder.name === current);
  const matches = (key: string, name: string) => name === ALL || (owner.get(key) ?? UNFILED) === name;
  const itemFor = (key: string) => entries.get(key)!;
  const visible = keys.filter((key) => matches(key, current));
  const visibleTags = tags.filter((tag) => matches(shortcutKey(tag), current));
  const destination = preview && keys.filter((key) => matches(key, preview.name));
  const marked = selected.filter((key) => visible.includes(key));
  const empty = !tags.length && !folders.length && !pinned.length;
  const { content, capture } = useShortcutEdit(editing);
  useLayoutEffect(() => {
    if (editing && empty) field.current?.focus();
  }, [editing, empty]);
  const groupStatus =
    needsGroups &&
    !read.data &&
    (read.error ? (
      <ErrorRetry
        size="inline"
        title="标签组加载失败"
        message={apiErrorMessage(read.error)}
        onRetry={isRetryable(read.error) ? read.refresh : undefined}
      />
    ) : (
      <PageLoadingIndicator size="inline" delay={160} label="正在加载标签组…" />
    ));
  const suggestions = editing
    ? quickTags(splitQueryTerms(selection.text).filter((term) => isSingleTagQuery(term) || isSemanticText(term)))
        .filter((tag) => !tags.includes(tag))
        .slice(0, 4)
    : [];

  const changeFilter = (name: string) => {
    setFilter(name);
    setSelected([]);
    setError(undefined);
  };

  const dragShortcut = (key: string) => {
    if (!rail.current) return;
    const source = owner.get(key) ?? UNFILED;
    return trackFolderDrop(
      rail.current,
      current,
      source,
      (name) => setPreview(name ? { name, key } : null),
      (target, opened, order) => {
        if (!quick.fileShortcut(key, target, order)) return false;
        if (opened) changeFilter(target);
        else setSelected((previous) => previous.filter((item) => item !== key));
        if (!opened && target !== source) showToast(`已移至「${target}」`, 'success');
        return true;
      },
    );
  };

  const placeHere = (keys: string[]) =>
    current === ALL ? folders : moveShortcuts(folders, keys, active?.name ?? null);
  const addGroup = (id: number) => {
    if (!read.data || pinned.includes(id)) return;
    save({ pinned: toggleGroupPin(read.data, pinned, id), folders: placeHere([`group:${id}`]) });
  };

  const add = (incoming: string[], picked?: TagSuggestion) => {
    const additions = [...new Set(incoming)].filter((tag) => !visibleTags.includes(tag));
    const fresh = additions.filter((tag) => !tags.includes(tag));
    if (incoming.some((tag) => tag.length > MAX_QUICK_TAG_LENGTH)) {
      setError(`每个标签最多 ${MAX_QUICK_TAG_LENGTH} 个字符`);
      return false;
    }
    if (tags.length + fresh.length > MAX_QUICK_TAGS) {
      setError(`最多添加 ${MAX_QUICK_TAGS} 个快捷标签`);
      return false;
    }
    if (!additions.length) {
      setError('已添加此标签');
      return true;
    }
    setError(undefined);
    // Adding a tag already saved elsewhere moves it here, without creating a second copy.
    return save({
      tags: [...tags, ...fresh],
      folders: placeHere(additions.map(shortcutKey)),
      ...(picked && { categories: { ...categories, [normalizeTag(picked.en)]: picked.category } }),
    });
  };
  const removeSelected = () => {
    const removing = new Set(marked);
    if (
      !save(({ order }) => {
        const { tags, pinned } = splitShortcutOrder(order.filter((key) => !removing.has(key)));
        return { tags, pinned };
      })
    )
      return;
    setSelected([]);
    setError(undefined);
    trigger.current?.focus({ preventScroll: true });
    showToast(`已移除 ${marked.length} 个快捷标签`, 'info', {
      action: {
        label: '撤销',
        onClick: () => {
          save((current) => {
            const patch = restoreShortcuts(current, quick, marked);
            if (!patch) showToast('快捷标签已达上限，无法撤销', 'info');
            return patch ?? {};
          });
        },
      },
    });
  };

  const toggleEditing = () => {
    if (editing && field.current?.commit() === false) {
      field.current.focus();
      return;
    }
    capture();
    changeFilter(current);
    setEditing(!editing);
  };
  return (
    <section aria-label="快捷搜索" className="min-w-0 rounded-lg bg-surface-container-low p-3 sm:px-4">
      <div className="flex min-h-10 items-center justify-between gap-2">
        <SectionHeading level="group" className="mb-0 px-0" icon={<MdOutlineLocalOffer size={ICON.control} />}>
          快捷标签
        </SectionHeading>
        <div className="flex shrink-0 items-center gap-2 pointer-coarse:gap-3">
          <Button
            ref={trigger}
            className="ripple-secondary"
            variant={editing ? 'tonal' : 'text'}
            size="xs"
            icon={editing ? <MdCheck /> : empty ? <MdAdd /> : <MdEdit />}
            aria-controls={editor}
            aria-expanded={editing}
            disabled={!ready}
            onClick={toggleEditing}
          >
            <span key={editing ? 'done' : 'edit'} className="animate-fade-in">
              {editing ? '完成' : empty ? '添加' : '编辑'}
            </span>
          </Button>
          {ready && <ShortcutOptions quick={quick} active={active} editing={editing} onChange={changeFilter} />}
        </div>
      </div>
      <FollowHeight
        className="flow-root"
        watch={`${editing}:${editing ? '' : current}:${folders.length > 0}:${!!groupStatus}`}
      >
        {folders.length > 0 && (
          <FolderFilter frame={rail} names={names} active={preview?.name ?? current} onChange={changeFilter} />
        )}
        <div id={editor} className="min-w-0">
          <div
            ref={content}
            className="data-switching:[&_[data-shortcut-list]_li_*]:transition-none data-morphing:[&_[data-shortcut-list]_li[inert]]:opacity-0"
          >
            <div className="pt-2 pb-1" hidden={!editing}>
              <TagComboField
                ref={field}
                allowChinese
                label="添加快捷标签"
                placeholder={active ? `添加到「${active.name}」` : '输入标签，回车添加'}
                helper={
                  preview
                    ? '拖到下方选择位置，松手放入分组'
                    : !visible.length
                      ? '支持中文搜索，多个标签可用逗号分隔'
                      : folders.length
                        ? '拖动排序，悬停分组预览，点选批量操作'
                        : '拖动手柄排序，点选标签可移动或移除'
                }
                chosen={new Set(visibleTags)}
                onAdd={add}
                error={error}
              />
              {editing && (
                <PresenceList items={suggestions} getKey={(tag) => tag} variant="grid">
                  {(entries, ref) => (
                    <div ref={ref} className="relative flex flex-wrap items-center gap-2">
                      {entries.length > 0 && (
                        <span className="pt-3 text-label-m text-on-surface-variant">来自搜索框</span>
                      )}
                      {entries.map(({ item: tag, key }) => (
                        <span key={key} data-presence-key={key} className="flex max-w-full pt-3">
                          <Chip icon={<MdAdd />} aria-label={`添加快捷标签 ${tag}`} onClick={() => add([tag])}>
                            {tag}
                          </Chip>
                        </span>
                      ))}
                    </div>
                  )}
                </PresenceList>
              )}
            </div>
            {editing && (
              <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-x-2 gap-y-4 bg-surface-container-low py-2">
                {preview && destination ? (
                  <div
                    role="status"
                    className="flex h-8 w-full min-w-0 items-center gap-2 px-1 text-label-l text-on-surface-variant"
                  >
                    <MdFolderOpen className="shrink-0 text-primary-ink" size={ICON.control} aria-hidden="true" />
                    <span className="truncate">{preview.name}</span>
                    <span className="ml-auto shrink-0 text-label-m tabular-nums">
                      {destination.length ? `${destination.length} 项` : '空分组'}
                    </span>
                  </div>
                ) : (
                  <>
                    <FolderActions
                      quick={quick}
                      marked={marked}
                      onChange={changeFilter}
                      onClear={() => setSelected([])}
                      onRemove={removeSelected}
                    />
                    <span
                      className={cn(
                        'px-1 text-label-m tabular-nums text-on-surface-variant',
                        marked.length > 0 && 'compact:hidden',
                      )}
                    >
                      共 {keys.length} 项
                    </span>
                  </>
                )}
              </div>
            )}
            {!editing && groupStatus}
            <div className={cn(!editing && visible.length > 0 && 'pt-2')}>
              <ShortcutList
                filter={current}
                preview={
                  preview
                    ? {
                        ...preview,
                        items: keys.filter((key) => key === preview.key || matches(key, preview.name)).map(itemFor),
                      }
                    : null
                }
                items={visible.map(itemFor)}
                categoryOf={(name) => savedCategory(name) ?? categoryOf(name)}
                editing={editing}
                marked={marked}
                selection={selection}
                onToggle={onToggle}
                trigger={trigger}
                onOrder={quick.reorder}
                onDragShortcut={folders.length ? dragShortcut : undefined}
                onMark={(key) =>
                  setSelected(marked.includes(key) ? marked.filter((item) => item !== key) : [...marked, key])
                }
              />
            </div>
            {editing && token && (
              <FollowHeight track="rows" watch={null} className="animate-fade-in">
                <div className="flex flex-col pt-4">
                  <SectionHeading
                    level="group"
                    icon={<MdOutlineBookmarks size={ICON.control} />}
                    className={available.length ? 'px-0 mb-2' : 'px-0 mb-0'}
                    actions={
                      <ButtonLink href="/tag-groups" size="xs" variant="text">
                        管理标签组
                      </ButtonLink>
                    }
                  >
                    {available.length ? '添加标签组' : '标签组'}
                  </SectionHeading>
                  {groupStatus}
                  <PresenceList local items={available} getKey={(group) => group.id} variant="grid">
                    {(entries, ref) => (
                      <div ref={ref} className="relative flex flex-wrap gap-2">
                        {entries.map(({ item: group, key }) => (
                          <span key={key} data-presence-key={key} className="flex max-w-full">
                            <Chip icon={<MdAdd />} onClick={() => addGroup(group.id)} title={group.tags.join('、')}>
                              {group.name || '未命名标签组'}
                            </Chip>
                          </span>
                        ))}
                      </div>
                    )}
                  </PresenceList>
                </div>
              </FollowHeight>
            )}
          </div>
        </div>
      </FollowHeight>
    </section>
  );
}

'use client';

import { memo, useRef } from 'react';
import { MdDeleteOutline, MdEdit, MdShare } from 'react-icons/md';
import Button from '@/components/Button';
import ButtonLink from '@/components/ButtonLink';
import IconButton from '@/components/IconButton';
import GroupOrderHandle from '@/components/groups/GroupOrderHandle';
import { GroupMenu, GroupRow, TagMarks } from '@/components/groups/GroupRow';
import { PinGlyph } from '@/components/icons/PinGlyph';
import { SearchGlyph } from '@/components/icons/SearchGlyph';
import { tagGroupQuery, type TagGroup } from '@/lib/api/tagGroups';
import { useIconToss } from '@/lib/useIconToss';

/** How many of a group's tags a row shows before 「+N」. */
const PREVIEW = 12;

/** A group's own search: its tags as one query, in the recipient's default order. */
export function tagGroupSearchHref(tags: readonly string[]): string {
  return `/search?${new URLSearchParams({ q: tagGroupQuery(tags) }).toString()}`;
}

/**
 * 搜索 runs the whole tag group as one query. The overflow menu offers 复制分享链接,
 * 编辑 and 删除. Empty groups cannot be searched or shared.
 */
function TagGroupRow({
  group,
  ids,
  pinned,
  onPin,
  onOrder,
  sharing,
  deleting,
  onShare,
  onEdit,
  onDelete,
  'data-presence-key': presenceKey,
}: {
  group: TagGroup;
  ids: readonly number[];
  pinned: boolean;
  onPin?: (id: number) => void;
  onOrder: (ids: number[]) => void;
  sharing: boolean;
  deleting: boolean;
  onShare: (group: TagGroup) => void;
  onEdit: (group: TagGroup) => void;
  onDelete: (group: TagGroup) => void;
  /** The list's presence handle (`PresenceList`), on the row's own root. */
  'data-presence-key'?: string;
}) {
  const name = group.name || '未命名标签组';
  const empty = group.tags.length === 0;
  /* The visible word is 搜索 (the glyph alone below `sm`); the name says which group. */
  const searchLabel = `搜索标签组 ${name}`;
  const pinLabel = pinned ? '从搜索页移除' : '添加到搜索页';
  const pressPin = useRef<(() => void) | null>(null);
  const { ref: pinButton, toss: tossPin } = useIconToss(group.id);
  return (
    <GroupRow
      name={name}
      summary={empty ? '暂无标签' : `${group.tags.length} 个标签`}
      busy={deleting}
      data-presence-key={presenceKey}
      leading={ids.length > 1 && <GroupOrderHandle name={name} id={group.id} ids={ids} onOrder={onOrder} />}
      control={
        <>
          <IconButton
            ref={pinButton}
            aria-label={`${pinLabel}：${name}`}
            tooltip={pinLabel}
            selected={pinned}
            selectedTone="tertiary"
            disabled={!onPin || deleting || (empty && !pinned)}
            onClick={(event) => {
              if (!onPin || event.currentTarget.closest('[inert]')) return;
              if (pinned) tossPin();
              else pressPin.current?.();
              onPin(group.id);
            }}
            icon={<PinGlyph pinned={pinned} onPinned={pressPin} />}
          />
          {empty || deleting ? (
            <Button variant="tonal" icon={<SearchGlyph />} responsiveLabel disabled aria-label={searchLabel}>
              搜索
            </Button>
          ) : (
            <ButtonLink
              href={tagGroupSearchHref(group.tags)}
              aria-label={searchLabel}
              variant="tonal"
              responsiveLabel
              icon={<SearchGlyph />}
            >
              搜索
            </ButtonLink>
          )}
        </>
      }
      menu={
        <GroupMenu
          label={`「${name}」的更多操作`}
          busy={sharing || deleting}
          items={[
            { value: 'share', label: '复制分享链接', icon: <MdShare />, disabled: empty },
            { value: 'edit', label: '编辑标签组', icon: <MdEdit /> },
            { value: 'delete', label: '删除标签组', icon: <MdDeleteOutline />, destructive: true },
          ]}
          onSelect={(value) =>
            value === 'share' ? onShare(group) : value === 'edit' ? onEdit(group) : onDelete(group)
          }
        />
      }
    >
      {!empty && <TagMarks tags={group.tags} preview={PREVIEW} label={`${name} 的标签`} />}
    </GroupRow>
  );
}

export default memo(TagGroupRow);

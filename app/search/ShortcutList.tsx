'use client';

import {
  memo,
  startTransition,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { MdExpandMore, MdOutlineBookmarks } from 'react-icons/md';
import Button from '@/components/Button';
import Chip from '@/components/Chip';
import FollowHeight from '@/components/FollowHeight';
import type { GroupDropTarget } from '@/components/groups/groupDrag';
import GroupOrderHandle, { SORTABLE_GROUP } from '@/components/groups/GroupOrderHandle';
import PresenceList from '@/components/PresenceList';
import type { TagGroup } from '@/lib/api/tagGroups';
import { getAppScroller } from '@/lib/appScroller';
import { ALL } from '@/lib/quickTagFolders';
import { scrollAppToElement } from '@/lib/scrollTo';
import type { ShortcutSelection } from '@/lib/shortcutSelection';
import { tagChipColors } from '@/lib/tagCategories';
import { cn, runWhenIdle } from '@/lib/utils';
import { trackShortcutWrap, useShortcutArrival } from './shortcutMotion';

export interface ShortcutActions {
  selection: ShortcutSelection;
  onToggle: (key: string, tags: readonly string[], keyboard: boolean) => ShortcutSelection | undefined;
}

interface ListProps extends ShortcutActions {
  filter: string;
  preview: { name: string; key: string; items: (TagGroup | string)[] } | null;
  items: (TagGroup | string)[];
  categoryOf: (tag: string) => string | undefined;
  editing: boolean;
  marked: string[];
  onMark: (key: string) => void;
  onOrder: (keys: string[]) => void;
  onDragShortcut?: (key: string) => GroupDropTarget | undefined;
  trigger: RefObject<HTMLButtonElement | null>;
}

export const shortcutKey = (item: TagGroup | string) => (typeof item === 'string' ? `tag:${item}` : `group:${item.id}`);
const Grip = memo(GroupOrderHandle<string>);
const GROUP_COLORS = 'bg-secondary-container text-on-secondary-container';
const SELECTED = 'bg-chip-selected text-on-chip-selected';

/** Only a changed check or label needs to paint again when entering edit mode. */
const QuickTag = memo(function QuickTag({
  item,
  active,
  fitCheck,
  colors,
  editingGroup,
  onPick,
}: {
  item: string | TagGroup;
  active: boolean;
  fitCheck: boolean;
  colors?: string;
  editingGroup: boolean;
  onPick: (item: string | TagGroup, keyboard: boolean) => void;
}) {
  const group = typeof item !== 'string' ? item : null;
  const name = typeof item === 'string' ? item : item.name || '未命名标签组';
  return (
    <Chip
      variant="filter"
      className={cn('min-w-0', group && !active && '[&>button]:ripple-secondary')}
      colors={colors}
      selected={active}
      fitCheck={fitCheck}
      title={group ? group.tags.join('、') : name}
      aria-label={
        group ? (editingGroup ? `标签组：${name}` : `填入标签组：${name}，${group.tags.length} 个标签`) : undefined
      }
      onClick={(event) => onPick(item, event.detail === 0)}
    >
      {group && <MdOutlineBookmarks aria-hidden="true" className="mr-2 inline-block size-4.5 align-middle" />}
      <span data-shortcut-label="">{name}</span>
    </Chip>
  );
});

/** A group can check several chips at once. Only tighten checks on lines that
 * would otherwise push the pressed chip past the fold. Use pre-click geometry,
 * never a width sampled in the middle of the padding transition. */
function checksAtFold(list: Element, items: ListProps['items'], key: string, next: ShortcutSelection) {
  const lines = new Map<number, { end: number; checks: string[] }>();
  for (const el of list.children) {
    if (!(el instanceof HTMLElement) || el.inert || el.style.position === 'absolute') continue;
    const id = el.dataset.presenceKey!;
    const y = el.offsetTop;
    const line = lines.get(y) ?? { end: 0, checks: [] };
    line.end = el.offsetLeft + el.offsetWidth;
    if (el.hasAttribute('data-can-grow')) {
      const item = items.find((entry) => shortcutKey(entry) === id);
      if (item && next.has(typeof item === 'string' ? [item] : item.tags)) line.checks.push(id);
    }
    lines.set(y, line);
    if (id === key) break;
  }
  if (lines.size !== 3) return [];
  const check = parseFloat(getComputedStyle(document.documentElement).fontSize) * 1.25;
  const width = list.clientWidth;
  return [...lines.values()].flatMap(({ end, checks }) => (end + checks.length * check > width ? checks : []));
}

/** Measure actual flex lines, including the touch pitch. Keep overflow in layout so a font
 * change, a checkmark or a wider column can bring chips back without a hidden duplicate. */
function useShortcutRows(editing: boolean, expanded: boolean, keys: string) {
  const host = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLDivElement>(null);
  const [cut, setCut] = useState<number | null>(null);
  useLayoutEffect(() => {
    const list = host.current?.firstElementChild;
    if (!list) return;
    const wrap = trackShortcutWrap(list);
    const measure = (commit: boolean) => {
      if (!commit) wrap.measure();
      if (editing) return;
      let top = -1;
      let rows = 0;
      let count = 0;
      for (const node of list.children) {
        if (!(node instanceof HTMLElement) || node.style.position === 'absolute') continue;
        if (node.offsetTop !== top) {
          top = node.offsetTop;
          if (++rows > 3) break;
        }
        count++;
      }
      // Include the disclosure in the parent’s first commit measurement. During a
      // resize let React apply `hidden` outside the observer to avoid a second layout.
      const overflow = rows > 3;
      // The parent edit morph reads inert before the state update can render.
      if (commit) {
        let i = 0;
        for (const node of list.children) {
          if (node instanceof HTMLElement && node.style.position !== 'absolute') node.inert = !expanded && i++ >= count;
        }
      }
      if (commit && more.current) more.current.hidden = !overflow;
      setCut(overflow ? count : null);
    };
    measure(true);
    const observer = new ResizeObserver(() => measure(false));
    observer.observe(list);
    for (const node of list.children) observer.observe(node);
    return () => {
      observer.disconnect();
      wrap.stop();
    };
  }, [editing, keys, expanded]);
  return { host, more, cut: editing ? null : cut };
}

export default function ShortcutList({
  filter,
  preview,
  items,
  categoryOf,
  selection,
  onToggle,
  editing,
  marked,
  onMark,
  onOrder,
  onDragShortcut,
  trigger,
}: ListProps) {
  const id = useId();
  const region = useShortcutArrival(preview?.name ?? filter, !!preview, editing);
  const [expanded, setExpanded] = useState(false);
  const [fitted, setFitted] = useState<string[]>([]);
  if (fitted.length && (expanded || editing)) setFitted([]);
  const [previous, setPrevious] = useState(filter);
  if (previous !== filter) {
    setPrevious(filter);
    setExpanded(false);
    setFitted([]);
  }
  // Warm only the grips after paint. Keep them mounted across mode switches so a tap
  // never has to build a menu or replace the list that the user is looking at.
  const [prepared, setPrepared] = useState(false);
  if (!prepared && editing) setPrepared(true);
  useEffect(() => {
    if (prepared) return;
    return runWhenIdle(() => startTransition(() => setPrepared(true)));
  }, [prepared]);
  const actions = useRef({ editing, expanded, items, onMark, onToggle, onOrder, onDragShortcut });
  useLayoutEffect(() => {
    actions.current = { editing, expanded, items, onMark, onToggle, onOrder, onDragShortcut };
  });
  const pick = useCallback(
    (item: TagGroup | string, keyboard: boolean) => {
      const current = actions.current;
      const key = shortcutKey(item);
      if (current.editing) current.onMark(key);
      else {
        const next = current.onToggle(key, typeof item === 'string' ? [item] : item.tags, keyboard);
        const list = region.current?.querySelector('ul');
        if (!next || !list || current.expanded) return;
        const tight = checksAtFold(list, current.items, key, next);
        // Keep fitted spacing through deselection; a later pick gets a fresh budget.
        const checked = new Set(
          Array.from(list.querySelectorAll<HTMLElement>('li:not([data-can-grow])'), (el) => el.dataset.presenceKey),
        );
        setFitted((previous) =>
          previous.length || tight.length ? [...previous.filter((id) => checked.has(id)), ...tight] : previous,
        );
      }
    },
    [region],
  );
  const reorder = useCallback((keys: string[]) => actions.current.onOrder(keys), []);
  const drag = useCallback((key: string) => actions.current.onDragShortcut?.(key), []);
  const visibleKeys = items.map(shortcutKey);
  const [ids, setIds] = useState(visibleKeys);
  if (ids.length !== visibleKeys.length || ids.some((key, i) => visibleKeys[i] !== key)) setIds(visibleKeys);
  // The captured grip keeps its original ids while the rest of the list previews a folder.
  const projected = preview?.items.map(shortcutKey);
  const { host, more, cut } = useShortcutRows(editing, expanded, JSON.stringify(projected ?? ids));
  const clipped = expanded ? null : cut;
  return (
    <div ref={region} data-shortcut-list="" data-folder-preview={preview?.name} className="flow-root min-w-0">
      {/* Contain the focus gutter’s negative margins at both auto and animated heights. */}
      <FollowHeight
        track="rows"
        watch={editing ? `editing:${preview?.name ?? filter}` : `browse:${filter}:${expanded}`}
        className={cn(
          'group/rows -m-1 flow-root',
          editing ? 'data-layout-owned:relative data-layout-owned:z-20' : 'data-layout-owned:overflow-clip',
        )}
      >
        <div
          ref={host}
          className={cn(
            'box-content p-1',
            !editing && 'overflow-clip group-data-layout-owned/rows:overflow-visible',
            !editing && !expanded && 'max-h-28 pointer-coarse:max-h-34',
          )}
        >
          <PresenceList<TagGroup | string>
            local
            resetKey={preview?.name ?? filter}
            items={preview?.items ?? items}
            getKey={shortcutKey}
            variant="grid"
            fallbackFocus={() => trigger.current}
          >
            {(entries, ref) => (
              <ul
                ref={ref}
                id={id}
                onPointerDown={(event) => {
                  // Keep the caret and ring through a mouse pick, not a blur/refocus on click.
                  if (
                    !editing &&
                    event.pointerType === 'mouse' &&
                    event.button === 0 &&
                    (event.target as Element).closest('button')
                  )
                    event.preventDefault();
                }}
                className={cn('relative flex flex-wrap items-center gap-2', preview && 'min-h-12 content-start')}
              >
                {entries.map(({ item, key, leaving }, index) => {
                  const group = typeof item === 'string' ? null : item;
                  const name = typeof item === 'string' ? item : item.name || '未命名标签组';
                  const terms = group?.tags ?? [name];
                  const active = editing ? marked.includes(key) : selection.has(terms);
                  const colors = group ? GROUP_COLORS : tagChipColors(name, categoryOf(name));
                  const gripInk = active || !colors ? 'ripple-primary' : group ? 'ripple-secondary' : undefined;
                  const hidden = clipped !== null && index >= clipped && !leaving;
                  return (
                    <li
                      key={key}
                      data-presence-key={key}
                      data-chip-accent={gripInk === 'ripple-primary' ? 'primary' : undefined}
                      data-can-grow={!active ? '' : undefined}
                      inert={hidden || undefined}
                      className={cn(
                        'flex h-8 max-w-full origin-left items-center rounded-sm data-crossing:z-1 pointer-coarse:my-1',
                        hidden && 'invisible group-data-layout-owned/rows:visible',
                        editing && SORTABLE_GROUP,
                        editing &&
                          'scroll-mt-14 data-dragging:pointer-events-none data-dragging:z-30 data-returning:z-30 data-over-rail:opacity-30 data-over-rail:[&>span>span:last-child]:opacity-0',
                        active ? SELECTED : (colors ?? 'bg-surface-container-high text-on-surface-variant'),
                      )}
                    >
                      <span className="flex h-full min-w-0 origin-left items-center">
                        {prepared && (ids.length > 1 || onDragShortcut) && (
                          <span hidden={!editing} className={editing ? 'flex shrink-0' : undefined}>
                            <Grip
                              compact
                              ink={gripInk}
                              name={name}
                              id={key}
                              ids={projected && key !== preview?.key ? projected : ids}
                              onOrder={reorder}
                              onDragStart={onDragShortcut ? drag : undefined}
                            />
                          </span>
                        )}
                        <QuickTag
                          item={item}
                          active={active}
                          fitCheck={!editing && !expanded && fitted.includes(key)}
                          colors={colors}
                          editingGroup={!!group && editing}
                          onPick={pick}
                        />
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </PresenceList>
          {/* The empty message replaces the first row; it must not sit below the shrinking viewport. */}
          {!preview && filter !== ALL && !items.length && (
            <p
              className={cn(
                'text-body-s text-on-surface-variant',
                editing ? 'flex min-h-8 items-center pointer-coarse:min-h-10' : 'py-2',
              )}
            >
              {editing ? '暂无标签，可在上方添加' : '此分组暂无标签'}
            </p>
          )}
        </div>
      </FollowHeight>
      <div ref={more} hidden={cut === null} className="flex justify-center pt-2 pointer-coarse:pt-3">
        <Button
          size="xs"
          variant="text"
          aria-controls={id}
          aria-expanded={expanded}
          trailingIcon={
            <MdExpandMore
              data-motion-spring="list"
              className={cn('spring-fast-spatial transition-[rotate]', expanded && 'rotate-180')}
            />
          }
          onClick={(event) => {
            // A long list can shrink past the viewport. Bring its start back into
            // view instead of letting the browser clamp us to the page footer.
            const panel = event.currentTarget.closest('section');
            const scroller = getAppScroller();
            if (
              expanded &&
              panel &&
              scroller &&
              panel.getBoundingClientRect().top < scroller.getBoundingClientRect().top
            ) {
              scrollAppToElement(panel);
            }
            setExpanded(!expanded);
          }}
        >
          {expanded ? '收起' : `展开余下 ${items.length - (cut ?? 0)} 项`}
        </Button>
      </div>
    </div>
  );
}

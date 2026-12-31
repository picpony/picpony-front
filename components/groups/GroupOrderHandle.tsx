'use client';

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { MdArrowDownward, MdArrowUpward, MdDragIndicator } from 'react-icons/md';
import IconButton from '@/components/IconButton';
import Menu from '@/components/Menu';
import { cn } from '@/lib/utils';
import { startGroupDrag, type GroupDropTarget } from './groupDrag';

/** Preview order stays local to the gesture; only a drop changes the list. */
export const SORTABLE_GROUP = 'relative data-dragging:z-10 data-dragging:shadow-e2 data-returning:z-1';

interface Props<T extends string | number> {
  name: string;
  id: T;
  ids: readonly T[];
  onOrder: (ids: T[]) => void;
  onDragStart?: (id: T) => GroupDropTarget | undefined;
  /** Match the keys PresenceList uses when tags and saved groups share one container. */
  getKey?: (id: T) => string;
  compact?: boolean;
  ink?: 'ripple-primary' | 'ripple-secondary';
}

/** Capture the grip only: a touch anywhere else still scrolls the page. */
export default function GroupOrderHandle<T extends string | number>({
  name,
  id,
  ids,
  onOrder,
  onDragStart,
  getKey = String,
  compact = false,
  ink,
}: Props<T>) {
  const anchor = useRef<HTMLButtonElement>(null);
  // Do not construct a Popover for every item in a newly opened editor. Keep the first one
  // mounted after use so Menu can finish (and reverse) its own exit.
  const [open, setOpen] = useState<boolean | null>(null);
  const active = useRef<{ ids: readonly T[]; cancel: () => void } | null>(null);
  const suppressClick = useRef(false);
  const index = ids.indexOf(id);
  const sortable = ids.length > 1;
  useEffect(() => () => active.current?.cancel(), []);
  useEffect(() => {
    const drag = active.current;
    if (drag && (drag.ids.length !== ids.length || drag.ids.some((key, i) => ids[i] !== key))) drag.cancel();
  }, [ids]);

  const move = (to: number) => {
    if (index < 0 || to === index || to < 0 || to >= ids.length) return;
    const next = [...ids];
    next.splice(index, 1);
    next.splice(to, 0, id);
    onOrder(next);
  };

  const start = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!event.isPrimary || event.button !== 0 || active.current) return;
    // The anchor is not an outside press for Popover. Dismiss on press, before a drag
    // can move its anchor, and consume the matching click instead of reopening the menu.
    const dismiss = open === true;
    if (dismiss) setOpen(false);
    suppressClick.current = dismiss;
    const cancel = startGroupDrag(
      event.currentTarget,
      event.nativeEvent,
      ids.map(getKey),
      index,
      compact,
      (dragged) => {
        suppressClick.current = dismiss || dragged;
        active.current = null;
      },
      move,
      onDragStart && (() => onDragStart(id)),
    );
    if (cancel) active.current = { ids, cancel };
  };

  if ((!sortable && !onDragStart) || index < 0) return null;
  const label = sortable ? `调整「${name}」的顺序` : `拖动「${name}」至分组`;
  return (
    <>
      <IconButton
        ref={anchor}
        aria-label={label}
        tooltip={false}
        aria-haspopup={sortable ? 'menu' : undefined}
        aria-expanded={sortable ? open === true : undefined}
        tabIndex={sortable ? undefined : -1}
        icon={
          <MdDragIndicator className="glyph-motion:transition-transform glyph-motion:spring-fast-spatial glyph-motion:group-data-gripping/grip:scale-x-75" />
        }
        size="sm"
        variant={compact ? 'on-container' : 'standard'}
        className={cn(
          'group/grip cursor-grab! data-gripping:cursor-grabbing!',
          ink,
          compact &&
            'rounded-sm pointer-coarse:w-7 pointer-coarse:[&>svg]:size-4! pointer-coarse:after:-left-1 pointer-coarse:after:right-0',
        )}
        style={{ touchAction: 'none' }}
        onPointerDown={start}
        onClick={(event) => {
          if (sortable && !active.current && (!event.detail || !suppressClick.current)) setOpen((shown) => !shown);
        }}
      />
      {sortable && open !== null && (
        <Menu
          open={open}
          onClose={() => setOpen(false)}
          anchorRef={anchor}
          aria-label={label}
          items={[
            { value: 'previous', label: compact ? '前移' : '上移', icon: <MdArrowUpward />, disabled: index === 0 },
            {
              value: 'next',
              label: compact ? '后移' : '下移',
              icon: <MdArrowDownward />,
              disabled: index === ids.length - 1,
            },
          ]}
          onSelect={(value) => move(index + (value === 'previous' ? -1 : 1))}
        />
      )}
    </>
  );
}

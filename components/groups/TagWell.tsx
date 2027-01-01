'use client';

import { useId, type ReactNode } from 'react';
import Chip from '@/components/Chip';
import EmptyState from '@/components/EmptyState';
import FollowHeight from '@/components/FollowHeight';
import PresenceList from '@/components/PresenceList';
import SectionHeading from '@/components/SectionHeading';
import { tagChipColors } from '@/lib/tagCategories';
import { useChipRemovalFocus } from '@/lib/useChipRemovalFocus';
import { cn } from '@/lib/utils';

interface TagWellProps {
  title: string;
  /** A glyph before the title, at the dense size. */
  icon?: ReactNode;
  tags: readonly string[];
  categories: Record<string, string>;
  /** The list's cap, shown as `n / max`; without one the heading shows the count alone. */
  max?: number;
  onRemove: (tag: string) => void;
  /** Return to the tag field when the last chip is dismissed with the keyboard. */
  fallbackFocus: () => void;
  /** The sentence for an empty list. */
  empty: string;
  /** The list's own complaint (nothing in it yet, over its cap) — under the well, as a field's. */
  error?: ReactNode;
  disabled?: boolean;
  /** Animate insertions, removals and category-driven placement within the well. */
  animated?: boolean;
  /** The heading's level: 3 inside a dialog (under its title), 2 directly under a page's `<h1>`. */
  level?: 2 | 3;
  className?: string;
}

type TagChipRowProps = Pick<
  TagWellProps,
  'tags' | 'categories' | 'onRemove' | 'fallbackFocus' | 'disabled' | 'animated'
> & {
  /** Inside a field, collapse the row when empty instead of showing a standalone well. */
  empty?: string;
  label?: string;
  describedBy?: string;
  displayName?: (tag: string) => string;
};

export function TagChipRow({
  tags,
  categories,
  onRemove,
  fallbackFocus,
  disabled,
  animated,
  empty,
  label,
  describedBy,
  displayName,
}: TagChipRowProps) {
  const removalFocus = useChipRemovalFocus(fallbackFocus);
  const isEmpty = tags.length === 0;
  const row = (items: readonly string[], ref?: (node: HTMLElement | null) => void) => (
    <div
      ref={ref}
      {...(animated ? {} : removalFocus)}
      data-tag-well={empty ? '' : undefined}
      role={isEmpty ? undefined : 'list'}
      aria-label={isEmpty ? undefined : label}
      aria-describedby={describedBy}
      className={cn(
        'relative flex items-center',
        isEmpty ? 'justify-center' : 'flex-wrap content-start gap-2',
        empty ? 'min-h-14 rounded-md bg-surface-container-highest p-3 forced-boundary' : !isEmpty && 'px-3 pb-3 pt-1',
      )}
    >
      {isEmpty && empty && <EmptyState size="inline" className="py-0" title={empty} />}
      {items.map((tag) => (
        <span
          role="listitem"
          key={tag}
          data-presence-key={animated ? tag : undefined}
          className="flex max-w-full"
          onMouseDown={animated ? (event) => event.preventDefault() : undefined}
          onClickCapture={
            animated
              ? (event) => {
                  // Pointer dismissal of an already focused cross must not request a keyboard handoff.
                  const active = document.activeElement;
                  if (event.detail && active instanceof HTMLElement && event.currentTarget.contains(active))
                    active.blur();
                }
              : undefined
          }
        >
          <Chip
            variant="input"
            colors={tagChipColors(tag, categories[tag])}
            onRemove={() => onRemove(tag)}
            removeLabel={`移除 ${tag}`}
            disabled={disabled}
            title={tag}
          >
            {displayName ? displayName(tag) : tag}
          </Chip>
        </span>
      ))}
    </div>
  );
  return (
    <FollowHeight watch={tags.join('\n')}>
      {animated ? (
        <PresenceList
          local
          variant="grid"
          items={tags}
          getKey={(tag) => tag}
          fallbackFocus={() => {
            fallbackFocus();
            return null;
          }}
        >
          {(entries, ref) =>
            row(
              entries.map(({ item }) => item),
              ref,
            )
          }
        </PresenceList>
      ) : (
        row(tags)
      )}
    </FollowHeight>
  );
}

/**
 * One list of tags being built, in a group editor: a heading with its count against the cap,
 * the tags as input chips (each with its own 移除 cross), and — the way a field says it — the
 * list's complaint under it.
 *
 * The heading is a group caption (`SectionHeading level="group"`, G4-031) — it names a run of
 * chips inside a dialog's form, not a section of the page — and its count is the caption's `aside`,
 * in the error ink once the list is over its cap.
 *
 * The well **grows with its tags** and the dialog's body scrolls (R5-041): a 120px well that
 * scrolled inside a scrolling dialog put two scrollers under one finger. One container step above
 * the dialog's own tone, without a keyline: this app separates by tone.
 */
export default function TagWell({
  title,
  icon,
  tags,
  categories,
  max,
  onRemove,
  fallbackFocus,
  empty,
  error,
  disabled = false,
  animated = false,
  level = 3,
  className = '',
}: TagWellProps) {
  const headingId = useId();
  const errorId = useId();
  const over = max !== undefined && tags.length > max;
  return (
    <section aria-labelledby={headingId} className={className}>
      <SectionHeading
        as={level === 2 ? 'h2' : 'h3'}
        level="group"
        id={headingId}
        icon={icon}
        className="px-0"
        aside={
          <span className={cn('tabular-nums', over && 'text-error')}>
            {max !== undefined ? `${tags.length} / ${max}` : `${tags.length} 个`}
          </span>
        }
      >
        {title}
      </SectionHeading>
      <TagChipRow
        tags={tags}
        categories={categories}
        onRemove={onRemove}
        fallbackFocus={fallbackFocus}
        disabled={disabled}
        animated={animated}
        empty={empty}
        describedBy={error ? errorId : undefined}
      />
      {error && (
        <p id={errorId} role="alert" className="mt-1 text-body-s text-error">
          {error}
        </p>
      )}
    </section>
  );
}

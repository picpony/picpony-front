'use client';
import { useGlossaryEpoch } from '@/lib/useGlossaryEpoch';

import { useEffect, useMemo, useRef, useState, type Ref } from 'react';
import Button from '@/components/Button';
import IconButton from '@/components/IconButton';
import { MdInfoOutline } from 'react-icons/md';
import Chip from '@/components/Chip';
import EmptyState from '@/components/EmptyState';
import FollowHeight from '@/components/FollowHeight';
import { DETAIL_TAG_SECTIONS, DetailTagPlaceholder, DetailTagSection } from '@/components/detail/DetailTagSections';
import { useTooltip } from '@/components/Tooltip';
import { formatCount } from '@/lib/format';
import { getImageHeroNavigation } from '@/lib/hero/runtime';
import { tagCategory, tagCategoryChip, tagChipColors } from '@/lib/tagCategories';
import { tagTranslationKey } from '@/lib/tagTranslations';

const TAG_BATCH_SIZE = 80;
const RELATION_TAG_BATCH_SIZE = 32;

export type TagGroups = { artists: string[]; ocs: string[]; regularTags: string[] };
export const EMPTY_TAG_GROUPS: TagGroups = { artists: [], ocs: [], regularTags: [] };

/** Bucket the entire list before slicing it. Preserve source order within each category. */
export function groupTags(tags: string[] | undefined, categories?: Record<string, string>): TagGroups {
  if (!tags?.length) return EMPTY_TAG_GROUPS;
  const artists: string[] = [];
  const ocs: string[] = [];
  const buckets: string[][] = [];
  tags.forEach((tag) => {
    const lower = tag.toLowerCase();
    if (lower.startsWith('artist:')) artists.push(tag.slice(7));
    else if (lower.startsWith('oc:')) ocs.push(tag.slice(3));
    else if (!lower.startsWith('spoiler:') && !lower.startsWith('suggestion:')) {
      const { order } = tagCategory(categories?.[tagTranslationKey(tag)], tag);
      (buckets[order] ??= []).push(tag);
    }
  });
  return { artists, ocs, regularTags: buckets.flat() };
}

export type TagSection = 'artists' | 'ocs' | 'regular';

export interface VisibleTagLimits {
  imageId: number;
  artists: number;
  ocs: number;
  regular: number;
}

export const BATCH_SIZES: Record<TagSection, number> = {
  artists: RELATION_TAG_BATCH_SIZE,
  ocs: RELATION_TAG_BATCH_SIZE,
  regular: TAG_BATCH_SIZE,
};

/** The tags a section shows under the given limits — also what the next batch would add. */
export function visibleTagsOf(groups: TagGroups, limits: VisibleTagLimits): string[] {
  return [
    ...groups.artists.slice(0, limits.artists).map((tag) => `artist:${tag}`),
    ...groups.ocs.slice(0, limits.ocs).map((tag) => `oc:${tag}`),
    ...groups.regularTags.slice(0, limits.regular),
  ];
}

interface TagListProps {
  tags: string[] | undefined;
  /** Keep only the regular heading on screen while values wait for publication. */
  pending?: boolean;
  visibleTagLimits: VisibleTagLimits;
  /**
   * The glossary's Chinese names as far as they are known (keys as `tagTranslationKey` makes
   * them), or `undefined` when the reader turned them off.
   */
  translations?: Record<string, string | null>;
  /** Colour can arrive independently of a name: it never changes the width of a chip. */
  categories?: Record<string, string>;
  /** Picture counts per tag as far as they are known, or `undefined` when the reader hid them. */
  counts?: Record<string, number | null>;
  onTagClick: (tag: string) => void;
  /** Reveal a section's next batch — the caller fetches its names first, then widens the limit. */
  onShowMore: (section: TagSection) => void;
  /** The section whose next batch is being prepared. */
  preparing?: TagSection | null;
}

function TagChip({
  tag,
  label,
  count,
  colors,
  onClick,
}: {
  tag: string;
  label: string;
  count: number | null | undefined;
  colors?: string;
  onClick: () => void;
}) {
  const translated = label !== tag;
  /* The real tag, on demand: a translated chip shows the glossary's name, and two tags can share
     one (两个都叫 「碧琪」). Hover or focus shows it, a long press on touch; a long English name the
     chip truncates shows its whole self the same way. Keep `<Chip>` at one stable tree position
     so async translations never unmount the button or drop focus, hover or press ripples. */
  const { anchorRef, anchorProps, tooltip } = useTooltip(translated || tag.length > 24 ? tag : undefined);
  return (
    <>
      <Chip ref={anchorRef as Ref<HTMLButtonElement>} {...anchorProps} colors={colors} onClick={onClick}>
        {/* The count sits outside the truncating label: a long tag used to lose its count first. */}
        <span className="flex min-w-0 items-baseline gap-1">
          <span className="truncate">{label}</span>
          {typeof count === 'number' && (
            <span className="shrink-0 text-label-s tabular-nums">{formatCount(count)}</span>
          )}
        </span>
      </Chip>
      {tooltip}
    </>
  );
}

/**
 * How long after the list appears (or its chips change) late names still apply at once: long
 * enough for the browser's cache to answer (a microtask and the two frames publication waits),
 * short enough that a glossary read from the network does not re-flow a list somebody is reading
 * — that one waits until the list is off screen. Measured: at a second, a direct load's late
 * names were a layout shift.
 */
const SETTLE_MS = 1500;

function labelOf(name: string, translations: Record<string, string | null> | undefined, prefix = ''): string {
  const translation = translations?.[tagTranslationKey(prefix + name)];
  return typeof translation === 'string' && translation ? translation : name;
}

function buildSectionLayoutKey(
  visible: readonly string[],
  remaining: number,
  translations: Record<string, string | null> | undefined,
  counts: Record<string, number | null> | undefined,
  prefix: string,
): string {
  let key = String(remaining);
  for (let i = 0; i < visible.length; i += 1) {
    const tag = visible[i]!;
    key += `\0${labelOf(tag, translations, prefix)}`;
    if (!prefix) {
      const count = counts?.[tag];
      if (typeof count === 'number') key += `\x01${count}`;
    }
  }
  return key;
}

const LOCATION_NAVIGATION = {
  push: (href: string) => {
    if (typeof window !== 'undefined') window.location.assign(href);
  },
};

function navigateToTagSearch(prefixedTag: string) {
  (getImageHeroNavigation() ?? LOCATION_NAVIGATION).push(`/search?q=${encodeURIComponent(prefixedTag)}`);
}

/**
 * A picture's tags in three sections — artists, OCs, the rest — each a row of chips.
 *
 * **Chips never re-flow under the reader.** A translation (or a count) that arrives after the
 * chips are laid out changes every chip's width, and a whole block of rows re-wraps; so the
 * names and counts this list *shows* move to the latest known only when nobody can see the
 * move — while the list is off screen — or when its set of chips changes anyway (the next
 * batch, the next picture, names or counts switched on or off). What is already known when the
 * list first renders (the server's first paint) is simply there, and what the browser's cache
 * answers in the first moments after it appears (`SETTLE_MS`) is too.
 */
export default function TagList({
  tags,
  pending = false,
  visibleTagLimits,
  translations,
  categories,
  counts,
  onTagClick,
  onShowMore,
  preparing = null,
}: TagListProps) {
  const epoch = useGlossaryEpoch();
  const rootRef = useRef<HTMLDivElement>(null);

  /* Which chips, and in which mode: switching names or counts on or off is a new set, not a late
     arrival — it applies at once. */
  const chipSet = `${epoch}|${visibleTagLimits.imageId}|${visibleTagLimits.artists}|${visibleTagLimits.ocs}|${visibleTagLimits.regular}|${tags?.length ?? 0}|${translations ? 'cn' : 'en'}|${counts ? 'n' : '-'}|${pending}`;
  const [offscreen, setOffscreen] = useState(false);
  const [settledFor, setSettledFor] = useState<string | null>(null);
  const settling = settledFor !== chipSet;
  const [applied, setApplied] = useState({ chipSet, translations, categories, counts });
  if (
    !pending &&
    (applied.chipSet !== chipSet ||
      ((offscreen || settling) &&
        (applied.translations !== translations || applied.categories !== categories || applied.counts !== counts)))
  ) {
    setApplied({ chipSet, translations, categories, counts });
  }

  useEffect(() => {
    if (pending) return;
    const timer = window.setTimeout(() => setSettledFor(chipSet), SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [chipSet, pending]);

  useEffect(() => {
    if (pending) return;
    const root = rootRef.current;
    if (!root || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => setOffscreen(!entry?.isIntersecting));
    observer.observe(root);
    return () => observer.disconnect();
  }, [pending]);

  // Late colour can paint immediately, but moving a chip follows the same gate as resizing it.
  const { artists, ocs, regularTags } = useMemo(() => groupTags(tags, applied.categories), [tags, applied.categories]);
  const appliedTranslations = applied.translations;
  const appliedCounts = applied.counts;
  const limitArtists = visibleTagLimits.artists;
  const limitOcs = visibleTagLimits.ocs;
  const limitRegular = visibleTagLimits.regular;

  const preparedSections = useMemo(
    () =>
      DETAIL_TAG_SECTIONS.map((section) => {
        const list = section.key === 'artists' ? artists : section.key === 'ocs' ? ocs : regularTags;
        const limit = section.key === 'artists' ? limitArtists : section.key === 'ocs' ? limitOcs : limitRegular;
        const visible = list.slice(0, limit);
        const remaining = list.length - visible.length;
        const show = section.key === 'regular' || (!pending && visible.length > 0);
        // Measure only changes that can wrap a row, after the Hero publication gate opens.
        const layoutKey = !show
          ? 'empty'
          : pending
            ? 'pending'
            : buildSectionLayoutKey(visible, remaining, appliedTranslations, appliedCounts, section.prefix);
        return {
          section,
          colors: section.category ? tagCategoryChip(section.category) : undefined,
          visible,
          remaining,
          show,
          layoutKey,
        };
      }),
    [appliedCounts, appliedTranslations, artists, limitArtists, limitOcs, limitRegular, ocs, pending, regularTags],
  );

  return (
    <div ref={rootRef}>
      {preparedSections.map(({ section, colors, visible, remaining, show, layoutKey }) => {
        const isRegular = section.key === 'regular';
        const content =
          visible.length === 0 ? (
            <EmptyState size="inline" title="暂无标签" entrance={false} />
          ) : (
            <>
              <div className="flex flex-wrap gap-2">
                {visible.map((tag) => {
                  const full = section.prefix + tag;
                  const chip = (
                    <TagChip
                      key={tag}
                      tag={tag}
                      label={labelOf(tag, appliedTranslations, section.prefix)}
                      count={isRegular ? appliedCounts?.[tag] : undefined}
                      colors={colors ?? tagChipColors(tag, categories?.[tagTranslationKey(full)])}
                      onClick={() => (section.prefix ? navigateToTagSearch(full) : onTagClick(full))}
                    />
                  );
                  if (!section.prefix) return chip;
                  return (
                    <span key={tag} className="inline-flex min-w-0 max-w-full items-center gap-1">
                      {chip}
                      <IconButton
                        icon={<MdInfoOutline />}
                        size="sm"
                        aria-label={'查看词条 ' + full}
                        onClick={() => onTagClick(full)}
                      />
                    </span>
                  );
                })}
              </div>
              {remaining > 0 && (
                <Button
                  variant="text"
                  size="xs"
                  className="-ms-3 mt-3 tabular-nums sm:-ms-4"
                  loading={preparing === section.key}
                  onClick={() => onShowMore(section.key)}
                >
                  {section.more}（剩余 {formatCount(remaining)}）
                </Button>
              )}
            </>
          );
        return (
          <FollowHeight key={section.key} watch={layoutKey}>
            {show && (
              <div
                data-image-detail-tag-arrival={!isRegular ? '' : undefined}
                className={!isRegular ? 'pb-5' : undefined}
              >
                <DetailTagSection section={section}>
                  {pending ? (
                    <DetailTagPlaceholder />
                  ) : isRegular ? (
                    <div data-image-detail-tag-arrival="">{content}</div>
                  ) : (
                    content
                  )}
                </DetailTagSection>
              </div>
            )}
          </FollowHeight>
        );
      })}
    </div>
  );
}

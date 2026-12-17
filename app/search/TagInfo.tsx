'use client';

import Badge from '@/components/Badge';
import MarkdownRenderer from '@/components/MarkdownRenderer';
import { SkeletonText } from '@/components/Skeleton';
import { formatCount } from '@/lib/format';
import { useResource } from '@/lib/resource';
import { tagEntry } from '@/lib/resources';
import { tagCategory, tagChipColors } from '@/lib/tagCategories';

/**
 * The dictionary's entry for a one-tag search: a definition grid between the field and the
 * feed — the Chinese name, the usage count, the category and the aliases in two columns, and
 * the description across both.
 *
 * This is the arrangement the page had before it was folded into the results caption behind
 * 标签简介; it is restored here on the resources API (`tagEntry`, the read suggestions share).
 * It is read beside the feed's request, so it stays whatever the feed does, and a tag the
 * dictionary has no row for — or a failed read — shows nothing, as it did.
 */
export default function TagInfo({ tag }: { tag: string }) {
  const read = useResource(tagEntry, { tag: tag.toLowerCase() });
  const entry = read.data;

  if (entry === undefined) {
    /* The grid's own shape while the answer is on its way. */
    return read.error !== undefined ? null : (
      <div aria-hidden="true" className="mb-6 grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
        <SkeletonText lines={2} />
        <SkeletonText lines={2} delay={180} />
      </div>
    );
  }
  if (!entry) return null;

  return (
    <div className="mb-6 grid grid-cols-1 gap-x-6 gap-y-2 text-body-m text-on-surface-variant sm:grid-cols-2">
      {entry.cn && (
        <div>
          <span className="text-body-s text-outline">中文翻译</span>
          <p className="text-on-surface">{entry.cn}</p>
        </div>
      )}
      {entry.count > 0 && (
        <div>
          <span className="text-body-s text-outline">使用量</span>
          <p className="text-on-surface">{formatCount(entry.count)}</p>
        </div>
      )}
      {entry.category && (
        <div>
          <span className="text-body-s text-outline">分类</span>
          <div className="mt-0.5 flex">
            <Badge colors={tagChipColors(entry.en, entry.category)}>
              {tagCategory(entry.category, entry.en).label}
            </Badge>
          </div>
        </div>
      )}
      {entry.aliases.length > 0 && (
        <div>
          <span className="text-body-s text-outline">别名</span>
          <div className="mt-0.5 flex flex-wrap gap-1">
            {entry.aliases.map((alias) => (
              <Badge key={alias}>{alias}</Badge>
            ))}
          </div>
        </div>
      )}
      {entry.description && (
        <div className="sm:col-span-2">
          <span className="text-body-s text-outline">标签简介</span>
          <div className="text-on-surface">
            <MarkdownRenderer content={entry.description} />
          </div>
        </div>
      )}
    </div>
  );
}

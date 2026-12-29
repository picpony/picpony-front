'use client';

import { useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { Input } from '@/components/Input';
import Popover, { estimateMenuHeight, suggestionRow } from '@/components/Popover';
import { SKIP, useResource } from '@/lib/resource';
import { tagCategoryDot } from '@/lib/tagCategories';
import { useCombobox, useSuggestionQuery } from '@/lib/useCombobox';
import { formatCount } from '@/lib/format';
import { cn } from '@/lib/utils';
import { derpiTagSearch } from './resources';
import type { DerpiTagRow } from './model';

const MIN_QUERY = 2;

/** One line — the tag's own name — so the row keeps the dense density step. */
const ROW = suggestionRow({ variant: 'menu' });

/**
 * The create dialog's 英文标签 field, with Derpibooru's tags as suggestions — `useCombobox`
 * (R9-032): the arrows move a cursor through the list, Enter picks it (or, with none chosen,
 * submits the form), Escape closes the list and leaves the dialog open. A lookup waits for
 * typing to pause, a new one abandons the last, and an IME's composition asks nothing.
 */
export default function TagSuggestField({
  id,
  value,
  onChange,
  onPick,
  error,
  readOnly,
  label = '英文标签',
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  onPick: (tag: DerpiTagRow) => void;
  error?: ReactNode;
  readOnly?: boolean;
  label?: string;
}) {
  const anchorRef = useRef<HTMLDivElement>(null);
  const { keyword: query, lookup, cancel } = useSuggestionQuery();
  const [open, setOpen] = useState(false);

  const read = useResource(derpiTagSearch, query ? { query } : SKIP, {
    keepPrevious: 'glossary-suggest',
  });
  const options = query ? (read.data ?? []) : [];

  const lookUp = (text: string) => {
    const term = text.trim();
    lookup(term.length >= MIN_QUERY ? term : '');
    if (term.length >= MIN_QUERY) setOpen(true);
  };

  const box = useCombobox({
    options,
    disabled: readOnly,
    open,
    onOpenChange: setOpen,
    onSelect: (tag) => {
      lookup('');
      onPick(tag);
    },
    onCompositionStart: cancel,
    onCompositionEnd: (committed) => lookUp(committed),
    resetKey: query,
  });

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    onChange(event.target.value);
    if (box.isComposing()) return;
    lookUp(event.target.value);
  };

  return (
    <>
      <Input
        shellRef={anchorRef}
        id={id}
        label={label}
        required
        value={value}
        readOnly={readOnly}
        error={error}
        placeholder="例如：twilight sparkle"
        className="font-mono"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        helper="输入两个以上字母后显示 Derpibooru 的标签建议"
        {...box.inputProps}
        onChange={handleChange}
        onBlur={() => setOpen(false)}
      />
      <Popover
        open={box.isOpen}
        onClose={() => setOpen(false)}
        anchorRef={anchorRef}
        variant="field"
        maxHeight={288}
        estimatedHeight={estimateMenuHeight(options.length, ROW.height)}
        {...box.listboxProps}
        aria-label="Derpibooru 标签建议"
      >
        {options.map((tag, index) => (
          <div key={tag.name} {...box.getOptionProps(index)} className={cn(ROW.className, box.optionClassName(index))}>
            <span className="grid size-6 shrink-0 place-items-center" aria-hidden="true">
              <span className={cn('size-2.5 rounded-full', tagCategoryDot(tag.category, tag.name))} />
            </span>
            <span className="min-w-0 flex-1 truncate font-mono text-label-l text-on-surface">{tag.name}</span>
            <span className="shrink-0 text-label-m tabular-nums text-on-surface-variant">
              {`${formatCount(tag.images)} 图`}
            </span>
          </div>
        ))}
      </Popover>
    </>
  );
}

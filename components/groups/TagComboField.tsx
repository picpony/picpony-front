'use client';

import { forwardRef, useImperativeHandle, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { MdAdd, MdSearch } from 'react-icons/md';
import IconButton from '@/components/IconButton';
import { Input } from '@/components/Input';
import Popover, { estimateMenuHeight, suggestionRow } from '@/components/Popover';
import type { TagSuggestion } from '@/lib/api/semantic';
import { formatCount } from '@/lib/format';
import { ICON } from '@/lib/icons';
import { SKIP, useResource } from '@/lib/resource';
import { tagSuggestions } from '@/lib/resources';
import { tagCategory, tagCategoryDot } from '@/lib/tagCategories';
import { artistTag, isArtistTag, lookupTerm, splitTags } from '@/lib/tagInput';
import { useCombobox, useSuggestionQuery } from '@/lib/useCombobox';
import { cn } from '@/lib/utils';

/** The ordinary autocomplete row, at 56dp: each one is a name over its English tag. */
const ROW = suggestionRow({ variant: 'menu', lines: 2 });

const HAN = /[㐀-鿿]/;

export interface TagComboFieldHandle {
  focus: () => void;
  /** Finish an inline edit without losing a tag still in the field. */
  commit: () => boolean;
}

/** Keep suggestion colours in the form, not in the tag strings saved to the server. */
export function usePickedTagCategories() {
  const [categories, setCategories] = useState<Record<string, string>>({});
  const remember = (tag: string, category: string) => {
    if (category) setCategories((current) => ({ ...current, [tag]: category }));
  };
  return { categories, remember };
}

interface TagComboFieldProps {
  label: string;
  placeholder?: string;
  /** Tags already in the list being built; the suggestions leave them out. */
  chosen: ReadonlySet<string>;
  /** A pick or typed tags. Return false to leave a rejected draft available for correction. */
  onAdd: (tags: string[], picked?: TagSuggestion) => void | number | boolean;
  onPickCategory?: (tag: string, category: string) => void;
  /** Both upload fields accept artist picks. Only the dedicated field restricts results. */
  scope?: 'artists' | 'upload';
  /** Shortcuts and artist names can contain Chinese without a dictionary match. */
  allowChinese?: boolean;
  disabled?: boolean;
  /** The list's own complaint (full, a duplicate), shown under the field. */
  error?: ReactNode;
  helper?: ReactNode;
}

function suggestionName(tag: TagSuggestion, upload: boolean) {
  return upload && isArtistTag(tag.en, tag.category) ? artistTag(tag.en) : tag.en.toLowerCase();
}

/**
 * The one field for adding tags to a list — a block group's, a tag group's, an upload's.
 *
 * **It is `useCombobox`** (R5-036): no suggestion is active until the arrows move into the list,
 * so Enter adds what was typed — free text works, the way it must when the dictionary is slow or
 * does not know the tag — and Enter on an arrowed-to row adds that row. A press on a row does not
 * take focus from the field, so the next tag can be typed at once (R5-038); Tab moves on, Escape
 * closes the list and leaves the dialog open. An IME's composition never triggers a lookup.
 *
 * **The suggestions are the site's dictionary** (`tagSuggestions`, the search screen's source):
 * Chinese names match their English tags.
 * Typed Chinese with no row chosen is not a tag, so Enter then asks for a pick instead of adding
 * a name nothing is tagged with. Search shortcuts and artist names opt into Chinese free text.
 */
const TagComboField = forwardRef<TagComboFieldHandle, TagComboFieldProps>(function TagComboField(
  {
    label,
    placeholder = '输入标签，回车添加',
    chosen,
    onAdd,
    onPickCategory,
    scope,
    allowChinese = false,
    disabled = false,
    error,
    helper,
  },
  ref,
) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const { keyword, lookup, cancel } = useSuggestionQuery();
  const [listOpen, setListOpen] = useState(false);
  const [hint, setHint] = useState<string | null>(null);

  const read = useResource(tagSuggestions, keyword ? { keyword } : SKIP, {
    keepPrevious: 'group-tag-field',
  });
  const artists = scope === 'artists';
  const options = useMemo(() => {
    if (!keyword || !read.data) return [];
    return read.data
      .filter((tag) => {
        if (artists && !isArtistTag(tag.en, tag.category)) return false;
        return !chosen.has(suggestionName(tag, !!scope));
      })
      .slice(0, 10);
  }, [keyword, read.data, chosen, scope, artists]);

  const lookUp = (value: string) => {
    const term = lookupTerm(value);
    lookup(artists && !HAN.test(term) ? artistTag(term) : term);
    if (term) setListOpen(true);
  };

  const reset = () => {
    setText('');
    lookup('');
    setListOpen(false);
  };

  const canAdd = (tag: string) => allowChinese || !HAN.test(tag) || (scope === 'upload' && isArtistTag(tag));

  const addTyped = () => {
    const tags = splitTags(text);
    if (tags.length === 0) return true;
    if (!tags.every(canAdd)) {
      setHint('中文名称请从建议中选择对应的标签');
      setListOpen(true);
      return false;
    }
    if (onAdd(tags) === false) return false;
    reset();
    return true;
  };
  useImperativeHandle(ref, () => ({ focus: () => inputRef.current?.focus(), commit: addTyped }));

  const box = useCombobox({
    completeOnTab: true,
    options,
    getOptionKey: (tag) => tag.en.toLowerCase(),
    disabled,
    open: listOpen,
    onOpenChange: setListOpen,
    onSelect: (tag) => {
      /* Typed tags before the one being looked up go in with the pick: 「pony, flutt」 then a
         pick of fluttershy adds both. */
      const earlier = splitTags(text, { beforeLast: true }).filter(canAdd);
      const name = suggestionName(tag, !!scope);
      if (onAdd([...earlier, name], tag) === false) return;
      // Remember the dictionary key: a bare artist suggestion is also a match when typed later.
      onPickCategory?.(tag.en.toLowerCase(), tag.category);
      reset();
      setHint(null);
    },
    onEnterWithoutActive: addTyped,
    onCompositionStart: cancel,
    onCompositionEnd: (committed) => lookUp(committed),
    resetKey: keyword,
  });

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    setText(event.target.value);
    setHint(null);
    if (box.isComposing()) return;
    lookUp(event.target.value);
  };

  return (
    <div>
      <Input
        shellRef={wrapRef}
        ref={inputRef}
        type="text"
        label={label}
        icon={<MdSearch size={ICON.standard} />}
        value={text}
        onChange={handleChange}
        placeholder={placeholder}
        disabled={disabled}
        error={hint ?? error}
        helper={helper}
        /* A tag is a name, not prose: no capitalising, no correction, no form history laid
             over the dictionary's own list. */
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        enterKeyHint="done"
        {...box.inputProps}
        onBlur={() => setListOpen(false)}
        trailing={
          /* Enter's twin, for a keyboard without one in reach and for anyone who does not
               think to press it. It adds what was typed; a suggestion is added by its row. */
          <IconButton
            aria-label={artists ? '添加艺术家' : '添加标签'}
            icon={<MdAdd />}
            disabled={disabled || splitTags(text).length === 0}
            /* The field keeps the caret, and a phone its keyboard. */
            onPointerDown={(event) => event.preventDefault()}
            onClick={addTyped}
          />
        }
      />
      <Popover
        open={box.isOpen}
        onClose={() => setListOpen(false)}
        anchorRef={wrapRef}
        variant="field"
        maxHeight={288}
        estimatedHeight={estimateMenuHeight(options.length, ROW.height)}
        {...box.listboxProps}
        aria-label={artists ? '艺术家建议' : '标签建议'}
      >
        {options.map((tag, index) => (
          <div key={tag.en} {...box.getOptionProps(index)} className={cn(ROW.className, box.optionClassName(index))}>
            <span className="grid size-6 shrink-0 place-items-center" aria-hidden="true">
              <span className={cn('size-2.5 rounded-full', tagCategoryDot(tag.category, tag.en))} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-label-l text-on-surface">{tag.cn || tag.en}</span>
              <span className="block truncate text-body-s text-on-surface-variant">
                {tag.cn
                  ? `${tag.en} · ${tagCategory(tag.category, tag.en).label}`
                  : tagCategory(tag.category, tag.en).label}
              </span>
            </span>
            <span className="shrink-0 text-label-m tabular-nums text-on-surface-variant">
              <span className="sr-only">约 </span>
              {formatCount(tag.count)}
              <span className="sr-only"> 张</span>
            </span>
          </div>
        ))}
      </Popover>
    </div>
  );
});

export default TagComboField;

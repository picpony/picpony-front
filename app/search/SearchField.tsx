'use client';

import { useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { MdDeleteSweep, MdHistory, MdOutlineLocalOffer, MdWarningAmber } from 'react-icons/md';
import Button from '@/components/Button';
import Collapse from '@/components/Collapse';
import IconButton from '@/components/IconButton';
import { SearchGlyph } from '@/components/icons/SearchGlyph';
import Popover, { estimateMenuHeight, suggestionRow } from '@/components/Popover';
import SearchInput from '@/components/SearchInput';
import { showToast } from '@/components/Toast';
import type { TagSuggestion } from '@/lib/api/semantic';
import { getAppScroller } from '@/lib/appScroller';
import { MEDIA } from '@/lib/constants';
import { formatCount } from '@/lib/format';
import { useSession } from '@/lib/hooks';
import { ICON } from '@/lib/icons';
import { SKIP, useResource } from '@/lib/resource';
import { tagSuggestions } from '@/lib/resources';
import { scrollAppToElement } from '@/lib/scrollTo';
import { hasCjk } from '@/lib/searchQuery';
import { useAccountSettingsReady } from '@/lib/settingsSync';
import { shortcutSelection, toggleShortcut } from '@/lib/shortcutSelection';
import { tagCategory, tagCategoryDot } from '@/lib/tagCategories';
import { useCombobox, useSuggestionQuery } from '@/lib/useCombobox';
import { cn } from '@/lib/utils';
import { clearSearchHistory, readSearchHistory } from './searchHistory';
import SearchShortcuts from './SearchShortcuts';
import { useShortcutPlacement } from './shortcutMotion';
import { animateTagFill } from './tagFill';
import { useQuickTags } from './useQuickTags';

type FieldOption = { kind: 'recent'; query: string } | { kind: 'clear-recent' } | { kind: 'tag'; tag: TagSuggestion };

/** The separators between the terms a suggestion can replace — a comma, or an operator. */
const SEPARATORS = /(?:,|，| OR | AND |\|\||&&|\n)/gi;

/** The term the caret is in: its bounds, its leading operators (`-`, `!`, `~`), the tag typed. */
function termAt(value: string, caret: number) {
  let start = 0;
  SEPARATORS.lastIndex = 0;
  for (let match = SEPARATORS.exec(value); match; match = SEPARATORS.exec(value)) {
    if (match.index >= caret) break;
    start = match.index + match[0].length;
  }
  SEPARATORS.lastIndex = caret;
  const next = SEPARATORS.exec(value);
  const end = next ? next.index : value.length;
  const raw = value.slice(start, end);
  const parts = /^([\s\-!~]*)(.*)$/.exec(raw);
  return { start, end, prefix: parts?.[1] ?? '', tag: (parts?.[2] ?? raw).trim() };
}

/** What to ask the dictionary for: two characters of Latin text, or one of Chinese. */
function keywordAt(value: string, caret: number): string {
  const tag = termAt(value, caret)
    .tag.replace(/["()[\]{}*]/g, '')
    .trim();
  return tag.length >= 2 || hasCjk(tag) ? tag : '';
}

/**
 * The search bar's own suggestion row — 56dp, 8dp inside the 28dp view, a 20dp corner, and
 * the 24dp leading slot `suggestionRow` sizes its padding and gap around, so the glyph sits
 * on the field's magnifier and the label on the text you typed.
 */
const ROW = suggestionRow({ variant: 'search' });

interface SearchFieldProps {
  value: string;
  onValueChange: (value: string) => void;
  /** Submit the field's text (the caller normalises it and decides whether it is a new search). */
  onSubmit: (text: string) => void;
  /** Search a recent query again. */
  onRecentPick: (query: string) => void;
  onImageSearch: () => void;
  /** A new committed result starts folded. Typing, paging and sorting retain the current disclosure. */
  resultKey?: string;
  /** Safe mode marks the tags the safe filter keeps out. */
  safeMode: boolean;
  placeholder: string;
  inputRef?: React.RefObject<HTMLInputElement | null>;
  /** Text results put the shortcut button in the toolbar; image results keep it in the field. */
  renderToolbar?: (shortcutButton: ReactNode) => ReactNode;
  /** Committed query details. */
  children?: ReactNode;
}

/**
 * The search bar, suggestions and shortcuts for the current draft.
 *
 * **The combobox is `useCombobox`**: no row is active until the arrows move into the list, so
 * Enter searches what was typed; Tab moves on; an IME's composition never triggers a lookup.
 * **The list is kept while a new lookup is in flight** (`keepPrevious`): it closed on every
 * keystroke and reopened 300ms plus a round trip later, a list blinking under the finger. With
 * nothing typed, the list is the recent searches; it opens on a press, a clear or ArrowDown —
 * never on focus alone, so arriving on the screen does not throw a panel over it.
 */
export default function SearchField({
  value,
  onValueChange,
  onSubmit,
  onRecentPick,
  onImageSearch,
  resultKey,
  safeMode,
  placeholder,
  inputRef: externalRef,
  renderToolbar,
  children,
}: SearchFieldProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const ownRef = useRef<HTMLInputElement>(null);
  const inputRef = externalRef ?? ownRef;
  const [listOpen, setListOpen] = useState(false);
  const { keyword, lookup, cancel } = useSuggestionQuery();
  const [recents, setRecents] = useState<string[]>([]);
  const { token, ready } = useSession();
  const preferencesReady = useAccountSettingsReady(token);
  const shortcutsReady = ready && preferencesReady;
  const shortcutsId = useId();
  // Defer group and dictionary reads until the first open. Keep this draft’s folder, focus
  // targets and group contributions through a close or a reversed height transition.
  const [panel, setPanel] = useState<{ result: string; open: boolean }>();
  if (panel && panel.result !== resultKey) setPanel(undefined);
  const prepared = !resultKey || !!panel;
  const showShortcuts = !resultKey || !!panel?.open;
  const quick = useQuickTags(token, shortcutsReady);
  const stack = useShortcutPlacement(quick.placement, shortcutsReady);
  const draft = prepared ? value : '';
  const [lastSelection, setSelection] = useState(() => shortcutSelection(draft));
  const selection = shortcutSelection(draft, lastSelection);
  if (selection !== lastSelection) setSelection(selection);
  const pendingFill = useRef<ReturnType<typeof toggleShortcut> | null>(null);

  const read = useResource(tagSuggestions, keyword ? { keyword } : SKIP, {
    keepPrevious: 'search-field',
  });
  const empty = value.trim() === '';
  const suggestions = keyword ? read.data : undefined;

  const options = useMemo<FieldOption[]>(() => {
    if (empty) {
      return recents.length > 0
        ? [...recents.map((query): FieldOption => ({ kind: 'recent', query })), { kind: 'clear-recent' }]
        : [];
    }
    return (suggestions ?? []).map((tag): FieldOption => ({ kind: 'tag', tag }));
  }, [empty, recents, suggestions]);

  const openRecents = () => {
    setRecents(readSearchHistory());
    setListOpen(true);
  };

  /** Schedule the lookup for the term at `caret`; a term too short to ask about closes the list. */
  const lookUp = (text: string, caret: number) => {
    const next = keywordAt(text, caret);
    lookup(next);
    if (text.trim() === '') openRecents();
    else if (next) setListOpen(true);
  };

  const insertTag = (tag: TagSuggestion) => {
    const input = inputRef.current;
    const caret = input?.selectionStart ?? value.length;
    const term = termAt(value, caret);
    const before = value.slice(0, term.start);
    const after = value.slice(term.end);
    /* A separator after the last term, so the next word typed is a new term. */
    const inserted = `${term.prefix}${tag.en}${after.trim() === '' ? ', ' : ''}`;
    const next = `${before}${inserted}${after.trim() === '' ? '' : after}`;
    onValueChange(next);
    lookup('');
    const position = before.length + inserted.length;
    requestAnimationFrame(() => {
      const field = inputRef.current;
      if (!field) return;
      field.focus({ preventScroll: true });
      field.setSelectionRange(position, position);
    });
  };

  const pick = (option: FieldOption) => {
    cancel();
    if (option.kind === 'recent') {
      lookup('');
      onRecentPick(option.query);
    } else if (option.kind === 'clear-recent') {
      clearSearchHistory();
      setRecents([]);
    } else {
      insertTag(option.tag);
    }
  };

  const box = useCombobox({
    options,
    open: listOpen,
    onOpenChange: (open) => {
      if (open && empty) setRecents(readSearchHistory());
      setListOpen(open);
    },
    onSelect: pick,
    onCompositionStart: cancel,
    onCompositionEnd: (committed) => lookUp(committed, inputRef.current?.selectionStart ?? committed.length),
    resetKey: empty ? '' : keyword,
  });

  // Commit the whole edit at once. The preview never types into the field or delays a search.
  const toggle = (key: string, tags: readonly string[], keyboard: boolean) => {
    const next = toggleShortcut(selection, key, tags);
    if (next.selection === selection) {
      showToast('请先补全搜索框中的引号或括号', 'info');
      return;
    }
    lookup('');
    setListOpen(false);
    pendingFill.current = keyboard ? null : next;
    setSelection(next.selection);
    onValueChange(next.selection.text);
    return next.selection;
  };

  useLayoutEffect(() => {
    const next = pendingFill.current;
    pendingFill.current = null;
    const input = inputRef.current;
    if (!showShortcuts || !input || !next || next.selection.text !== value) return;
    const scroller = getAppScroller();
    if (scroller) {
      const box = input.getBoundingClientRect();
      const view = scroller.getBoundingClientRect();
      if (box.top < view.top || box.bottom > view.bottom) scrollAppToElement(input);
    }
    if (!window.matchMedia(MEDIA.pointerCoarse).matches) {
      input.focus({ preventScroll: true });
      input.setSelectionRange(value.length, value.length);
    }
    return animateTagFill(input, next);
  }, [value, inputRef, showShortcuts]);

  const handleChange = (next: string) => {
    onValueChange(next);
    /* Pinyin fragments are not words: the lookup waits for the committed text. */
    if (box.isComposing()) return;
    lookUp(next, inputRef.current?.selectionStart ?? next.length);
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    lookup('');
    setListOpen(false);
    onSubmit(value);
  };

  const shortcutButton = resultKey && (
    <Button
      variant={showShortcuts ? 'tonal' : renderToolbar ? 'surface' : 'text'}
      responsiveLabel
      icon={<MdOutlineLocalOffer />}
      aria-controls={shortcutsId}
      aria-expanded={showShortcuts}
      onClick={() => {
        lookup('');
        setListOpen(false);
        setPanel({ result: resultKey, open: !showShortcuts });
      }}
    >
      快捷标签
    </Button>
  );
  const field = (
    <div key="field" className="min-w-0">
      <form role="search" onSubmit={handleSubmit} action="">
        <SearchInput
          shellRef={wrapRef}
          ref={inputRef}
          variant="search"
          value={value}
          onChange={handleChange}
          onClear={(source) => {
            lookup('');
            onValueChange('');
            if (source === 'button') openRecents();
          }}
          placeholder={placeholder}
          aria-label="搜索图片"
          /* The app bar's 搜索 finds the field by this when /search is already on screen. */
          data-search-field=""
          /* The phone keyboard's return key says 搜索, and nothing second-guesses a tag name:
             no capitalising, no autocorrect, no spellcheck underline, and no form history
             dropped over the app's own list. */
          inputMode="search"
          enterKeyHint="search"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          {...box.inputProps}
          onPointerDown={() => {
            if (empty) openRecents();
          }}
          /* Read, not opened: ArrowDown on an empty field opens the recent searches, and it can
             only open a list that has rows. */
          onFocus={() => setRecents(readSearchHistory())}
          onBlur={() => setListOpen(false)}
          trailing={
            <>
              {!renderToolbar && shortcutButton}
              <IconButton
                variant="standard"
                onClick={onImageSearch}
                aria-label="以图搜图"
                icon={<SearchGlyph image />}
                className={value ? 'compact:hidden' : undefined}
              />
              {/* The submit takes the app bar's own search glyph, so a press lifts the magnifier
                  and crosses the glint exactly as the header's 搜索 does. */}
              <Button type="submit" variant="filled" icon={<SearchGlyph />} responsiveLabel>
                搜索
              </Button>
            </>
          }
        />
        <Popover
          open={box.isOpen}
          onClose={() => setListOpen(false)}
          anchorRef={wrapRef}
          variant="search"
          {...box.listboxProps}
          aria-label={empty ? '最近搜索' : '搜索建议'}
          estimatedHeight={estimateMenuHeight(options.length, ROW.height)}
        >
          {options.map((option, index) => (
            <div
              key={
                option.kind === 'tag'
                  ? `tag:${option.tag.en}`
                  : option.kind === 'recent'
                    ? `recent:${option.query}`
                    : 'clear'
              }
              {...box.getOptionProps(index)}
              className={cn(ROW.className, box.optionClassName(index))}
            >
              <OptionRow option={option} safeMode={safeMode} />
            </div>
          ))}
        </Popover>
      </form>
    </div>
  );
  const shortcuts = prepared && (
    <SearchShortcuts
      key={token ?? 'guest'}
      token={token}
      ready={shortcutsReady}
      quick={quick}
      selection={selection}
      onToggle={toggle}
    />
  );
  const above = quick.placement === 'above';
  const shelf = resultKey ? (
    <Collapse key="shortcuts" id={shortcutsId} open={showShortcuts}>
      {shortcuts && <div className={above ? 'pb-4' : 'pt-4'}>{shortcuts}</div>}
    </Collapse>
  ) : (
    shortcuts
  );
  return (
    <>
      <div ref={stack} className={cn('flex min-w-0 flex-col', !resultKey && 'gap-4')}>
        {above ? [shelf, field] : [field, shelf]}
      </div>
      {children}
      {renderToolbar && <div className="mt-4">{renderToolbar(shortcutButton)}</div>}
    </>
  );
}

function OptionRow({ option, safeMode }: { option: FieldOption; safeMode: boolean }) {
  if (option.kind === 'recent') {
    return (
      <>
        <span className="grid size-6 shrink-0 place-items-center text-on-surface-variant" aria-hidden="true">
          <MdHistory size={ICON.standard} />
        </span>
        <span className="min-w-0 flex-1 truncate text-body-l text-on-surface">{option.query}</span>
      </>
    );
  }
  if (option.kind === 'clear-recent') {
    return (
      <>
        <span className="grid size-6 shrink-0 place-items-center text-on-surface-variant" aria-hidden="true">
          <MdDeleteSweep size={ICON.standard} />
        </span>
        <span className="min-w-0 flex-1 truncate text-body-l text-on-surface-variant">清空搜索历史</span>
      </>
    );
  }
  const { tag } = option;
  const category = tagCategory(tag.category, tag.en);
  const restricted = safeMode && tag.restricted;
  return (
    <>
      {/* The category's ink tone at 10px: a container-weight dot is invisible on the view. */}
      <span className="grid size-6 shrink-0 place-items-center" aria-hidden="true">
        <span className={cn('size-2.5 rounded-full', tagCategoryDot(tag.category, tag.en))} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-body-l text-on-surface">{tag.cn || tag.en}</span>
        <span className="block truncate text-body-s text-on-surface-variant">
          {tag.cn ? `${tag.en} · ${category.label}` : category.label}
        </span>
      </span>
      {restricted && (
        <span className="shrink-0 text-warning" role="img" aria-label="安全模式下不显示此标签的图片">
          <MdWarningAmber size={ICON.dense} aria-hidden="true" />
        </span>
      )}
      <span className="shrink-0 text-label-m tabular-nums text-on-surface-variant">
        <span className="sr-only">约 </span>
        {formatCount(tag.count)}
        <span className="sr-only"> 张</span>
      </span>
    </>
  );
}

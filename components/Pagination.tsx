'use client';

import { useRef, useState, type FocusEvent, type PointerEvent, type RefObject } from 'react';
import { TRAVEL_PX } from '@/lib/motionTokens';
import { useIntentPrefetch } from '@/lib/useIntentPrefetch';
import {
  MdCheck,
  MdExpandMore,
  MdRefresh,
  CHEVRON_LEFT,
  CHEVRON_RIGHT,
  FIRST_PAGE,
  LAST_PAGE,
} from '@/components/icons/common';
import { StepGlyph, type StepGlyphHandle } from '@/components/icons/StepGlyph';
import Button from './Button';
import IconButton from './IconButton';
import Input from './Input';
import SwapContent from './SwapContent';
import { useTooltip } from './Tooltip';
import { MdClose } from '@/components/icons/shell';
import { scrollAppToTop, scrollAppToElement } from '@/lib/scrollTo';
import { clamp, cn } from '@/lib/utils';
import { ICON } from '@/lib/icons';

interface PaginationProps {
  currentPage: number;
  /** Either give a known page count, or `hasMore` for cursor-style sources. */
  totalPages?: number;
  hasMore?: boolean;
  onPageChange: (page: number) => void;
  /** Defer the page turn and its scroll together while a draft awaits confirmation. */
  guardPageChange?: (proceed: () => void) => void;
  disabled?: boolean;
  /** Number of numbered buttons; trimmed automatically on narrow screens. */
  siblings?: number;
  /** Opt out of the automatic scroll reset (e.g. an inline widget mid-page). */
  scrollToTop?: boolean;
  /**
   * Warm a page's data before it is asked for.
   *
   * The pager calls this for whichever page a pointer, focus or press is resting on — never
   * speculatively; see the note on `pageIntent` below. It is a prop rather than something the pager
   * derives, because only the call site knows which resource a page number means, and the pager
   * must not grow an opinion about the thirteen different lists it serves.
   *
   * Everything it starts goes out at `background` priority, so a guessed page can never take a
   * slot from the page somebody is waiting for; see `lib/resource.ts`.
   */
  onPrefetchPage?: (page: number) => void;
  className?: string;
}

/**
 * The one pager.
 *
 * It owns the scroll reset (the scroll container is not the window, so a hand-rolled
 * `window.scrollTo` silently does nothing). The target is the nearest
 * `[data-pagination-anchor]` **ancestor** — `closest()` walks up; a marker with the
 * pager as its *sibling* is invisible to it and the failure is silent. Several
 * pagers may share one enclosing anchor, and a pager passed into a list component
 * as `children` is inside its anchor by construction.
 *
 * With no anchor it falls back to the top of the scroll container — unless the
 * container is a dialog's, where it does nothing rather than scrolling a surface
 * the user is not looking at.
 */
/** Matches an unconditional caller-supplied top margin (`mt-*` or `my-*`). */
const HAS_TOP_MARGIN = /(?:^|\s)(?:mt|my)-/;

function PageJumpHint({ anchor, last }: { anchor: RefObject<HTMLButtonElement | null>; last: number }) {
  return useTooltip(`跳转到指定页，共 ${last} 页`, anchor).tooltip;
}

function focusPage(input: HTMLInputElement | null) {
  if (!input || input.closest('[inert]')) return;
  input.focus({ preventScroll: true });
  input.select();
}

function PageJump({
  draft,
  last,
  onChange,
  close,
}: {
  draft: string;
  last: number;
  onChange: (value: string) => void;
  close: (page?: number) => void;
}) {
  const page = Number(draft);
  const valid = /^\d+$/.test(draft) && Number.isSafeInteger(page) && page >= 1 && page <= last;
  const invalid = draft !== '' && !valid;
  return (
    <div
      role="group"
      aria-label="跳转页码"
      className="mx-auto flex min-h-[max(2.5rem,var(--touch-floor))] w-full max-w-64 items-center justify-center gap-2"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      <IconButton dismiss aria-label="取消跳转" icon={<MdClose />} onClick={() => close()} />
      <Input
        ref={focusPage}
        size="sm"
        shape="pill"
        inputMode="numeric"
        enterKeyHint="go"
        autoComplete="off"
        aria-label={`页码，1 至 ${last}`}
        aria-invalid={invalid}
        className="text-center tabular-nums"
        trailing={
          <span
            aria-hidden="true"
            className={cn(
              'whitespace-nowrap pr-2 text-label-m tabular-nums transition-ui',
              invalid ? 'text-error' : 'text-on-surface-variant',
            )}
          >
            {invalid ? `1–${last}` : `/ ${last}`}
          </span>
        }
        value={draft}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
          event.preventDefault();
          event.stopPropagation();
          if (valid) close(page);
        }}
      />
      <IconButton variant="filled" aria-label="跳转" icon={<MdCheck />} disabled={!valid} onClick={() => close(page)} />
    </div>
  );
}

export default function Pagination({
  currentPage,
  totalPages,
  hasMore,
  onPageChange,
  guardPageChange,
  disabled,
  siblings = 2,
  scrollToTop = true,
  onPrefetchPage,
  className = '',
}: PaginationProps) {
  const rootRef = useRef<HTMLElement>(null);
  const currentButton = useRef<HTMLButtonElement>(null);
  // SwapContent remounts the departing row. Keep its last typed value in the snapshot.
  const [jump, setJump] = useState<{ from: number; draft: string } | null>(null);
  const pendingFocusPage = useRef<number | undefined>(undefined);
  const canJump = totalPages !== undefined && Number.isSafeInteger(totalPages) && totalPages > 1;
  // History and filter changes must not reopen the field or steal focus on the new page.
  if (jump && (!canJump || jump.from !== currentPage)) setJump(null);
  const editing = jump !== null && canJump;
  const closeJump = (page: number) => {
    pendingFocusPage.current = page;
    setJump(null);
  };
  // Restore focus before PageJumpHint binds: the return is not a new request for a tooltip.
  const bindCurrent = (button: HTMLButtonElement | null) => {
    currentButton.current = button;
    if (!button || pendingFocusPage.current !== currentPage) return;
    pendingFocusPage.current = undefined;
    if (document.activeElement === document.body) button.focus({ preventScroll: true });
  };
  /** The four edge controls' glyphs: each control shoves its own glyph on the press that asked for
     its page. */
  const firstGlyph = useRef<StepGlyphHandle>(null);
  const previousGlyph = useRef<StepGlyphHandle>(null);
  const nextGlyph = useRef<StepGlyphHandle>(null);
  const lastGlyph = useRef<StepGlyphHandle>(null);
  const known = typeof totalPages === 'number' && totalPages > 0;
  const canPrev = currentPage > 1;
  const canNext = known ? currentPage < totalPages : Boolean(hasMore);
  // A cursor source can only promise one more page, and only while it has more.
  const last = known ? totalPages : currentPage + (hasMore ? 1 : 0);

  // The page number can reach an end before its request starts. Keep only the focused
  // edge natively enabled until blur, blocking its activation even after the read settles.
  const [focusedEdge, setFocusedEdge] = useState<string>();
  const edgeState = (edge: string, available: boolean) => ({
    'data-pagination-edge': edge,
    disabled: !available && focusedEdge !== edge,
    'aria-disabled': !available || disabled || undefined,
  });

  // Keep the intended page synchronous: a press can arrive before a hover render commits.
  const intentPage = useRef(currentPage);
  const intent = useIntentPrefetch(() => {
    const page = intentPage.current;
    if (disabled || page === currentPage || page < 1 || page > last) return;
    onPrefetchPage?.(page);
  });
  const pageIntent = {
    ...intent,
    onPointerEnter: (event: PointerEvent<HTMLButtonElement>) => {
      if (event.pointerType === 'touch') return;
      intentPage.current = Number(event.currentTarget.value);
      intent.onPointerEnter();
    },
    onFocus: (event: FocusEvent<HTMLButtonElement>) => {
      intentPage.current = Number(event.currentTarget.value);
      intent.onFocus();
    },
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
      intentPage.current = Number(event.currentTarget.value);
      intent.onPointerDown(event);
    },
  };

  const go = (page: number) => {
    if (disabled) return;
    if (page < 1 || page > last) return;
    if (page === currentPage) return;
    if (guardPageChange) guardPageChange(() => turn(page));
    else turn(page);
  };

  const turn = (page: number) => {
    // Keep the draft and its focus target mounted until a discard guard actually proceeds.
    if (editing) closeJump(page);
    onPageChange(page);
    if (!scrollToTop) return;
    /* Which *container* to scroll, before deciding where in it. A pager inside a
       modal was scrolling the page behind the dialog while its own list stayed
       put — the app scroller is not the only thing that scrolls. With a nearer
       scroll container, an anchorless pager does nothing rather than moving a
       surface the user is not looking at. */
    const scroller = rootRef.current?.closest<HTMLElement>('[data-app-scroll-container]') ?? undefined;
    /* The distance law, `scrollAppToElement`'s default — no duration override.
       The law scales the length with the square root of the travel, so the *rate*
       is non-linear in the distance: a short hop is brisk, a long one takes its
       time. A fixed length makes the speed rise with however far you happen to be
       scrolled — a whip-pan from the bottom of a long gallery, a crawl from near
       the top. When the glide looked wrong, the fault was blank cards underneath
       it, not the duration; with the placeholder fixed, the honest glide passes
       over skeletons in the row's own geometry. */
    const anchor = rootRef.current?.closest('[data-pagination-anchor]');
    if (anchor) scrollAppToElement(anchor, { scroller });
    else if (!scroller) scrollAppToTop();
  };

  // Centre the window on the current page and clamp it to that range.
  const span = siblings * 2 + 1;
  const start = clamp(currentPage - siblings, 1, Math.max(1, last - span + 1));
  const count = Math.max(1, Math.min(span, last - start + 1));
  const pages = Array.from({ length: count }, (_, i) => start + i);
  // Keep a consecutive three-page window when the *container* is narrow.
  // At either end, centre-on-current alone would leave holes in that window.
  const compactCount = Math.min(count, 3);
  const compactStart = clamp(currentPage - 1, start, start + count - compactCount);

  const navBtn = (available: boolean) =>
    cn(
      /* **40dp, with `touch-size` for the floor.** The 40 is the button step; the
       floor is `--touch-floor` (48 under a coarse pointer, 24 under a fine one).
       `touch-size` rather than `touch-target` because `data-ripple` sets
       `overflow: hidden` and would clip a hit-area pseudo-element out of
       hit-testing with it — this control's floor has to be a real box. */
      'inline-flex h-10 w-10 touch-size items-center justify-center rounded-full px-2',
      'text-on-surface-variant state-layer focus-visible:outline-hidden select-none touch-manipulation',
      'transition-ui',
      'focus-visible:ring-2 focus-ring',
      available ? 'cursor-pointer aria-disabled:cursor-wait' : 'cursor-not-allowed disabled-content',
    );

  const controls = (
    <div className="flex items-center justify-center gap-1">
      {known && (
        <button
          type="button"
          onClick={() => {
            if (disabled || !canPrev) return;
            firstGlyph.current?.strike();
            go(1);
          }}
          {...edgeState('first', canPrev)}
          aria-label="第一页"
          data-ripple
          className={cn(navBtn(canPrev), '@max-xl/pagination:hidden')}
        >
          <StepGlyph
            ref={firstGlyph}
            d={FIRST_PAGE}
            direction={-1}
            size={ICON.control}
            className="shrink-0"
            aria-hidden="true"
          />
        </button>
      )}

      <button
        type="button"
        onClick={() => {
          if (disabled || !canPrev) return;
          previousGlyph.current?.strike();
          go(currentPage - 1);
        }}
        value={currentPage - 1}
        {...pageIntent}
        {...edgeState('previous', canPrev)}
        aria-label="上一页"
        data-ripple
        className={cn(
          navBtn(canPrev),
          '@xl/pagination:w-auto @xl/pagination:gap-1 @xl/pagination:pl-3 @xl/pagination:pr-4',
        )}
      >
        <StepGlyph
          ref={previousGlyph}
          d={CHEVRON_LEFT}
          direction={-1}
          size={ICON.control}
          className="shrink-0"
          aria-hidden="true"
        />
        <span className="@max-xl/pagination:hidden text-label-l">上一页</span>
      </button>

      <div className="flex items-center gap-1">
        {pages.map((page) => {
          const active = page === currentPage;
          return (
            <button
              key={page}
              ref={active ? bindCurrent : undefined}
              type="button"
              onClick={() => {
                if (active && canJump && !disabled) setJump({ from: page, draft: String(page) });
                else go(page);
              }}
              value={page}
              {...pageIntent}
              aria-disabled={disabled || undefined}
              aria-label={`第 ${page} 页`}
              aria-current={active ? 'page' : undefined}
              data-pagination-active={active ? '' : undefined}
              data-ripple
              className={cn(
                /* 40dp with `touch-size`, for the reason on `navBtn` above:
                   most-tapped chrome in the app, and `data-ripple` rules out a
                   hit-area pseudo-element. Keep the touch floor ahead of 40dp so
                   `min-w-*` never shrinks coarse targets while 4-digit pages expand. */
                'inline-flex h-10 touch-size min-w-[max(2.5rem,var(--touch-floor))] cursor-pointer items-center justify-center rounded-full tabular-nums',
                active && canJump ? 'pl-2 pr-1' : 'px-2',
                /* Chrome: a quick second tap on the next number must not zoom the
                   page, nor a long press select the digit. */
                'focus-visible:outline-hidden select-none touch-manipulation',
                'transition-ui',
                'focus-visible:ring-2 focus-ring',
                'disabled:cursor-not-allowed disabled:disabled-content aria-disabled:cursor-wait',
                /* One type role per branch, so the active page gets weight
                   contrast and not colour alone. `state-layer` on both branches —
                   the current page is still a button. No elevation: M3 gives a
                   pagination item level 0. */
                active
                  ? 'bg-primary text-on-primary text-label-l-emphasized state-layer forced-selected'
                  : 'text-label-l text-on-surface-variant state-layer ripple-primary',
                // A dialog and a column beside the app drawer can both be
                // narrow on a wide viewport. The pager owns this breakpoint.
                (page < compactStart || page >= compactStart + compactCount) && '@max-xl/pagination:hidden',
                // Three numbers (including 4-5 digit counts) plus two 48dp touch
                // targets need ~288px. Below that, keep the current page between arrows.
                !active && '@max-2xs/pagination:hidden',
              )}
            >
              {page}
              {active && canJump && <MdExpandMore size={ICON.dense} aria-hidden="true" className="shrink-0" />}
            </button>
          );
        })}
      </div>

      <button
        type="button"
        onClick={() => {
          if (disabled || !canNext) return;
          nextGlyph.current?.strike();
          go(currentPage + 1);
        }}
        value={currentPage + 1}
        {...pageIntent}
        {...edgeState('next', canNext)}
        aria-label="下一页"
        data-ripple
        className={cn(
          navBtn(canNext),
          '@xl/pagination:w-auto @xl/pagination:gap-1 @xl/pagination:pl-4 @xl/pagination:pr-3',
        )}
      >
        <span className="@max-xl/pagination:hidden text-label-l">下一页</span>
        <StepGlyph
          ref={nextGlyph}
          d={CHEVRON_RIGHT}
          direction={1}
          size={ICON.control}
          className="shrink-0"
          aria-hidden="true"
        />
      </button>

      {known && (
        <button
          type="button"
          onClick={() => {
            if (disabled || !canNext) return;
            lastGlyph.current?.strike();
            go(totalPages);
          }}
          {...edgeState('last', canNext)}
          aria-label="最后一页"
          data-ripple
          className={cn(navBtn(canNext), '@max-xl/pagination:hidden')}
        >
          <StepGlyph
            ref={lastGlyph}
            d={LAST_PAGE}
            direction={1}
            size={ICON.control}
            className="shrink-0"
            aria-hidden="true"
          />
        </button>
      )}
    </div>
  );

  return (
    <nav
      ref={rootRef}
      aria-label="分页"
      data-pagination=""
      aria-busy={disabled || undefined}
      onFocus={(event) => setFocusedEdge(event.target.dataset.paginationEdge)}
      onBlur={() => setFocusedEdge(undefined)}
      className={cn(
        /* The default top margin stands down when the call site names its own,
           same guard as `Skeleton`'s radius: `cn` is a plain join, so both would
           be emitted and the stylesheet's order — not the caller — would pick. */
        !HAS_TOP_MARGIN.test(className) && 'mt-region',
        '@container/pagination',
        className,
      )}
    >
      <SwapContent contentKey={editing ? 'jump' : 'pages'} distance={editing ? TRAVEL_PX.small : -TRAVEL_PX.small}>
        {editing ? (
          <PageJump
            draft={jump.draft}
            last={totalPages}
            onChange={(draft) => setJump({ from: currentPage, draft })}
            close={(page = currentPage) => {
              if (page === currentPage) closeJump(currentPage);
              else go(page);
            }}
          />
        ) : (
          controls
        )}
      </SwapContent>
      {canJump && !editing && !disabled && <PageJumpHint key={currentPage} anchor={currentButton} last={totalPages} />}
    </nav>
  );
}

interface LoadMoreButtonProps {
  onClick: () => void;
  isLoading: boolean;
  disabled?: boolean;
}

/**
 * The "load more" affordance under a cursor-paged list.
 *
 * `Button`, not a hand-rolled one — `variant="tonal" size="lg"` (the M3 medium
 * step), the size this button's job asks for: it is the only control on its row.
 *
 * **Busy, not disabled, while it works** (`loading`): it keeps its container and ink
 * and a second press does nothing, where `disabled` faded it to 38% exactly while it
 * was working — and dropped a keyboard user's focus onto the page body, so the next
 * Enter loaded nothing. `disabled` is for a list that cannot load more right now.
 *
 * The three bouncing dots stay, as its `busyIcon`. They are not a `Spinner` and should
 * not be one — the circular indicator is right for a submit that blocks and wrong for
 * appending to a list you are still reading. They ride in the icon slot so the label
 * keeps its place instead of being replaced.
 */
export function LoadMoreButton({ onClick, isLoading, disabled }: LoadMoreButtonProps) {
  return (
    <div className="mt-region flex justify-center">
      <Button
        variant="tonal"
        size="lg"
        onClick={onClick}
        loading={isLoading}
        disabled={disabled}
        className={!disabled && !isLoading ? 'group/load-more' : undefined}
        busyIcon={
          <span className="flex items-center gap-1">
            {[0, 1, 2].map((i) => (
              <span
                key={i}
                className="bg-current animate-dot-bounce h-1.5 w-1.5 rounded-full forced-mark"
                style={{ animationDelay: `${i * 0.15}s` }}
              />
            ))}
          </span>
        }
        icon={
          <MdRefresh className="glyph-motion:transition-[rotate] glyph-motion:spring-fast-spatial glyph-motion:group-hover/load-more:rotate-180" />
        }
      >
        {isLoading ? '正在加载' : '加载更多'}
      </Button>
    </div>
  );
}

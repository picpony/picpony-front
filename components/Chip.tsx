'use client';

import { forwardRef, type ReactNode, type ButtonHTMLAttributes, type HTMLAttributes } from 'react';
import { MdClose } from '@/components/icons/shell';
import { cn } from '@/lib/utils';
import { ICON } from '@/lib/icons';
import CheckGlyph from './CheckGlyph';

export type ChipVariant = 'assist' | 'filter' | 'input';
export type ChipTone = 'neutral' | 'success' | 'warning' | 'error';

interface ChipProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  variant?: ChipVariant;
  tone?: ChipTone;
  /** `filter` chips show a leading check when selected and fill with the tone. */
  selected?: boolean;
  /** Fit the check inside the existing label insets at a hard line limit. */
  fitCheck?: boolean;
  icon?: ReactNode;
  /**
   * Renders a trailing dismiss button, which is what makes this an *input* chip.
   * It does not change the fill: M3's input chip is outlined unless it carries a
   * tone, and `isFilled` below is what decides that. (This said "implies
   * `variant="input"` styling", which it does not — the two are independent.)
   */
  onRemove?: () => void;
  /**
   * The remove button's accessible name. Defaults to `移除 {label}` when the label is a
   * string — a row of crosses all named 移除 leaves a screen reader nothing to tell
   * them apart by. Pass it whenever the label is not plain text.
   */
  removeLabel?: string;
  /**
   * A container/on-container class pair for the *categorical* case — a tag
   * coloured by its category, a staff role. Replaces the `tone` pair rather than
   * joining it, because `cn` is a plain join and emitting both would let the
   * stylesheet's order pick the winner.
   *
   * Only `lib/tagCategories.ts` and `lib/roles.ts` may choose a hue (the
   * `accent-*` scale is categorical, not semantic), so this takes their output
   * rather than a colour name.
   */
  colors?: string;
  children?: ReactNode;
}

/**
 * M3 chip. Tags, category pills, badges and filter toggles were all separate
 * inline implementations with slightly different heights and radii; a tag row
 * and a category row next to each other did not line up.
 *
 * Tone is carried as a container/on-container pair so a selected chip stays
 * legible in both themes without a `dark:` counterpart at the call site.
 */
const TONE_SELECTED: Record<ChipTone, string> = {
  /* Not the secondary container: under 多色 that is the theme's second colour, and at this tone
     step the tag categories own chip-shaped colour, so an accent never wears a chip. The chip
     pair is TonalSpot's selection in both 配色方案. */
  neutral: 'bg-chip-selected text-on-chip-selected',
  success: 'bg-success-container text-on-success-container',
  warning: 'bg-warning-container text-on-warning-container',
  error: 'bg-error-container text-on-error-container',
};

/* An unselected chip's ink: neutral supporting ink for ordinary chips, semantic text roles for
   severity chips (all clearing 4.5:1 on `surface-container-high` across both schemes). */
const TONE_TEXT: Record<ChipTone, string> = {
  neutral: 'text-on-surface-variant',
  success: 'text-success',
  warning: 'text-warning',
  error: 'text-error',
};

/* Split into the *box* and the *inside*, and that split is the whole point.
 *
 * Height, type role and border on the outer `<span>`; padding and gap on the
 * inner label (the click target, the element the ripple paints into). With all
 * of it on the span, the button shrink-wrapped to its content: a chip's own
 * padding was dead space and the ripple was a puddle in the middle of the text.
 * Padding inward makes the button fill the box.
 *
 * Every horizontal step is spelled per branch rather than composed from a base
 * plus an override: `cn` is a plain join and would let Tailwind's output order
 * decide the trailing edge.
 *
 * **Padding depends on whether there is a glyph beside the label, not on the
 * size** — M3 gives 16dp of leading space bare and 8dp with a glyph there, the
 * glyph's visual mass replacing the air. Both sizes share one horizontal set and
 * differ only in height.
 *
 * **One height: 32dp** (`AssistChipTokens.ContainerHeight` =
 * `FilterChipTokens.ContainerHeight`; the token set offers no other), and a 48px
 * *target* under a finger, the Compose way: `minimumInteractiveComponentSize` gives a
 * chip 48dp of layout around its 32dp container, which is what the coarse-pointer
 * margin below does — so in the usual 8px-gapped row the rows land 48px apart and the
 * targets (`touch-target`, 8px either side of the box) tile instead of overlapping.
 * The label and the cross each grow only on the block axis when both exist, so neither
 * covers the other. */
const CHIP_HEIGHT = 'h-8 pointer-coarse:my-1';

/** 16dp with nothing before the label, 8dp with a glyph there. M3's own pair. */
const LEAD = { bare: 'pl-4', withGlyph: 'gap-2 pl-2' } as const;

/* A filter chip's leading check is *always mounted* and revealed rather than mounted on
   selection, so selecting is a transition instead of a pop-in: the slot's track opens from
   `0fr` and the label's leading padding steps 16dp to 8dp, both on the fast spatial spring,
   while the glyph itself grows on that same spring and fades on the fast effects one. The
   8dp between glyph and label is the glyph's own margin: as padding on the clipped item it
   kept the closed track 8dp wide, and an unselected chip sat 8dp wider than a bare one. */
const CHECK_SLOT = { open: 'grid-cols-[1fr]', closed: 'grid-cols-[0fr]' } as const;
/** Trailing edge: 16dp to the label; beside a cross, leave 6dp before the cross button. */
const TRAIL = { bare: 'pr-4', toCross: 'pr-1.5' } as const;

const Chip = forwardRef<HTMLButtonElement, ChipProps>(function Chip(
  {
    variant = 'assist',
    tone = 'neutral',
    selected = false,
    fitCheck = false,
    icon,
    onRemove,
    removeLabel,
    colors: categoryColors,
    className = '',
    disabled,
    onClick,
    children,
    ...rest
  },
  ref,
) {
  const isFilled = selected || (variant === 'input' && tone !== 'neutral');
  // A chip with no click handler and no remove action is a label, not a
  // control — render it as text so it is neither a tab stop nor a "button".
  const isInteractive = Boolean(onClick) || variant === 'filter';
  const isFilter = variant === 'filter';
  // 4 + 18 + 4 + 6 = 32 dp, the same space as the unselected 16 dp insets.
  const fitted = isFilter && fitCheck && !onRemove;
  // Selection always has the same checked surface, regardless of the resting category hue.
  const colors = isFilter && selected ? undefined : categoryColors;
  const hasGlyph = isFilter || Boolean(icon);
  const crossLabel = removeLabel ?? (typeof children === 'string' ? `移除 ${children}` : '移除');
  /* Categorical chips keep `currentColor` (`on-accent-*`, already saturated in the category hue).
     Tone-driven chips (selected, filled or filter) use high-chroma role ink (`primary-ink` /
     `error` / `success` / `warning`) so active/selected containers also ripple visibly in colour
     rather than low-chroma Tone-10/90 text ink; plain neutral `assist`/`input` chips stay grey. */
  const rippleTone = colors
    ? false
    : tone === 'error'
      ? 'ripple-error'
      : tone === 'success'
        ? 'ripple-success'
        : tone === 'warning'
          ? 'ripple-warning'
          : (variant === 'filter' || isFilled) && 'ripple-primary';

  const inside = (
    <>
      {isFilter ? (
        /* 18dp, M3's chip icon size. It was 14 at `sm` and 16 at `md` — two
           values, neither on the icon scale, for one glyph. */
        <span
          aria-hidden="true"
          className={cn(
            'grid shrink-0 transition-[grid-template-columns] spring-fast-spatial',
            fitted && 'absolute left-1',
            selected ? CHECK_SLOT.open : CHECK_SLOT.closed,
          )}
        >
          <span
            className={cn('min-w-0 overflow-hidden transition-transform spring-fast-spatial', !selected && 'scale-80')}
          >
            <CheckGlyph
              className={cn(
                'size-4.5 transition-opacity spring-fast-effects',
                fitted ? 'mr-1' : 'mr-2',
                !selected && 'opacity-0',
              )}
            />
          </span>
        </span>
      ) : (
        icon && (
          <span className="shrink-0 [&>svg]:block [&>svg]:size-4.5" aria-hidden="true">
            {icon}
          </span>
        )
      )}
      <span
        className={cn(
          'truncate',
          fitted && 'transition-transform spring-fast-spatial',
          fitted && selected && 'translate-x-2.5',
        )}
      >
        {children}
      </span>
    </>
  );

  /* The label: padding, not the span, so the target, state layer and ripple cover the
     chip instead of hugging its text; `self-stretch` for the height. Its own radius,
     matching the box: the ripple host takes it, so a square one would paint into the
     chip's rounded corner. Split interactive chips tighten the inner seam so focus rings
     stay clear of the dismiss button. */
  const labelClasses = cn(
    'inline-flex min-w-0 items-center self-stretch',
    isInteractive && onRemove ? 'rounded-l-sm rounded-r-xs pointer-coarse:min-w-12' : 'rounded-sm',
    isFilter
      ? cn('transition-[padding] spring-fast-spatial', selected && !fitted ? 'pl-2' : 'pl-4')
      : hasGlyph
        ? LEAD.withGlyph
        : LEAD.bare,
    onRemove ? TRAIL.toCross : TRAIL.bare,
  );

  return (
    <span
      data-chip-accent={rippleTone === 'ripple-primary' ? 'primary' : undefined}
      className={cn(
        'inline-flex max-w-full items-center rounded-sm spring-fast-effects transition-[color,background-color,opacity]',
        CHIP_HEIGHT,
        /* `label-l` at both sizes. M3's chip label is Label Large regardless of
           the chip's height; `sm` was `label-m`, one step down, so a tag row and
           a filter row set the same words at 12px and 14px. */
        'text-label-l select-none',
        // The only padding the span keeps: the few px between the cross and the edge,
        // plus a 2dp seam when the label itself is also a button.
        onRemove && (isInteractive ? 'gap-0.5 pr-0.5' : 'pr-0.5'),
        /* Unselected is a *tone step*, not an outline — deliberate, do not restore
         * the keyline. M3 draws an unselected filter chip with a 1dp outline, but
         * a row of them beside a filled button reads as buttons someone forgot to
         * fill in. A container step says the same thing with the mechanism the
         * rest of this app uses for depth; selected still takes the tone's
         * container pair, so the states differ by hue, not by whether an edge
         * exists. Under forced colors that step is gone, so the system edge
         * stands in for it (a selected filter chip also keeps its check). */
        colors ? colors : isFilled ? TONE_SELECTED[tone] : cn('bg-surface-container-high', TONE_TEXT[tone]),
        'forced-boundary',
        disabled && 'cursor-not-allowed disabled-content',
        className,
      )}
    >
      {isInteractive ? (
        <button
          ref={ref}
          type="button"
          disabled={disabled}
          onClick={onClick}
          aria-pressed={variant === 'filter' ? selected : undefined}
          /* `inner`: the wave is clipped by the host span, so the chip's 48px target
             is not clipped out of hit-testing with it. */
          data-ripple="inner"
          className={cn(
            labelClasses,
            disabled ? 'cursor-not-allowed' : 'cursor-pointer',
            'touch-manipulation',
            onRemove ? 'touch-target-block' : 'touch-target',
            /* The state layer. A filter chip is a control and it was the only one in
               the app with no hover feedback at all. */
            'state-layer focus-visible:outline-hidden focus-visible:ring-2 focus-ring',
            rippleTone,
          )}
          {...rest}
        >
          <span data-ripple-host="" aria-hidden="true" />
          {inside}
        </button>
      ) : (
        /* A tag used as a mark is text, not a `<button>` with no handler: that was
           exposed as a button, reachable by a click, and announced as a control that
           does nothing. No state layer either — lighting up under the pointer would
           promise a press. */
        <span
          {...(rest as HTMLAttributes<HTMLSpanElement>)}
          className={cn(labelClasses, disabled ? 'cursor-not-allowed' : 'cursor-default')}
        >
          {inside}
        </span>
      )}

      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={crossLabel}
          disabled={disabled}
          data-ripple="inner"
          /* A 28dp box inset inside the 32dp chip with a concentric 4dp corner (`rounded-xs`),
             growing to the touch floor on the block axis only so its hover layer and focus ring
             stay cleanly within the chip's 8dp corner. */
          className={cn(
            'touch-target-block state-layer focus-ring spring-fast-effects transition-[color,box-shadow] inline-flex size-7 pointer-coarse:w-12 shrink-0 touch-manipulation items-center justify-center rounded-xs focus-visible:outline-hidden focus-visible:ring-2',
            disabled ? 'cursor-not-allowed' : 'cursor-pointer',
            rippleTone,
          )}
        >
          <span data-ripple-host="" aria-hidden="true" />
          <MdClose size={ICON.dense} />
        </button>
      )}
    </span>
  );
});

export default Chip;

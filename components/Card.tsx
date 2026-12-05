'use client';

import {
  forwardRef,
  type AnchorHTMLAttributes,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type ReactNode,
  type Ref,
} from 'react';
import { cn } from '@/lib/utils';

export type CardVariant = 'filled' | 'elevated' | 'outlined' | 'transparent';
export type CardPadding = 'none' | 'sm' | 'md' | 'lg';
/**
 * `card` is M3's own card corner. `row` is the corner a card takes when it is one row of a
 * grouped run — cards stacked as one block of material, cut apart like a list: `.m3-row`'s
 * positional rules give the run's 16dp ends, every seam inside is 4dp (docs/design/surfaces.md#shape).
 */
export type CardRadius = 'card' | 'row';

interface CardAppearanceProps {
  variant?: CardVariant;
  padding?: CardPadding;
  radius?: CardRadius;
  children?: ReactNode;
}

/**
 * The native element owns its props: links take href/target/rel, buttons take
 * disabled/type, and a plain surface takes neither. `interactive` without `as`
 * always renders a button; a card containing its own controls stays a plain div.
 * The state layer and ripple provide press feedback without moving its bounds.
 */
type CardProps = CardAppearanceProps &
  (
    | (Omit<HTMLAttributes<HTMLDivElement>, 'children'> & {
        as?: 'div';
        interactive?: false;
      })
    | (Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> &
        ({ as: 'button'; interactive?: boolean } | { as?: undefined; interactive: true }))
    | (Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'children'> & {
        as: 'a';
        interactive?: boolean;
      })
  );

/**
 * The one card surface.
 *
 * Separation comes from container tones and boundaries. Ordinary cards do not
 * cast a decorative shadow; floating overlays own their own elevation.
 *
 * Each variant's container tone is M3's own, not a step chosen by eye; see the
 * container table in docs/design/colour.md#surface-and-media-roles.
 */
const VARIANTS: Record<CardVariant, string> = {
  /* M3's *filled* card is `surface-container-highest` at elevation 0 — the highest
     tone step, which is what lets a card read as a distinct plane with no border
     and no shadow. That step is exactly what forced colors flattens, so the tonal
     variants take the system edge there (`forced-boundary`); the outlined one keeps
     its own border. */
  filled: 'bg-surface-container-highest forced-boundary',
  // Distinct quiet tonal plane over `surface` (Tone 94 light / Tone 12 dark) without shadows.
  elevated: 'bg-surface-container forced-boundary',
  // For dense lists where filled cards would stack into one grey mass.
  outlined: 'bg-surface border border-outline-variant',
  // No surface at all — content lies directly on the page background.
  transparent: 'bg-transparent',
};

const PADDINGS: Record<CardPadding, string> = {
  none: '',
  sm: 'p-3',
  md: 'p-4',
  lg: 'p-4 sm:p-6',
};

const RADII: Record<CardRadius, string> = {
  // M3 card corner is 12dp.
  card: 'rounded-md',
  // A row of a run: 4dp at a seam, 16dp at either end of the run (`.m3-row`).
  row: 'rounded-xs',
};

/* Unconditional overrides stand down the control defaults so `cn` never emits competing
   display/width utilities (e.g. `ShareCard`'s fixed width or `WelcomeTab`'s flex column). */
const HAS_WIDTH = /(?:^|\s)w-\S+/;
const HAS_DISPLAY =
  /(?:^|\s)(?:block|inline-block|inline|flex|inline-flex|grid|inline-grid|table|contents|hidden)(?=\s|$)/;

const Card = forwardRef<HTMLElement, CardProps>(function Card(props, ref) {
  const {
    variant = 'filled',
    padding = 'md',
    radius = 'card',
    interactive = false,
    as,
    className = '',
    children,
    ...rest
  } = props;
  const disabled = 'disabled' in props && props.disabled;
  const resolved = as ?? (interactive ? 'button' : 'div');
  const isButton = resolved === 'button';
  /* An anchor takes the same block/left-align/focus treatment a button does — it is
     the same object under the pointer — but never `type` or `disabled`. */
  const isControl = isButton || resolved === 'a';
  const presentation = {
    className: cn(
      RADII[radius],
      'spring-fast-effects transition-[border-color,box-shadow]',
      VARIANTS[variant],
      PADDINGS[padding],
      /* A card that is a button still reads as a card: no pill, no label role,
         and the text stays left-aligned — a button centres its content by
         default, which would re-set every paragraph inside it. */
      isControl &&
        cn(
          !HAS_DISPLAY.test(className) && 'block',
          !HAS_WIDTH.test(className) && 'w-full',
          'touch-manipulation text-left focus-visible:outline-hidden focus-visible:ring-2 focus-ring',
        ),
      /* `disabled` is typed and forwarded, so it has to *look* disabled:
         `disabled-content` is the app's one weight (38%, M3's figure), and the
         state layer comes off with it. The ripple host stays positioned while
         a wave already in flight finishes, as it does in `Button`. */
      !disabled && interactive && 'state-layer cursor-pointer text-on-surface',
      disabled && 'disabled-content cursor-not-allowed',
      className,
    ),
    ...(isControl && interactive ? { 'data-ripple': '' } : {}),
  };

  if (resolved === 'button') {
    const buttonProps = rest as ButtonHTMLAttributes<HTMLButtonElement>;
    return (
      <button
        {...buttonProps}
        {...presentation}
        ref={ref as Ref<HTMLButtonElement>}
        type={buttonProps.type ?? 'button'}
      >
        {children}
      </button>
    );
  }
  if (resolved === 'a') {
    return (
      <a {...(rest as AnchorHTMLAttributes<HTMLAnchorElement>)} {...presentation} ref={ref as Ref<HTMLAnchorElement>}>
        {children}
      </a>
    );
  }
  return (
    <div {...(rest as HTMLAttributes<HTMLDivElement>)} {...presentation} ref={ref as Ref<HTMLDivElement>}>
      {children}
    </div>
  );
});

export default Card;

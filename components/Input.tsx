'use client';

import {
  forwardRef,
  useId,
  useRef,
  useState,
  type InputHTMLAttributes,
  type TextareaHTMLAttributes,
  type ReactNode,
} from 'react';
import dynamic from 'next/dynamic';
import { MdVisibility, MdVisibilityOff } from '@/components/icons/shell';
import IconButton from './IconButton';
import { useOverlayScrollbar } from '@/lib/overlayScrollbar';
import { BRAND_SEED } from '@/lib/paletteSpec';
import { cn } from '@/lib/utils';

/**
 * Text input primitives: `Input`, `Textarea`, `Field` and `ColorSwatch`.
 *
 * **There are two fields, and the label decides which.** A *labelled* field is a
 * slot in a form and gets M3's outlined field with the label floating into the
 * outline — an empty field and a filled one stop being different objects. An
 * *unlabelled* field is not a form slot (search box, admin filter, composer); its
 * placeholder is its whole identity, so it gets the filled treatment: a tone
 * step, no border, no shadow. Outlined fields take the 12dp medium corner
 * (`--radius-md`, matching Cards and completing cleanly at the notch tangent);
 * filled fields use 8dp, matching the default Select shape. The one exception is
 * the *search* field: /search's bar and the dense filter fields are one object at
 * two heights, so its pill corner (`shape="pill"`, implied by `size="lg"`) is a
 * shape of its own rather than a size's. The ordinary 56dp box stays shared either
 * way. Geometry, notch and float live in `.m3-field` (globals.css), which turns on
 * `:focus-within`/`:placeholder-shown` against a *sibling* and a real `<legend>`
 * to cut the notch.
 *
 * **An unlabelled field carries its own actions** via `trailing` — a flow item,
 * not an overlay, so any number of controls fit with no hand-typed width reserve.
 *
 * **One height for a form slot, 56dp** (`OutlinedTextFieldTokens.ContainerHeight`
 * is 56 and M3 gives no other). Boundary and corner follow the field's role;
 * `Textarea` follows the height through block padding, since it grows.
 *
 * **One height for chrome, 40dp** — `size="sm"`, the app's own step (M3 offers
 * no 40dp field), matching `Select size="sm"` and the dense row it sits in. It is
 * unlabelled only (the notch geometry is derived from 56dp), and its `trailing` slot
 * holds one **32dp** control (`IconButton size="sm"` — a filter's clear button) on
 * the same inset formula as every size, `(40 - 32) / 2` = 4px; a 40dp control has
 * no room there.
 *
 * **A password field brings its own visibility toggle** (`revealable`, on by default):
 * one drawn by this system, in the trailing slot — Edge's native eye is hidden in
 * globals.css, so there is exactly one, the same in every engine.
 */

/** `OutlinedTextFieldTokens.ContainerHeight`. The only height M3 gives a field. */
const LABELLED_HEIGHT = 'h-14';
/**
 * The same 56dp — no second figure exists for a form slot. Kept as its own constant
 * so the two roles stay legible at the call sites that read them.
 */
const BARE_HEIGHT = 'h-14';
/**
 * `size="sm"` — the dense step, and the one height in this file M3 does not name.
 * 40dp matches `Select size="sm"`'s box. Both use 14px type and a 16dp inset;
 * typed text is body-m, while the dropdown's chosen label is label-l. See the
 * docblock above for the two fences: unlabelled only, and a trailing slot of one
 * 32dp control.
 */
const DENSE_HEIGHT = 'h-10';
/**
 * `size="lg"` — M3's *search bar* (`SearchBarTokens`): the same 56dp box with the search
 * bar's insets. Its shape is no longer this size's own business: a field is a pill when
 * `shape="pill"` says so, and `lg` implies it — so /search's field and the dense filter
 * field (`SearchInput`, 40dp) are one object at two heights, and there is exactly one
 * place that decides the corner. The pill is also what makes the buttons inside these
 * fields work: a centred pill inside a pill is concentric for free at any size (40dp
 * button, 56dp box, 8px gap ⇒ half the button's height), where a small-cornered enclosure
 * would need a remembered corner value.
 */
const HERO_HEIGHT = 'h-14';

/** The control's own ink and placeholder, shared by both primitives. */
const CONTROL = 'text-body-l placeholder:text-on-surface-variant';
/**
 * Dense typed text uses body-m; Select's same-size value uses the label-l role.
 * **Under a finger it is body-l, 16px**: iOS Safari zooms the page into any focused
 * field set smaller and leaves it zoomed — the fix is the type size, never a viewport
 * `maximum-scale`, which would take pinch zoom away from everyone. The 28px body-l
 * line box still sits inside the 40dp box.
 */
const DENSE_CONTROL = 'text-body-m pointer-coarse:text-body-l placeholder:text-on-surface-variant';

/* Same guard as `Skeleton`'s conditional radius: `cn` is a plain join, so a
 * textarea asking for `resize-none` used to emit that *and* the default
 * `resize-y`, leaving Tailwind's output order to decide which applied. */
const HAS_RESIZE = /(?:^|\s)resize(?:-\S+)?(?:\s|$)/;

interface FieldProps {
  label?: ReactNode;
  /** Explanatory text under the control. Replaced by `error` when set. */
  helper?: ReactNode;
  error?: ReactNode;
  required?: boolean;
  /** Shows an `n / max` counter; pass alongside `maxLength`. */
  count?: { value: number; max: number };
  className?: string;
}

/** Only an unconditional width replaces the default; `sm:w-*` keeps mobile full width. */
const HAS_WIDTH = /(?:^|\s)w-\S+/;

/**
 * The supporting row under a control — helper text or an error, and a counter.
 * Renders no label (the label lives inside the control now). Sits flush with
 * the control's horizontal edges now that outlined fields use the tighter 12dp
 * corner radius.
 */
export function Field({
  helper,
  error,
  count,
  className = '',
  children,
  supportId,
}: Pick<FieldProps, 'helper' | 'error' | 'count' | 'className'> & {
  children: ReactNode;
  supportId?: string;
}) {
  const overLimit = count ? count.value > count.max : false;

  return (
    <div className={cn('flex min-w-0 flex-col gap-1', !HAS_WIDTH.test(className) && 'w-full', className)}>
      {children}

      {(error || helper || count) && (
        <div id={supportId} className="flex items-start justify-between gap-3">
          <p
            className={cn('text-body-s min-w-0 wrap-anywhere', error ? 'text-error' : 'text-on-surface-variant')}
            // Errors announce themselves; helper text is static and must not.
            role={error ? 'alert' : undefined}
          >
            {error || helper}
          </p>
          {count && (
            <span
              /* `on-surface-variant`, not `outline`: a character count is supporting
                 *text*, and `outline` is the boundary role — under the 4.5:1 AA floor
                 for body text on this app's light surface. */
              className={cn('text-body-s shrink-0 tabular-nums', overLimit ? 'text-error' : 'text-on-surface-variant')}
            >
              {count.value} / {count.max}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

const hasLabel = (label: ReactNode) => label != null && label !== '' && label !== false;

/**
 * The visible label, and the decorative outlines whose legends cut its notch.
 *
 * The `<label>` is what the user reads and names the control; each `<legend>`
 * exists only to have the right *width*, because a legend removes a section of a
 * `<fieldset>`'s border. They stay in step (legend font-size = 0.75x label's).
 * The 1dp resting and 2dp focused outlines share that geometry. Fading the focused
 * one in adds the extra ink smoothly: interpolating border-width snaps between
 * device pixels. Both remain decorative, and Select uses the same label/outline.
 */
export function FieldLabel({
  label,
  required,
  htmlFor,
  id,
}: {
  label: ReactNode;
  required?: boolean;
  htmlFor: string;
  id?: string;
}) {
  const text = (
    <>
      {label}
      {required && (
        <span className="text-error" aria-hidden="true">
          &nbsp;*
        </span>
      )}
    </>
  );
  return (
    <>
      <label id={id} htmlFor={htmlFor}>
        {text}
      </label>
      <fieldset aria-hidden="true">
        <legend>
          <span>{text}</span>
        </legend>
      </fieldset>
      <fieldset aria-hidden="true" data-field-focus="">
        <legend>
          <span>{text}</span>
        </legend>
      </fieldset>
    </>
  );
}

/**
 * Focus follows the boundary each field already has.
 *
 * An *outlined* field has no outer ring: its outline becomes `primary-ink` at
 * 2px, rather than drawing a second boundary outside the first. A field whose entire
 * identity *is* a 1px outline cannot wear a ring around it without reading as
 * two nested boxes; M3 specifies the thickened outline for that reason.
 *
 * A *filled* field takes the ordinary focus ring — no outline to nest inside. Both key
 * off `:focus-within` (not `:focus-visible`): the element wearing the indicator
 * is the container, reporting on the control inside it.
 */
function shellProps(opts: {
  labelled: boolean;
  invalid: boolean;
  disabled?: boolean;
  icon?: boolean;
  trailing?: boolean;
  multiline?: boolean;
  resizable?: boolean;
  hero?: boolean;
  dense?: boolean;
  pill?: boolean;
}) {
  return {
    className: 'm3-field',
    // Data attributes rather than classes: each shifts several declarations in
    // `.m3-field` at once (control padding, resting label and notch share one
    // custom property), which a utility cannot express.
    'data-labelled': opts.labelled ? '' : undefined,
    'data-invalid': opts.invalid ? '' : undefined,
    'data-disabled': opts.disabled ? '' : undefined,
    'data-lead': opts.icon ? '' : undefined,
    'data-trail': opts.trailing ? '' : undefined,
    'data-multiline': opts.multiline ? '' : undefined,
    'data-resizable': opts.resizable ? '' : undefined,
    'data-size': opts.hero ? 'lg' : opts.dense ? 'sm' : undefined,
    // Its own axis, not a size's: the shape of a search field is the same object
    // at 56dp and at the dense 40dp step, so it cannot hang off `data-size`.
    'data-shape': opts.pill ? 'pill' : undefined,
  };
}

type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> &
  FieldProps & {
    /** Leading adornment — an icon, not a control. */
    icon?: ReactNode;
    /**
     * Trailing controls, inside the box. 40dp controls in a 56dp field; one 32dp
     * control in a `sm` field. A password field's visibility toggle comes after them.
     */
    trailing?: ReactNode;
    /**
     * `lg` is M3's search bar — 56dp, with its insets. `sm` is the dense step,
     * 40dp with `body-m`, for a filter bar or a row. Both are **unlabelled only**.
     * See the docblock above.
     */
    size?: 'sm' | 'md' | 'lg';
    /**
     * The container's shape. `pill` is the app's search-bar shape — the fully rounded
     * field the controls inside it are concentric in. **`size="lg"` implies it**;
     * `SearchInput` asks for it at the dense 40dp step, which is why it is a shape and
     * not a size. **Unlabelled only**, for the same reason `sm`/`lg` are: a labelled
     * field's notch geometry is derived from a field with ordinary corners.
     */
    shape?: 'pill';
    /**
     * A `type="password"` field's show/hide toggle. On by default; pass `false` only
     * where the value must never be shown on screen.
     */
    revealable?: boolean;
    fieldClassName?: string;
  };

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  {
    label,
    helper,
    error,
    required,
    count,
    icon,
    trailing,
    size = 'md',
    shape,
    revealable = true,
    type,
    className = '',
    fieldClassName = '',
    id,
    placeholder,
    'aria-describedby': describedBy,
    ...rest
  },
  ref,
) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const supportId = helper || error ? `${autoId}-support` : undefined;
  const countId = count ? `${autoId}-count` : undefined;
  const localRef = useRef<HTMLInputElement>(null);
  const labelled = hasLabel(label);
  const hero = !labelled && size === 'lg';
  /* Both size branches are gated on `!labelled` rather than trusting the call site,
     because a labelled field's whole notch geometry is derived from 56dp. A `sm`
     on a labelled field is a no-op rather than an error, the same way `lg` is. */
  const dense = !labelled && size === 'sm';
  /* A search bar's shape, at either step: `lg` implies it, `shape="pill"` says it outright
     for the dense search field. Gated on `!labelled` like both sizes, since the notch is
     cut against an ordinary corner. */
  const pill = !labelled && (hero || shape === 'pill');
  const [revealed, setRevealed] = useState(false);
  const reveal = type === 'password' && revealable;
  /* The toggle names the action (显示密码 / 隐藏密码), as its icon does. It keeps the
     caret where it is: a press that moved focus onto the button would drop a phone
     keyboard mid-password, so the pointer press does not take focus; Tab still
     reaches it. */
  const revealToggle = reveal && (
    <IconButton
      size={dense ? 'sm' : 'md'}
      aria-label={revealed ? '隐藏密码' : '显示密码'}
      icon={revealed ? <MdVisibilityOff /> : <MdVisibility />}
      onPointerDown={(event) => event.preventDefault()}
      onClick={() => setRevealed((shown) => !shown)}
      disabled={rest.disabled}
    />
  );
  /* A single-line input places its character counter in the trailing slot rather than
     spending a whole supporting row beneath the box — otherwise a counter-only field
     opens an asymmetric vertical gap above the next form block. Multiline `Textarea`
     keeps its counter in `Field`'s supporting row so it stays clear of the scrollbar. */
  const hasTrailingControl = Boolean(trailing || revealToggle);
  const countNode = count && (
    <span
      id={countId}
      onPointerDown={(event) => {
        if (rest.disabled || event.pointerType !== 'mouse') return;
        event.preventDefault();
        localRef.current?.focus();
      }}
      onClick={() => {
        if (rest.disabled) return;
        localRef.current?.focus();
      }}
      className={cn(
        'text-body-s shrink-0 select-none tabular-nums',
        rest.disabled ? 'cursor-not-allowed' : 'cursor-text',
        !hasTrailingControl && (hero ? 'pe-4' : dense ? 'pe-3' : 'pe-2'),
        count.value > count.max ? 'text-error' : 'text-on-surface-variant',
      )}
    >
      {count.value} / {count.max}
    </span>
  );
  const trailingSlot = (countNode || hasTrailingControl) && (
    <>
      {countNode}
      {trailing}
      {revealToggle}
    </>
  );

  return (
    <Field helper={helper} error={error} className={fieldClassName} supportId={supportId}>
      <div
        {...shellProps({
          labelled,
          invalid: Boolean(error),
          disabled: Boolean(rest.disabled),
          icon: Boolean(icon),
          trailing: Boolean(trailingSlot),
          hero,
          dense,
          pill,
        })}
      >
        {icon && (
          <span aria-hidden="true" className="m3-field-lead">
            {icon}
          </span>
        )}
        <input
          ref={(node) => {
            localRef.current = node;
            if (typeof ref === 'function') ref(node);
            else if (ref) ref.current = node;
          }}
          id={inputId}
          type={reveal && revealed ? 'text' : type}
          aria-describedby={[describedBy, supportId, countId].filter(Boolean).join(' ') || undefined}
          aria-invalid={error ? true : undefined}
          required={required}
          /* `:placeholder-shown` is what tells the label whether the field is
             empty, and it only matches while a placeholder *exists* — so a
             labelled field with nothing to suggest gets a single space, which
             the CSS keeps invisible until the label has floated clear. */
          placeholder={placeholder ?? (labelled ? ' ' : undefined)}
          className={cn(
            dense ? DENSE_CONTROL : CONTROL,
            labelled ? LABELLED_HEIGHT : hero ? HERO_HEIGHT : dense ? DENSE_HEIGHT : BARE_HEIGHT,
            className,
          )}
          {...rest}
        />
        {labelled && <FieldLabel label={label} required={required} htmlFor={inputId} />}
        {!labelled && <fieldset aria-hidden="true" />}
        {trailingSlot && <span className="m3-field-trail">{trailingSlot}</span>}
      </div>
    </Field>
  );
});

type TextareaProps = TextareaHTMLAttributes<HTMLTextAreaElement> &
  FieldProps & {
    /** Trailing controls, inside the box. See `Input`'s note. */
    trailing?: ReactNode;
    /**
     * `sm` is the dense step, unlabelled only — a one-row field at **48dp**, matching
     * the 48dp `IconButton`s the chat composer puts either side of it. See the
     * block-padding note below.
     */
    size?: 'sm' | 'md';
    fieldClassName?: string;
  };

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  {
    label,
    helper,
    error,
    required,
    count,
    trailing,
    className = '',
    fieldClassName = '',
    id,
    placeholder,
    rows = 4,
    size = 'md',
    'aria-describedby': describedBy,
    ...rest
  },
  ref,
) {
  const autoId = useId();
  const areaId = id ?? autoId;
  const supportId = helper || error || count ? `${autoId}-support` : undefined;
  const labelled = hasLabel(label);
  const dense = !labelled && size === 'sm';
  const shellRef = useRef<HTMLDivElement>(null);
  const localRef = useRef<HTMLTextAreaElement>(null);
  const refreshKey = typeof rest.value === 'string' || typeof rest.value === 'number' ? rest.value : undefined;

  useOverlayScrollbar(localRef, shellRef, {
    axis: 'y',
    observeInput: true,
    refreshKey,
  });

  const hasExplicitResize = HAS_RESIZE.test(className);
  const resizable = !hasExplicitResize || /(?:^|\s)resize(?:-y)?(?:\s|$)/.test(className);

  return (
    <Field helper={helper} error={error} count={count} className={fieldClassName} supportId={supportId}>
      <div
        ref={shellRef}
        {...shellProps({
          labelled,
          invalid: Boolean(error),
          disabled: Boolean(rest.disabled),
          trailing: Boolean(trailing) && !dense,
          multiline: true,
          resizable,
          dense,
        })}
      >
        <textarea
          ref={(node) => {
            localRef.current = node;
            if (typeof ref === 'function') ref(node);
            else if (ref) ref.current = node;
          }}
          id={areaId}
          data-os-axis="y"
          aria-describedby={[describedBy, supportId].filter(Boolean).join(' ') || undefined}
          rows={rows}
          aria-invalid={error ? true : undefined}
          required={required}
          placeholder={placeholder ?? (labelled ? ' ' : undefined)}
          /* Asymmetric block padding only when there is a label: the floated label
             lands on the top border and the first line has to clear it; without one
             the padding is pure height, and the composer read as a stretched box.
             Symmetric 14px, measured: `body-l`'s line box is 28px here (body
             line-heights run looser for Han glyphs), so 28 + 28 lands a one-row field
             at 56dp — exactly `BARE_HEIGHT`. A derived number needs its derivation
             recorded, or the next scale change orphans it.
             **The dense step keeps `body-l` and spends the padding instead** — the
             one place it parts company with `Input size="sm"`'s `body-m`: a composer
             holds prose you are writing, and 16px is the size to write at. With a
             28px line box, 10 + 28 + 10 = 48 matches the 48dp icon buttons beside it
             (the row sets the touch floor locally, as the app bar does), so the trio
             lines up at every density. */
          className={cn(
            CONTROL,
            !hasExplicitResize && 'resize-y',
            labelled ? 'pt-4 pb-3' : dense ? 'py-2.5' : 'py-3.5',
            className,
          )}
          {...rest}
        />
        {labelled && <FieldLabel label={label} required={required} htmlFor={areaId} />}
        {!labelled && <fieldset aria-hidden="true" />}
        {trailing && !dense && <span className="m3-field-trail">{trailing}</span>}
      </div>
    </Field>
  );
});

/**
 * The app's own colour dialog, fetched on the first press (or on intent): it carries the HCT
 * tools, which no form should pay for until somebody actually picks a colour. `loading: null`
 * keeps the suspense boundary the dialog's own rather than the route's.
 */
const ColorPicker = dynamic(() => import('./ColorPicker'), { loading: () => null });
const warmColorPicker = () => void import('./ColorPicker').catch(() => {});

const SWATCH_HEX = /^#[\da-f]{6}$/i;

/**
 * An arbitrary colour field's swatch: a button the colour of its value, which opens the
 * 自定义主题色 dialog of /settings (`ColorPicker`) — the hue rail, the tone × chroma board and
 * the hex field — **without its 多色 part** (the 副色相 group): a single colour has no second hue,
 * so the dialog is opened as under 单色 and only its seed is taken. It was a native
 * `<input type="color">`, whose OS dialog carries none of this app's tokens and speaks RGB where
 * the rest of the app speaks HCT.
 *
 * `onChange` receives the chosen `#rrggbb` once, on 使用此颜色 — never per pointer move, the trap
 * the native `input` event set.
 */
type ColorSwatchProps = {
  'aria-label': string;
  /** `#rrggbb`. Anything else opens the dialog on the brand's fill and paints no colour. */
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  className?: string;
  /** The dialog's headline; 自定义颜色 by default. */
  dialogTitle?: string;
};

export const ColorSwatch = forwardRef<HTMLButtonElement, ColorSwatchProps>(function ColorSwatch(
  { className = '', 'aria-label': ariaLabel, value, onChange, disabled, dialogTitle = '自定义颜色' },
  ref,
) {
  /* Mounted from the first open on, and re-keyed per open so each starts on the current value. */
  const [opens, setOpens] = useState(0);
  const [open, setOpen] = useState(false);
  const colour = SWATCH_HEX.test(value.trim()) ? value.trim().toLowerCase() : null;
  return (
    <>
      <button
        ref={ref}
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        onPointerEnter={warmColorPicker}
        onFocus={warmColorPicker}
        onClick={() => {
          setOpens((count) => count + 1);
          setOpen(true);
        }}
        className={cn(
          /* The form family's 56dp height and 12dp outlined corner; `p-0.5` insets the fill so
             the border and concentric inner corner stay crisp around it. */
          'h-14 w-14 shrink-0 cursor-pointer select-none touch-manipulation rounded-md border border-outline p-0.5',
          'focus-visible:outline-hidden transition-ui hover:not-disabled:border-on-surface focus-visible:ring-2 focus-ring',
          'disabled:cursor-not-allowed disabled:disabled-content',
          className,
        )}
      >
        <span
          aria-hidden="true"
          className="forced-boundary block size-full rounded-[9px]"
          style={{ background: colour ?? 'transparent' }}
        />
      </button>
      {opens > 0 && (
        <ColorPicker
          key={opens}
          isOpen={open}
          title={dialogTitle}
          onClose={() => setOpen(false)}
          initial={{ seed: colour ?? BRAND_SEED, accent: null }}
          hues="mono"
          preview={false}
          onPick={(spec) => onChange(spec.seed.toLowerCase())}
        />
      )}
    </>
  );
});

export default Input;

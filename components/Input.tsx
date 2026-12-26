'use client';

import {
  forwardRef,
  useRef,
  useState,
  type InputHTMLAttributes,
  type TextareaHTMLAttributes,
  type ReactNode,
  type Ref,
} from 'react';
import dynamic from 'next/dynamic';
import { MdVisibility, MdVisibilityOff } from '@/components/icons/shell';
import IconButton from './IconButton';
import { useOverlayScrollbar } from '@/lib/overlayScrollbar';
import { BRAND_SEED } from '@/lib/paletteSpec';
import { cn } from '@/lib/utils';
import { FieldShell, FieldSupportContext, useFieldControl, type FieldProps } from './Field';
export { Field } from './Field';

/** The field shell owns material, label, inset and validation. `h-field`
 * matches the current field density; toolbar filters keep their 40dp step. */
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

type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> &
  FieldProps & {
    /** Leading adornment — an icon, not a control. */
    icon?: ReactNode;
    /** Anchor a list to the painted box, not the supporting line below it. */
    shellRef?: Ref<HTMLDivElement>;
    /**
     * Trailing controls, inside the box. A password visibility toggle follows them.
     */
    trailing?: ReactNode;
    /**
     * `lg` uses the standalone search insets. `sm` is a 40dp toolbar field.
     * Both are unlabelled only.
     * See the docblock above.
     */
    size?: 'sm' | 'md' | 'lg';
    /**
     * The container's shape. `pill` is the app's search-bar shape — the fully rounded
     * field the controls inside it are concentric in. `size="lg"` implies it.
     * Labelled controls always use the form shape.
     */
    shape?: 'pill';
    /**
     * A `type="password"` field's show/hide toggle. On by default; pass `false` only
     * where the value must never be shown on screen.
     */
    revealable?: boolean;
  };

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  {
    label,
    helper,
    error,
    required,
    count,
    icon,
    shellRef,
    trailing,
    size = 'md',
    shape,
    revealable = true,
    type,
    className = '',
    fieldClassName,
    fieldWidth,
    id,
    placeholder,
    'aria-describedby': describedBy,
    'aria-invalid': ariaInvalid,
    ...rest
  },
  ref,
) {
  const field = useFieldControl({
    id,
    label,
    required,
    helper,
    error,
    count,
    fieldWidth,
    fieldClassName,
    describedBy,
    ariaInvalid,
  });
  const dense = !field.labelled && size === 'sm';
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
  return (
    <FieldShell
      field={field}
      shellRef={shellRef}
      size={size}
      pill={shape === 'pill'}
      disabled={rest.disabled}
      icon={icon}
      trailing={
        reveal ? (
          <>
            {trailing}
            {revealToggle}
          </>
        ) : (
          trailing
        )
      }
      emptyDate={type === 'date' && rest.value === ''}
    >
      <input
        {...rest}
        {...field.control}
        ref={ref}
        type={reveal && revealed ? 'text' : type}
        required={required}
        /* A single space lets :placeholder-shown report emptiness without scripting autofill. */
        placeholder={field.labelled ? placeholder || ' ' : placeholder}
        className={cn(dense ? DENSE_CONTROL : CONTROL, dense ? 'h-10' : 'h-field', className)}
      />
    </FieldShell>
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
    fieldClassName,
    fieldWidth,
    id,
    placeholder,
    rows = 4,
    size = 'md',
    'aria-describedby': describedBy,
    'aria-invalid': ariaInvalid,
    ...rest
  },
  ref,
) {
  const field = useFieldControl({
    id,
    label,
    required,
    helper,
    error,
    count,
    fieldWidth,
    fieldClassName,
    describedBy,
    ariaInvalid,
  });
  const dense = !field.labelled && size === 'sm';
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
    <FieldShell
      field={field}
      shellRef={shellRef}
      size={size}
      disabled={rest.disabled}
      trailing={!dense && trailing}
      multiline
      resizable={resizable}
    >
      <textarea
        {...rest}
        {...field.control}
        ref={(node) => {
          localRef.current = node;
          if (typeof ref === 'function') ref(node);
          else if (ref) ref.current = node;
        }}
        data-os-axis="y"
        rows={rows}
        required={required}
        placeholder={field.labelled ? placeholder || ' ' : placeholder}
        className={cn(
          CONTROL,
          !hasExplicitResize && 'resize-y',
          !field.labelled && (dense ? 'py-2.5' : 'py-3.5'),
          className,
        )}
      />
    </FieldShell>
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
        data-ripple="inner"
        className={cn(
          'state-layer touch-target grid size-10 shrink-0 cursor-pointer place-items-center rounded-full touch-manipulation select-none',
          'focus-visible:outline-hidden focus-visible:ring-2 focus-ring disabled:cursor-not-allowed disabled:disabled-content',
          className,
        )}
      >
        <span data-ripple-host="" aria-hidden="true" />
        <span
          aria-hidden="true"
          className="forced-boundary block size-7 rounded-full inset-ring-1 inset-ring-outline-variant"
          style={{ background: colour ?? 'transparent' }}
        />
      </button>
      {/* The portal inherits the host field’s context, but its draft has its own validation. */}
      {opens > 0 && (
        <FieldSupportContext.Provider value={{}}>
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
        </FieldSupportContext.Provider>
      )}
    </>
  );
});

export default Input;

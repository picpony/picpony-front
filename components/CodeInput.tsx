'use client';

import { useContext, useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { FieldSupportContext } from './Field';
import { cn } from '@/lib/utils';

interface CodeInputProps {
  /** The code so far, shorter than `length` while it is being typed. */
  value: string;
  onChange: (value: string) => void;
  /** How many characters. 6 covers every one-time code this app sends. */
  length?: number;
  /** Fires once the last box is filled, so the caller need not watch the length. */
  onComplete?: (value: string) => void;
  /** Focus the first empty box on mount. */
  autoFocus?: boolean;
  disabled?: boolean;
  /** Names the group. Each box announces its own position within it. */
  'aria-label'?: string;
  className?: string;
}

/** Only digits: every code this app issues is numeric. */
const clean = (raw: string) => raw.replace(/\D/g, '');

/**
 * A one-time-code field.
 *
 * Six filled segments share one name and message. The same indicator as a
 * form field identifies the active digit without moving its baseline.
 *
 * The parts easy to forget, all handled here:
 *
 * - **Paste and autofill fill the row** — a full-length code distributes from the
 *   start whichever box it landed in; a partial one inserts where you are.
 * - **Backspace on an empty box steps back** *and* clears the box it lands on.
 * - **Arrow keys move between boxes**; **focus selects**, so typing over a
 *   filled box replaces rather than appends.
 * - `autoComplete="one-time-code"` lets the platform offer the code from an SMS
 *   or authenticator — the single biggest thing this row can do on a phone.
 *
 * The value is one string rather than an array of characters, **left-packed**:
 * clearing a digit closes up behind it, which is both what every real OTP field
 * does and what makes `value.length === length` a sound test for "complete".
 */
export default function CodeInput({
  value,
  onChange,
  length = 6,
  onComplete,
  autoFocus = false,
  disabled = false,
  'aria-label': ariaLabel = '验证码',
  className = '',
}: CodeInputProps) {
  const support = useContext(FieldSupportContext);
  const boxes = useRef<(HTMLInputElement | null)[]>([]);
  const digits = Array.from({ length }, (_, i) => value[i] ?? '');
  // Tab enters at the first empty digit (last when full). While editing, only the focused
  // digit is in the tab order, so either Tab direction can leave even during a correction.
  const [focused, setFocused] = useState<number | null>(null);
  const lastEditable = Math.min(value.length, length - 1);
  const tabStop = focused ?? lastEditable;

  /* True while this component moves focus itself. `focus()` fires the box's `onFocus`
     synchronously, before the parent has re-rendered with the keystroke's value, so that
     handler still sees the value from before it. It took the box just advanced to for one
     past the first empty box, sent focus back, and the next key overwrote the digit before:
     typing 123456 at a human pace left 246. A move this component makes lands where the
     value is about to be. Only a focus from the user is redirected. */
  const steering = useRef(false);
  const focusBox = (index: number) => {
    steering.current = true;
    try {
      boxes.current[index]?.focus();
    } finally {
      steering.current = false;
    }
  };

  /* On mount only: land on the first empty box, which is the first one unless the
     value arrived prefilled. Deliberately not reactive — moving focus whenever
     the value changes would fight the per-keystroke advance below. */
  useEffect(() => {
    if (!autoFocus || disabled) return;
    focusBox(lastEditable);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const commit = (next: string) => {
    const trimmed = next.slice(0, length);
    if (trimmed === value) return;
    onChange(trimmed);
    if (trimmed.length === length) onComplete?.(trimmed);
  };

  const removeAt = (index: number) => commit(value.slice(0, index) + value.slice(index + 1));

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>, index: number) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Backspace' || event.key === 'Delete') {
      event.preventDefault();
      const target = event.key === 'Backspace' && !digits[index] ? index - 1 : index;
      if (!digits[target]) return;
      if (target !== index) focusBox(target);
      removeAt(target);
      return;
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      const next = index + (event.key === 'ArrowLeft' ? -1 : 1);
      if (next >= 0 && next <= lastEditable) focusBox(next);
    }
  };

  const fill = (digitsIn: string, index: number) => {
    /* A full-length run fills from the start whichever box it landed in — the user
       gave "the code", not "the code from here on". A partial one inserts where they
       are, never past the first empty box (the value is left-packed). */
    const start = digitsIn.length >= length ? 0 : Math.min(index, value.length);
    const end = start + digitsIn.length;
    commit(value.slice(0, start) + digitsIn + value.slice(end));
    focusBox(Math.min(end, length - 1));
  };

  const onPaste = (event: ClipboardEvent<HTMLInputElement>, index: number) => {
    event.preventDefault();
    const pasted = clean(event.clipboardData.getData('text'));
    if (pasted) fill(pasted, index);
  };

  return (
    <div
      role="group"
      aria-label={ariaLabel}
      aria-describedby={support.id}
      className={cn('flex items-center justify-center gap-2 sm:gap-3', className)}
    >
      {digits.map((digit, i) => (
        <span
          key={i}
          className="m3-field-surface relative h-field w-10 min-w-0 sm:w-11"
          data-invalid={support.invalid ? '' : undefined}
          data-disabled={disabled ? '' : undefined}
        >
          <input
            aria-invalid={support.invalid || undefined}
            ref={(el) => {
              boxes.current[i] = el;
            }}
            type="text"
            inputMode="numeric"
            /* No `maxLength`. The platform's one-time-code autofill (iOS from Messages
             and Mail, Android from SMS) writes the *whole* code into the focused box,
             and a one-character limit cut it to its first digit. */
            autoComplete="one-time-code"
            value={digit}
            disabled={disabled}
            tabIndex={i === tabStop ? 0 : -1}
            aria-label={`${ariaLabel} 第 ${i + 1} 位，共 ${length} 位`}
            onFocus={(event) => {
              /* The value is left-packed, so a box past the first empty one has nothing
               to edit: typing there wrote into that first empty box while the caret
               stayed where it was. Land on the first empty box instead — for a focus the
               user gave, never for this component's own advance (`steering`). */
              if (!steering.current && i > lastEditable) {
                focusBox(lastEditable);
                return;
              }
              setFocused(i);
              event.currentTarget.select();
            }}
            onBlur={() => setFocused(null)}
            onClick={(event) => {
              // A pointer can collapse the focus selection before the digit.
              if (digit) event.currentTarget.select();
            }}
            /* React skips onChange when replacing a digit with itself. Still advance,
             but never submit the unchanged code again. */
            onInput={(event) => {
              const raw = event.currentTarget.value;
              if (!raw) {
                removeAt(i);
                return;
              }
              // A tap can put the caret on either side of the old digit. Use only the insertion,
              // falling back to the field value for autofill that supplies no InputEvent.data.
              const inserted = event.nativeEvent.data;
              const typed = clean(inserted || raw);
              const appended = !inserted && digit && typed.length !== length && typed.startsWith(digit);
              const incoming = appended ? typed.slice(1) : typed;
              if (incoming) fill(incoming, i);
            }}
            onKeyDown={(event) => onKeyDown(event, i)}
            onPaste={(event) => onPaste(event, i)}
            className="h-full w-full min-w-0 bg-transparent text-center text-title-m-emphasized text-on-surface tabular-nums touch-manipulation focus-visible:outline-hidden disabled:cursor-not-allowed disabled:disabled-content"
          />
        </span>
      ))}
    </div>
  );
}

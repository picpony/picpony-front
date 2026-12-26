'use client';

import { useState } from 'react';
import { ColorSwatch, Input } from '@/components/Input';

const HEX = /^#[\da-f]{6}$/i;

/** A `#RRGGBB` colour — the form `ColorSwatch` (the app's colour dialog) hands back and a badge stores. */
export function isHexColor(value: string): boolean {
  return HEX.test(value.trim());
}

/** A hex value and its picker share one field. Invalid drafts retain the last
 * complete colour in the trailing action. */
export default function ColorField({
  label,
  value,
  onChange,
  disabled,
  error,
  helper,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  error?: string;
  helper?: string;
}) {
  /* The swatch can only show a colour; while the typed value is half-written it holds the last
     complete one (a render-phase update, so it never lags a frame). */
  const typed = isHexColor(value) ? value.trim().toLowerCase() : null;
  const [lastColour, setLastColour] = useState(typed ?? '#000000');
  if (typed && typed !== lastColour) setLastColour(typed);
  return (
    <Input
      label={label}
      value={value}
      disabled={disabled}
      error={error}
      helper={helper}
      spellCheck={false}
      autoComplete="off"
      autoCorrect="off"
      autoCapitalize="none"
      className="font-mono tabular-nums"
      onChange={(event) => onChange(event.target.value)}
      trailing={
        <ColorSwatch
          aria-label={`${label}（取色）`}
          dialogTitle={label}
          value={typed ?? lastColour}
          disabled={disabled}
          onChange={onChange}
        />
      }
    />
  );
}

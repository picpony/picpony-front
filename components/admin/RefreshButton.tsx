'use client';

import { MdRefresh } from 'react-icons/md';
import Button from '@/components/Button';

interface RefreshButtonProps {
  onClick: () => void;
  label?: string;
  loading?: boolean;
}

export default function RefreshButton({ onClick, label = '刷新列表', loading = false }: RefreshButtonProps) {
  return (
    /* `loading`, not `disabled` plus a hand-spun glyph: the primitive already
       swaps the icon for a real `Spinner` and blocks interaction, which is
       what every other busy button in the console does.

       Reserve the outer 4dp of the 48dp touch target when the label folds away.
       Hover rotates the glyph only with standard control feedback. */
    <Button
      type="button"
      variant="surface"
      responsiveLabel
      className="group max-sm:pointer-coarse:mr-1"
      onClick={onClick}
      loading={loading}
      icon={
        <MdRefresh
          /* No `size`: `Button` sizes its own icon slot (20dp at this step).
             Passing the 18dp chip/metadata size here was one glyph, two
             opinions. */
          className="glyph-motion:transition-[rotate] glyph-motion:spring-fast-spatial glyph-motion:group-hover:rotate-180"
        />
      }
    >
      {label}
    </Button>
  );
}

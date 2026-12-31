'use client';

import { useState, type RefObject } from 'react';
import Button from '@/components/Button';
import { MdArrowDownward } from '@/components/icons/messages';
import { scrollToEnd } from '@/lib/scrollTo';
import { cn } from '@/lib/utils';

interface ChatJumpProps {
  label: string | null;
  scrollerRef: RefObject<HTMLElement | null>;
  onJump?: () => void;
}

/** Keep the last caption during the fade; only the conversation itself owns unread state. */
export default function ChatJump({ label, scrollerRef, onJump }: ChatJumpProps) {
  const [last, setLast] = useState(label);
  if (label !== null && label !== last) setLast(label);
  const visible = label !== null;
  return (
    <div
      className={cn(
        'pointer-events-none absolute inset-x-0 bottom-3 z-10 flex justify-center transition-ui',
        visible ? 'translate-y-0 opacity-100' : 'translate-y-1 opacity-0 no-motion:translate-y-0',
      )}
      inert={!visible}
      aria-hidden={!visible}
    >
      <Button
        variant="tonal"
        size="xs"
        icon={<MdArrowDownward />}
        className={cn('shadow-e2', visible ? 'pointer-events-auto' : 'pointer-events-none')}
        onClick={(event) => {
          const scroller = scrollerRef.current;
          if (!scroller) return;
          if (event.currentTarget.matches(':focus-visible')) scroller.focus({ preventScroll: true });
          scrollToEnd(scroller);
          onJump?.();
        }}
      >
        {label ?? last}
      </Button>
    </div>
  );
}

'use client';

import { useState, type MouseEventHandler } from 'react';
import { MdClose, MdReply } from 'react-icons/md';
import Collapse from '@/components/Collapse';
import IconButton from '@/components/IconButton';
import { ICON } from '@/lib/icons';

interface ReplyQuoteProps<T> {
  target: T | null;
  excerpt: (target: T) => string;
  onCancel: MouseEventHandler<HTMLButtonElement>;
  /** A closing composer holds its own height, including the quote, until its exit finishes. */
  open?: boolean;
}

export default function ReplyQuote<T extends { username: string }>({
  target,
  excerpt,
  onCancel,
  open = Boolean(target),
}: ReplyQuoteProps<T>) {
  // Collapse needs the last row (including its gutter) to measure the closing track.
  const [last, setLast] = useState(target);
  if (target && target !== last) setLast(target);
  const shown = target ?? last;
  return (
    <Collapse open={open}>
      {shown && (
        <div className="pb-2">
          <div className="flex min-w-0 items-center gap-2 rounded-sm bg-surface-container-high px-3 py-1 text-body-m text-on-surface-variant pointer-coarse:py-2">
            <MdReply size={ICON.dense} className="shrink-0" aria-hidden="true" />
            <span className="flex min-w-0 max-w-[60%] shrink items-center">
              <span className="shrink-0">回复&nbsp;</span>
              <span className="min-w-0 truncate text-body-m-emphasized text-on-surface">{shown.username}</span>
              <span className="shrink-0">：</span>
            </span>
            <span className="min-w-0 flex-1 truncate text-body-s">{excerpt(shown)}</span>
            <IconButton
              size="sm"
              dismiss
              onClick={onCancel}
              aria-label="取消回复"
              className="-me-1"
              icon={<MdClose />}
            />
          </div>
        </div>
      )}
    </Collapse>
  );
}

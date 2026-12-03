'use client';

import { useRef } from 'react';
import MarkdownRenderer from '@/components/MarkdownRenderer';
import { isLegacyAnnouncementHtml } from '@/lib/api/picpony';
import { useRichTextScrollbars } from '@/lib/overlayScrollbar';

/**
 * An announcement's body, as every reader gets it: Markdown through the shared renderer — links,
 * lists and paragraphs in the app's paragraph rhythm — or, for one written as HTML before bodies
 * were Markdown, that markup sanitised by the adapter (`sanitizeAnnouncements`) and rendered as it
 * was. The caller names the type role, and the quote's surface when its host is a step up
 * (`--rt-quote-surface`).
 */
export default function AnnouncementBody({ content }: { content: string }) {
  const legacy = isLegacyAnnouncementHtml(content);
  const rootRef = useRef<HTMLDivElement>(null);
  /* The Markdown renderer gives its own tables and code blocks a scroller; only the HTML path
     needs one mounted over the elements it wrote. */
  useRichTextScrollbars(rootRef, legacy ? content : null);
  return legacy ? (
    <div ref={rootRef} className="rich-text-content wrap-anywhere" dangerouslySetInnerHTML={{ __html: content }} />
  ) : (
    <MarkdownRenderer content={content} />
  );
}

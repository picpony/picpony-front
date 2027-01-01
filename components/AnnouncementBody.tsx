'use client';

import MarkdownRenderer from '@/components/MarkdownRenderer';

/** The modal, history and admin preview all treat the body as untrusted Markdown. */
export default function AnnouncementBody({ content }: { content: string }) {
  return <MarkdownRenderer content={content} />;
}

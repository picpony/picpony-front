'use client';

import BBCodeRenderer from './BBCodeRenderer';
import MarkdownRenderer from './MarkdownRenderer';

export type RichTextFormat = 'bbcode' | 'markdown';

interface RichTextRendererProps {
  content: string;
  /** PicPony posts, replies and comments use BBCode; Derpibooru uses Markdown. */
  format: RichTextFormat;
  className?: string;
  /** Load the first N (or all) embedded BBCode pictures eagerly instead of lazily. */
  eagerImages?: boolean | number;
}

export default function RichTextRenderer({ content, format, className, eagerImages }: RichTextRendererProps) {
  if (format === 'bbcode') return <BBCodeRenderer content={content} className={className} eagerImages={eagerImages} />;
  if (className) {
    return (
      <div className={className}>
        <MarkdownRenderer content={content} />
      </div>
    );
  }
  return <MarkdownRenderer content={content} />;
}

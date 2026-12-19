'use client';

import { memo, useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeSanitize from 'rehype-sanitize';
import type { PluggableList } from 'unified';
import { remarkHardBreaks } from '@/lib/markdownBreaks';
import { inAppHref, isInternalHref } from '@/lib/richTextLinks';
import { useMediaUrl } from '@/lib/mediaSizeContext';
import { directMediaUrl } from '@/lib/mediaRoute';
import ScrollArea from '@/components/ScrollArea';

const BASE_REMARK_PLUGINS: PluggableList = [remarkGfm, remarkHardBreaks];
const REHYPE_PLUGINS: PluggableList = [rehypeSanitize];

const MARKDOWN_COMPONENTS: Components = {
  a: ({ href, children }) => <MarkdownLink href={href}>{children}</MarkdownLink>,
  img: ({ src, alt }) => (typeof src === 'string' && src ? <MarkdownImage src={src} alt={alt || ''} /> : null),
  /* The only structural override: a wide table scrolls inside its own box rather than
     widening the page, and `react-markdown` gives no way to add a parent from CSS.
     Everything about how any of this looks is described once in globals.css, alongside
     the BBCode path's, so the two renderers produce one appearance. */
  table: ({ children }) => (
    <ScrollArea axis="x" className="os-rich-block" viewportClassName="popover-scrollbar overflow-x-auto">
      <table>{children}</table>
    </ScrollArea>
  ),
  pre: ({ children }) => (
    <ScrollArea as="pre" axis="x" className="os-rich-block" viewportClassName="popover-scrollbar overflow-x-auto">
      {children}
    </ScrollArea>
  ),
};

/**
 * The Markdown renderer itself — remark, micromark and the sanitiser, ~28KB brotli — loaded
 * only where a Markdown text is on screen (`MarkdownRenderer` is the lazy boundary; R12-005).
 */

/** A picture holds a placeholder's box until it has arrived (the same rule as BBCode's). */
function MarkdownImage({ src, alt }: { src: string; alt: string }) {
  const mediaUrl = useMediaUrl();
  const selected = mediaUrl(src);
  const [state, setState] = useState<'loading' | 'loaded' | 'failed'>('loading');
  const [failedHost, setFailedHost] = useState<string>();
  const url = failedHost === selected ? directMediaUrl(selected) : selected;
  const fail = () => {
    if (directMediaUrl(url) !== url) setFailedHost(url);
    else setState('failed');
  };
  return (
    // eslint-disable-next-line @next/next/no-img-element -- remote/dynamic markdown images
    <img
      key={url}
      src={url}
      alt={state === 'failed' ? '图片加载失败' : alt}
      loading="lazy"
      decoding="async"
      data-loading={state === 'loading' ? '' : undefined}
      data-failed={state === 'failed' ? '' : undefined}
      ref={(img) => {
        /* A picture already in the cache arrives before React attaches its handlers. */
        if (img?.complete && state === 'loading') {
          if (img.naturalWidth > 0) setState('loaded');
          else fail();
        }
      }}
      onLoad={() => setState('loaded')}
      onError={fail}
    />
  );
}

function MarkdownLink({ href, children }: { href?: string; children?: ReactNode }) {
  if (!href) return <>{children}</>;
  /* Into the app: navigate in place, like every other link in it. Elsewhere: beside it. */
  const route = isInternalHref(href) ? inAppHref(href) : null;
  if (route) {
    return (
      <Link href={route} scroll={false}>
        {children}
      </Link>
    );
  }
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

export interface MarkdownDocumentProps {
  content: string;
  /** Extra remark plugins, after GFM and the hard breaks. */
  remarkPlugins?: PluggableList;
}

const MarkdownDocument = memo(function MarkdownDocument({ content, remarkPlugins }: MarkdownDocumentProps) {
  const plugins = useMemo(
    () => (remarkPlugins?.length ? [...BASE_REMARK_PLUGINS, ...remarkPlugins] : BASE_REMARK_PLUGINS),
    [remarkPlugins],
  );
  return (
    <div className="rich-text-content wrap-anywhere">
      <ReactMarkdown remarkPlugins={plugins} rehypePlugins={REHYPE_PLUGINS} components={MARKDOWN_COMPONENTS}>
        {content}
      </ReactMarkdown>
    </div>
  );
});

export default MarkdownDocument;

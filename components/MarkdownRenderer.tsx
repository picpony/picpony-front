'use client';

import { lazy, Suspense } from 'react';
import type { PluggableList } from 'unified';

/**
 * A Markdown text — a Derpibooru description or comment, a tag's description, an announcement's
 * or a notice's body. `remarkPlugins` is for a text whose own words must still mean something —
 * a notification's in-app paths, kept clickable (`remarkNotificationLinks`).
 *
 * **The renderer is loaded where a Markdown text is on screen, and nowhere else** (R12-005). It
 * was a static import, so its ~28KB brotli (remark, micromark, the sanitiser) was in the first
 * document of every route that merely *could* show one — /search for a tag block most searches
 * never open, /pic for comments below the fold. `React.lazy` rather than `next/dynamic`, because
 * the placeholder needs the text: it lays the words out, unseen, so the text arriving formatted
 * does not move what is under it. A server-rendered text keeps the server's HTML while the chunk
 * arrives — hydration waits at this boundary rather than showing the placeholder.
 */
const loadMarkdownDocument = () => import('./MarkdownDocument');
const MarkdownDocument = lazy(loadMarkdownDocument);

/** Fetches the renderer's chunk ahead of a document that will need it (the detail's idle warm). */
export function warmMarkdownDocument() {
  return loadMarkdownDocument().catch(() => undefined);
}

function Placeholder({ content }: { content: string }) {
  return (
    <div className="rich-text-content invisible whitespace-pre-line wrap-anywhere" aria-hidden="true">
      {content}
    </div>
  );
}

interface MarkdownRendererProps {
  content: string;
  /** Extra remark plugins, after GFM and the hard breaks. */
  remarkPlugins?: PluggableList;
}

export default function MarkdownRenderer({ content, remarkPlugins }: MarkdownRendererProps) {
  return (
    <Suspense fallback={<Placeholder content={content} />}>
      <MarkdownDocument content={content} remarkPlugins={remarkPlugins} />
    </Suspense>
  );
}

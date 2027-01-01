/** Run the same Markdown plugins and element renderers as the browser, without waiting on React.lazy. */
import * as React from 'react';
import * as jsx from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import * as markdown from 'react-markdown';
import * as gfm from 'remark-gfm';
import * as sanitize from 'rehype-sanitize';
import { createTsLoader } from './vmLoader.mjs';

const load = createTsLoader({
  overrides: {
    react: React,
    'react/jsx-runtime': jsx,
    'react-markdown': markdown,
    'remark-gfm': gfm,
    'rehype-sanitize': sanitize,
    'next/link': { default: 'a' },
    '@/lib/mediaSizeContext': { useMediaUrl: () => (src) => src },
    '@/lib/mediaRoute': { directMediaUrl: (src) => src },
    '@/components/ScrollArea': { default: ({ children }) => children },
  },
});
const { default: AnnouncementBody } = load('components/AnnouncementBody.tsx', {
  '@/components/MarkdownRenderer': load('components/MarkdownDocument.tsx'),
});

export function renderAnnouncement(content) {
  return renderToStaticMarkup(React.createElement(AnnouncementBody, { content }));
}

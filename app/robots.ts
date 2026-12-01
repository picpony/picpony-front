import type { MetadataRoute } from 'next';

/**
 * Crawler access rules for PicPony. Keeps internal API/BFF endpoints, diagnostics,
 * and account-private screens out of search indexes, while allowing `/s/` short links
 * and `/api/v1/share-links/` (via RFC 9309 longest-match over `/api/`) so link-preview
 * crawlers such as Discordbot can fetch share previews and `og:image` assets. Search
 * engine de-indexing of share-link responses is enforced via `X-Robots-Tag: noindex, nofollow`.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: ['/', '/s/', '/api/v1/share-links/'],
      disallow: [
        '/_next/image',
        '/api/',
        '/admin',
        '/perf',
        '/settings',
        '/messages',
        '/claim-badge',
        '/favorites/privacy/',
      ],
    },
  };
}

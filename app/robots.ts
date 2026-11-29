import type { MetadataRoute } from 'next';

/**
 * Crawler access rules for PicPony. Keeps internal API/BFF endpoints, short-link redirects,
 * diagnostics, and account-private screens out of search indexes.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      disallow: [
        '/_next/image',
        '/api/',
        '/s/',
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

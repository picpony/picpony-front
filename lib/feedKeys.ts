/**
 * The cache keys the home page's server seeds and its client resources must agree on.
 *
 * A seed applies only when the key the server built equals the key the island computes
 * (`useResource`'s `initial`), so the two sides share one definition. Plain module: the server
 * (`lib/feed.server.ts`, `app/page.tsx`) and the resource catalogue (`lib/resources.ts`, a client
 * module whose exports a Server Component cannot call) both import it.
 */

/** Keep deep links from filling the server memo. Random order belongs to one document. */
const MAX_SEEDED_PAGE = 20;

export function canSeedHomePage(page: number, sort: string): boolean {
  return Number.isSafeInteger(page) && page >= 1 && page <= MAX_SEEDED_PAGE && sort !== 'random';
}

/** `homeFeed`'s key: the sort, the page and the browsing fingerprint. */
export function homeFeedKey(page: number, sort: string, fp: string): string {
  return `${sort}:${page}:${fp}`;
}

/** The public featured image only varies by upstream content filter. */
export function featuredKey(contentFilter: string): string {
  return contentFilter;
}

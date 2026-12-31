import type { ProfileUser } from '@/lib/types/user';
import { isProfileId } from '@/lib/profiles';
import { cache } from 'react';
import { upstreamOrigin } from '@/lib/upstream.server';

/**
 * A user's public profile, read on the server; the island takes it as `initial` and seeds it into
 * `userProfile` via `resource.seed()`. One read serves two callers per request — the layout's
 * `<title>` metadata and the page's profile header.
 *
 * Anonymous: `GET /api/v1/users/{id}` takes no token and returns what any visitor sees,
 * so it is shareable and the cache needs no partitioning beyond the id. Only the *header* moves —
 * the tabs underneath are client reads, keyed on what differs for the owner (see `userUploads`).
 *
 * Three answers. The record; `'missing'` when the backend says the user does not exist (its 404,
 * or an id that cannot be one) — the page then renders the route's not-found state, and the
 * layout names it; and `null` for anything else (a timeout, an outage), when the island falls
 * back to the client read, which reports the failure itself. Bounded by a timeout, and direct to
 * the origin rather than through `proxyFetch`, whose retry ladder and `ensureRoutePolicy()` await
 * are written for the browser — the rules `lib/bootstrap.server.ts` follows.
 */

const TIMEOUT_MS = 2500;
/**
 * The upstream origin, overridable: the harness stubs the backend by pointing
 * `PICPONY_UPSTREAM_ORIGIN` at a fixture server, and a hardcoded origin would reach past it — a
 * server read the net audit cannot see is one it cannot hold to a number.
 */
const UPSTREAM_ORIGIN = upstreamOrigin();

export interface ProfileSeed {
  key: string;
  data: ProfileUser;
  generatedAt: number;
}

/** The backend's answer that the user does not exist. */
export const PROFILE_MISSING = 'missing';

/** Share metadata and page reads within one render, never across credential changes. */
export const readUserProfile = cache(async (id: string): Promise<ProfileSeed | typeof PROFILE_MISSING | null> => {
  if (!isProfileId(id)) return PROFILE_MISSING;
  try {
    const res = await fetch(`${UPSTREAM_ORIGIN}/api/v1/users/${encodeURIComponent(id)}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    /* The backend answers an unknown id with 404 `USER_NOT_FOUND`; that is its answer, not a
         fault. */
    if (res.status === 404) {
      void res.body?.cancel().catch(() => {});
      return PROFILE_MISSING;
    }
    if (!res.ok) return null;
    const data = (await res.json()) as { user: ProfileUser };

    /* The key is `userProfile.keyOf({ id })`, the bare id, spelled rather than imported:
         importing `lib/resources` would pull the whole client catalogue into the server bundle
         for one expression. If the key ever changes, this stops matching and the page falls back
         to a client read — the right direction to fail in. */
    return { key: id, data: data.user, generatedAt: Date.now() };
  } catch {
    return null;
  }
});

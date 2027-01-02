import type { TeamMember } from '@/lib/resources';
import { createServerMemo } from '@/lib/serverMemo';
import { upstreamOrigin } from '@/lib/upstream.server';

/**
 * /about's roster, read on the server so the page arrives with its content in it; the island
 * takes it as `initial` and seeds it into `teamMembers` via `resource.seed()`. The smallest
 * instance of the pattern: a public, tokenless read on a long TTL, identical for every visitor,
 * so there is no cache-partitioning question and no way for one visitor's answer to reach
 * another.
 *
 * Named `.server.ts` and never imported from a client component, per the `lib/bootstrap.server.ts`
 * convention (`server-only` is not a dependency here). Its rules apply verbatim:
 *
 * - **It may not slow the document down.** Bounded by a timeout, and `null` rather than a throw:
 *   no data is a state the island already handles by fetching it itself.
 * - **It goes direct to the origin.** `GET {upstream}/api/v1/team-members` (`team::list`), public;
 *   the browser's `/api/v1` proxy exists for the session cookie, which an anonymous read lacks.
 *
 * It also does **not** go through `proxyFetch`: that awaits the client-side `ensureRoutePolicy()`
 * and then runs a retry ladder across line switches — a document that can hang for a minute on a
 * slow upstream. The API lines route around the visitor's network; the server goes direct.
 */

/**
 * How long the document may wait. Longer than `lib/bootstrap.server.ts`'s 1500ms — a missing roster
 * falls back to a skeleton plus a client fetch, which is more visible than a missing route
 * policy — but short enough that a wedged upstream cannot hold the document; the cache below
 * means only the first request in each window can ever pay it.
 */
const TIMEOUT_MS = 2500;

// The page and API handler may use different module instances in the same Next worker.
// A shared generation also prevents a pending read from repopulating a cleared roster.
const worker = globalThis as { __picponyTeamGeneration?: number };
const generation = () => worker.__picponyTeamGeneration ?? 0;
export function invalidateTeamRoster() {
  worker.__picponyTeamGeneration = generation() + 1;
}

const UPSTREAM_ORIGIN = upstreamOrigin();
const MAX_PAGES = 10;

export interface TeamSeed {
  key: string;
  data: TeamMember[];
  revision: number;
  generatedAt: number;
}

// The inner fetch must not serve a pre-edit response on a new generation.
const read = createServerMemo({
  ttlMs: 60_000,
  keyOf: (version: number) => String(version),
  load: async (version: number): Promise<TeamSeed | null> => {
    const members: TeamMember[] = [];
    const generatedAt = Date.now();
    let revision: number | undefined;
    try {
      for (let page = 1; page <= MAX_PAGES; page++) {
        const res = await fetch(`${UPSTREAM_ORIGIN}/api/v1/team-members?page=${page}&limit=100`, {
          cache: 'no-store',
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!res.ok) return null;
        const data = await res.json();
        if (version !== generation() || !Number.isSafeInteger(data.revision) || !Array.isArray(data.members))
          return null;
        if (revision !== undefined && data.revision !== revision) return null;
        revision = data.revision;
        members.push(...data.members);
        if (page >= data.total_pages) return { key: 'all', data: members, revision: data.revision, generatedAt };
      }
    } catch {
      // The client can read the public roster if the server cannot seed it.
    }
    return null;
  },
});

export function readTeamMembers() {
  return read(generation());
}

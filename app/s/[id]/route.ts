import type { NextRequest } from 'next/server';
import { SANDBOX_HEADERS, sandboxJsonError } from '@/lib/routeResponse.server';
import { upstreamOrigin } from '@/lib/upstream.server';

/**
 * PicPony's short links (`/s/<share_id>`) on this origin — the ones `lib/api/share.ts`
 * makes through the Rust backend's share-link resource.
 *
 * **A visited link is redirected, not proxied**, to the backend's preview page,
 * `GET /api/v1/share-links/{id}/page`: the metadata a chat app reads, then the way on to the
 * target. That page is built from a title and description anybody could store, so it is served
 * from the backend's own origin (sandboxed, no script) and never from this one, which holds the
 * session token; a chat app's preview follows the redirect to it. The page's only way out is the
 * stored same-site target — the backend refuses any other target when a link is made, and checks
 * the origin again when it is read, so a short link is never an open redirect.
 *
 * The answer carries the backend proxy's sandbox, which stands because `next.config.ts`'s
 * `headers()` excludes `/s/...`: a policy set there replaces a route handler's own rather than
 * adding to it. Making a link is `POST /api/v1/share-links` (the `/api/v1` proxy), so anything
 * but a visited, well-formed link answers 404 here.
 */

/** The backend's share id: base64url, 16–64 characters. */
const SHARE_ID = /^[A-Za-z0-9_-]{16,64}$/;

async function answer(request: NextRequest, context: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id = '' } = await context.params;
  if ((request.method === 'GET' || request.method === 'HEAD') && SHARE_ID.test(id)) {
    const page = new URL(`/api/v1/share-links/${encodeURIComponent(id)}/page`, upstreamOrigin());
    return new Response(null, {
      status: 302,
      headers: {
        ...SANDBOX_HEADERS,
        Location: page.href,
      },
    });
  }
  return sandboxJsonError(404, 'SHARE_LINK_NOT_FOUND', '分享链接无效');
}

export const dynamic = 'force-dynamic';

export const GET = answer;
export const HEAD = answer;
export const POST = answer;

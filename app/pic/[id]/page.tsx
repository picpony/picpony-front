import { Suspense } from 'react';
import { cookies } from 'next/headers';
import PicDetail, { DetailPageFallback } from '@/components/PicDetail';
import { COOKIE_KEYS } from '@/lib/constants';
import { readImageDetailSeed } from '@/lib/detail.server';
import { parseFingerprintCookie } from '@/lib/searchQuery';

type Params = Promise<{ id: string }>;

/**
 * A direct `/pic/:id` — a shared link, a reload, a new tab. The picture's record is read here
 * (`lib/detail.server.ts`, shared across visitors and bounded at 2.5s), so the document arrives
 * with the header, a media box at the picture's own aspect ratio and the body under it, instead
 * of a skeleton that re-laid itself out when the browser's read landed (R12-015).
 *
 * Nothing is awaited out here, so the page never suspends to the route's generic fallback: while
 * the read runs, the first byte carries the detail's own placeholder and back affordance. A read
 * that misses (a timeout, an outage) hands down no seed, and the page reads for itself as before.
 *
 * The overlay presentation (a navigation from a list) is `app/@imageDetail/(.)pic/[id]`, and reads
 * nothing on the server: it already has the list's row, and a server read in its payload would sit
 * inside the hero flight's window.
 */
export default function PicPage({ params }: { params: Params }) {
  return (
    <Suspense fallback={<DetailPageFallback />}>
      <SeededPicDetail params={params} />
    </Suspense>
  );
}

async function SeededPicDetail({ params }: { params: Params }) {
  const [{ id }, jar] = await Promise.all([params, cookies()]);
  const seed = await readImageDetailSeed(id, parseFingerprintCookie(jar.get(COOKIE_KEYS.browsing)?.value));
  return <PicDetail seed={seed} />;
}

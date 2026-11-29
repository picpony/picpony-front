import { notFound } from 'next/navigation';
import { parseOwnerId } from '@/lib/favorites';
import SharedFolderScreen from './SharedFolderScreen';

/**
 * Somebody's public favourite folder: `/favorites/shared/<ownerId>/<folderId>` (`sharedFolderHref`);
 * folder 0 is every public folder of theirs. The parameters are this route's own, handed down —
 * never `useParams()`, which follows the foreground while a picture opened from this folder is over it.
 */
export default async function SharedFolderPage({ params }: { params: Promise<{ ownerId: string; folderId: string }> }) {
  const { ownerId, folderId } = await params;
  const owner = parseOwnerId(ownerId);
  const id = Number(folderId);
  if (owner === null || !Number.isSafeInteger(id) || id < 0) notFound();
  return <SharedFolderScreen ownerId={owner} folderId={id} />;
}

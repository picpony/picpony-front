'use client';

import { createShareLink } from '@/lib/api/share';
import { sharedFolderHref } from '@/lib/favorites';
import { readToken, readUserInfo } from '@/lib/hooks';
import { copyText } from '@/lib/utils';

export interface FolderShareResult {
  url: string;
  copied: boolean;
}

/**
 * Create and copy a link to one of your own public folders — the short link when the backend makes
 * one, the long one otherwise. Returns `{ url, copied }` (or `null` when the session is invalid or
 * changed) so callers can still offer a fresh-tap 复制 action when Safari revokes clipboard user
 * activation across the async network round-trip. Making the short link signed in is what counts
 * the share toward the daily task (server-side, see `lib/api/share.ts`).
 */
export async function shareFolderLink(
  token: string,
  username: string,
  folderId: number,
  name: string,
): Promise<FolderShareResult | null> {
  if (readToken() !== token) return null;
  const ownId = Number(readUserInfo()?.id);
  if (!Number.isSafeInteger(ownId) || ownId <= 0) return null;
  const link = await createShareLink(
    {
      targetUrl: `${window.location.origin}${sharedFolderHref(ownId, folderId)}`,
      title: name,
      desc: `${username} 的收藏夹`,
    },
    { token },
  );
  if (readToken() !== token) return null;
  return { url: link.url, copied: await copyText(link.url) };
}

/** Copy a link to one of your own public folders, returning whether it reached the clipboard. */
export async function copyFolderLink(
  token: string,
  username: string,
  folderId: number,
  name: string,
): Promise<boolean> {
  return (await shareFolderLink(token, username, folderId, name))?.copied ?? false;
}

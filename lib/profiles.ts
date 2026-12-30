/**
 * What a PicPony profile shows, decided once — the profile screen, its tab reads in
 * `lib/resources.ts` and `tests/unit/profiles.test.mjs` all read these.
 *
 * - **A tab the owner hides is hidden from everyone else.** The owner's four choices arrive in
 *   `visibility` (`showUploads` / `showFaves` / `showPosts` / `showComments`), and a `false` means
 *   visitors see 「该用户隐藏了该内容」 — the backend also refuses those tabs (`PROFILE_PRIVATE`),
 *   so a hidden tab is never read at all. The owner always sees their own.
 * - **Public uploads require a verified identity.** A private `my:uploads` read for the owner
 *   never changes visitor-visible fields or the public default tab.
 * - **The IP location** is shown when the backend sends one and it is not 「未知」. When its owner
 *   hides it (`hideIpLocation`) the backend answers 「该用户已隐藏」 to everybody, and the line
 *   reads 已隐藏.
 *
 * Plain module: the header renders on the server.
 */

import type { ProfileUser, ProfileVisibility } from '@/lib/types/user';

export type ProfileTab = 'uploads' | 'faves' | 'posts' | 'comments';

/** The four tabs, in the order the tab row shows them. */
export const PROFILE_TABS: readonly ProfileTab[] = ['uploads', 'faves', 'posts', 'comments'];

const SHOW_SETTING: Record<ProfileTab, keyof ProfileVisibility> = {
  uploads: 'showUploads',
  faves: 'showFaves',
  posts: 'showPosts',
  comments: 'showComments',
};

/**
 * The profile with some of its owner's visibility flags replaced — the owner's own view lays the
 * choices this device holds over the record, which is the server's and minutes old at worst.
 */
export function withVisibility(profile: ProfileUser, overrides: Partial<ProfileVisibility>): ProfileUser {
  return { ...profile, visibility: { ...profile.visibility, ...overrides } };
}

/** Whether the owner hides `tab` from visitors. The owner's own view always shows it. */
export function hiddenFromVisitors(profile: ProfileUser, tab: ProfileTab): boolean {
  return profile.visibility[SHOW_SETTING[tab]] === false;
}

/** Whether a viewer (the owner or not) sees `tab`'s content rather than the hidden state. */
export function tabVisible(profile: ProfileUser, tab: ProfileTab, own: boolean): boolean {
  return own || !hiddenFromVisitors(profile, tab);
}

/**
 * The bound Derpibooru account as a search term — `uploader_id:N` — or `null` when there is no
 * verified `upstream_identity`.
 */
export function uploaderTerm(profile: ProfileUser): string | null {
  return profile.upstream_identity !== null ? `uploader_id:${profile.upstream_identity.id}` : null;
}

/** Whether the profile has a Derpibooru account whose uploads can be listed. */
export function hasBoundAccount(profile: ProfileUser): boolean {
  return uploaderTerm(profile) !== null;
}

/**
 * The tab a profile opens on, from public data alone — so the server and the client choose the
 * same one, whoever is looking. Uploads when there are any to show a visitor, otherwise the first
 * tab the owner has not hidden; a profile hiding everything opens on uploads (its hidden state).
 */
export function defaultProfileTab(profile: ProfileUser): ProfileTab {
  if (hasBoundAccount(profile) && !hiddenFromVisitors(profile, 'uploads')) return 'uploads';
  for (const tab of ['faves', 'posts', 'comments'] as const) {
    if (!hiddenFromVisitors(profile, tab)) return tab;
  }
  return 'uploads';
}

/**
 * The IP location line's value: the location, 已隐藏 when its owner hides it (the local setting on
 * the owner's own view, or the backend's own 「该用户已隐藏」), or `null` when there is none to show.
 */
export function ipLocationOf(profile: ProfileUser, hideIpLocation = false): string | null {
  const location = profile.ip_location.trim();
  if (hideIpLocation || location.includes('隐藏')) return '已隐藏';
  if (!location || location === '未知') return null;
  return location;
}

/** The in-app Derpibooru profile for the account the profile names, or `null` when none is. */
export function derpiProfileHref(profile: ProfileUser): string | null {
  return profile.upstream_identity !== null ? `/derpi/user/${profile.upstream_identity.id}` : null;
}

/** The profile's bio as it is printed: trimmed, or `''` when there is none. */
export function bioOf(profile: ProfileUser): string {
  return profile.bio.trim();
}

/** A profile id the backend can hold: a positive integer. Anything else is not found. */
export function isProfileId(id: string): boolean {
  return /^[1-9]\d{0,15}$/.test(id);
}

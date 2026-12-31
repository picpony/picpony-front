import type { ImagePreview } from './image';

export interface DerpiProfileAward {
  image_url?: string;
  badge_url?: string;
  url?: string;
  image?: string;
  title?: string;
  /** The award's supporting line on Derpibooru ("Best Artist - Providing quality…"); often empty. */
  label?: string;
}

export interface DerpiProfileUser {
  id: number;
  name: string;
  /** The site's profile address is keyed by this, not the name (`derpiLinks.ts`). */
  slug?: string;
  avatar: string | null;
  avatar_url: string | null;
  description: string;
  created_at: string;
  uploads_count: number;
  comments_count: number;
  posts_count: number;
  awards: DerpiProfileAward[];
}

export interface DerpiProfileResponse {
  user: DerpiProfileUser;
}

export interface UpstreamIdentity {
  id: number;
  name: string;
}

/** `GET /me/developer-access` (`developer::projection`). */
export interface DeveloperState {
  user_id: number;
  revision: number;
  enabled: boolean;
  active: boolean;
  banned: boolean;
  source: string | null;
  maintenance_generation: number;
  maintenance_expires_at: string | null;
  inactive_reason: string | null;
  attempts: number;
  locked_until: string | null;
  retry_after: number;
  prerequisites: { api_bound: boolean; level_gt_3: boolean; current_level: number };
}

/** `GET /me`'s `user` (`auth::me`). */
export interface MeUser {
  id: number;
  username: string;
  email: string | null;
  email_verified: boolean;
  role: string;
  coins: number;
  experience: number;
  avatar: string | null;
  banner: string | null;
  bio: string;
  gender: string;
  race: string;
  birthday: string | null;
  created_at: string;
  profile_revision: number;
  settings: Record<string, unknown>;
  settings_revision: number;
  upstream_identity: UpstreamIdentity | null;
  /** Private to the current account; a missing public identity does not mean unbound. */
  upstream_credential_status: 'unbound' | 'no_activity' | 'key_verified' | 'verified' | 'invalid';
  upstream_credential_revision: number;
  upstream_binding_revision: number;
  developer_access: DeveloperState;
  equipped_badges?: unknown[];
}

export interface UserComment {
  id: number;
  target_id: number;
  content: string;
  created_at: string;
  kind: 'post' | 'image';
}

export interface UserCommentsResponse {
  comments: UserComment[];
  total_pages: number;
}

export interface UserPost {
  id: number;
  title: string;
  cover_image: string | null;
  created_at: string;
  reply_count: number;
  like_count: number;
}

export interface UserPostsResponse {
  posts: UserPost[];
  total_pages: number;
}

export type UserUpload = ImagePreview;

/**
 * Public grids use `uploader_id`; owners with a verified key alone may list `my:uploads` privately.
 * `unbound` means neither listing is available. Only `GET /me` reports the actual credential status.
 */
export interface UserUploadsResponse {
  uploads: UserUpload[];
  totalPages: number;
  total: number;
  binding: 'bound' | 'unbound' | 'hidden';
}

export interface ProfileVisibility {
  showUploads: boolean;
  showFaves: boolean;
  showPosts: boolean;
  showComments: boolean;
}

/**
 * A public profile (`GET /users/{id}`, `profiles::public`).
 */
export interface ProfileUser {
  id: number;
  username: string;
  avatar: string | null;
  banner: string | null;
  role: string;
  bio: string;
  gender: string;
  race: string;
  experience: number;
  level: number;
  /** The Beijing calendar day the account was made (`YYYY-MM-DD`). */
  created_on: string;
  last_online: string | null;
  ip_location: string;
  visibility: ProfileVisibility;
  /** Every badge the user holds (`{ id, name, color, expires_at }` rows) — read by `lib/userBadges.ts`. */
  badges: unknown;
  /** The worn set, in order (`{ id, name, color, expires_at, position }` rows). */
  equipped_badges: unknown;
  upstream_identity: UpstreamIdentity | null;
}

/**
 * One of a profile's public favourite folders (`GET /users/{owner_id}/favorite-folders`) — the
 * folders the owner made public, and nothing else. `latestImageId` is the folder's newest picture.
 */
export interface ProfileFaveFolder {
  id: number;
  name: string;
  isMain: boolean;
  itemCount: number;
  latestImageId: number | null;
}

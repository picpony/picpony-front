import type { PonyImage } from '@/lib/types/image';
import type { GlossaryPolicy } from '@/lib/glossaryPolicy';
import type { AdminBannerAnnouncement, BannerTone } from '@/lib/types/message';
import type {
  ApplySeasonalThemeResult,
  SeasonalThemesAdminResponse,
  UpdateSeasonalThemeInput,
  UpdateSeasonalThemeResult,
} from '@/lib/types/site';
import { DERPIBOORU_API_BASE } from '@/lib/constants';
import { beijingDateKey } from '@/lib/format';
import { adminWrite, requestUuid, type AdminRow } from '@/lib/adminMutations';
import { proxyFetch } from './client';
import { api, apiRequest, readApi, readObject, seg } from './http';
import { ApiError } from './errors';

/*
 * The admin console's adapters, on the Rust backend's `/api/v1` resources.
 *
 * Reads resolve with the backend's DTO (already typed: no envelope, no `success`) and throw the
 * transport's `ApiError` on any failure, so a refusal (403) reads as one and is not offered 重试.
 * Writes resolve with the backend's answer (`{}` for a 204) through `adminWrite`, which carries the
 * `Idempotency-Key` most admin writes require. Several resources are guarded by a revision the
 * write must name (`expected_revision`); the reads hand it out beside the rows and the panels keep
 * it in their cache.
 */

const READ = { cache: 'no-store' as const };

/** Every page of a `page`/`limit` list (the console shows these whole and pages them itself). */
async function everyPage<T>(
  read: (page: number) => Promise<{ rows: T[]; totalPages: number }>,
  maxPages = 500,
): Promise<T[]> {
  const first = await read(1);
  const rows = [...first.rows];
  for (let page = 2; page <= Math.min(first.totalPages, maxPages); page += 1) rows.push(...(await read(page)).rows);
  return rows;
}

/** Every page of a cursor list (`before`/`after` → `next_cursor`). */
async function everyCursor<T>(
  read: (cursor: number | undefined) => Promise<{ rows: T[]; next: number | null }>,
  maxPages = 500,
): Promise<T[]> {
  const rows: T[] = [];
  let cursor: number | undefined;
  for (let n = 0; n < maxPages; n += 1) {
    const page = await read(cursor);
    rows.push(...page.rows);
    if (page.next == null) break;
    cursor = page.next;
  }
  return rows;
}

/** A Beijing calendar date for a backend timestamp — the unit the badge endpoints take back. */
function beijingDay(value: string | null | undefined): string | undefined {
  return value ? (beijingDateKey(value) ?? undefined) : undefined;
}

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------

/** One row of `GET /admin/users`. */
export interface AdminUserRow {
  id: number;
  username: string;
  email: string | null;
  email_verified: boolean;
  role: string;
  is_banned: boolean;
  bio: string;
  avatar: string;
  banner: string;
  experience: number;
  coins: number;
  created_at: string;
  last_online: string | null;
  ip_location: string | null;
}

/** The bound Derpibooru credential, as the admin view projects it (the key itself never leaves). */
export interface AdminCredential {
  revision: number;
  has_key: boolean;
  key_hint?: string | null;
  state: string;
  upstream_id?: number | null;
  upstream_name?: string | null;
}

export interface AdminUserBadgeRow {
  id: number;
  name: string;
  color: string;
  expires_at: string | null;
}

/** `GET /admin/users/{id}` — the editor's account, with the revisions its writes name. */
export interface AdminUserDetail extends AdminUserRow {
  account_revision: number;
  gender: string;
  race: string;
  birthday: string | null;
  active_sessions: number;
  upstream_credential: AdminCredential;
  badges: AdminUserBadgeRow[];
}

const USERS_PAGE = 100;

/** Every account: the backend pages by 100, the console lists them whole (search and paging are local). */
export async function adminGetUsers(token: string, signal?: AbortSignal): Promise<AdminUserRow[]> {
  return everyPage(async (page) => {
    const data = await api<{ users: AdminUserRow[]; total_pages: number }>('GET', '/admin/users', {
      token,
      signal,
      query: { page, limit: USERS_PAGE },
      ...READ,
    });
    return { rows: data.users, totalPages: data.total_pages };
  });
}

export async function adminGetUser(token: string, userId: number, signal?: AbortSignal): Promise<AdminUserDetail> {
  return (
    await api<{ user: AdminUserDetail }>('GET', `/admin/users/${seg(userId)}`, {
      token,
      signal,
      ...READ,
    })
  ).user;
}

/** What the editor changed. `apiKey`: a new key replaces the binding, `null` clears it. */
export interface AdminUserChanges {
  username?: string;
  role?: string;
  is_banned?: boolean;
  bio?: string;
  gender?: string;
  /** `''` clears the birthday. */
  birthday?: string;
  email?: string;
  password?: string;
  apiKey?: string | null;
}

export interface AdminUserUpdate {
  applied: string[];
  login_required: boolean;
}

/**
 * A save is up to four writes — profile, email, password, upstream credential — each guarded by the
 * account revision the previous one answered. They run in that order; when one is refused the error
 * says which parts were already saved, because those are not undone.
 */
export async function adminUpdateUser(
  token: string,
  user: AdminUserDetail,
  changes: AdminUserChanges,
): Promise<AdminUserUpdate> {
  let revision = user.account_revision;
  const applied: string[] = [];
  let loginRequired = false;
  const step = async (label: string, run: () => Promise<AdminRow>) => {
    try {
      const data = await run();
      if (typeof data.applied_revision === 'number') revision = data.applied_revision;
      if (data.login_required === true) loginRequired = true;
      applied.push(label);
    } catch (error) {
      if (!applied.length || !(error instanceof ApiError)) throw error;
      const saved = applied.join('、');
      const space = /^[A-Za-z0-9]/.test(saved) ? ' ' : '';
      throw new ApiError(error.kind, {
        status: error.status,
        code: error.code,
        retryable: false,
        message: `已保存${space}${saved}；${label}未保存：${error.message}`,
      });
    }
  };
  const profile: AdminRow = {};
  for (const key of ['username', 'role', 'is_banned', 'bio', 'gender'] as const)
    if (changes[key] !== undefined) profile[key] = changes[key];
  if (changes.birthday !== undefined) profile.birthday = changes.birthday || null;
  if (Object.keys(profile).length) {
    await step('资料', () =>
      adminWrite('PATCH', `/admin/users/${seg(user.id)}`, {
        token,
        json: { expected_revision: revision, changes: profile },
      }),
    );
  }
  if (changes.email !== undefined) {
    await step('邮箱', () =>
      adminWrite('PUT', `/admin/users/${seg(user.id)}/email`, {
        token,
        json: { expected_revision: revision, email: changes.email || null },
      }),
    );
  }
  if (changes.password) {
    await step('密码', () =>
      adminWrite('PUT', `/admin/users/${seg(user.id)}/password`, {
        token,
        json: {
          request_id: requestUuid(),
          expected_revision: revision,
          password: changes.password,
        },
      }),
    );
  }
  if (changes.apiKey !== undefined) {
    const expected = user.upstream_credential.revision;
    await step('API Key', () =>
      changes.apiKey === null
        ? adminWrite('DELETE', `/admin/users/${seg(user.id)}/upstream-credential`, {
            token,
            json: { request_id: requestUuid(), expected_revision: expected },
          })
        : adminWrite('PUT', `/admin/users/${seg(user.id)}/upstream-credential`, {
            token,
            json: {
              request_id: requestUuid(),
              expected_revision: expected,
              api_key: changes.apiKey,
            },
          }),
    );
  }
  return { applied, login_required: loginRequired };
}

/** Ban or unban from the list: the list carries no account revision, so the account is read first. */
export async function adminSetBanned(token: string, userId: number, banned: boolean): Promise<AdminRow> {
  const user = await adminGetUser(token, userId);
  return adminWrite('PATCH', `/admin/users/${seg(userId)}`, {
    token,
    json: { expected_revision: user.account_revision, changes: { is_banned: banned } },
  });
}

/**
 * `admin_delete_user` is an **erasure**: the account row stays (ledger and audit integrity) under
 * `deleted-user-{id}`, banned and stripped of every identifying field, session and private record.
 */
export async function adminDeleteUser(token: string, targetId: number, reason?: string) {
  return adminWrite('POST', `/admin/users/${seg(targetId)}/erasure`, {
    token,
    json: reason ? { reason } : {},
  });
}

export interface WealthAdjustment {
  expected_coins: number;
  expected_experience: number;
  coins?: { operation: 'add' | 'subtract' | 'set'; amount: number };
  experience?: number;
  coins_reason?: string;
  experience_reason?: string;
}

export async function adminUpdateWealth(token: string, userId: number, body: WealthAdjustment) {
  return adminWrite('POST', `/admin/users/${seg(userId)}/wealth-adjustments`, {
    token,
    json: body,
  });
}

// ---------------------------------------------------------------------------
// Shop
// ---------------------------------------------------------------------------

export interface AdminShopItem {
  id: number;
  name: string;
  description: string;
  image_url: string | null;
  price: number;
  stock: number;
  active: boolean;
  revision: number;
  created_at: string;
}

/** Every item, inactive ones included (an administrator's token makes `/shop/items` list them). */
export async function adminGetShopItems(token: string, signal?: AbortSignal): Promise<AdminShopItem[]> {
  return everyCursor(async (before) => {
    const data = await api<{ items: AdminShopItem[]; next_cursor: number | null }>('GET', '/shop/items', {
      token,
      signal,
      query: { before, limit: 1000 },
      ...READ,
    });
    return { rows: data.items, next: data.next_cursor };
  });
}

export interface ShopItemBody {
  name: string;
  description: string;
  image_url: string | null;
  price: number;
  stock: number;
  active: boolean;
}

/** A new item (`id` absent) or an edit of one, guarded by the revision the list carried. */
export async function adminSaveShopItem(token: string, body: ShopItemBody, target?: { id: number; revision: number }) {
  return target
    ? adminWrite('PUT', `/admin/shop/items/${seg(target.id)}`, {
        token,
        json: { ...body, expected_revision: target.revision },
      })
    : adminWrite('POST', '/admin/shop/items', { token, json: body });
}

/** A tombstone: purchases keep their item and can still be refunded. */
export async function adminDeleteShopItem(token: string, id: number) {
  return adminWrite('DELETE', `/admin/shop/items/${seg(id)}`, { token });
}

// ---------------------------------------------------------------------------
// Image moderation
// ---------------------------------------------------------------------------

export type ReportStatus = 'pending' | 'processed' | 'rejected';

export interface AdminReport {
  id: number;
  image_id: number;
  reason: string;
  status: ReportStatus;
  revision: number;
  created_at: string;
  updated_at: string;
  reporter: { id: number; username: string };
}

/** Every report, pending first (the backend's order). */
export async function adminGetReports(token: string, signal?: AbortSignal): Promise<AdminReport[]> {
  return everyPage(async (page) => {
    const data = await api<{ reports: AdminReport[]; total_pages: number }>('GET', '/admin/image-reports', {
      token,
      signal,
      query: { page, limit: 100 },
      ...READ,
    });
    return { rows: data.reports, totalPages: data.total_pages };
  });
}

export async function adminHandleReport(
  token: string,
  report: { id: number; revision: number },
  status: Exclude<ReportStatus, 'pending'>,
) {
  return adminWrite('PATCH', `/admin/image-reports/${seg(report.id)}`, {
    token,
    json: { expected_revision: report.revision, status },
  });
}

export interface AdminBlock {
  image_id: number;
  reason: string;
  actor: { id: number; username: string };
  created_at: string;
  updated_at: string;
}
export interface AdminBlocklist {
  revision: number;
  items: AdminBlock[];
}

/** The whole blocklist at one policy revision (each page is read at it, so the pages agree). */
export async function adminGetBlacklist(token: string, signal?: AbortSignal): Promise<AdminBlocklist> {
  let revision: number | undefined;
  const items = await everyPage(async (page) => {
    const data = await api<{ revision: number; blocks: AdminBlock[]; total_pages: number }>(
      'GET',
      '/admin/image-blocklist',
      { token, signal, query: { page, limit: 1000, revision }, ...READ },
    );
    revision = data.revision;
    return { rows: data.blocks, totalPages: data.total_pages };
  });
  return { revision: revision ?? 0, items };
}

/** Answers `{ applied_revision, current_revision, changed }`. */
export async function adminAddBlacklist(token: string, revision: number, imageId: number, reason: string) {
  return adminWrite('PUT', `/admin/image-blocklist/${seg(imageId)}`, {
    token,
    json: { expected_revision: revision, reason },
  });
}

export async function adminRemoveBlacklist(token: string, revision: number, imageId: number) {
  return adminWrite('DELETE', `/admin/image-blocklist/${seg(imageId)}`, {
    token,
    json: { expected_revision: revision },
  });
}

// ---------------------------------------------------------------------------
// Announcements, notifications, messages
// ---------------------------------------------------------------------------

export async function saveAnnouncement(token: string, data: { version: string; title: string; content: string }) {
  return adminWrite('POST', '/admin/announcements', { token, json: data });
}

export async function adminDeleteAnnouncement(token: string, id: number) {
  return adminWrite('DELETE', `/admin/announcements/${seg(id)}`, { token });
}

/** The admin's whole banner-announcement list, newest first. */
export async function adminGetBannerAnnouncements(
  token: string,
  signal?: AbortSignal,
): Promise<AdminBannerAnnouncement[]> {
  return everyCursor(async (before) => {
    const data = await api<{ banners: AdminBannerAnnouncement[]; next_cursor: number | null }>(
      'GET',
      '/admin/banner-announcements',
      { token, signal, query: { before, limit: 500 }, ...READ },
    );
    return { rows: data.banners, next: data.next_cursor };
  });
}

export interface BannerAnnouncementBody {
  title: string;
  content: string;
  tone: BannerTone;
  link_url: string | null;
  link_text: string;
  active: boolean;
}

export async function adminCreateBannerAnnouncement(token: string, body: BannerAnnouncementBody) {
  return adminWrite<{ id: number; revision: number }>('POST', '/admin/banner-announcements', {
    token,
    json: body,
  });
}

export async function adminUpdateBannerAnnouncement(
  token: string,
  id: number,
  revision: number,
  body: BannerAnnouncementBody,
) {
  return adminWrite<{ id: number; revision: number }>('PUT', `/admin/banner-announcements/${seg(id)}`, {
    token,
    json: { ...body, expected_revision: revision },
  });
}

export async function adminDeleteBannerAnnouncement(token: string, id: number, revision: number) {
  return adminWrite('DELETE', `/admin/banner-announcements/${seg(id)}`, {
    token,
    json: { expected_revision: revision },
  });
}

export interface AuditMessageRow {
  id: number;
  sender_id: number;
  sender_name: string;
  receiver_id: number;
  receiver_name: string;
  content: string;
  read_at: string | null;
  created_at: string;
}

/** One page of the private-message audit, newest first; `next` is the cursor of the page after. */
export async function adminGetAllMessages(
  token: string,
  params: { userId?: number; before?: number; limit?: number },
  signal?: AbortSignal,
): Promise<{ messages: AuditMessageRow[]; next: number | null }> {
  const data = await api<{ messages: AuditMessageRow[]; next_cursor: number | null }>('GET', '/admin/messages', {
    token,
    signal,
    ...READ,
    query: { user_id: params.userId, before: params.before, limit: params.limit ?? 50 },
  });
  return { messages: data.messages, next: data.next_cursor };
}

/** `recipient_id` null is a broadcast; `important` also mails it (to every account, for a broadcast). */
export async function adminSendNotification(
  token: string,
  data: { recipient_id: number | null; title: string; content: string; important: boolean },
) {
  return adminWrite('POST', '/admin/notifications', { token, json: data });
}

export interface AdminNotification {
  id: number;
  recipient_id: number | null;
  username: string | null;
  kind: string;
  title: string;
  content: string;
  important: boolean;
  created_at: string;
}

/** One page of the sent-notification history, newest first. */
export async function adminGetNotifications(
  token: string,
  params: {
    scope: 'all' | 'broadcast' | 'personal';
    before?: number;
    limit: number;
    keyword?: string;
  },
  signal?: AbortSignal,
): Promise<{ notifications: AdminNotification[]; next: number | null }> {
  const data = await api<{ notifications: AdminNotification[]; next_cursor: number | null }>(
    'GET',
    '/admin/notifications',
    {
      token,
      signal,
      ...READ,
      query: {
        scope: params.scope,
        before: params.before,
        limit: params.limit,
        keyword: params.keyword || undefined,
      },
    },
  );
  return { notifications: data.notifications, next: data.next_cursor };
}

export async function adminDeleteNotification(token: string, id: number) {
  return adminWrite('DELETE', `/admin/notifications/${seg(id)}`, { token });
}

// ---------------------------------------------------------------------------
// Badges
// ---------------------------------------------------------------------------

/** Either `user_ids` or a registration window (Beijing dates, inclusive); `expires_on` absent is permanent. */
export interface BadgeGrant {
  name: string;
  color: string;
  expires_on?: string;
  user_ids?: number[];
  registered_from?: string;
  registered_through?: string;
}

/** Answers `{ granted, user_ids }`. */
export async function adminGrantBadge(token: string, data: BadgeGrant) {
  return adminWrite('POST', '/admin/badges/awards', { token, json: data });
}

/** A claim campaign. Its token is shown once, at creation or rotation — the list never carries it. */
export interface AdminBadgeLink {
  id: number;
  name: string;
  color: string;
  active: boolean;
  badge_expires_at: string | null;
  link_expires_at: string | null;
  required_location: string | null;
  location_error_message: string | null;
  created_at: string;
}

export async function adminGetBadgeLinks(token: string, signal?: AbortSignal): Promise<AdminBadgeLink[]> {
  return everyCursor(async (before) => {
    const data = await api<{ links: AdminBadgeLink[]; next_cursor: number | null }>('GET', '/admin/badges/campaigns', {
      token,
      signal,
      query: { before, limit: 1000 },
      ...READ,
    });
    return { rows: data.links, next: data.next_cursor };
  });
}

export interface BadgeCampaign {
  name: string;
  color: string;
  badge_expires_on?: string;
  link_expires_on?: string;
  required_location?: string;
  location_error_message?: string;
}

/** Answers `{ id, token }` — the only time this token is readable. */
export async function adminCreateBadgeLink(token: string, data: BadgeCampaign) {
  return adminWrite<{ id: number; token: string }>('POST', '/admin/badges/campaigns', {
    token,
    json: data,
  });
}

/** A new claim token for the campaign; the previous link stops working. Answers `{ id, token }`. */
export async function adminRotateBadgeLink(token: string, id: number) {
  return adminWrite<{ id: number; token: string }>('POST', `/admin/badges/campaigns/${seg(id)}/token-rotations`, {
    token,
  });
}

export async function adminToggleBadgeLink(token: string, id: number, active: boolean) {
  return adminWrite('PATCH', `/admin/badges/campaigns/${seg(id)}`, { token, json: { active } });
}

export async function adminDeleteBadge(token: string, badgeId: number) {
  return adminWrite('DELETE', `/admin/badges/awards/${seg(badgeId)}`, { token });
}

/** Rename or recolour a held badge. Its expiry travels too — absent would make it permanent. */
export async function adminEditBadge(
  token: string,
  badge: { id: number; name: string; color: string; expires_at: string | null },
) {
  return adminWrite('PUT', `/admin/badges/awards/${seg(badge.id)}`, {
    token,
    json: { name: badge.name, color: badge.color, expires_on: beijingDay(badge.expires_at) },
  });
}

// ---------------------------------------------------------------------------
// Site switches and statistics
// ---------------------------------------------------------------------------

export interface MaintenanceStatus {
  maintenance_mode: boolean;
  maintenance_message: string;
}

/** The console's read of the maintenance switch (an administrator's own session). */
export async function getMaintenanceStatus(token: string, signal?: AbortSignal): Promise<MaintenanceStatus> {
  return api<MaintenanceStatus>('GET', '/me/maintenance-status', { token, signal, ...READ });
}

export async function adminToggleMaintenance(token: string, data: MaintenanceStatus) {
  return adminWrite('PUT', '/admin/maintenance', { token, json: data });
}

export interface SiteStats {
  images: number;
  tags: number;
  comments: number;
  updated_at: string | null;
}

export async function getSiteStats(signal?: AbortSignal): Promise<SiteStats> {
  return api<SiteStats>('GET', '/site-stats', { signal, ...READ });
}

export async function adminSyncSiteStats(token: string, data: { images: number; tags: number; comments: number }) {
  return adminWrite('PUT', '/admin/site-stats', { token, json: data });
}

// ---------------------------------------------------------------------------
// Mascots (the catalogue's own adapters are in `adminCatalogTools.ts`)
// ---------------------------------------------------------------------------

/** Answers `{ asset, url, mime, size_bytes, width, height }`; `url` is the site path a mascot stores. */
export async function adminUploadMascotImage(token: string, file: File) {
  const body = new FormData();
  body.append('image', file);
  return adminWrite<{ url: string }>('POST', '/admin/mascots/images', { token, body });
}

// ---------------------------------------------------------------------------
// Search filters
// ---------------------------------------------------------------------------

export interface BlockTagRow {
  id: number;
  filter: string;
  tag: string;
}

/** The site-wide search rules: every row, and the same tags grouped by rule. */
export async function getBlockTags(
  signal?: AbortSignal,
): Promise<{ tags: BlockTagRow[]; filters: Record<string, string[]> }> {
  return api('GET', '/filters/block-tags', { signal, ...READ });
}

export async function adminAddBlockTag(token: string, data: { filter: string; tag: string }) {
  return adminWrite<{ id: number }>('POST', '/admin/filters/block-tags', { token, json: data });
}

export async function adminRemoveBlockTag(token: string, id: number) {
  return adminWrite('DELETE', `/admin/filters/block-tags/${seg(id)}`, { token });
}

// ---------------------------------------------------------------------------
// Developer access
// ---------------------------------------------------------------------------

export interface MaintenancePassword {
  password: string;
  generation: number;
  updated_at: string | null;
  expires_at: string | null;
  ready: boolean;
}

/** Reveals the current maintenance password (initialising it if there is none); audited. */
export async function adminGetDeveloperPassword(token: string, signal?: AbortSignal): Promise<MaintenancePassword> {
  return api<MaintenancePassword>('POST', '/admin/developer-access/password/revelations', {
    token,
    signal,
    json: {},
  });
}

/** A new password; the current one stops working. Guarded by the generation shown. */
export async function adminRefreshDeveloperPassword(token: string, expectedGeneration: number) {
  return adminWrite<MaintenancePassword>('POST', '/admin/developer-access/password/rotations', {
    token,
    json: { request_id: requestUuid(), expected_generation: expectedGeneration },
  });
}

export interface DeveloperAccess {
  user_id: number;
  revision: number;
  enabled: boolean;
  active: boolean;
  banned: boolean;
  source: string | null;
  inactive_reason: string | null;
}

export interface DeveloperUser {
  id: number;
  username: string;
  email: string | null;
  role: string;
  created_at: string;
  key_hint: string | null;
  upstream_identity: { id: number; name: string | null } | null;
  developer_access: DeveloperAccess;
}

/** Every account that has developer mode or is banned from it. */
export async function adminGetDeveloperUsers(token: string, signal?: AbortSignal): Promise<DeveloperUser[]> {
  return everyCursor(async (after) => {
    const data = await api<{ users: DeveloperUser[]; next_cursor: number | null }>(
      'GET',
      '/admin/developer-access/users',
      { token, signal, query: { after, limit: 100 }, ...READ },
    );
    return { rows: data.users, next: data.next_cursor };
  });
}

/**
 * One account's developer state (`GET /admin/users/{id}/developer-access`), the list's row shape —
 * also for an account that never had a grant, and so is not in the list. Its revision is what a
 * change to an account outside the list names: one that was changed once and later dropped out of
 * the list is not at revision 0.
 */
export async function adminGetDeveloperAccess(
  token: string,
  userId: number,
  signal?: AbortSignal,
): Promise<DeveloperUser> {
  return (
    await api<{ user: DeveloperUser }>('GET', `/admin/users/${seg(userId)}/developer-access`, {
      token,
      signal,
      ...READ,
    })
  ).user;
}

/** The four developer-access changes, each guarded by the account's developer revision (`409` when stale). */
type DeveloperChange = 'grant' | 'ban';
function developerWrite(
  method: 'PUT' | 'DELETE',
  change: DeveloperChange,
  token: string,
  userId: number,
  revision: number,
) {
  return adminWrite<DeveloperAccess>(method, `/admin/users/${seg(userId)}/developer-access/${change}`, {
    token,
    json: { expected_revision: revision },
  });
}
export const adminEnableDeveloper = (token: string, userId: number, revision: number) =>
  developerWrite('PUT', 'grant', token, userId, revision);
export const adminRevokeDeveloper = (token: string, userId: number, revision: number) =>
  developerWrite('DELETE', 'grant', token, userId, revision);
export const adminBanDeveloper = (token: string, userId: number, revision: number) =>
  developerWrite('PUT', 'ban', token, userId, revision);
export const adminUnbanDeveloper = (token: string, userId: number, revision: number) =>
  developerWrite('DELETE', 'ban', token, userId, revision);

// ---------------------------------------------------------------------------
// Team
// ---------------------------------------------------------------------------

export interface AdminTeamMember {
  id: number;
  name: string;
  role: string;
  category: string;
  avatar_url: string;
  link_url: string;
  order_num: number;
  user_id: number | null;
  account_avatar: string | null;
}

export interface TeamMemberBody {
  name: string;
  role: string;
  category: string;
  avatar_url: string;
  link_url: string;
  order_num: number;
  user_id: number | null;
}

/** The roster and the revision every roster write names. */
export async function adminGetTeamMembers(
  token: string,
  signal?: AbortSignal,
): Promise<{ revision: number; members: AdminTeamMember[] }> {
  let revision = 0;
  const members = await everyPage(async (page) => {
    const data = await api<{ revision: number; members: AdminTeamMember[]; total_pages: number }>(
      'GET',
      '/team-members',
      { token, signal, query: { page, limit: 100 }, ...READ },
    );
    revision = data.revision;
    return { rows: data.members, totalPages: data.total_pages };
  });
  return { revision, members };
}

export async function addTeamMember(token: string, revision: number, member: TeamMemberBody) {
  return adminWrite('POST', '/admin/team-members', {
    token,
    json: { expected_revision: revision, member },
  });
}

export async function updateTeamMember(token: string, revision: number, id: number, member: TeamMemberBody) {
  return adminWrite('PUT', `/admin/team-members/${seg(id)}`, {
    token,
    json: { expected_revision: revision, member },
  });
}

export async function deleteTeamMember(token: string, revision: number, id: number) {
  return adminWrite('DELETE', `/admin/team-members/${seg(id)}`, {
    token,
    json: { expected_revision: revision },
  });
}

// ---------------------------------------------------------------------------
// The glossary's feedback queue and batch writes
// ---------------------------------------------------------------------------

export function getGlossaryCachePolicy(token: string, signal: AbortSignal) {
  return api<GlossaryPolicy>('GET', '/admin/dictionary/cache-policy', { token, signal, ...READ });
}

export function saveGlossaryCachePolicy(token: string, { hit_seconds, miss_seconds, revision }: GlossaryPolicy) {
  return adminWrite<GlossaryPolicy>('PUT', '/admin/dictionary/cache-policy', {
    token,
    json: { hit_seconds, miss_seconds, expected_revision: revision },
  });
}

export type FeedbackCounts = Record<'all' | 'pending' | 'processed' | 'rejected' | 'guests', number>;

export interface TagFeedbackRow {
  suggestion: string;
  current_translation: string | null;
  pending_count: number;
  review_note: string;
  revision: number;
  id: number;
  user_id: number | null;
  username: string | null;
  tag: string;
  content: string;
  status: 'pending' | 'processed' | 'rejected';
  handled_by: number | null;
  handler_username: string | null;
  handled_at: string | null;
  created_at: string;
}

/** One page of tag feedback, newest first. */
export async function getTagFeedback(
  token: string,
  params: { status?: string; keyword?: string; before?: number; limit?: number } = {},
  signal?: AbortSignal,
): Promise<{ feedback: TagFeedbackRow[]; next: number | null; counts: FeedbackCounts }> {
  const data = await api<{ feedback: TagFeedbackRow[]; next_cursor: number | null; counts: FeedbackCounts }>(
    'GET',
    '/editor/dictionary/feedback',
    {
      token,
      signal,
      ...READ,
      query: {
        status: params.status || undefined,
        keyword: params.keyword || undefined,
        before: params.before,
        limit: params.limit ?? 40,
      },
    },
  );
  return { feedback: data.feedback, next: data.next_cursor, counts: data.counts };
}

export async function handleTagFeedback(token: string, row: TagFeedbackRow, status: 'pending' | 'rejected', note = '') {
  if (!Number.isSafeInteger(row.revision)) throw new ApiError('invalid');
  return adminWrite('PUT', `/editor/dictionary/feedback/${seg(row.id)}`, {
    token,
    json: { status, note, expected_revision: row.revision },
  });
}

export async function clearGuestFeedback(token: string) {
  return adminWrite<{ deleted_count: number }>('POST', '/admin/guest-feedback/deletions', { token });
}

/** One indexed read. Only an explicit null authorizes offering a create form. */
export async function getExactDictionaryTag(token: string, name: string, signal?: AbortSignal) {
  const answer = await api<{ tag: import('./picpony').DictionaryRow | null }>('GET', '/editor/dictionary/tags/exact', {
    token,
    signal,
    ...READ,
    timeoutMs: 10000,
    query: { name: name.trim() },
  });
  if (answer.tag === null) return null;
  if (
    !answer.tag ||
    answer.tag.en?.trim().toLowerCase() !== name.trim().toLowerCase() ||
    !Number.isSafeInteger(answer.tag.id) ||
    !Number.isSafeInteger(answer.tag.revision)
  )
    throw new ApiError('invalid');
  return answer.tag;
}
export async function checkTagExists(token: string, enTag: string, signal?: AbortSignal) {
  return (await getExactDictionaryTag(token, enTag, signal)) !== null;
}

export type ImportSnapshot = Pick<
  import('./picpony').DictionaryRow,
  'id' | 'revision' | 'en' | 'cn' | 'aliases' | 'description' | 'category' | 'search_count'
>;
export type ImportMatch = { name: string; matches: number; tag: ImportSnapshot | null };

export async function readImportMatches(token: string, names: string[], signal: AbortSignal) {
  const data = await api<{ rows: ImportMatch[] }>('POST', '/editor/dictionary/import-preview', {
    token,
    json: { names },
    signal,
    ...READ,
  });
  if (!Array.isArray(data?.rows) || data.rows.length !== names.length) throw new ApiError('invalid');
  const ids = new Set<number>();
  for (const [i, row] of data.rows.entries()) {
    if (!row || row.name !== names[i] || ![0, 1, 2].includes(row.matches)) throw new ApiError('invalid');
    if (row.matches !== 1) {
      if (row.tag !== null) throw new ApiError('invalid');
      continue;
    }
    const t = row.tag;
    if (
      !t ||
      !Number.isSafeInteger(t.id) ||
      t.id < 1 ||
      ids.has(t.id) ||
      !Number.isSafeInteger(t.revision) ||
      t.revision < 0 ||
      typeof t.en !== 'string' ||
      t.en.trim().toLowerCase() !== row.name ||
      typeof t.cn !== 'string' ||
      !Array.isArray(t.aliases) ||
      !t.aliases.every((v) => typeof v === 'string') ||
      typeof t.description !== 'string' ||
      typeof t.category !== 'string' ||
      !t.category ||
      !Number.isSafeInteger(t.search_count) ||
      t.search_count < 0
    )
      throw new ApiError('invalid');
    ids.add(t.id);
  }
  return data.rows;
}

export interface DictionaryImportTask {
  en: string;
  cn: string;
  aliases: string[];
  category: string;
  search_count: number;
  description: string;
  restricted?: boolean;
  sensitive?: boolean;
  original_translation?: boolean;
  sourceIndex?: number;
}
export async function batchImportDictionaryTags(
  token: string,
  tasks: DictionaryImportTask[],
  current: () => boolean = () => true,
) {
  let created = 0;
  let skipped = 0;
  let stopped = false;
  const failed: number[] = [];
  const uncertain: number[] = [];
  for (const [index, task] of tasks.entries()) {
    if (!current()) {
      stopped = true;
      break;
    }
    const line = task.sourceIndex ?? index + 1;
    try {
      const receipt = await adminWrite<{ id: number; revision: number }>('POST', '/editor/dictionary/tags', {
        token,
        json: {
          en: task.en,
          cn: task.cn,
          aliases: task.aliases,
          category: task.category,
          search_count: task.search_count,
          description: task.description,
          restricted: task.restricted,
          sensitive: task.sensitive,
          original_translation: task.original_translation,
        },
      });
      if (
        !Number.isSafeInteger(receipt.id) ||
        receipt.id <= 0 ||
        !Number.isSafeInteger(receipt.revision) ||
        receipt.revision < 0
      ) {
        throw new ApiError('invalid');
      }
      created++;
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        skipped++;
        continue;
      }
      failed.push(line);
      if (!(error instanceof ApiError) || error.kind !== 'http' || (error.status ?? 500) >= 500) {
        uncertain.push(line);
      } else if (error.status === 401 || error.status === 403 || error.status === 429) {
        stopped = true;
        break;
      }
    }
  }
  return {
    created,
    skipped,
    failed: failed.length,
    failedIndices: failed,
    uncertainIndices: uncertain,
    remaining: tasks.length - created - skipped - failed.length,
    stopped,
  };
}

export type CorrectionMethod = 'alias' | 'reset' | 'replace';
export type BatchRecord = {
  id: string;
  actor: string | null;
  operation: 'attributes' | 'delete' | 'correction' | 'undo';
  at: string;
  note: string;
  changed: number;
  undone: boolean;
};
export type ReviewSnapshot = {
  id: number;
  en: string;
  revision: number;
  sensitive: boolean;
  category?: string;
  restricted?: boolean;
  original_translation?: boolean;
  cn?: string;
  aliases?: string[];
};
export type ReviewRow = { id: number; before: ReviewSnapshot; after: ReviewSnapshot | null; primary?: boolean };
export type ReviewPreview = { batch_id: string | null; rows: ReviewRow[]; missing?: string[] };
export const getBatchPage = (token: string, page: number, signal: AbortSignal) =>
  api<{ batches: BatchRecord[]; total: number }>('GET', '/editor/dictionary/batches', {
    token,
    signal,
    ...READ,
    query: { page },
  });
export const getBatchDetail = (token: string, id: string, signal: AbortSignal) =>
  api<{ rows: ReviewRow[] }>('GET', '/editor/dictionary/batches/' + seg(id), { token, signal, ...READ });
export const previewUndo = (token: string, id: string) =>
  adminWrite<ReviewPreview>('POST', '/editor/dictionary/batches/' + seg(id) + '/undo', { token });
export const previewCorrection = (
  token: string,
  json: { method: CorrectionMethod; terms: string[]; replacement?: string; note: string; exclude: number[] },
) => adminWrite<ReviewPreview>('POST', '/editor/dictionary/corrections/preview', { token, json });

export interface WikiEntry {
  id: number;
  en: string;
  alternate: string;
  original_dub: string;
  mandarin_dub: string;
  fan_citation: string;
  official_citation: string;
  description: string;
  locked: boolean;
  last_editor_id: number | null;
  revision: number;
  updated_at: string;
}
export type WikiDraft = Omit<WikiEntry, 'id' | 'last_editor_id' | 'revision' | 'updated_at'> & {
  id?: number;
  expected_revision?: number;
};
export const getWikiEntries = (
  token: string,
  params: { keyword?: string; page: number; limit: number },
  signal?: AbortSignal,
) =>
  api<{ entries: WikiEntry[]; total_matches: number }>('GET', '/wiki/entries', {
    token,
    signal,
    ...READ,
    query: { keyword: params.keyword || undefined, page: params.page, limit: params.limit },
  });
export async function getMatchingWikiEntry(token: string, en: string, signal: AbortSignal) {
  const { entry } = await api<{ entry: WikiEntry | null }>('GET', '/wiki/match', {
    token,
    signal,
    ...READ,
    query: { en },
  });
  if (entry === null) return null;
  if (
    !entry ||
    ![
      entry.en,
      entry.alternate,
      entry.original_dub,
      entry.mandarin_dub,
      entry.description,
      entry.fan_citation,
      entry.official_citation,
    ].every((v) => typeof v === 'string')
  )
    throw new ApiError('invalid');
  // The public endpoint also returns partial matches on alternate names.
  return entry.en.trim().toLowerCase() === en.trim().toLowerCase() ? entry : null;
}
export const getWikiDuplicates = (token: string, page: number, limit: number, signal?: AbortSignal) =>
  api<{ entries: WikiEntry[]; total_matches: number; page: number; limit: number }>('GET', '/editor/wiki/duplicates', {
    token,
    signal,
    ...READ,
    query: { page, limit },
  });
export const saveWikiEntry = (token: string, draft: WikiDraft) =>
  adminWrite<{ id: number; revision: number }>(
    draft.id ? 'PUT' : 'POST',
    draft.id ? '/admin/wiki/entries/' + seg(draft.id) : '/admin/wiki/entries',
    {
      token,
      json: {
        // Unlock compares every imported field exactly. Let the server normalize ordinary edits.
        en: draft.en,
        alternate: draft.alternate,
        original_dub: draft.original_dub,
        mandarin_dub: draft.mandarin_dub,
        fan_citation: draft.fan_citation,
        official_citation: draft.official_citation,
        description: draft.description,
        locked: draft.locked,
        expected_revision: draft.expected_revision,
      },
    },
  );
export const batchWiki = (token: string, operation: 'lock' | 'unlock' | 'delete', rows: WikiEntry[]) =>
  adminWrite<{ changed: number; unchanged: number }>('POST', '/admin/wiki/batches', {
    token,
    json: { operation, items: rows.map(({ id, revision }) => ({ id, expected_revision: revision })) },
  });
export const deleteWikiEntry = (token: string, id: number, revision: number) =>
  adminWrite('DELETE', '/admin/wiki/entries/' + seg(id), { token, query: { expected_revision: revision } });
export const previewWikiTrim = (token: string) =>
  adminWrite<{
    revision: number;
    affected_count: number;
    protected_count: number;
    examples: { before: string; after: string }[];
  }>('POST', '/editor/wiki/maintenance/trim-quotes', { token, json: { confirm: false } });
export const maintainWiki = async (
  token: string,
  action: 'merge-alternates' | 'deduplicate' | 'trim-quotes' | 'split-names' | 'clear',
  expectedRevision?: number,
) =>
  adminWrite<Record<string, number>>(
    'POST',
    action === 'clear' ? '/admin/wiki/clearing' : '/editor/wiki/maintenance/' + action,
    { token, json: { confirm: true, expected_revision: expectedRevision } },
  );
export const WIKI_IMPORT_LIMIT = 900 * 1024;

const WIKI_METADATA = new Set(['id', 'last_editor_id', 'revision', 'expected_revision', 'updated_at']);

// An unrecognised field may contain translation data. Do not turn it into a blank replacement.
// Keep invalid rows in place as null so the server reports the correct source position.
export function wikiImportRow(row: unknown) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const item = row as Record<string, unknown>;
  if (typeof item.en !== 'string') return null;
  const entry = {
    en: item.en,
    alternate: item.alternate ?? '',
    original_dub: item.original_dub ?? '',
    mandarin_dub: item.mandarin_dub ?? '',
    fan_citation: item.fan_citation ?? '',
    official_citation: item.official_citation ?? '',
    description: item.description ?? '',
    locked: item.locked ?? false,
  };
  if (Object.keys(item).some((key) => !Object.hasOwn(entry, key) && !WIKI_METADATA.has(key))) return null;
  return entry;
}

export function wikiImportBody(mode: 'json' | 'text', rows: unknown[], fillOnly = false) {
  const option = fillOnly ? { fill_only: true } : {};
  return mode === 'json' ? { ...option, entries: rows.map(wikiImportRow) } : { ...option, lines: rows };
}

interface WikiReceipt {
  insert_count: number;
  update_count: number;
  skip_count: number;
  fail_count: number;
  invalid_indices: number[];
}

async function submitWiki(token: string, mode: 'json' | 'text', rows: unknown[], fillOnly: boolean) {
  const json = wikiImportBody(mode, rows, fillOnly);
  if (new TextEncoder().encode(JSON.stringify(json)).length > WIKI_IMPORT_LIMIT)
    throw new ApiError('invalid', { message: '请求超过 900 KiB，请拆分后导入' });
  const data = await adminWrite<WikiReceipt>(
    'POST',
    mode === 'json' ? '/admin/wiki/imports' : '/admin/wiki/text-imports',
    { token, json },
  );
  const count = mode === 'json' ? rows.length : rows.filter((line) => String(line).trim()).length;
  const counts = [data.insert_count, data.update_count, data.skip_count, data.fail_count];
  if (
    !counts.every((n) => Number.isSafeInteger(n) && n >= 0) ||
    counts.reduce((sum, n) => sum + n, 0) !== count ||
    !Array.isArray(data.invalid_indices) ||
    data.invalid_indices.length !== data.fail_count ||
    new Set(data.invalid_indices).size !== data.fail_count ||
    data.invalid_indices.some(
      (i) => !Number.isInteger(i) || i < 0 || i >= rows.length || (mode === 'text' && !String(rows[i]).trim()),
    )
  )
    throw new ApiError('invalid', { message: '导入结果未确认，请刷新百科核对，勿重复提交' });
  return {
    inserted: data.insert_count,
    updated: data.update_count,
    skipped: data.skip_count,
    failed: data.invalid_indices.map((index) => index + 1),
  };
}
export const importWikiEntries = (token: string, entries: unknown[], fillOnly = false) =>
  submitWiki(token, 'json', entries, fillOnly);
export const importWikiText = (token: string, lines: string[], fillOnly = false) =>
  submitWiki(token, 'text', lines, fillOnly);
export type BatchPatch = Partial<{
  category: string;
  original_translation: boolean;
  sensitive: boolean;
  restricted: boolean;
}>;
export type BatchItem = { id: number; expected_revision: number; patch?: BatchPatch };
export type BatchPlan = { operation: 'attributes' | 'delete'; items: BatchItem[]; note: string };
export type BatchState = Required<BatchPatch> & { id: number; en: string; revision: number };
export type BatchDiff = {
  id: number;
  status: 'changed' | 'unchanged' | 'conflict' | 'missing' | 'denied';
  before: BatchState | null;
  after: BatchState | null;
};
export type BatchPreview = {
  batch_id: string | null;
  rows: BatchDiff[];
  summary: { changed: number; unchanged: number; conflicts: number; denied: number };
};
export async function previewDictionaryBatch(token: string, plan: BatchPlan) {
  const result = await adminWrite<BatchPreview>('POST', '/editor/dictionary/batches/preview', { token, json: plan });
  const ids = new Set(plan.items.map((row) => row.id));
  if (
    !result.summary ||
    !Array.isArray(result.rows) ||
    result.rows.length !== ids.size ||
    result.rows.some((row) => !ids.delete(row.id))
  )
    throw new ApiError('invalid');
  return result;
}

export async function commitDictionaryBatch(token: string, batchId: string) {
  const result = await adminWrite<{ batch_id: string; changed: number; unchanged: number }>(
    'POST',
    '/editor/dictionary/batches',
    { token, json: { batch_id: batchId } },
  );
  if (result.batch_id !== batchId || !Number.isSafeInteger(result.changed) || result.changed < 1)
    throw new ApiError('invalid');
  return result;
}

// ---------------------------------------------------------------------------
// Seasonal themes
// ---------------------------------------------------------------------------

/** Every configured seasonal limited-edition theme and the server's current Beijing date. */
export async function adminGetSeasonalThemes(
  token: string,
  signal?: AbortSignal,
): Promise<SeasonalThemesAdminResponse> {
  return api<SeasonalThemesAdminResponse>('GET', '/admin/seasonal-themes', {
    token,
    signal,
    ...READ,
  });
}

/** Update a seasonal theme's mode and optional custom automatic date window (`expected_revision` guarded). */
export async function adminUpdateSeasonalTheme(
  token: string,
  id: string,
  body: UpdateSeasonalThemeInput,
): Promise<UpdateSeasonalThemeResult> {
  return adminWrite<UpdateSeasonalThemeResult>('PUT', `/admin/seasonal-themes/${seg(id)}`, {
    token,
    json: body,
  });
}

/** Switch every user's theme to an active seasonal theme while preserving prior non-limited themes. */
export async function adminApplySeasonalThemeAll(
  token: string,
  id: string,
  expectedRevision: number,
): Promise<ApplySeasonalThemeResult> {
  return adminWrite<ApplySeasonalThemeResult>('POST', `/admin/seasonal-themes/${seg(id)}/apply`, {
    token,
    json: { expected_revision: expectedRevision },
  });
}

// ---------------------------------------------------------------------------
// Derpibooru thumbnails for the moderation queue
// ---------------------------------------------------------------------------

/** Derpibooru's Everything filter: a reported picture must never be filtered out of its own report. */
const EVERYTHING_FILTER_ID = 56027;

function isImage(value: unknown): value is PonyImage {
  const id = (value as { id?: unknown } | null)?.id;
  return typeof id === 'number' && Number.isSafeInteger(id);
}

/**
 * The pictures a page of reports names, for the moderation queue's thumbnails: one search for
 * every id on the page, under the Everything filter and outside the site's public blacklist, so a
 * reported picture that has since been blacklisted still shows what was reported. Keyed by id; an
 * id Derpibooru no longer has is simply absent.
 */
export async function adminReportedImages(
  ids: readonly number[],
  signal?: AbortSignal,
): Promise<Map<number, PonyImage>> {
  const unique = [...new Set(ids)].filter((id) => Number.isSafeInteger(id) && id > 0).slice(0, 50);
  if (unique.length === 0) return new Map();
  const query = unique.map((id) => `id:${id}`).join(' || ');
  const res = await proxyFetch(
    `${DERPIBOORU_API_BASE}/search/images?q=${encodeURIComponent(query)}&per_page=50&filter_id=${EVERYTHING_FILTER_ID}`,
    { cache: 'no-store', signal },
  );
  const data = await readObject<{ images?: unknown }>(res);
  if (!Array.isArray(data.images)) throw new ApiError('invalid');
  return new Map(data.images.filter(isImage).map((image) => [image.id, image] as const));
}

export type DictionaryExportState = {
  id: string;
  state: 'queued' | 'running' | 'completed' | 'cancelled' | 'failed' | 'expired';
  total: number | null;
  processed: number;
  size_bytes: number | null;
  sha256: string | null;
  error_code: string | null;
  cancel_requested: boolean;
  created_at: string;
  finished_at: string | null;
  expires_at: string | null;
};
export const createDictionaryExport = (token: string, filters: unknown) =>
  adminWrite<{ id: string; state: 'queued' }>('POST', '/editor/dictionary/exports', { token, json: { filters } });
export const getDictionaryExport = async (token: string, id: string, signal?: AbortSignal) =>
  (
    await api<{ job: DictionaryExportState }>('GET', '/editor/dictionary/exports/' + seg(id), {
      token,
      signal,
      ...READ,
    })
  ).job;
export const cancelDictionaryExport = (token: string, id: string) =>
  adminWrite<{ state: string; cancel_requested: boolean }>(
    'POST',
    '/editor/dictionary/exports/' + seg(id) + '/cancellation',
    { token },
  );
export async function downloadDictionaryExport(
  token: string,
  path: string,
  filename: string,
  signal?: AbortSignal,
  expectedBytes?: number | null,
) {
  const response = await apiRequest('GET', path, { token, signal, cache: 'no-store', timeoutMs: false });
  if (!response.ok) await readApi(response);
  const blob = await response.blob();
  signal?.throwIfAborted();
  if (blob.size === 0) throw new ApiError('invalid', { message: '导出文件为空，请确认导出任务结果' });
  if (expectedBytes != null && blob.size !== expectedBytes)
    throw new ApiError('invalid', { message: '文件未完整下载，请重试' });
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  return blob.size;
}
export const downloadTranslatedDictionary = (token: string, signal?: AbortSignal) =>
  downloadDictionaryExport(token, '/editor/dictionary/exports/translated', 'dictionary-translated.jsonl', signal);

export type SourceJob = {
  id: string;
  kind: 'images' | 'tags';
  state: 'uploading' | 'queued' | 'running' | 'preview' | 'publishing' | 'completed' | 'failed' | 'cancelled';
  size: number;
  received: number;
  processed: number;
  total: number;
  source_dump: string;
  digest: string | null;
  error: string | null;
  mine: boolean;
  report: Record<string, number> | null;
  created_at: string;
};
export type SourceStatus = { jobs: SourceJob[]; active: string | null; previous: string | null; ready: boolean };
const upstreamPath = '/admin/dictionary/imports';
export function sourceStatus(token: string, signal: AbortSignal) {
  return api<SourceStatus>('GET', upstreamPath, { token, signal, ...READ });
}
export async function sendSource(
  token: string,
  file: File,
  prior: SourceJob | undefined,
  current: () => boolean,
  progress: (n: number, checking: boolean) => void,
) {
  const kind = file.name.toLowerCase().endsWith('.ppsync') ? 'tags' : 'images';
  if (!/\.(ppsync|ppdata)$/i.test(file.name) || !file.size || file.size > (kind === 'tags' ? 512 : 8192) * 1024 * 1024)
    throw new Error('不支持的文件或文件超限');
  if (!current()) return null;
  if (prior && (!prior.mine || prior.kind !== kind || prior.size !== file.size || prior.state !== 'uploading'))
    throw new Error('请选择同一个文件');
  const { id } =
    prior ?? (await adminWrite<{ id: string }>('POST', upstreamPath, { token, json: { kind, size: file.size } }));
  const step = 524288;
  const path = upstreamPath + '/' + seg(id) + '/chunks';
  const received = prior?.received ?? 0;
  const changed = '上传进度已变化，请刷新任务后重试';
  if (!Number.isSafeInteger(received) || received < 0 || received >= file.size || received % step !== 0)
    throw new Error(changed);
  if (!current()) return null;
  if (received) {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) throw new Error('当前环境无法核对已上传分片，请在 HTTPS 或本机地址中续传');
    progress(0, true);
    let checked = 0;
    while (checked < received) {
      if (!current()) return null;
      const page = await api<{
        kind: string;
        size: number;
        received: number;
        chunks: { part: number; sha256: string }[];
      }>('GET', path, { token, query: { from_part: checked / step }, ...READ });
      if (!current()) return null;
      if (
        page.kind !== kind ||
        page.size !== file.size ||
        page.received !== received ||
        !Array.isArray(page.chunks) ||
        !page.chunks.length ||
        page.chunks.length > 32
      )
        throw new Error(changed);
      for (const chunk of page.chunks) {
        if (!current()) return null;
        if (checked >= received || chunk?.part !== checked / step || !/^[0-9a-f]{64}$/.test(chunk.sha256))
          throw new Error(changed);
        const bytes = await file.slice(checked, checked + step).arrayBuffer();
        if (!current()) return null;
        const digest = await subtle.digest('SHA-256', bytes);
        if (!current()) return null;
        const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
        if (hex !== chunk.sha256) throw new Error('文件与已上传分片不一致，请重新选择原数据包');
        checked += step;
        progress(checked, true);
      }
    }
  }
  if (!current()) return null;
  progress(received, false);
  for (let i = received; i < file.size; i += step) {
    if (!current()) return null;
    const bytes = new Uint8Array(await file.slice(i, i + step).arrayBuffer());
    if (!current()) return null;
    let s = '';
    for (let offset = 0; offset < bytes.length; offset += 8192)
      s += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    if (!current()) return null;
    const r = await adminWrite<{ received: number }>('PUT', path, {
      token,
      json: { part: i / step, data: btoa(s) },
      timeoutMs: 60000,
    });
    if (!current()) return null;
    if (r.received !== Math.min(i + step, file.size)) throw new Error(changed);
    progress(r.received, false);
  }
  return { id };
}
export const sourceDecision = (token: string, id: string, action: 'publish' | 'cancel' | 'rollback') =>
  adminWrite('POST', upstreamPath + '/' + seg(id) + '/decision', { token, json: { action } });
export type RatingSamples = {
  available: boolean;
  found: boolean;
  total: number;
  safe_count: number;
  sample_size: number;
  ratio: number;
  restricted: boolean;
};
export const ratingSamples = (token: string, tag: string, signal: AbortSignal) =>
  api<RatingSamples>('GET', '/editor/dictionary/restriction-stats', { token, query: { tag }, signal, ...READ });

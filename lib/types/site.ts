import type { MediaMethod } from '@/lib/mediaRoute';

/**
 * `{maintenance_mode, maintenance_message}`: the public `GET /api/v1/maintenance-status`
 * (`site::public_maintenance`, guests and SSR; the message is `''` while maintenance is off) and
 * the signed-in `GET /api/v1/me/maintenance-status` (`site::maintenance`) answer this shape.
 */
export interface MaintenanceStatus {
  maintenance_mode: boolean;
  /** At most 500 characters; `''` for the screen's own default. */
  maintenance_message: string;
}

/** Resolved maintenance state consumed by `app/layout.tsx` (`lib/bootstrap.server.ts`). */
export interface MaintenanceState {
  active: boolean;
  /** The administrator's message, or `''` for the screen's own default. */
  message: string;
}

/**
 * `GET /api/v1/routing-policy` (`app_config::website_get`) — the public site-wide line policy,
 * already sanitised by the backend (`Website::safe`): an unknown or unusable value reads as
 * `auto` (the client decides), `third_party_url` is `null` unless it is a clean public HTTPS
 * entry, and `third_party_pass_api_key` is `false` unless the line is `third_party`.
 */
export interface WebsiteRoutingPolicy {
  scheduler?: import('../routePlan').Schedule;
  policy: {
    /** `auto` | `direct` | `picpony_api` | `third_party` */
    api_policy: string;
    third_party_url: string | null;
    /** Whether the visitor's own Derpibooru key is forwarded to the third-party line. */
    third_party_pass_api_key: boolean;
    /** Independent of API routing; older backends omit it. */
    force_media_acceleration?: boolean;
    /** The site proxy adds a method only when acceleration is forced and pinned. */
    forced_media_method?: MediaMethod | null;
  };
  revision: number;
}

/**
 * The site-wide request-line policy as the front end keeps it — `lib/route.ts`'s internal policy
 * record (from `GET /api/v1/routing-policy`, `routePolicyFromWire`) and the patch the admin
 * console's route save publishes (the `global_*` keys `PUT /admin/api-route-policy` answers,
 * applied by `applySavedRoutePolicy`).
 * Not a wire format: its fields are merged from `GET /api/v1/routing-policy` and admin route
 * saves; maintenance (`MaintenanceStatus`), semantic search (`GET /semantic-searches/settings`,
 * `lib/semanticConfig.ts`) and translation (`GET /translations/settings`, `lib/api/translate.ts`)
 * are separate resources.
 */
export interface SiteStatusResponse {
  /** `auto` | `direct` | `picpony_api` | `third_party` */
  global_api_route_policy?: string;
  /** Only meaningful when the policy is `third_party`; validated before use. */
  global_api_third_party_url?: string;
  /** When false the user's Derpibooru key is stripped from the forwarded query. */
  global_api_third_party_pass_api_key?: boolean;
  global_force_media_acceleration?: boolean;
  global_forced_media_method?: MediaMethod | null;
}

/** A row of /about's roster: `GET /api/v1/team-members` → `members[]` (`team::list`). */
export interface TeamMember {
  id: number;
  name: string;
  role: string;
  category: 'developer' | 'manager' | 'editor' | 'special';
  /** `''` when unset (NOT NULL column). */
  avatar_url: string;
  /** The bound account's avatar, `null` when no account is bound. */
  account_avatar: string | null;
  /** `''` when unset (NOT NULL column). */
  link_url: string;
  order_num: number;
  /** The bound account, if any. */
  user_id: number | null;
}

/** Schedule mode for a seasonal limited-edition theme (`seasonal_themes.mode`). */
export type SeasonalThemeMode = 'auto' | 'enabled' | 'disabled';

/**
 * Public seasonal-theme snapshot embedded in `GET /api/v1/bootstrap` (`seasonal_themes[]`) and
 * returned by `GET /api/v1/seasonal-themes` (`themes[]`).
 */
export interface SeasonalThemePublic {
  id: string;
  mode: SeasonalThemeMode;
  active: boolean;
  auto_switch: boolean;
  /** Inclusive window start (`YYYY-MM-DD`, Beijing UTC+8). */
  effective_start: string;
  /** Inclusive window end (`YYYY-MM-DD`, Beijing UTC+8). */
  effective_end: string;
  /** `auto:<effective_start>` while `auto_switch` is true, else `null`. */
  auto_epoch: string | null;
  /** Monotonic counter bumped by `POST /api/v1/admin/seasonal-themes/{id}/apply`. */
  apply_epoch: number;
  /** Monotonic counter bumped when closing/disabling or clearing stale rows on manual enable. */
  restore_epoch: number;
}

/** Response from `GET /api/v1/seasonal-themes`. */
export interface SeasonalThemesPublicResponse {
  server_date: string;
  themes: SeasonalThemePublic[];
}

/** Admin seasonal-theme row returned by `GET /api/v1/admin/seasonal-themes` and admin mutations. */
export interface SeasonalThemeAdmin extends SeasonalThemePublic {
  label: string;
  holiday_name: string;
  holiday_date: string;
  default_days_before: number;
  default_days_after: number;
  default_start_date: string;
  default_end_date: string;
  /** Custom override start date (`YYYY-MM-DD`), or `null` when using the automatic holiday window. */
  start_date: string | null;
  /** Custom override end date (`YYYY-MM-DD`), or `null` when using the automatic holiday window. */
  end_date: string | null;
  active_users_count: number;
  last_applied_at: string | null;
  last_applied_count: number;
  last_restored_at: string | null;
  last_restored_count: number;
  revision: number;
  updated_at: string;
}

/** Response from `GET /api/v1/admin/seasonal-themes`. */
export interface SeasonalThemesAdminResponse {
  server_date: string;
  themes: SeasonalThemeAdmin[];
}

/** Body of `PUT /api/v1/admin/seasonal-themes/{id}` (`deny_unknown_fields`). */
export interface UpdateSeasonalThemeInput {
  mode: SeasonalThemeMode;
  start_date: string | null;
  end_date: string | null;
  expected_revision: number;
}

/** Response from `PUT /api/v1/admin/seasonal-themes/{id}`. */
export interface UpdateSeasonalThemeResult {
  theme: SeasonalThemeAdmin;
  restored_users_count: number;
  already_applied: boolean;
}

/** Response from `POST /api/v1/admin/seasonal-themes/{id}/apply`. */
export interface ApplySeasonalThemeResult {
  theme: SeasonalThemeAdmin;
  applied_users_count: number;
  already_applied: boolean;
}

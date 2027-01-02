/**
 * The site's own public origin: the `Origin` / `Referer` the relay allowlists and the
 * connectivity probe's target. Not the backend's address — server code reaches the Rust backend
 * through `upstreamOrigin()` (`lib/upstream.server.ts`), and media stays on same-origin `/api/v1/`.
 */
export const SITE_ORIGIN = 'https://picpony.top';

/** The site's own public hosts, shared by rich-text links and message linkification. */
export const SITE_HOSTS: ReadonlySet<string> = new Set([
  'picpony.top',
  'www.picpony.top',
  'bate.picpony.top',
  'dev.picpony.top',
]);

/** Derpibooru (Trixiebooru) API 基础路径 */
export const DERPIBOORU_API_BASE = 'https://trixiebooru.org/api/v1/json';

/**
 * The `picpony_api` line, and the path our own handler answers on. The upstream
 * enforces an `Origin` allowlist of `picpony.top` / `www.picpony.top` and 403s
 * everything else, so the browser cannot reach it at all — `app/api/relay/route.ts`
 * calls it server-side with `SITE_ORIGIN` as the `Origin`, which is why the
 * client-facing value here is a path rather than a host.
 */
export const PICPONY_RELAY_UPSTREAM = 'https://cdn.picpony.top/relay';
export const PICPONY_RELAY_PATH = '/api/relay';

/** The fixed Derpicdn thumbnail used by the admin service-line health probe. */
export const IMAGE_PROBE_URL = 'https://derpicdn.net/img/2017/12/27/1617129/thumb.png';

/** 搜索引擎图片搜索 API（由 `app/api/search/[...path]/route.ts` 代理至上游 `search-api`） */
export const SEARCH_IMAGE_API = '/api/search/api/upload-search';

/**
 * 浏览器 localStorage 中使用的键
 *
 * Complete, and it has to stay that way: no call site may restate a key
 * literal — new keys go in this table.
 */
/** Cache invalidation tag for `GET /api/v1/bootstrap` (routing policy, maintenance and seasonal themes) and `/semantic-searches/settings`. */
export const SITE_STATUS_CACHE_TAG = 'site-status';

export const LS_KEYS = {
  userInfo: 'user_info',
  contentFilter: 'trixie_content_filter',
  showSidebarContentFilter: 'picpony_show_sidebar_content_filter',
  banAnthro: 'trixie_ban_anthro',
  banDiscomfort: 'trixie_ban_discomfort',
  onlyPony: 'trixie_only_pony',
  /* The API line preference — `lib/route.ts` owns resolution. */
  useApiRelay: 'picpony_hk_relay',
  galleryHold: 'picpony_gallery_hold_v1',
  relayWait: 'picpony_relay_wait_v1',
  galleryPool: 'picpony_gallery_pool_v1',
  homeSort: 'picpony_default_home_sort',
  searchSort: 'picpony_default_search_sort',
  /** /search's recent queries, newest first. */
  searchHistory: 'trixie_search_history',
  tagGroupOrder: 'picpony_tag_group_order',
  tagTranslations: 'picpony_tag_translations_v2',
  teamRevision: 'picpony_team_revision',
  tagGlossaryChanged: 'picpony_tag_glossary_changed',
  searchGroupIds: 'picpony_search_group_ids',
  searchQuickTags: 'picpony_search_quick_tags',
  searchQuickLayout: 'picpony_search_quick_layout',
  guestQuickTags: 'picpony_guest_quick_tags',
  guestQuickLayout: 'picpony_guest_quick_layout',
  /** Banner announcements the visitor dismissed, as `id:revision` entries. */
  bannerAnnouncementsDismissed: 'picpony_banner_announcements_dismissed',
  /** The last /perf run's report (`lib/perf/report.ts`), so the page shows it again. */
  perfReport: 'picpony_perf_report',
  /** /perf's 设备备注 (CPU model etc.), kept between runs. */
  perfNote: 'picpony_perf_note',
  darkMode: 'darkMode',
  followSystemScheme: 'followSystemPrefersColorScheme',
  sidebarCollapsed: 'sidebar_collapsed',
  developer: 'picpony_developer',
  readAnnouncementVersion: 'read_announcement_version',
  itemsPerPage: 'picpony_items_per_page',
  showTagCounts: 'trixie_show_tag_counts',
  showChineseTags: 'picpony_show_chinese_tags',
  /** 智能搜索: `false` disables natural-language parsing on /search; absent or `true` enables it when the site offers it. */
  semanticSearch: 'picpony_semantic_search',
  /** 图片详情页样式: `split` for 左右分栏; anything else, or nothing, is `stacked` (上下布局). */
  detailLayout: 'picpony_detail_layout',
  /** 详情页触控下拉关闭手势: `false` disables pull-to-dismiss; absent or `true` enables it. */
  detailMobilePullDismiss: 'picpony_detail_mobile_pull_dismiss',
  /** 详情页触控左右滑动切图手势: `false` disables horizontal swipe stepping; absent or `true` enables it. */
  detailMobileSwipeStep: 'picpony_detail_mobile_swipe_step',
  /** 窄屏详情页顶部左右切换按钮: `false` hides narrow-screen step arrows and shifts the detail up; absent or `true` shows them. */
  detailMobileStepButtons: 'picpony_detail_mobile_step_buttons',
  /** 瀑布流图片大小（仅本设备）: `small` / `medium`（默认）. */
  galleryImageSize: 'picpony_gallery_image_size',
  /** 详情页图片大小（仅本设备）: `medium` / `large`（默认）. */
  detailImageSize: 'picpony_detail_image_size',
  /** 幻灯片图片大小（仅本设备）: `medium` / `large`（默认）. */
  slideshowImageSize: 'picpony_slideshow_image_size',
  /** 详情页视频大小（仅本设备）: `follow`（默认，跟随图片规格） / `medium` / `large` / `full`. */
  detailVideoSize: 'picpony_detail_video_size',
  mediaAcceleration: 'picpony_media_acceleration',
  mediaMethod: 'picpony_media_method',
  /** 并行加载（仅本设备）：默认开启，关闭时记录 false。 */
  parallelMedia: 'picpony_parallel_media',
  showUploads: 'picpony_show_uploads',
  showFaves: 'picpony_show_faves',
  showPosts: 'picpony_show_posts',
  showComments: 'picpony_show_comments',
  /** 隐藏 IP 属地. The backend reads it from the synced settings. */
  hideIpLocation: 'picpony_hide_ip_location',
  emailNotifMessage: 'picpony_email_notif_message',
  emailNotifReply: 'picpony_email_notif_reply',
  /* Favourites (`lib/settingsSync.ts` syncs them as the account's): a tap on 收藏 fills the default
     folder, or opens 收藏到…; the folders shown on the profile (absent: every one); the privacy
     space — shown, auto-privacy, and how long it stays unlocked after leaving it. */
  defaultFaveToMain: 'picpony_default_fave_main',
  defaultFaveFolderId: 'picpony_default_fave_folder_id',
  defaultFaveFolderName: 'picpony_default_fave_folder_name',
  publicFaveFolderIds: 'picpony_public_fave_folder_ids',
  showPrivacyFaves: 'picpony_show_privacy_faves',
  autoPrivacyFaves: 'picpony_auto_privacy_faves',
  privacyUnlockSeconds: 'picpony_privacy_unlock_seconds',
  /**
   * Settings changed on this device that the account has not confirmed yet, and whose account
   * they belong to — `lib/settingsSync.ts`'s record, so a change made offline or in a tab that
   * closed before its write landed is still newer than the cloud copy on the next load.
   */
  settingsSyncPending: 'picpony_settings_sync_pending',
  activeHiddenTags: 'trixie_active_hidden_tags',
  /** The tag list whose pictures wear a cover. */
  activeSpoileredTags: 'trixie_active_spoilered_tags',
  /** 待定标签库: tags set aside to add to a group later. Device-local (`lib/pendingTags.ts`). */
  pendingTags: 'pending_tags',
  palette: 'picpony_palette',
  /**
   * The custom palette as a spec — its seed hex and, unless 自动, its 副色相 (`#e06c9f`,
   * `#e06c9f/triadic`, `#e06c9f/272`; `lib/paletteSpec.ts`) — when `palette` is `custom`. A spec
   * rather than the resolved declarations: the recipe is shared (`lib/paletteRule.ts`) and a
   * stored *output* would go stale the moment the rule moves.
   */
  paletteCustom: 'picpony_palette_custom',
  /** 配色方案: `mono` for 单色; anything else, or nothing, is 多色. */
  paletteHues: 'picpony_palette_hues',
  /** 节日装饰与飘雪: `false` disables seasonal ornaments and snowfall; absent or `true` enables them. */
  festiveEffects: 'picpony_festive_effects',
  /** Non-limited palette to restore when a seasonal limited-edition theme expires or is disabled. */
  paletteBeforeLimited: 'picpony_palette_before_limited',
  /** Compact ASCII record of seasonal auto/apply/restore epochs already processed on this device. */
  seasonalSeen: 'picpony_seasonal_seen',
  motion: 'picpony_motion',
  motionSpeed: 'picpony_motion_speed',
  motionCustom: 'picpony_motion_custom',
  motionEffects: 'picpony_motion_effects',
  /** 入场动画: `blocking`, `non-blocking` or `off` (`EntranceMode`). */
  entranceMotion: 'picpony_entrance_motion',
  mascotVisible: 'picpony_show_mascot',
  mascotId: 'picpony_mascot_id',
  mascotSizeDesktop: 'picpony_mascot_size_desktop',
  mascotSizeMobile: 'picpony_mascot_size_mobile',
  mascotCollapsed: 'picpony_mascot_collapsed',
  assistantStoragePrefix: 'picpony_assistant',
  /** A forum post being written: the prefix of one key per account and per post (`lib/forumDraft.ts`). */
  forumDraft: 'forum_post_draft',
  /**
   * 金币商店的购物车，每账号一份：`{ [account]: [{ id, quantity, name }] }`. Stored per account so
   * a reload keeps your cart and a sign-out cannot hand it to somebody else. Ids, quantities and
   * each line's name (`components/shop/cartStore.ts`): a price or a stock is the shop's answer,
   * never ours to remember.
   */
  shopCart: 'picpony_shop_cart',
  /** 访客标识: an anonymous random id (`lib/visitor.ts`), read only by `POST /api/v1/site-visits`. */
  visitorId: 'picpony_visitor_id',
} as const;

/**
 * Cookie names, for the preferences the server has to know before first paint:
 * they are mirrored into a cookie so `app/layout.tsx` can put them on `<html>` at
 * SSR — without that, the first paint is the wrong theme, a visible flash of the
 * wrong brand on every cold load (plus the sidebar's collapsed state, for the
 * same reason). This is a table rather than a derivation from `LS_KEYS` because
 * the cookie name and the storage key do not always match.
 */
export const COOKIE_KEYS = {
  darkMode: 'darkMode',
  /**
   * The active spoiler tags, so the server can draw the cover. A spoiler is a
   * per-tag cover, not a query exclusion, so the server must know it before it
   * renders the `<img>` tags. Same shape as `browsing`: the device mirrors its
   * preference into a cookie and the first render asks the same question the
   * client-side effect will.
   */
  spoilerTags: 'spoilerTags',
  sidebarCollapsed: 'sidebarCollapsed',
  palette: 'palette',
  /** Active time-of-day phase (`SkyPhaseId`) while `palette` is `sky`, for SSR first paint. */
  skyPhase: 'skyPhase',
  /**
   * The custom palette's spec (seed and 副色相, the storage key's format), so the server can
   * derive its declarations and put them in `<head>` before the first paint instead of
   * flashing the default brand on every cold load.
   */
  paletteCustom: 'paletteCustom',
  /** 配色方案 (`multi` / `mono`), so the server can put `data-palette-hues` on `<html>`. */
  paletteHues: 'paletteHues',
  /** 节日装饰与飘雪 (`false` when disabled), so the server can put `data-festive="off"` on `<html>`. */
  festiveEffects: 'festiveEffects',
  /** Non-limited palette remembered before switching to a seasonal theme, mirrored for SSR restoration. */
  paletteBeforeLimited: 'paletteBeforeLimited',
  /** Compact ASCII seasonal epoch record (`id=autoStart|apply|restore`), mirrored for SSR first paint. */
  seasonalSeen: 'seasonalSeen',
  /** 图片详情页样式 (`stacked` / `split`), so the server can put `data-detail-layout` on `<html>`. */
  detailLayout: 'detailLayout',
  /** 窄屏详情页左右切换按钮 (`false` when hidden), so the server can put `data-detail-mobile-step="off"` on `<html>`. */
  detailMobileStepButtons: 'detailMobileStepButtons',
  /**
   * 显示隐私空间, so the server draws /favorites' placeholder tab row with the tabs the screen will
   * have: read through `useSyncedSetting`, whose server value is the fallback, it drew two and the
   * hydrated row three (FX-F9). Mirrored by the settings sync wherever the setting is installed.
   */
  showPrivacyFaves: 'showPrivacyFaves',
  motion: 'motion',
  motionSpeed: 'motionSpeed',
  motionCustom: 'motionCustom',
  motionEffects: 'motionEffects',
  /** 入场动画, for the server: anything but `off` renders the splash into the first byte. */
  entranceMotion: 'entranceMotion',
  /**
   * The browsing fingerprint, for the server to compute the same feed key the client
   * will. It holds `browsingFingerprint()`'s output — the content filter, the three
   * toggles and the sorted blocked-tag list, already joined — rather than the five
   * inputs, so the derivation stays in `lib/resources.ts` and there is no second
   * copy of it to drift. The sort is *not* in it: `homeSort` and `searchSort` change
   * independently of the filter, and folding them in would make every sort change
   * look like a filter change to the cache.
   */
  browsing: 'browsing',
  homeSort: 'homeSort',
  /** 瀑布流图片大小（仅本设备，SSR 首屏镜像）: `small` / `medium`. */
  galleryImageSize: 'galleryImageSize',
  /** 详情页图片大小（仅本设备，SSR 首屏镜像）: `medium` / `large`. */
  detailImageSize: 'detailImageSize',
  /** 幻灯片图片大小（仅本设备，SSR 首屏镜像）: `medium` / `large`. */
  slideshowImageSize: 'slideshowImageSize',
  /** 详情页视频大小（仅本设备，SSR 首屏镜像）: `follow` / `medium` / `large` / `full`. */
  detailVideoSize: 'detailVideoSize',
  mediaAcceleration: 'mediaAcceleration',
  mediaMethod: 'mediaMethod',
  /**
   * `1` when the backend last said this device's session may use the site during
   * maintenance (`is_admin` on the status document, read with the session's token). The
   * server cannot see the token, so during maintenance it renders the app rather than the
   * maintenance screen only for a device carrying this hint. A hint, not a credential: the
   * backend still decides what each request may do, and the client re-asks and corrects it
   * (`components/MaintenanceScreen.tsx`).
   */
  maintenanceStaff: 'maintenanceStaff',
} as const;

/**
 * Breakpoints, in px, matching Tailwind's default scale (Tailwind's, not M3's
 * window classes). Anything that branches on width in JS reads from here so JS
 * breakpoints cannot drift from Tailwind's responsive utilities.
 */
export const BREAKPOINTS = {
  sm: 640,
  md: 768,
  lg: 1024,
  xl: 1280,
} as const;

/** Media queries derived from the above, for `matchMedia` subscriptions. */
export const MEDIA = {
  sm: `(min-width: ${BREAKPOINTS.sm}px)`,
  md: `(min-width: ${BREAKPOINTS.md}px)`,
  lg: `(min-width: ${BREAKPOINTS.lg}px)`,
  xl: `(min-width: ${BREAKPOINTS.xl}px)`,
  /* The density axis, not derived from a width: a 1024px tablet is coarse and a
     600px desktop window is not. Mirrors the pointer variants and the touch floor
     in globals.css so anything branching in JS cannot drift from the CSS. */
  pointerCoarse: '(pointer: coarse)',
  anyPointerCoarse: '(any-pointer: coarse)',
  pointerFine: '(pointer: fine)',
  /* The two user-preference queries. These matchMedia strings fail silently when
     hand-typed — a typo never matches — so every copy lives here. */
  dark: '(prefers-color-scheme: dark)',
  reducedMotion: '(prefers-reduced-motion: reduce)',
  /* Data Saver, where the engine exposes it as a query (the `Save-Data` hint is the other
     half; see `saveDataRequested` in lib/imageLoader.ts). */
  reducedData: '(prefers-reduced-data: reduce)',
} as const;

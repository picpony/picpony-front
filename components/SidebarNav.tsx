'use client';

import {
  createContext,
  memo,
  useContext,
  useCallback,
  type FocusEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type Ref,
} from 'react';
import Link, { useLinkStatus } from 'next/link';
import { useIntentPrefetch } from '@/lib/useIntentPrefetch';
import { prefetchRoute } from '@/lib/prefetchRoute';
import { requestHomeTab, type HomeTab } from '@/lib/homeTabs';
import { MdOutlineLogout } from '@/components/icons/shell';
import { useBackgroundSearchParams } from './BackgroundLocation';
import { useSubscriptionUpdates } from './subscriptions/actions';
import { CountBadge } from './Badge';
import { BellGlyph } from './icons/BellGlyph';
import { BlockGroupsGlyph } from './icons/BlockGroupsGlyph';
import { DashboardGlyph } from './icons/DashboardGlyph';
import { FavoritesGlyph } from './icons/FavoritesGlyph';
import { ForumGlyph } from './icons/ForumGlyph';
import { HistoryGlyph } from './icons/HistoryGlyph';
import { HomeGlyph } from './icons/HomeGlyph';
import { NoteAddGlyph } from './icons/NoteAddGlyph';
import { RowGlyphContext } from './icons/rowGlyph';
import { SearchGlyph } from './icons/SearchGlyph';
import { SettingsGlyph } from './icons/SettingsGlyph';
import { StoreGlyph } from './icons/StoreGlyph';
import { SubscriptionsGlyph } from './icons/SubscriptionsGlyph';
import { TagGroupsGlyph } from './icons/TagGroupsGlyph';
import { TasksGlyph } from './icons/TasksGlyph';
import { UploadGlyph } from './icons/UploadGlyph';
import SidebarContentFilter from './SidebarContentFilter';
import Spinner from './Spinner';
import { isSidebarFilterVisible } from '@/lib/contentFilterSlider';
import { cn } from '@/lib/utils';
import { isPlainActivation } from '@/lib/richTextLinks';
import { isStaff } from '@/lib/roles';
import { ICON } from '@/lib/icons';
import { OptionalTooltip, type OptionalTooltipSlot } from './Tooltip';

const CompactSidebar = createContext(false);

export interface SidebarUser {
  id?: number;
  username: string;
  role: string;
}

interface SidebarNavProps {
  compact?: boolean;
  /** Whether the sidebar is in its full-width layout (desktop `expanded` or phone modal drawer). */
  expanded?: boolean;
  user: SidebarUser | null;
  /** Pathname of the page *behind* any image-detail overlay. */
  backgroundPathname: string;
  unread: number;
  /** New forum posts since the last forum read receipt (`forum` in the unread counts). */
  forumUnread?: number;
  onNavigate: () => void;
  onLogout: () => void;
  /**
   * Set while an image-detail overlay covers the page: the row of that very page closes the
   * overlay (its own 返回) instead of pushing a second copy of the page beneath it. Returns
   * whether it handled the press; when it did not, the row navigates as usual.
   */
  onReselect?: () => boolean;
}

/* **48dp rows under a pointer, 56 under a finger.** 56 is M3's navigation-drawer
   item height and it is a touch figure — this drawer is the only navigation on a
   phone; on a desktop it is a repeated element and takes the density step down.

   `pointer-coarse:h-14` rather than `touch-size`, and the difference matters:
   `touch-size` raises a box *to* `--touch-floor` (48), which can only help a
   control smaller than the floor. This row is already at the floor and needs to
   go past it — a size decision, not a hit-area one.

   The padding is **asymmetric, and that is the spec's** (`NavigationDrawer.kt`:
   `padding(start = 16.dp, end = 24.dp)`), which gives the trailing unread badge
   its air. The drawer uses the grouped-list shape (`.sidebar-run`, `app/globals.css`). */
const ROW = cn(
  'sidebar-row relative flex h-12 pointer-coarse:h-14 w-full items-center',
  'focus-visible:outline-hidden transition-ui state-layer',
  'focus-visible:inset-ring-2 focus-visible:focus-ring-inset',
);

/**
 * The row's trailing slot: the unread count, or — while this row's navigation is on its way
 * (a slow network, or offline, where `useOffline` holds it pending until the connection
 * returns) — a small progress ring, so the row that was pressed says it heard. Only a Link's
 * descendant can read its status, hence a component of its own.
 */
function RowTrailing({ badge, badgeLabel }: { badge?: number; badgeLabel?: string }) {
  const { pending } = useLinkStatus();
  const compact = useContext(CompactSidebar);
  if (pending) return compact ? null : <Spinner size="sm" tone="inherit" label="正在打开" />;
  return <CountBadge count={badge ?? 0} label={badge ? (badgeLabel ?? `${badge} 条未读`) : undefined} />;
}

/** Icon-only navigation reports progress in the glyph's existing 24dp cell.
 * See docs/design/layout.md#navigation-geometry.
 *
 * The glyph stays mounted under the ring, hidden rather than swapped out: its gesture belongs to
 * the row's arrival, so it has to still be there when the row's 正在打开 finishes. */
function RowIcon({ icon }: { icon: ReactNode }) {
  const { pending } = useLinkStatus();
  const compact = useContext(CompactSidebar);
  const loading = compact && pending;
  return (
    <span className="grid h-6 w-6 shrink-0 place-items-center" aria-hidden={loading ? undefined : true}>
      <span className={cn('col-start-1 row-start-1 [&>svg]:block', loading && 'invisible')}>{icon}</span>
      {loading ? (
        <span className="col-start-1 row-start-1">
          <Spinner size="md" tone="inherit" />
        </span>
      ) : null}
    </span>
  );
}

function NavItem({
  href,
  icon,
  activeIcon,
  label,
  active,
  current = active,
  badge,
  badgeLabel,
  homeTab,
  onClick,
  onReselect,
}: {
  href?: string;
  /** The outlined glyph, shown while the row is at rest. */
  icon: ReactNode;
  /** The filled counterpart, shown on the active row. */
  activeIcon?: ReactNode;
  label: string;
  active?: boolean;
  /** The row's own destination is the page on screen — not only lit for it, as 论坛 is in a thread. */
  current?: boolean;
  badge?: number;
  /** What the count means, read out with it. Defaults to unread messages (`N 条未读`). */
  badgeLabel?: string;
  /** A home tab: on `/` the row is the pill's own control, not a navigation. */
  homeTab?: HomeTab;
  onClick?: () => void;
  onReselect?: () => boolean;
}) {
  const compact = useContext(CompactSidebar);
  const description = badge ? `${label}，${badgeLabel ?? `${badge} 条未读`}` : label;
  /* Only the rows that navigate. The drawer's two `<button>` rows (sign out,
     sign in) have no destination to warm, and `useIntentPrefetch` is given a
     null warmer rather than being called conditionally — a hook cannot be. */
  const intent = useIntentPrefetch(
    useCallback(() => {
      // The home pill restores its own view and page. A local gallery activation
      // never navigates to the fixed `/` URL or needs its first-page recommendation.
      if (current || (homeTab === 'gallery' && window.location.pathname === '/')) return;
      if (href) prefetchRoute(href);
    }, [current, href, homeTab]),
  );

  const mark = active && activeIcon ? activeIcon : icon;
  /* The glyph plays its gesture when the row arrives — its own destination is the page on screen and
     its 正在打开 has finished — so the context tells it which row it is in. */
  const glyph = (
    <RowGlyphContext value={Boolean(current)}>
      {href ? (
        <RowIcon icon={mark} />
      ) : (
        /* A fixed, centred cell rather than a bare span around the glyph: an inline svg sits on
           the text baseline, which left each icon a fraction low and by a different amount per
           glyph. The active row swaps its outlined glyph for the filled one — M3's navigation
           drawer convention, and it repeats the pill's own state without a second cue. */
        <span className="grid h-6 w-6 shrink-0 place-items-center [&>svg]:block" aria-hidden="true">
          {mark}
        </span>
      )}
    </RowGlyphContext>
  );
  const text = <span className="sidebar-label min-w-0 flex-1 truncate text-left">{label}</span>;
  const content = (
    <span className="sidebar-row-layout flex h-full w-full min-w-0 items-center gap-3 pl-4 pr-6">
      {glyph}
      {text}
      <span className="sidebar-trailing shrink-0">
        {href ? (
          <RowTrailing badge={badge} badgeLabel={badgeLabel} />
        ) : (
          <CountBadge count={badge ?? 0} label={badge ? (badgeLabel ?? `${badge} 条未读`) : undefined} />
        )}
      </span>
    </span>
  );

  const className = cn(
    ROW,
    Boolean(href) && 'ripple-secondary',
    active
      ? /* `secondary-container`: M3's own navigation-drawer active fill, and
           the pair this app already uses everywhere it means "selected". */
        'bg-secondary-container text-on-secondary-container text-label-l-emphasized forced-selected'
      : 'text-on-surface-variant text-label-l',
  );

  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.defaultPrevented || !isPlainActivation(event)) return;
    /* Under an image detail, the row of the page the detail covers is a way back to it, as
       re-selecting the current destination is in a native navigation bar: the picture flies
       home to its card, and history keeps no second copy of the page — nor a hard cut to it.
       An open phone drawer is unwound by the hero's own traversal (`settleHistoryLayers`). */
    if (current && onReselect?.()) event.preventDefault();
    /* On the home route the two home rows switch the pane through the pill — the same
       transition and the same history model (`lib/homeTabs.ts`) — instead of pushing a
       navigation the pill itself would never make. */
    else if (homeTab && requestHomeTab(homeTab)) event.preventDefault();
    onClick?.();
  };

  // Keep tooltip interaction and the existing data-prefetch intent ladder together while
  // allocating zero tooltip hooks when the drawer is expanded (`compact === false`).
  const renderAnchor = ({ anchorRef, anchorProps }: OptionalTooltipSlot) => {
    const handlers = anchorProps.onPointerEnter
      ? {
          ...anchorProps,
          ...intent,
          onPointerEnter: (event: PointerEvent<HTMLElement>) => {
            intent.onPointerEnter();
            anchorProps.onPointerEnter?.(event);
          },
          onPointerLeave: (event: PointerEvent<HTMLElement>) => {
            intent.onPointerLeave();
            anchorProps.onPointerLeave?.(event);
          },
          onPointerDown: (event: PointerEvent<HTMLElement>) => {
            intent.onPointerDown(event);
            anchorProps.onPointerDown?.(event);
          },
          onFocus: (event: FocusEvent<HTMLElement>) => {
            intent.onFocus();
            anchorProps.onFocus?.(event);
          },
          onBlur: (event: FocusEvent<HTMLElement>) => {
            intent.onBlur();
            anchorProps.onBlur?.(event);
          },
        }
      : intent;

    if (!href) {
      return (
        <button
          ref={anchorRef as Ref<HTMLButtonElement>}
          {...handlers}
          type="button"
          onClick={onClick}
          data-ripple
          aria-label={compact ? description : undefined}
          className={cn(className, 'cursor-pointer')}
        >
          {content}
        </button>
      );
    }

    return (
      <Link
        ref={anchorRef as Ref<HTMLAnchorElement>}
        scroll={false}
        href={href}
        onClick={handleClick}
        /* Hover, focus and press each start the destination's *data*, not only its code. Next's own
           `<Link>` prefetch already warms the RSC payload and the chunk, and on this app that buys
           less than it looks like: every screen here is a client component that begins its reads in
           its first effect, so a warm chunk still arrives at an empty page. See `prefetchRoute`. */
        {...handlers}
        data-ripple
        aria-label={compact ? description : undefined}
        aria-current={current ? 'page' : active ? 'location' : undefined}
        className={className}
      >
        {content}
      </Link>
    );
  };

  return <OptionalTooltip label={compact ? description : undefined}>{renderAnchor}</OptionalTooltip>;
}

function Section({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <div className="sidebar-run flex flex-col gap-0.5">
      {/* `pt-2 pb-1` — 8 above and 4 below a 20px `title-s` line box. A heading
          binds to what it introduces, so the space above has to be the larger
          one (the same 2:1 asymmetry the base heading rule uses). */}
      {label && <h2 className="sidebar-heading text-title-s text-on-surface-variant px-4 pt-2 pb-1">{label}</h2>}
      {children}
    </div>
  );
}

/**
 * The drawer's navigation. Destinations grouped by what you're trying to do; the browse
 * group and 设置 are always present — /settings holds device-local preferences (theme,
 * palette, motion, content filter, request lines) a visitor needs as much as a member — and
 * the account groups appear signed in.
 */
const SidebarNav = memo(function SidebarNav({
  compact = false,
  expanded = !compact,
  user,
  backgroundPathname,
  unread,
  forumUnread = 0,
  onNavigate,
  onLogout,
  onReselect,
}: SidebarNavProps) {
  const searchParams = useBackgroundSearchParams();
  const onHome = backgroundPathname === '/';
  const forumTab = searchParams.get('tab') === 'forum';
  const showHomeFilter = isSidebarFilterVisible({ onHome, forumTab, expanded, compact });
  /* A thread belongs to 论坛: the destination stays lit while you read one. */
  const inThread = backgroundPathname.startsWith('/forum/') && backgroundPathname !== '/forum/create';
  const inSubscriptions = backgroundPathname === '/subscriptions' || backgroundPathname.startsWith('/subscriptions/');
  const inFavorites = backgroundPathname === '/favorites' || backgroundPathname.startsWith('/favorites/folder/');
  const inTasks = backgroundPathname === '/tasks' || backgroundPathname === '/tasks/coins';
  const staff = isStaff(user?.role);
  /* 标签订阅's count: the new pictures across the account's subscriptions (the original's badge). */
  const subscriptionUpdates = useSubscriptionUpdates();

  return (
    <CompactSidebar value={compact}>
      <nav aria-label="主导航" className="sidebar-nav flex flex-1 select-none flex-col gap-1 px-3 pb-3">
        <div className="sidebar-destinations contents">
          <Section>
            {/* `scroll={false}` unconditionally: these two are the same control as the tab
              bar, and the tab machinery owns the scroller (it restores each tab's own offset).
              `lib/scrollMemory.ts` owns every other case and skips a search-only change. */}
            <NavItem
              href="/"
              icon={<HomeGlyph filled={onHome && !forumTab} size={ICON.standard} />}
              label="首页"
              active={onHome && !forumTab}
              homeTab="gallery"
              onClick={onNavigate}
              onReselect={onReselect}
            />
            <SidebarContentFilter visible={showHomeFilter} />
            <NavItem
              href="/?tab=forum"
              icon={<ForumGlyph filled={(onHome && forumTab) || inThread} size={ICON.standard} />}
              label="论坛"
              active={(onHome && forumTab) || inThread}
              current={onHome && forumTab}
              homeTab="forum"
              badge={forumUnread}
              badgeLabel={`${forumUnread} 个新帖`}
              onClick={onNavigate}
              onReselect={onReselect}
            />
            {/* Material Icons' magnifier has no filled form — both sets draw the same glyph — so
              here the active pill alone carries the state, and the glyph animates itself. Every
              other row swaps. */}
            <NavItem
              href="/search"
              icon={<SearchGlyph size={ICON.standard} />}
              label="搜索"
              active={backgroundPathname === '/search'}
              onClick={onNavigate}
              onReselect={onReselect}
            />
          </Section>

          {user && (
            <Section label="创作">
              <NavItem
                href="/upload"
                icon={<UploadGlyph filled={backgroundPathname === '/upload'} size={ICON.standard} />}
                label="发布图片"
                active={backgroundPathname === '/upload'}
                onClick={onNavigate}
                onReselect={onReselect}
              />
              <NavItem
                href="/forum/create"
                icon={<NoteAddGlyph filled={backgroundPathname === '/forum/create'} size={ICON.standard} />}
                label="发布帖子"
                active={backgroundPathname === '/forum/create'}
                onClick={onNavigate}
                onReselect={onReselect}
              />
            </Section>
          )}

          {user && (
            <Section label="我的">
              <NavItem
                href="/favorites"
                icon={<FavoritesGlyph filled={inFavorites} size={ICON.standard} />}
                label="我的收藏"
                active={inFavorites}
                current={backgroundPathname === '/favorites'}
                onClick={onNavigate}
                onReselect={onReselect}
              />
              <NavItem
                href="/subscriptions"
                icon={<SubscriptionsGlyph filled={inSubscriptions} size={ICON.standard} />}
                label="标签订阅"
                active={inSubscriptions}
                current={backgroundPathname === '/subscriptions'}
                badge={subscriptionUpdates}
                badgeLabel={`${subscriptionUpdates} 张新图片`}
                onClick={onNavigate}
                onReselect={onReselect}
              />
              <NavItem
                href="/messages"
                icon={<BellGlyph filled={backgroundPathname === '/messages'} size={ICON.standard} />}
                label="消息"
                active={backgroundPathname === '/messages'}
                badge={unread}
                onClick={onNavigate}
                onReselect={onReselect}
              />
              <NavItem
                href="/history"
                icon={<HistoryGlyph size={ICON.standard} />}
                label="浏览历史"
                active={backgroundPathname === '/history'}
                onClick={onNavigate}
                onReselect={onReselect}
              />
              <NavItem
                href="/tasks"
                icon={<TasksGlyph filled={inTasks} size={ICON.standard} />}
                label="任务"
                active={inTasks}
                current={backgroundPathname === '/tasks'}
                onClick={onNavigate}
                onReselect={onReselect}
              />
              <NavItem
                href="/shop"
                icon={<StoreGlyph filled={backgroundPathname === '/shop'} size={ICON.standard} />}
                label="金币商店"
                active={backgroundPathname === '/shop'}
                onClick={onNavigate}
                onReselect={onReselect}
              />
              <NavItem
                href="/block-groups"
                icon={<BlockGroupsGlyph filled={backgroundPathname === '/block-groups'} size={ICON.standard} />}
                label="屏蔽组"
                active={backgroundPathname === '/block-groups'}
                onClick={onNavigate}
                onReselect={onReselect}
              />
              <NavItem
                href="/tag-groups"
                icon={<TagGroupsGlyph filled={backgroundPathname === '/tag-groups'} size={ICON.standard} />}
                label="标签组"
                active={backgroundPathname === '/tag-groups'}
                onClick={onNavigate}
                onReselect={onReselect}
              />
            </Section>
          )}
        </div>

        {/* The rule before the settings group, drawn in every state now that the group is: it
            separates where you can go from the app's own controls. `shrink-0` for the same
            reason as the structural rule in `AppLayout`: a 1px flex item in a column absorbs
            overflow and collapses to nothing. */}
        <div className="sidebar-divider bg-outline-variant mx-4 my-2 h-px shrink-0" />

        <Section>
          <NavItem
            href="/settings"
            icon={<SettingsGlyph filled={backgroundPathname === '/settings'} size={ICON.standard} />}
            label="设置"
            active={backgroundPathname === '/settings'}
            onClick={onNavigate}
            onReselect={onReselect}
          />
          {staff && (
            <NavItem
              href="/admin"
              icon={<DashboardGlyph filled={backgroundPathname.startsWith('/admin')} size={ICON.standard} />}
              label="管理面板"
              active={backgroundPathname.startsWith('/admin')}
              current={backgroundPathname === '/admin'}
              onClick={onNavigate}
              onReselect={onReselect}
            />
          )}
          {user && <NavItem icon={<MdOutlineLogout size={ICON.standard} />} label="登出" onClick={onLogout} />}
        </Section>
      </nav>
    </CompactSidebar>
  );
});

export default SidebarNav;

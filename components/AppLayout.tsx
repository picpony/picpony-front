'use client';

import {
  Fragment,
  useState,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useCallback,
  useSyncExternalStore,
} from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams, useSelectedLayoutSegments } from 'next/navigation';
import { MdPhotoLibrary, MdOutlinePhotoLibrary, MdForum, MdOutlineForum } from '@/components/icons/shell';
import { BellGlyph } from '@/components/icons/BellGlyph';
import { MenuGlyph } from '@/components/icons/MenuGlyph';
import { SchemeGlyph } from '@/components/icons/SchemeGlyph';
import { SearchGlyph } from '@/components/icons/SearchGlyph';

import dynamic from 'next/dynamic';
import { ICON } from '@/lib/icons';
const AnnouncementModal = dynamic(() => import('./AnnouncementModal'), { ssr: false });
import Logo from './Logo';
import Avatar from './Avatar';
import { CountBadge } from './Badge';
import DevBanner from './DevBanner';
import OfflineBanner from './OfflineBanner';
import BannerAnnouncementBar from './BannerAnnouncementBar';
import CompanionHost from './mascot/CompanionHost';
import ChristmasAmbienceHost from './ChristmasAmbienceHost';
import { MaintenanceNotice, useStaleStaffHintCleanup } from './MaintenanceScreen';
import SidebarNav from './SidebarNav';
import SiteFooter from './SiteFooter';
import { useSidebarResize } from './useSidebarResize';
import ScrollArea from './ScrollArea';
import { useAuthModal } from './AuthModal';
import { useConfirm } from './ConfirmDialog';
import { BackgroundLocationProvider, useBackgroundSearchParams } from './BackgroundLocation';
import { readDetailBackground, rememberDetailBackground } from '@/lib/detailBackground';
import { bindResourceRefresh, clearAllResources, SKIP, useResource } from '@/lib/resource';
import { clearScreenState } from '@/lib/screenState';
import { sessionUser, unreadCounts } from '@/lib/resources';
/* The runtime store only: the engine binds itself where a picture can open, and the shell renders
   on every route — see `lib/hero/runtime.ts`. */
import type { ImageHeroRuntimeState } from '@/lib/hero/types';
import {
  getImageHeroRuntime,
  initializeImageHeroHistory,
  observeImageHeroClientNavigation,
  requestImageDetailClose,
  subscribeImageHeroRuntime,
} from '@/lib/hero/runtime';
import HeroStage from '@/components/HeroStage';
import Badge from '@/components/Badge';
import RouteCrossFade from '@/components/RouteCrossFade';
import DetailOverlayTransit from '@/components/DetailOverlayTransit';
import { ImageDetailSlot } from '@/components/ImageDetailSlot';
import { warmRouteCrossFade } from '@/lib/routeCrossFade';
import RouteScrollMemory from '@/lib/scrollMemory';
import Tabs from '@/components/Tabs';
import IconButton, { iconButtonClasses } from '@/components/IconButton';
import { OptionalTooltip, useTooltip } from '@/components/Tooltip';
import ButtonLink from '@/components/ButtonLink';
/* Through the lazy facade, not `lib/motion` directly: that module registers GSAP and its
   plugins at module scope, and this component wraps every route. Each entry point falls back
   to the 关闭 tier's own behaviour until the chunk lands. See `lib/motionLazy.tsx`. */
import {
  changeScheme,
  changeSkyPhase,
  DrawerSwipe,
  setTabIntent,
  startTabTransition,
  warmMotion,
} from '@/lib/motionLazy';
import {
  DEFAULT_PALETTE,
  MOTION_SPEED_SCALE,
  SKY_PALETTE,
  commitSkyPhase,
  currentSkyPhase,
  recoverCustomPalette,
  refreshSystemMotion,
  syncSkyPhaseCookies,
  usePalette,
  useScheme,
  useSchemeSetting,
  type ColorScheme,
  type PaletteId,
} from '@/lib/appearance';
import { msUntilNextSkyPhase, skyPhaseAt } from '@/lib/skyPalette';
import { HANDOFF_MS } from '@/lib/motionTokens';
import { SPRING_MS } from '@/lib/spring';
import { heroOwnsScreen } from '@/lib/appScroller';
import { clearBottomChrome, setBottomChrome } from '@/lib/bottomChrome';
import { clearAllTabScroll } from '@/lib/tabScroll';
import { ensureHomeBackStack, homeTabOf, setHomeTabSwitcher, writeHomeTab, type HomeTab } from '@/lib/homeTabs';
import {
  clearUserInfo,
  mergeSessionUser,
  readToken,
  readUserInfo,
  updateUserInfo,
  useMediaQuery,
  useSession,
} from '@/lib/hooks';
import { ensureRoutePolicy } from '@/lib/route';
import { cn, runWhenIdle } from '@/lib/utils';
import { COOKIE_KEYS, LS_KEYS, MEDIA } from '@/lib/constants';
import { hasModalLayer, skipCoveredTabStops, useOverlayLayer, useScrollLock } from '@/lib/overlay';
import { useIntentPrefetch } from '@/lib/useIntentPrefetch';
import { prefetchRoute } from '@/lib/prefetchRoute';
import { setRoutePayloadPrefetch } from '@/lib/routePayload';
import { findHashAnchor, scrollAppToElement } from '@/lib/scrollTo';
import { focusLanding } from '@/lib/focusLanding';
import { useMaintenanceStatus } from '@/lib/useSiteStatus';
import { coverGallery, uncoverGallery } from '@/lib/galleryCover';
import { parseSidebarMode, type SidebarMode } from '@/lib/sidebarMode';

/**
 * A prefetch of the whole route, page and all (`lib/routePayload.ts`). The router takes it as the
 * `kind` its own `prefetch` declares, whose enum Next does not export; this is its `full` member.
 */
const FULL_PREFETCH = 'full' as NonNullable<Parameters<ReturnType<typeof useRouter>['prefetch']>[1]>['kind'];

/**
 * The account's Derpibooru key, mirrored where the request layer reads it. Outside the component
 * on purpose: the React Compiler cannot lower a conditional inside a try block, and one inside
 * the shell's session effect made it skip the whole shell.
 */
function mirrorDerpiApiKey(key: unknown) {
  try {
    if (typeof key === 'string' && key) localStorage.setItem(LS_KEYS.derpiApiKey, key);
    else localStorage.removeItem(LS_KEYS.derpiApiKey);
  } catch {
    /* Blocked storage: the key stays in the session object, which is where reads go. */
  }
}

function SearchBar() {
  const router = useRouter();
  const pathname = usePathname();
  const intent = useIntentPrefetch(() => {
    router.prefetch('/search');
    /* The artwork and the quick tags — what the empty screen shows first. */
    prefetchRoute('/search');
  });

  /* On /search the control means the field that is already there: it is brought into view and
     focused. Pushing /search again added a history entry for the screen on view (Back then seemed
     to do nothing) and replayed the route's transition onto itself (G0-002). */
  const handleSearch = (e: FormEvent) => {
    e.preventDefault();
    if (pathname === '/search') {
      const field = document.querySelector<HTMLInputElement>('[data-page-content] input[data-search-field]');
      if (field) {
        scrollAppToElement(field, { offset: 16 });
        field.focus({ preventScroll: true });
        return;
      }
    }
    router.push('/search', { scroll: false });
  };

  return (
    <form onSubmit={handleSearch} className="flex shrink-0">
      {/* `type="submit"` is why this is an `IconButton` rather than a `Link`: the form
          owns the navigation. `md` + `touch-size` matches the other bar controls, and
          the Suspense fallback must reserve exactly this box. */}
      <IconButton
        {...intent}
        type="submit"
        variant="on-primary"
        size="md"
        className="touch-size"
        aria-label="搜索"
        icon={<SearchGlyph />}
      />
    </form>
  );
}

/**
 * The supplied firework icon's eleven paths, kept verbatim (1024 × 1024). Its own fills are
 * dropped: the whole burst takes the bar's ink as one silhouette.
 */
const FIREWORK_PATHS = [
  'M502.7 465.2c-0.3-2.5-0.5-4.6-0.7-6.9-0.2-2.3-0.3-4.5-0.4-6.8-0.2-4.5-0.2-9-0.1-13.5 0.3-9 1.1-18.1 2.5-27.1s3.5-18.1 6.4-27c2.8-8.9 6.4-17.8 10.9-26.3s9.7-16.8 15.8-24.5c6.2-7.7 13.1-14.9 20.8-21.4 15.3-12.9 33.3-22.7 52-29.6l0.4-0.2c13.4-5 28.3 1.9 33.3 15.3 5 13.4-1.9 28.3-15.3 33.3-1.5 0.6-3.2 1-4.8 1.3-14.5 2.4-28.6 6.8-41.4 13.9-6.4 3.5-12.4 7.8-18.2 12.6-5.7 4.8-10.9 10.4-15.7 16.4-4.8 6-9.1 12.6-12.9 19.6-3.8 7-7.1 14.4-9.9 22.1-2.8 7.7-5.1 15.6-6.9 23.7-0.9 4.1-1.7 8.1-2.3 12.3-0.3 2.1-0.6 4.1-0.8 6.2-0.2 2-0.4 4.2-0.5 6v0.3c-0.2 3.4-3.1 5.9-6.5 5.7-3-0.3-5.3-2.6-5.7-5.4z',
  'M536.6 499c1.5-1.8 2.9-3.3 4.3-4.9 1.4-1.6 2.9-3.1 4.4-4.6 3-3 6.1-5.9 9.3-8.7 6.4-5.6 13.1-10.8 20.3-15.6 14.3-9.5 30.3-17.5 47.9-22.3 8.8-2.3 17.9-4.1 27.3-4.7 2.3-0.3 4.7-0.2 7-0.3l3.5-0.1c1.2 0 2.4 0.1 3.5 0.1 2.4 0.1 4.7 0.2 7.1 0.4l7.1 0.8c18.9 2.6 37.2 9.3 53.8 18.3 12.6 6.8 17.2 22.5 10.4 35.1-6.8 12.6-22.5 17.2-35.1 10.4-1.3-0.7-2.6-1.5-3.7-2.4l-0.2-0.2-4-3.2c-1.3-1-2.6-2.2-4-3.1-2.8-1.9-5.5-4-8.4-5.6-5.7-3.6-11.8-6.3-18.1-8.7l-4.8-1.6c-1.6-0.5-3.3-0.9-4.9-1.3-0.8-0.2-1.6-0.4-2.5-0.6l-2.5-0.5c-1.7-0.3-3.4-0.7-5.1-0.9-6.8-1-13.9-1.1-21-0.7-14.3 0.8-28.9 4.6-43.1 10.3-7.1 2.9-14 6.3-20.8 10.1-3.4 1.9-6.7 3.9-9.9 6.1l-4.8 3.3c-1.6 1.1-3.2 2.3-4.5 3.4l-0.3 0.2c-2.6 2.1-6.5 1.6-8.5-1-1.7-2.1-1.6-5.3 0.3-7.5z',
  'M533.9 539.7c2.2 0.7 4 1.3 6 2 1.9 0.7 3.9 1.4 5.8 2.1 3.8 1.5 7.6 3.1 11.3 4.8 7.5 3.5 14.8 7.3 21.9 11.7 14.2 8.7 27.7 19.3 39.4 32.3 5.9 6.5 11.4 13.5 16.1 21.2 4.7 7.6 9 15.8 12.2 24.4 0.4 1.1 0.9 2.1 1.3 3.2l1.1 3.3c0.7 2.2 1.5 4.4 2.1 6.6 1.1 4.5 2.4 9 3.1 13.6 1.8 9.2 2.3 18.5 2.6 27.8 0.4 14.3-10.9 26.2-25.2 26.6-14.3 0.4-26.2-10.9-26.6-25.2 0-1.8 0.1-3.5 0.4-5.2l0.1-0.5c1.2-6.3 2.3-12.8 2.4-19.3 0.3-3.3 0-6.5 0-9.7-0.1-1.6-0.3-3.2-0.4-4.9l-0.2-2.4c-0.1-0.8-0.3-1.6-0.4-2.4-0.9-6.5-2.7-12.9-5-19.3-2.2-6.4-5.3-12.6-8.8-18.7-7-12.2-16.4-23.6-27.2-33.8-5.4-5.1-11.2-10-17.2-14.5-3-2.2-6.1-4.5-9.3-6.5-1.6-1-3.2-2.1-4.8-3-1.6-1-3.3-2-4.8-2.8l-0.3-0.2c-2.9-1.6-4-5.3-2.4-8.3 1.1-2.6 4.1-3.7 6.8-2.9zM462.7 492.9c-1.4-1.5-3-3.2-4.6-4.7-1.6-1.6-3.3-3.1-4.9-4.7-3.3-3.1-6.8-6-10.3-8.8-7-5.7-14.3-10.9-21.9-15.6-7.5-4.7-15.3-8.9-23.2-12.5-7.9-3.6-16.1-6.4-24.2-8.6-8.1-2.2-16.3-3.6-24.5-4-8.1-0.5-16.2-0.4-24 0.9-1 0.1-2 0.2-2.9 0.4l-2.9 0.6c-1.9 0.4-3.9 0.7-5.8 1.2-3.8 1.1-7.6 2-11.3 3.5-7.4 2.5-14.5 6.2-21.4 9.9l-0.6 0.3c-12.6 6.8-28.3 2.1-35.1-10.5-6.8-12.6-2.1-28.3 10.5-35.1 1.3-0.7 2.7-1.3 4.1-1.8 10.3-3.4 20.6-6.5 31.4-8.2 5.3-1 10.8-1.4 16.1-1.9 2.7-0.2 5.4-0.2 8.1-0.3l4-0.1c1.4 0 2.7 0.1 4.1 0.2 10.8 0.3 21.4 2 31.7 4.5s20.1 6.1 29.4 10.4c9.3 4.3 18.1 9.4 26.4 15 8.3 5.7 16 11.8 23.3 18.4 7.3 6.6 14.1 13.6 20.4 20.9 3.1 3.7 6.2 7.4 9.2 11.2 1.5 1.9 2.9 3.9 4.3 5.8 1.4 2 2.7 3.9 4.2 6.1 1.8 2.8 1 6.6-1.8 8.4-2.5 1.6-5.8 1.1-7.7-1l-0.1 0.1z',
  'M451.1 381.9c-0.8-3-1.8-6.3-2.9-9.5-1.1-3.2-2.2-6.3-3.5-9.5-2.5-6.3-5.2-12.4-8.2-18.4-6-11.9-12.9-23.2-20.7-33.7-3.9-5.2-8-10.2-12.3-15-4.3-4.7-8.8-9.3-13.5-13.5-9.3-8.5-19.4-15.8-29.9-22.1-12.3-7.4-16.4-23.3-9-35.6 7.4-12.3 23.3-16.4 35.6-9 1.8 1.1 3.4 2.3 4.8 3.7l0.5 0.5c11.2 11 21.2 23 29.8 35.7 4.3 6.4 8.2 12.9 11.9 19.5 3.6 6.7 6.9 13.4 9.8 20.3 5.8 13.7 10.4 27.8 13.7 42 1.6 7.1 3 14.2 4 21.4 0.5 3.6 0.9 7.2 1.3 10.8 0.3 3.7 0.6 7.1 0.6 11.1 0.1 3.4-2.6 6.1-6 6.2-2.9 0.1-5.3-1.9-6-4.5v-0.4zM357.9 534.4c-3 0.5-6.5 1.1-9.7 1.8-3.3 0.7-6.5 1.5-9.8 2.4-6.5 1.8-12.9 3.9-19.1 6.2-12.5 4.6-24.5 10.4-35.7 17-5.6 3.3-11 6.9-16.2 10.6-5.2 3.8-10.2 7.8-14.9 11.9-9.4 8.4-17.8 17.6-25.2 27.4-8.6 11.5-24.9 13.8-36.4 5.1-11.5-8.6-13.8-24.9-5.1-36.4 1.2-1.6 2.6-3.1 4.2-4.4l0.5-0.4c12.1-10 25.1-18.6 38.7-25.8 6.8-3.6 13.7-6.8 20.7-9.7 7-2.8 14.1-5.4 21.2-7.6 14.3-4.3 28.7-7.4 43.2-9.1 7.2-0.9 14.5-1.5 21.7-1.7 3.6-0.1 7.2-0.1 10.9-0.1 3.7 0.1 7.2 0.2 11.1 0.6 3.4 0.3 5.8 3.2 5.5 6.6-0.2 2.9-2.4 5.1-5.1 5.5l-0.5 0.1zM671.2 555.1c3.8 0.6 7.2 1.3 10.7 2.1 3.5 0.8 6.9 1.7 10.4 2.7 6.9 1.9 13.6 4.3 20.3 6.9 13.4 5.2 26.4 11.8 38.9 19.7 12.5 7.9 24.3 17.1 35.2 27.5 10.9 10.5 20.8 22.2 29.6 35l0.3 0.5c8.1 11.8 5.1 28-6.7 36.2-11.8 8.1-28 5.1-36.2-6.7-1.2-1.7-2.2-3.7-2.9-5.6-4.2-11.2-9.6-22.1-16.1-32.6-6.6-10.4-14.3-20.3-23.1-29.4-8.8-9.1-18.6-17.6-29.3-25.1-5.3-3.8-10.8-7.3-16.6-10.6-2.9-1.6-5.8-3.2-8.7-4.7-2.9-1.5-6-2.9-8.8-4l-0.4-0.2c-3.1-1.3-4.6-4.9-3.3-8 1.3-2.7 4-4.1 6.7-3.7z',
  'M498.9 610.9c1.8 15.2 3.7 30.5 5.4 45.8 1.7 15.4 3.1 30.9 4.1 46.4 2.1 31.1 2.7 62.3 3 93.3 0.1 14.3-11.4 26-25.7 26.1-14.3 0.1-26-11.4-26.1-25.7 0-1.8 0.2-3.8 0.6-5.5 6.2-29.7 12.1-59.5 16.5-89.4 2.2-15 4.2-30 5.7-45.1 1.6-15.2 3-30.4 4.4-45.7 0.3-3.4 3.3-5.8 6.7-5.5 2.9 0.3 5.1 2.5 5.4 5.3zM634 393.6c3.2-2.3 6.1-4.1 9.3-6 3.1-1.9 6.2-3.7 9.4-5.4 6.4-3.5 12.9-6.6 19.6-9.5 13.4-5.8 27.4-10.4 41.9-13.9 7.3-1.7 14.7-3.1 22.1-4.1 7.5-1 15.1-1.7 22.7-2 15.3-0.6 30.9 0.4 46.4 2.9l0.5 0.1c14.2 2.3 23.8 15.6 21.5 29.8-2.3 14.2-15.6 23.8-29.8 21.5-2-0.3-4.1-0.9-5.9-1.7-11.3-4.7-23.2-8.5-35.6-11-6.2-1.2-12.5-2.2-18.9-2.8-6.4-0.6-12.8-1-19.4-1-13 0-26.3 1-39.4 3.3-6.6 1.1-13.1 2.5-19.6 4.3-3.3 0.9-6.5 1.8-9.7 2.8-3.2 1-6.5 2.2-9.3 3.3l-0.3 0.1c-3.1 1.2-6.7-0.3-7.9-3.4-0.8-2.8 0.2-5.7 2.4-7.3z',
  'M471.1 546.5c-1.8 0.5-3.9 1.2-5.9 1.9-2 0.7-4 1.4-6 2.2-4 1.5-7.8 3.2-11.7 4.9-7.7 3.5-15.1 7.5-22.1 11.9-14.1 8.8-26.7 19.3-36.7 31.4-10.1 12-17.2 25.5-21.3 39.6-2 7.1-3.4 14.2-3.9 21.6-0.4 3.6-0.4 7.3-0.4 11-0.1 1.8 0.1 3.7 0.2 5.5l0.3 5.5 0.1 1c0.8 14.3-10.1 26.5-24.4 27.3-14.3 0.8-26.5-10.1-27.3-24.4-0.1-1.6 0-3.3 0.2-4.9l1-7.6c0.4-2.5 0.6-5 1.2-7.5 1-5 2-10 3.5-14.9 2.6-9.9 6.5-19.5 11.1-28.6 9.3-18.2 22.5-34.1 37.6-46.4 15.1-12.5 31.9-21.6 49.2-28.3 8.6-3.4 17.4-6.1 26.3-8.3 4.4-1.1 8.9-2.1 13.4-2.9 2.2-0.4 4.5-0.8 6.8-1.1 2.3-0.3 4.5-0.6 7-0.8 3.3-0.3 6.3 2.1 6.6 5.5 0.3 3-1.6 5.6-4.4 6.4h-0.4z',
  'M473.4 218.8m-18.1 0a18.1 18.1 0 1 0 36.2 0 18.1 18.1 0 1 0-36.2 0Z',
  'M822.2 571.5m-16.5 0a16.5 16.5 0 1 0 33 0 16.5 16.5 0 1 0-33 0Z',
  'M402.2 800.8m-13.3 0a13.3 13.3 0 1 0 26.6 0 13.3 13.3 0 1 0-26.6 0Z',
  'M828 332.3m-13.3 0a13.3 13.3 0 1 0 26.6 0 13.3 13.3 0 1 0-26.6 0Z',
  'M226.9 677.4m-12.6 0a12.6 12.6 0 1 0 25.2 0 12.6 12.6 0 1 0-25.2 0Z',
] as const;

/**
 * The supplied firework, verbatim: thick swept arms and five round sparks in one ink. Two copies
 * sit at their own sizes on the New Year app bar's left; `globals.css` shows them only while
 * `newyear` is active, with no motion.
 */
function FireworkBurst({ className }: { className: string }) {
  return (
    <svg className={cn('newyear-firework', className)} viewBox="0 0 1024 1024" fill="currentColor" aria-hidden="true">
      {FIREWORK_PATHS.map((d) => (
        <path key={d.slice(0, 24)} d={d} />
      ))}
    </svg>
  );
}

/** The New Year app bar's left-hand firework silhouettes, static like the Christmas filigree. */
function NewYearFireworks() {
  return (
    <span
      aria-hidden="true"
      className="newyear-bar-fireworks pointer-events-none absolute top-[env(safe-area-inset-top)] left-0 h-16 overflow-hidden"
    >
      <FireworkBurst className="newyear-firework-a" />
      <FireworkBurst className="newyear-firework-b" />
    </span>
  );
}

/**
 * Two simple firecracker strings hanging from the bar's trailing edge: one central cord with
 * crackers strung on both sides at each node, plus a small tassel; one string shorter than the
 * other. Static, in the bar's own ink, like the fireworks opposite.
 */
function NewYearFirecrackers() {
  const strings = [
    { x: 36, tail: 48, nodes: [5, 19, 33] },
    { x: 68, tail: 33, nodes: [5, 19] },
  ] as const;

  return (
    <span
      aria-hidden="true"
      className="newyear-bar-firecrackers pointer-events-none absolute top-[env(safe-area-inset-top)] right-0 h-16 overflow-hidden"
    >
      <svg aria-hidden="true" viewBox="0 0 104 64" fill="currentColor" className="newyear-bar-firecracker">
        {strings.map(({ x, tail, nodes }) => (
          <g key={x}>
            <g stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" fill="none">
              <path d={`M${x} 0V${tail}`} />
              <path d={`M${x} ${tail}l-3.5 5.5M${x} ${tail}v5.5M${x} ${tail}l3.5 5.5`} />
            </g>
            {nodes.map((y) => (
              <g key={y}>
                <rect x={x - 8} y={y} width="8" height="13" rx="2" transform={`rotate(24 ${x} ${y})`} />
                <rect x={x} y={y} width="8" height="13" rx="2" transform={`rotate(-24 ${x} ${y})`} />
              </g>
            ))}
          </g>
        ))}
      </svg>
    </span>
  );
}

interface UserInfo {
  id?: number;
  username: string;
  avatar: string;
  role: string;
  token: string;
  level?: number;
}

const COOKIE_MAX_AGE = 365 * 24 * 60 * 60;

/** Storage and cookies are the device's memory, and both can refuse (a blocked-storage
 *  browser, a sandboxed frame): a refused persist costs the preference, never the page. */
function persistDockedMode(mode: SidebarMode) {
  try {
    localStorage.setItem(LS_KEYS.sidebarCollapsed, mode);
  } catch {
    /* The cookie below still carries it to the next load. */
  }
  try {
    document.cookie = `${COOKIE_KEYS.sidebarCollapsed}=${mode};path=/;max-age=${COOKIE_MAX_AGE};samesite=lax`;
  } catch {
    /* Nothing left to carry it; the drawer simply opens expanded next time. */
  }
}

/** How long a route change's landing waits for the incoming page to be focusable: the whole
 *  route entrance at the slowest speed. The page is hidden only for the fade's opening overlap,
 *  so this bound is generous rather than tight. */
const LANDING_WAIT_MS = (HANDOFF_MS + SPRING_MS.slowEffects) * MOTION_SPEED_SCALE.slow;

/** How long the landing waits for a list's return target that the route still covers — a forum
 *  row or a folder card the container transform hides for its run: that run is the layout spring
 *  at the slowest speed too, but its leg starts pending, a frame or more after the commit (on a
 *  busy main thread, a development build has spent 280ms there), so twice the landing's bound. */
const RETURN_WAIT_MS = LANDING_WAIT_MS * 2;

/**
 * The home route's 图库 / 论坛 pill.
 *
 * **Mounted on every route, shown only on `/`.** Mounting it with the route made it cut in and
 * out on the first frame of a route change while the page itself slid or faded for 400–500ms;
 * mounted, its own hide transition carries it, on the page's clock. The same transition hides
 * it while an image detail is open or the hero flies home, when unmounting would also make the
 * sliding indicator re-measure and jump back to x = 0 mid-flight.
 *
 * **Bottom navigation, not a tab row that writes history** — see `lib/homeTabs.ts`: 图库 → 论坛
 * pushes one entry, 论坛 → 图库 goes back to it, so Back from 论坛 returns to 图库 once and then
 * leaves. The pane transition starts on the tap; the URL follows once its first frame is out
 * (at once if another input comes first — see `lib/homeTabs.ts`).
 */
function TabNavBar({
  onHome,
  hidden,
  inertWhenHidden = true,
  dockedOpen,
  forumUnread,
}: {
  onHome: boolean;
  hidden: boolean;
  /** Defers applying `inert` while a Hero opening flight covers the pill, avoiding a Frame-1 subtree restyle. */
  inertWhenHidden?: boolean;
  dockedOpen: boolean;
  forumUnread: number;
}) {
  const searchParams = useBackgroundSearchParams();
  const currentTab: HomeTab = homeTabOf(searchParams);
  // Optimistic tab so the pill and label colours respond on the tap, before the URL (and its
  // search params) commit.
  const [pendingTab, setPendingTab] = useState<HomeTab | null>(null);
  const activeTab = pendingTab ?? currentTab;
  const routeLive = onHome && !hidden;
  /* When the docked desktop drawer is expanded, 主页 / 论坛 are already persistent in the left
     rail; keep the home switcher registered for those rows while suppressing the redundant pill. */
  const pillActive = onHome && !dockedOpen;
  const shown = routeLive && !dockedOpen;
  const navInert = !shown && (!hidden || inertWhenHidden);

  /* The panes see only the URL, and `useSearchParams` propagates on the router's own schedule
     — one of our writes is even a traversal, landing a task later. Hand the panes the tab the
     user is really on for those commits. Cleared on leaving home, which is what keeps an
     intent from outliving the route. */
  useEffect(() => {
    setTabIntent(onHome ? pendingTab : null);
    return () => setTabIntent(null);
  }, [onHome, pendingTab]);

  /* **The optimistic tab must not outlive the URL catching up, in either direction.** Left
     stale it is worse than useless: tap 论坛 then press Back — the URL returns to `/` but the
     intent keeps reporting forum, so the panes bail before clearing their flags, leaving the
     gallery hidden, the forum on screen and tapping 论坛 a no-op. Keyed on `currentTab` alone,
     so it fires whether the URL caught up with the tap or moved somewhere else.
     `queueMicrotask` satisfies `react-hooks/set-state-in-effect`; on mount it writes null
     over null, which React bails out of. */
  useEffect(() => {
    queueMicrotask(() => setPendingTab(null));
  }, [currentTab, onHome]);

  /* A cold entry at `/?tab=forum` gets the gallery put beneath it (see `lib/homeTabs.ts`). */
  useEffect(() => {
    if (onHome && currentTab === 'forum') ensureHomeBackStack();
  }, [onHome, currentTab]);

  const switchTab = useCallback(
    (tab: HomeTab) => {
      if (tab === activeTab) return;
      setPendingTab(tab);
      /* Both panes are already mounted, so the transition does not need the route — only the
         attribute that gives the incoming pane a box, which it sets itself. Gallery sits left
         of forum, so moving right sends the outgoing pane left. Each pane moves as one piece,
         its 全部 / 本站讨论 row included, and leans on top of that because the route's panel says
         so (`TabPanes lean`, read off the panel by both paths). */
      startTabTransition(activeTab, tab, tab === 'forum' ? 1 : -1);
      writeHomeTab(tab);
    },
    [activeTab],
  );

  /* The drawer's 主页 / 论坛 rows are this control too while on the home route. */
  useEffect(() => {
    if (!routeLive) return;
    setHomeTabSwitcher(switchTab);
    return () => setHomeTabSwitcher(null);
  }, [routeLive, switchTab]);

  /* **`--app-bottom-chrome`**: the band's height while the pill is live, the bottom-edge twin of
     `--app-chrome-bottom` — so whatever floats at the bottom of the content area (the mascot)
     rises above the navigation instead of being cut across by it, as M3 places a floating element
     over a navigation bar. Written on the root like its twin; removed when the pill goes, so the
     floating element settles back down with the page that had the pill. `data-bottom-chrome`
     beside it says which way the band went, so the floating element can take the pill's own leg
     — the arriving page's 80ms + 320ms decelerate, or the leaving page's FastEffects. */
  const band = useRef<HTMLElement | null>(null);
  const chromeOwner = useRef<object | null>(null);
  const measuredHeight = useRef(0);
  const shownRef = useRef(shown);
  /* **The height is keyed on whether the pill belongs on this view (`onHome && !dockedOpen`), the
     attribute on the pill's visibility (`shown`).** When the docked sidebar replaces the pill on
     desktop `/`, `pillActive` is false so `--app-bottom-chrome` clears and the mascot rests at the
     bottom corner until the sidebar collapses and the pill appears. Keeping the last non-zero
     height while merely hidden under an image detail avoids restyling the whole document during
     a hero flight; `lib/bottomChrome.ts` shares the root property safely with `CartBar` and
     `SelectionBar`. */
  useLayoutEffect(() => {
    shownRef.current = shown;
    const owner = chromeOwner.current;
    if (pillActive && owner && measuredHeight.current > 0) {
      setBottomChrome(owner, measuredHeight.current, shown);
    }
  }, [pillActive, shown]);

  useLayoutEffect(() => {
    let owner = chromeOwner.current;
    if (!owner) {
      owner = {};
      chromeOwner.current = owner;
    }
    const node = band.current;
    if (!pillActive || !node) {
      measuredHeight.current = 0;
      clearBottomChrome(owner);
      return;
    }
    const write = () => {
      const height = Math.round(node.offsetHeight);
      // A hidden band measures 0: keep the last real height rather than restyling to it.
      if (height > 0) measuredHeight.current = height;
      if (measuredHeight.current > 0) setBottomChrome(owner, measuredHeight.current, shownRef.current);
    };
    write();
    const observer = new ResizeObserver(write);
    observer.observe(node);
    return () => {
      observer.disconnect();
      clearBottomChrome(owner);
    };
  }, [pillActive]);

  return (
    /* **It leaves and arrives with its page, on the page's own clock** — the route cross-fade's:
       the page being left is gone on FastEffects, the page arriving fades in on SlowEffects
       after the hand-off (`HANDOFF_MS`), and the pill takes those two legs — its 8px rise on
       the default spatial spring beside the fade. It had its own 400ms/200ms pair and so showed up over a thread still on
       screen and lingered over a thread already arriving. The same legs serve the image detail
       and the hero's return, whose page is the gallery. `z-page-chrome` keeps it under the
       drawer scrim: the host `<section>` is positioned but not a stacking context, so the pill's
       z competes directly with the shell's. A `<nav>` landmark: it is the home route's own
       navigation, and it sits outside `main`. */
    <nav
      ref={band}
      aria-label="首页导航"
      data-image-detail-chrome
      data-chrome-hidden={!shown || undefined}
      aria-hidden={!shown || undefined}
      inert={navInert || undefined}
      className="pointer-events-none absolute inset-x-0 bottom-0 z-page-chrome flex select-none items-center justify-center py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] translate-y-0 opacity-100 [transition:opacity_calc(var(--motion-base-spring-slow-effects)*var(--motion-scale-page))_var(--ease-spring-effects)_calc(var(--motion-base-handoff)*var(--motion-scale-page)),translate_calc(var(--motion-base-spring-default-spatial)*var(--motion-scale-page))_var(--ease-spring-default-spatial)_calc(var(--motion-base-handoff)*var(--motion-scale-page))] data-[chrome-hidden]:translate-y-2 data-[chrome-hidden]:opacity-0 data-[chrome-hidden]:[transition:opacity_calc(var(--motion-base-spring-fast-effects)*var(--motion-scale-page))_var(--ease-spring-effects),translate_calc(var(--motion-base-spring-fast-effects)*var(--motion-scale-page))_var(--ease-spring-effects)]"
    >
      {/* `Tabs variant="pill"`, not a hand-rolled segmented control — the primitive owns the
          ARIA roles, the keyboard contract, the sliding indicator and the elevation. What stays
          here is what is genuinely this screen's: the optimistic tab, the history model and the
          hide-while-away wrapper. */}
      <Tabs
        className="pointer-events-auto"
        label="首页分区"
        value={activeTab}
        onChange={(tab) => switchTab(tab as HomeTab)}
        variant="pill"
        tabs={[
          {
            value: 'gallery',
            label: '图库',
            icon: <MdOutlinePhotoLibrary size={ICON.control} />,
            activeIcon: <MdPhotoLibrary size={ICON.control} />,
          },
          {
            value: 'forum',
            label: '论坛',
            icon: <MdOutlineForum size={ICON.control} />,
            activeIcon: <MdForum size={ICON.control} />,
            badge: forumUnread,
          },
        ]}
      />
    </nav>
  );
}

const SCHEME_LABEL: Record<ColorScheme, string> = { light: '月之亮面', dark: '月之暗面' };

/**
 * The few facts the shell renders from the hero runtime, as one stable snapshot.
 *
 * Subscribing to the whole runtime re-rendered this component — the root of every route — on
 * every publish: the Stage arming on a press, each flight phase (`opening.flight` → `landed` →
 * `handoff`), every stage swap. None of those change anything the shell draws; they only moved
 * its render (and React's context propagation through the whole tree under it) into the very
 * tasks a flight cannot afford: the press that arms, the click that launches, the route commit
 * mid-flight. Traced at 4× CPU, the shell's share of the launching click alone was ~18ms.
 * The view below changes only when one of the shell's own inputs does, so
 * `useSyncExternalStore` bails out of every other publish.
 */
type ShellHeroView = {
  /** `gallery-idle` / `detail-idle` (including Close Frame 1 before `exposeGallery`) / moving. */
  settle: 'gallery-idle' | 'detail-idle' | 'moving';
  back: boolean;
  background: ImageHeroRuntimeState['background'];
};

let shellHeroView: ShellHeroView = { settle: 'gallery-idle', back: false, background: null };

function readShellHeroView(): ShellHeroView {
  const runtime = getImageHeroRuntime();
  /* On Close Frame 1 (`closing.flight` with `!galleryExposed`), the close-shield still holds
     the gallery covered identically to `detail-idle`: publishing the same view avoids a
     redundant synchronous `AppLayout` React commit inside the close-launch task (`popstate`,
     `keydown`, `pointerup`). Frame 2's `exposeGallery` flips `galleryExposed` to `true` and
     transitions the shell cleanly to `{ settle: 'moving', back: true }`. */
  const closeHolding = runtime.phase === 'closing.flight' && !runtime.galleryExposed;
  const settle: ShellHeroView['settle'] =
    runtime.phase === 'gallery-idle' || runtime.phase === 'detail-idle'
      ? runtime.phase
      : closeHolding
        ? 'detail-idle'
        : 'moving';
  const back = !closeHolding && runtime.direction === 'back';
  const background = runtime.background;
  if (shellHeroView.settle !== settle || shellHeroView.back !== back || shellHeroView.background !== background) {
    shellHeroView = { settle, back, background };
  }
  return shellHeroView;
}

export default function AppLayout({
  children,
  overlay,
  initialSidebarMode,
  initialScheme,
  initialPalette = DEFAULT_PALETTE,
  maintenance: initialMaintenance = false,
}: {
  children: React.ReactNode;
  overlay: React.ReactNode;
  /** The docked drawer's remembered state, from the cookie. */
  initialSidebarMode: SidebarMode;
  /** The scheme the server painted, from the cookie — the theme glyph's first render. */
  initialScheme: ColorScheme;
  /** The palette the server painted, from the cookie — keeps scheme-lock chrome aligned on hydration. */
  initialPalette?: PaletteId;
  /** Maintenance is on and this device is rendered the app as staff: the chrome says so. */
  maintenance?: boolean;
}) {
  const maintenance = useMaintenanceStatus(initialMaintenance);
  // Desktop cycles through three remembered modes; the phone always starts closed.
  // See docs/design/layout.md#navigation-geometry.
  const [dockedMode, setDockedMode] = useState(initialSidebarMode);
  const [modalOpen, setModalOpen] = useState(false);

  /* The colour scheme is not local state. It is two localStorage keys, a cookie and a class
     on `<html>`, all owned by `lib/appearance`; these hooks are a view onto that store, which
     is what keeps the app bar's glyph and /settings' dropdown from disagreeing. The server
     value is the cookie's scheme, so the glyph the server paints is the one hydration keeps. */
  const palette = usePalette(initialPalette);
  const skyLocked = palette === SKY_PALETTE;
  const schemeSetting = useSchemeSetting();
  const scheme = useScheme(initialScheme);
  const nextScheme: ColorScheme = scheme === 'dark' ? 'light' : 'dark';

  const themeButtonRef = useRef<HTMLButtonElement>(null);
  const themeIconRef = useRef<HTMLSpanElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const scrimRef = useRef<HTMLDivElement>(null);
  const chromeRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const pathname = usePathname();
  const router = useRouter();
  const liveSearchParams = useSearchParams();
  const liveSearch = liveSearchParams.toString();
  const imageDetailSegments = useSelectedLayoutSegments('imageDetail');
  const imageDetailId = pathname.match(/^\/pic\/([^/]+)$/)?.[1];
  /* The intercepted overlay is open when the slot holds its segment. Not "the slot's id equals the
     URL's": 上一张 / 下一张 rewrite the URL through the router's native path, which keeps the tree
     (and so the slot's id) where it was while `usePathname` follows. `includes`, because the slot's
     path is not the route's alone — Next leads it with a slot group of its own. */
  const isImageDetailOpen = Boolean(imageDetailId && imageDetailSegments.includes('(.)pic'));
  /* Any `/pic/:id` screen, intercepted overlay or direct navigation — `isImageDetailOpen`
     only covers the overlay, and a direct visit left the drawer's edge-swipe armed underneath
     a screen you pan and swipe on. */
  const isImageDetailRoute = Boolean(imageDetailId);
  const imageHeroRuntime = useSyncExternalStore(subscribeImageHeroRuntime, readShellHeroView, readShellHeroView);
  const { openAuth } = useAuthModal();
  const { confirm, confirmDialog } = useConfirm();
  /* A traversal reaches the list before the router publishes it: the browser is back on the
     background while React still renders the overlay (a close's own history collapse, a Back
     from a detail with no ladder). Through that one-way lag the background is simply where the
     browser already is — exact to its search, so a query page never sees a transient empty
     search and refetches itself. Only while the overlay is still what React renders: on any
     other route React and the location agree by the next commit, and reading a finished close's
     record there kept `/` as the background of the next page — 主页 highlighted and the home
     pill floating over /search (R12-018). */
  const browserLeftDetail =
    isImageDetailOpen && typeof window !== 'undefined' && !/^\/pic\/[^/]+$/.test(window.location.pathname);
  /* A close holds the gallery exactly as it was under the detail until its flight is on the
     compositor (`galleryExposed`, see `HeroController.exposeGallery`): `readShellHeroView` keeps
     `settle === 'detail-idle'` and `back === false` across Close Frame 1 so the shell skips a
     synchronous launch re-render and lifts `galleryInert` on Frame 2 under the moving picture. */
  const heroSettledOnDetail = imageHeroRuntime.settle === 'detail-idle';
  /* The gallery under an open detail is inert — **only once the detail has settled**. `inert` on
     this `<main>` restyles its whole subtree (every card; measured 1,450 elements and up to 66ms
     on a desktop, several times that on a phone), so it must not flip inside a flight's frames:
     the intercepted route commits mid-flight on an open, and a cancelled close turning back
     towards the detail used to flip it at the instant it reversed, taking the head of the
     reversed leg with it. The overlay already covers the gallery while it flies. A return
     exposes the gallery as soon as its flight is running — left inert until the route commit, a wheel or touch stream
     latched onto the non-scrollable host and stayed there after the flight landed. */
  const detailCovers = isImageDetailOpen && !imageHeroRuntime.back;
  /* And not in the commit that settles it either, but two frames later: that commit is the one
     that shows the detail, and the gallery's restyle in it held the detail's first settled frame
     back by ~50ms on a phone at 4× CPU. Nothing reaches the gallery meanwhile — the detail covers
     it and has the focus. Lifting stays immediate: a return exposes the gallery in the commit
     that starts it, as above. */
  const gallerySettledUnder = detailCovers && heroSettledOnDetail;
  const [galleryInertArmed, setGalleryInertArmed] = useState(false);
  if (!gallerySettledUnder && galleryInertArmed) setGalleryInertArmed(false);
  useEffect(() => {
    if (!gallerySettledUnder) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        frame = 0;
        setGalleryInertArmed(true);
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [gallerySettledUnder]);
  const galleryInert = gallerySettledUnder && galleryInertArmed;
  /* **Not the `inert` attribute.** Flipping `inert` on this `<main>` is a subtree style change:
     Blink recomputes every element under it (traced: 912 elements, the whole close's longest frame
     — 45–49ms of style and layout on an E5-2698 v3 / R5 240 desktop, with no script in it). The
     close lifts it under a moving picture, and the mask and corner tracks are main-thread, so the
     hitch showed. What `inert` bought is had without a restyle: the overlay already takes every
     pointer, `aria-hidden` takes the list out of the accessibility tree (no rule keys on it), and
     Tab skips the list before native focus can scroll it. The detail and chrome stay in their
     ordinary tab order in both directions (`skipCoveredTabStops`). */
  useEffect(() => {
    const main = mainRef.current;
    if (!main || !galleryInert) return;
    const guard = (event: KeyboardEvent) => skipCoveredTabStops(event, main);
    document.addEventListener('keydown', guard);
    return () => document.removeEventListener('keydown', guard);
  }, [galleryInert]);
  /* The off-screen cards sit out the `inert` restyles while a detail covers the gallery, and are
     given back once a return has settled (`lib/galleryCover.ts`). Imperative, on `<main>`, so no
     card re-renders for it. */
  const gallerySettle = imageHeroRuntime.settle;
  useEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    if (detailCovers) {
      coverGallery(main);
      return;
    }
    if (gallerySettle !== 'gallery-idle') return;
    return uncoverGallery(main);
  }, [detailCovers, gallerySettle]);
  // An intercepted detail also opens without a hero flight (reduced/off motion,
  // or an unavailable source bitmap). Keep that route's real background too:
  // guessing '/' changes the content key and remounts a multi-page favourites
  // list or clears a search query beneath the overlay.
  const [lastPageLocation, setLastPageLocation] = useState({ pathname, search: liveSearch });
  if (
    !isImageDetailOpen &&
    !imageHeroRuntime.background &&
    (lastPageLocation.pathname !== pathname || lastPageLocation.search !== liveSearch)
  ) {
    setLastPageLocation({ pathname, search: liveSearch });
  }
  /* A navigation away from an open detail — a drawer row, a link inside it — commits before the
     engine hears of it, so for that one commit the engine's record still names the list the
     detail covered. Read as the background, it kept the page underneath on the list's key: the
     destination mounted under it and then again under its own, and the route cross-fade
     compared the list with itself. With no detail open, a record whose page is not the one
     being rendered is already stale. (A close lands on its record's own page, so it keeps it.) */
  const recordedBackground =
    imageHeroRuntime.background && (isImageDetailOpen || imageHeroRuntime.background.pathname === pathname)
      ? imageHeroRuntime.background
      : null;
  const imageHeroBackground =
    recordedBackground ??
    (browserLeftDetail ? { pathname: window.location.pathname, search: window.location.search } : null) ??
    (isImageDetailOpen ? (readDetailBackground(pathname) ?? lastPageLocation) : null);
  const backgroundPathname = imageHeroBackground?.pathname ?? pathname;
  const frozenBackgroundSearch = imageHeroBackground?.search ?? null;
  /* **Frozen only once it differs from the live URL.** A picture's open records its background
     in the tap — the page it is leaving, so the same search the live URL still has. Handing that
     to the provider changed its context from `null` to an equal string in the commit that starts
     the flight, and React walked the whole shell for consumers (`propagateContextChanges`,
     ~6ms of a 4×-throttled tap, profiled) to re-render the same params. Equal searches read the
     same either way; the freeze takes over in the route's own commit, when the URL moves. */
  const providedBackgroundSearch =
    frozenBackgroundSearch !== null && frozenBackgroundSearch.replace(/^\?/, '') === liveSearch
      ? null
      : frozenBackgroundSearch;
  useLayoutEffect(() => {
    // The browser URL may still be the source during render; Next writes it during commit.
    // The helper checks the committed pathname, so do not gate on the render-time URL here.
    if (isImageDetailOpen && frozenBackgroundSearch !== null) {
      rememberDetailBackground(pathname, {
        pathname: backgroundPathname,
        search: frozenBackgroundSearch,
      });
    }
  }, [isImageDetailOpen, pathname, backgroundPathname, frozenBackgroundSearch]);
  const onHome = backgroundPathname === '/';
  /* The hero owns the same pixels during a flight, so the route cross-fade stands down while
     one is in progress. Two moments are its own: an idle gallery, and an idle detail being
     left for another page — the commit in which the overlay goes (`isImageDetailOpen` false)
     while the engine still reports the detail. There the snapshot is the *detail*, not the
     list under it (`captureRouteSnapshot`), carried at its own inner scroll offset
     (`lib/pageSnapshot.ts`), and it leaves on a plain fade: a drawer row or a link inside the
     picture used to cut straight to the next page. A close never gets here — it lands on its
     record's own page, so the background does not change. */
  const crossFadeEnabled =
    (imageHeroRuntime.settle === 'gallery-idle' && !imageHeroRuntime.background && !isImageDetailOpen) ||
    (imageHeroRuntime.settle === 'detail-idle' && !isImageDetailOpen);

  useEffect(() => {
    initializeImageHeroHistory({
      push: (href) => router.push(href, { scroll: false }),
      replace: (href) => router.replace(href, { scroll: false }),
      prefetch: (href) => router.prefetch(href),
    });
    setRoutePayloadPrefetch((href) => router.prefetch(href, { kind: FULL_PREFETCH }));
    return () => setRoutePayloadPrefetch(null);
  }, [router]);

  // The Stage only subscribes to Hero state; router commits must not suspend its flight.
  useEffect(() => {
    observeImageHeroClientNavigation(`${pathname}${liveSearch ? `?${liveSearch}` : ''}`);
  }, [pathname, liveSearch]);

  const getRevealOrigin = useCallback(() => {
    // The icon, not the button's box: the wipe grows out of the glyph, and the button
    // may gain padding or a label — its box is also larger than its paint under
    // `touch-size` on a touch device.
    const element = themeIconRef.current ?? themeButtonRef.current;
    if (!element) return undefined;
    const rect = element.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return undefined;
    return {
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
    };
  }, []);

  /* Restore the docked drawer's remembered state after mount — `localStorage` is the
     authority, the cookie the server's copy. Only from `md`, where there is a docked drawer
     to restore. queueMicrotask keeps setState out of the effect's synchronous body while
     still running before the next paint. */
  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled || !window.matchMedia(MEDIA.md).matches) return;
      let saved: string | null = null;
      try {
        saved = localStorage.getItem(LS_KEYS.sidebarCollapsed);
      } catch {
        return;
      }
      if (saved !== null) setDockedMode(parseSidebarMode(saved));
    });
    return () => {
      cancelled = true;
    };
  }, []);

  /* While following the system, an OS-level scheme flip re-runs the wipe — the one theme
     change reachable with no user input, which is why `circularReveal` checks whether a Hero
     flight or pull drag is in progress before freezing rendering. Suspended while 天空 owns
     the scheme. */
  useEffect(() => {
    if (schemeSetting !== 'system' || skyLocked) return;
    const mediaQuery = window.matchMedia(MEDIA.dark);
    const handler = () => changeScheme('system', getRevealOrigin());
    mediaQuery.addEventListener('change', handler);
    return () => mediaQuery.removeEventListener('change', handler);
  }, [schemeSetting, skyLocked, getRevealOrigin]);

  /* While 天空 is active, follow the local clock across hour boundaries and catch up on
     tab return after sleep. */
  useEffect(() => {
    if (!skyLocked) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const syncNow = (animate: boolean) => {
      const live = skyPhaseAt().id;
      if (currentSkyPhase() !== live) {
        if (animate && document.visibilityState === 'visible') {
          changeSkyPhase(live, getRevealOrigin());
        } else {
          commitSkyPhase(live);
        }
      } else {
        syncSkyPhaseCookies();
      }
    };
    const arm = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        syncNow(true);
        arm();
      }, msUntilNextSkyPhase());
    };
    const onReturn = () => {
      if (document.visibilityState === 'hidden') return;
      syncNow(false);
      arm();
    };
    syncNow(false);
    arm();
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('focus', onReturn);
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('focus', onReturn);
    };
  }, [skyLocked, getRevealOrigin]);

  /* The same for the motion tier, the other `system`-resolved preference: without it,
     turning on the OS's reduce-motion setting changed nothing until a reload (the store
     listener bumps a version, but the *attribute* the CSS keys on was never rewritten).
     A separate watcher because a tier change has nothing to animate by definition. */
  useEffect(() => {
    const mediaQuery = window.matchMedia(MEDIA.reducedMotion);
    mediaQuery.addEventListener('change', refreshSystemMotion);
    return () => mediaQuery.removeEventListener('change', refreshSystemMotion);
  }, []);

  /* A custom palette whose seed cookie did not reach this request is put back from storage
     (see `recoverCustomPalette`); nothing happens, and nothing loads, otherwise. */
  useEffect(() => recoverCustomPalette(), []);

  /* Kick `ensureRoutePolicy` from the shell so any fallback fetch overlaps the first render. */
  useEffect(() => {
    void ensureRoutePolicy();
  }, []);

  /* Coming back to the tab after a while, and coming back online, re-read whatever is on screen —
     underneath it, with no loading state and nothing removed. See `bindResourceRefresh`. */
  useEffect(() => bindResourceRefresh(), []);

  /* The animation engine, after the page is on screen: both are needed at the *first
   * interaction*, which is at minimum a user gesture away, so neither belongs in the
   * document. `runWhenIdle` avoids competing with hydration; each has a documented
   * no-animation fallback if somebody beats it. */
  useEffect(
    () =>
      runWhenIdle(() => {
        warmMotion();
        warmRouteCrossFade();
      }),
    [],
  );

  /* **`--app-chrome-bottom`**: the viewport y of the chrome's bottom edge — the dev banner,
     the app bar, the offline banner and the top safe-area inset — which toasts hang below.
     The CSS default is right for the server's first paint; this keeps it exact and live (a
     dismissed banner, the offline row opening, a rotation changing the inset all resize the
     chrome). */
  useLayoutEffect(() => {
    const chrome = chromeRef.current;
    if (!chrome) return;
    const root = document.documentElement;
    /* Only a changed value is written: an inherited custom property on <html> restyles the
       whole document on every write (see `--app-bottom-chrome`). */
    let written = '';
    const write = () => {
      const value = `${chrome.getBoundingClientRect().bottom}px`;
      if (value === written) return;
      written = value;
      root.style.setProperty('--app-chrome-bottom', value);
    };
    write();
    const observer = new ResizeObserver(write);
    observer.observe(chrome);
    return () => {
      observer.disconnect();
      root.style.removeProperty('--app-chrome-bottom');
    };
  }, []);

  /* The theme control shows the scheme on screen and toggles the other one — light ↔ dark,
     relative to what is visible. 跟随系统 lives in /settings: here it made a three-way
     cycle over a two-way picture, where one press in three changed only the glyph. */
  const toggleScheme = () => {
    if (skyLocked) return;
    changeScheme(nextScheme, getRevealOrigin());
  };

  const { user: storedUser, token } = useSession();
  const storedSession = storedUser as unknown as UserInfo | null;
  const [sessionEpoch, setSessionEpoch] = useState(0);
  useStaleStaffHintCleanup();

  /* Clear account-owned state before the next render, for manual logout, a 401,
     and a change in another tab alike. Initial hydration adopts the current token
     without remounting the public SSR content or discarding the login's warm read. */
  useEffect(() => {
    let previous = readToken();
    const changed = () => {
      const current = readUserInfo();
      const next = current?.token ?? null;
      if (previous !== next && previous !== null) {
        clearAllResources();
        clearScreenState();
        clearAllTabScroll();
        setSessionEpoch((epoch) => epoch + 1);
      }
      previous = next;
      mirrorDerpiApiKey(current?.derpiApiKey);
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === LS_KEYS.userInfo) changed();
    };
    window.addEventListener('user_info_updated', changed);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('user_info_updated', changed);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  /* Two shell reads through `lib/resource.ts`, keyed on the token string, deduplicated by
     the resource, refreshed on their own TTLs (5min session / 1min badge). Never key these
     on an object identity: the earlier pathname/object-keyed pair re-read the session on
     every navigation and twice per run.
     The badge also **polls every 60s while the tab is visible** (decision 13): a
     message arriving while the user reads a thread must reach the bell without a
     navigation. `refetchInterval` skips hidden and offline ticks and reads once on return. */
  const session = useResource(sessionUser, token ? { token } : SKIP);
  const unread = useResource(unreadCounts, token ? { token } : SKIP, { refetchInterval: 60_000 });

  /* `/messages` marking a tab read moves this badge with no event and no second request: it
     force-reads the same resource entry, and this component is subscribed to it. */
  const totalUnread = token ? (unread.data?.total ?? 0) : 0;
  const messagesLabel = totalUnread > 0 ? `消息（${totalUnread} 条未读）` : '消息';
  const {
    anchorRef: messagesAnchorRef,
    anchorProps: messagesAnchorProps,
    tooltip: messagesTooltip,
  } = useTooltip(messagesLabel);
  /* 论坛's own badge: posts created since the last forum read receipt (`ForumPane` sends it). */
  const forumUnread = token ? (unread.data?.forum ?? 0) : 0;

  /* Fold the server's answer back into storage. Separate from the read because it is a
     *write*: `mergeSessionUser` keeps the three client-held fields the server does not return
     (`token`, `csrfToken`, `derpiApiKey`) and hands the rest over. Guarded on the serialised
     result so a cache hit does not set an identical object and re-render the whole shell. */
  useEffect(() => {
    const result = session.data;
    if (!result) return;
    /* Storage read rather than `storedSession`, so this effect does not depend on the
       state it sets — with it in the dependency list the guard below is all that
       stands between this and a loop. */
    const stored = readUserInfo();
    if (!stored || stored.token !== token) return;

    if (result.kind === 'unauthorized') {
      clearUserInfo(stored.token);
      return;
    }

    updateUserInfo(stored.token, mergeSessionUser(stored, result.user));
  }, [session.data, token]);

  const userInfo = storedSession;

  // Below `md` the drawer overlays the content; at and above it is docked, and the swipe
  // gesture and close-on-navigate both switch off.
  const isOverlayDrawer = !useMediaQuery(MEDIA.md, true);
  useSidebarResize(sidebarRef, mainRef, dockedMode, isOverlayDrawer);

  /* The phone's drawer does not survive leaving phone territory (widening past `md` docks it),
     nor a route change, however that change was started. Adjusted during render: an effect
     would paint one frame of the old state first. */
  const [drawerRoute, setDrawerRoute] = useState(pathname);
  if (modalOpen && (!isOverlayDrawer || drawerRoute !== pathname)) setModalOpen(false);
  if (drawerRoute !== pathname) setDrawerRoute(pathname);

  const modalDrawerOpen = isOverlayDrawer && modalOpen;
  const dockedVisible = dockedMode !== 'hidden';
  const compactSidebar = !isOverlayDrawer && dockedMode === 'icons';
  const drawerVisible = isOverlayDrawer ? modalOpen : dockedVisible;
  const sidebarAction = isOverlayDrawer
    ? modalOpen
      ? '收起侧边栏'
      : '展开侧边栏'
    : dockedMode === 'expanded'
      ? '侧边栏仅显示图标'
      : dockedMode === 'icons'
        ? '收起侧边栏'
        : '展开侧边栏';
  const accountTooltipLabel = compactSidebar ? (userInfo ? userInfo.username : '点击登录') : undefined;

  /* Persisted outside the state updater (an updater runs twice under StrictMode and must be
     pure) and only for the docked drawer: a phone's open drawer is not a desktop preference. */
  const toggleSidebar = () => {
    if (isOverlayDrawer) {
      setModalOpen((open) => !open);
      return;
    }
    const next: SidebarMode = dockedMode === 'expanded' ? 'icons' : dockedMode === 'icons' ? 'hidden' : 'expanded';
    setDockedMode(next);
    persistDockedMode(next);
  };

  const closeModalDrawer = useCallback(() => setModalOpen(false), []);
  const handleMobileNavigation = useCallback(() => {
    if (isOverlayDrawer) setModalOpen(false);
  }, [isOverlayDrawer]);

  useScrollLock(modalDrawerOpen);
  /* `history`: Back closes the open drawer first, like every other modal surface (owner
     decision 1) — the layer holds one same-URL entry while it is up. */
  useOverlayLayer(modalDrawerOpen, sidebarRef, { onClose: closeModalDrawer, history: true });

  /* **Navigate first, sign out on arrival.** Signing out on the gated page re-rendered it
     signed out, which asked for a sign-in — two dialogs on the way out, the second still open
     over `/`. The session is cleared once the navigation has landed (or at once, on `/`). */
  const pendingLogout = useRef<{ token: string; from: string } | null>(null);
  useEffect(() => {
    const pending = pendingLogout.current;
    if (!pending || pending.from === pathname) return;
    pendingLogout.current = null;
    clearUserInfo(pending.token);
  }, [pathname]);

  const handleLogoutClick = async () => {
    if (!token) return;
    const confirmed = await confirm({
      title: '确认登出',
      message: '确定要登出当前账号吗？',
      tone: 'filled',
    });
    if (!confirmed) return;
    if (pathname === '/') {
      clearUserInfo(token);
      return;
    }
    pendingLogout.current = { token, from: pathname };
    router.push('/', { scroll: false });
  };
  const logoutClickRef = useRef(handleLogoutClick);
  useLayoutEffect(() => {
    logoutClickRef.current = handleLogoutClick;
  });
  const handleSidebarLogout = useCallback(() => {
    void logoutClickRef.current();
  }, []);

  /* **Focus has somewhere to land after a route change.** A link inside the page unmounts with
     it, which left focus on `<body>`: the next Tab started wherever the removed link had been
     (the first team card, halfway down /about) with nothing announced. When focus is lost —
     and only then, so a drawer row keeps its own — it moves to the incoming page's heading, or
     to `main` while the page has none yet. Never while the hero owns the screen (the detail
     places its own focus) or while a modal layer does.

     **Back to a list lands on what was opened from it.** A list marks the card or row of the page
     the reader has just left (`data-return-focus`: a folder card, `lib/folderTransit.ts`; a forum
     or profile post/comment row, `lib/forumTransition.ts`) — only for a moment after leaving it — and the landing
     takes that before the heading, as closing a picture returns the focus to its card. It is a
     control, so it is focused as itself (a keyboard sees its ring), never scrolled to: the
     restored offset owns the position, and a card it left off screen is still where the reader
     was. While the route's container transform still hides it (`visibility`, for its run) the
     landing waits for it rather than take the heading a frame before it shows.

     A focus resting on the scroller itself counts as lost too: that is where an earlier landing
     put it when the page had no heading yet (a folder page still reading its pictures), and it
     belongs to no page — left there, the next route change found focus "somewhere" and moved
     nothing. */
  const focusedRouteRef = useRef({ pathname, overlay: isImageDetailOpen, backgroundPathname });
  useEffect(() => {
    /* Only a client navigation, never the document's own load: a pathname this effect has
       already seen is the cold load — whose page may still be hydrating, and whose nodes are
       React's to reconcile — or StrictMode's development re-run of the same effect (which is
       how a first-run flag failed: the re-run found the flag spent and wrote attributes onto a
       heading that had not hydrated). After a client navigation the incoming page is a client
       render, so nothing in it is waiting to hydrate. */
    const previous = focusedRouteRef.current;
    if (previous.pathname === pathname) {
      focusedRouteRef.current = { pathname, overlay: isImageDetailOpen, backgroundPathname };
      return;
    }
    focusedRouteRef.current = { pathname, overlay: isImageDetailOpen, backgroundPathname };
    /* Intercepted detail overlays enter and return focus through `useOverlayLayer` (and
       `focusRevealedCard` after cross-page steps) without replacing the background route.
       Only run page-landing focus when the underlying page itself changed (normal navigations,
       hard-loaded `/pic/[id]` pages, or leaving an overlay for a different destination). */
    if (isImageDetailOpen || (previous.overlay && pathname === previous.backgroundPathname)) return;
    /* Frame by frame until the heading takes focus: the route fade holds the incoming page
       hidden for its first beat, and focusing it there did nothing at all. Each attempt
       re-asks whether focus is still lost, so a click in the meantime wins. Past the bound the
       scroller itself takes it, which is always visible. */
    const started = performance.now();
    const giveUpAt = started + LANDING_WAIT_MS;
    let frame = 0;
    const land = () => {
      const main = mainRef.current;
      const active = document.activeElement;
      const lost = !active || active === document.body || !active.isConnected || active === main;
      if (!lost || !main || heroOwnsScreen() || hasModalLayer()) return;
      const back = main.querySelector<HTMLElement>('[data-page-content] [data-return-focus]');
      if (back) {
        back.focus({ preventScroll: true });
        if (document.activeElement === back) {
          back.removeAttribute('data-return-focus');
          return;
        }
        if (getComputedStyle(back).visibility === 'hidden' && performance.now() < started + RETURN_WAIT_MS) {
          frame = requestAnimationFrame(land);
          return;
        }
      }
      const pageContent = main.querySelector<HTMLElement>('[data-page-content]');
      const heading = findHashAnchor(pageContent) ?? pageContent?.querySelector<HTMLElement>('h1') ?? null;
      if (focusLanding(heading ?? main)) return;
      if (performance.now() < giveUpAt) frame = requestAnimationFrame(land);
      else if (heading) focusLanding(main);
    };
    frame = requestAnimationFrame(land);
    return () => cancelAnimationFrame(frame);
  }, [pathname, isImageDetailOpen, backgroundPathname]);

  const skipToMain = (event: ReactMouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    /* An image detail over a list is the main content while it is up; the list under it is
       inert, and a landing there would silently fail. */
    const detail = document.querySelector<HTMLElement>('[data-image-detail-overlay]');
    if (isImageDetailOpen && detail) {
      focusLanding(detail);
      return;
    }
    const main = mainRef.current;
    if (!main) return;
    const heading = main.querySelector<HTMLElement>('[data-page-content] h1');
    focusLanding(heading ?? main);
  };

  /* The chrome — both banners and the app bar — is covered by the phone's modal drawer and
     its scrim, and taken out of the tab order with it. **An image detail does not cover it.**
     The overlay fills the content area only, so the app bar and a docked drawer stay live beside
     it, exactly as they are on the detail's own page; making them inert as well left chrome on
     screen that no click reached (the list under the overlay is what goes inert —
     `galleryInert`). */
  const chromeInert = modalDrawerOpen;
  /* The drawer row — and the wordmark — of the very page an image detail covers means 返回, as
     re-selecting the current destination does in a native navigation bar. A close already on its
     way home has answered the press. */
  const reselectCovered = useCallback(
    () => getImageHeroRuntime().direction === 'back' || requestImageDetailClose(),
    [],
  );
  const isImageDetailOpenRef = useRef(isImageDetailOpen);
  useLayoutEffect(() => {
    isImageDetailOpenRef.current = isImageDetailOpen;
  }, [isImageDetailOpen]);
  /* Stable identity across Hero open/close so `memo(SidebarNav)` skips mid-flight re-renders;
     reads `isImageDetailOpenRef.current` on click to match `isImageDetailOpen ? reselectCovered : undefined`. */
  const handleSidebarReselect = useCallback(
    () => isImageDetailOpenRef.current && (getImageHeroRuntime().direction === 'back' || requestImageDetailClose()),
    [],
  );
  const coveredHomeGallery =
    isImageDetailOpen && onHome && new URLSearchParams(frozenBackgroundSearch ?? '').get('tab') !== 'forum';

  return (
    <BackgroundLocationProvider frozenSearch={providedBackgroundSearch}>
      {/* `data-app-root`: while a modal surface portalled outside the shell is up, this is
          made `inert` (`lib/overlay.ts`); toasts, dialogs and live regions live outside it.
          The phone's drawer is a modal layer *inside* it, so it inerts its siblings here
          instead. */}
      <div data-app-root className="h-full flex flex-col overflow-hidden">
        {/* The first tab stop. Visually hidden until it takes focus; moves focus to the page's
            heading rather than following a fragment, which would add a history entry. */}
        <ButtonLink
          href="#app-main"
          onClick={skipToMain}
          prefetch={false}
          variant="surface"
          className="sr-only focus-visible:not-sr-only focus-visible:fixed focus-visible:top-[calc(env(safe-area-inset-top)+0.75rem)] focus-visible:left-[max(1rem,env(safe-area-inset-left))] focus-visible:z-skip-link"
        >
          跳到主要内容
        </ButtonLink>

        {/* The chrome band. Everything in it counts towards `--app-chrome-bottom`; the band,
            not each row, takes the app-bar layer. */}
        <div ref={chromeRef} className="relative z-app-bar flex shrink-0 flex-col">
          <DevBanner inert={chromeInert} />
          {/* **64dp brand app bar** (`AppBarSmallTokens.ContainerHeight`) on `primary` /
              `on-primary-variant` with local `--touch-floor: 48px` so app-bar controls hold
              48dp across densities. */}
          <header
            data-app-bar
            inert={chromeInert || undefined}
            className="relative box-content flex h-16 shrink-0 select-none items-center bg-primary text-on-primary-variant [--touch-floor:48px] pt-[env(safe-area-inset-top)] pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] sm:pl-[max(6.5rem,env(safe-area-inset-left))] sm:pr-[max(6.5rem,env(safe-area-inset-right))]"
          >
            <span
              aria-hidden="true"
              className="christmas-only christmas-bar-filigree pointer-events-none absolute inset-0 overflow-hidden"
            />
            <NewYearFireworks />
            <NewYearFirecrackers />
            <IconButton
              variant="on-primary"
              size="md"
              onClick={toggleSidebar}
              aria-label={sidebarAction}
              aria-expanded={drawerVisible}
              aria-controls="app-sidebar"
              className="mr-1 touch-size sm:mr-3"
              icon={<MenuGlyph />}
            />
            <Link
              scroll={false}
              href="/"
              /* The wordmark is the 主页 row's twin: over the gallery an image detail covers, it
                 closes the detail rather than pushing the gallery again. */
              onClick={(event) => {
                if (coveredHomeGallery && reselectCovered()) event.preventDefault();
              }}
              aria-label="PicPony 首页"
              className="christmas-wordmark-link relative mr-2 flex shrink-0 touch-size items-center rounded-md focus-visible:outline-hidden focus-visible:ring-2 focus-ring-on-primary"
            >
              <span className="christmas-wordmark-group relative isolate inline-flex items-center">
                <Logo className="h-auto w-20 max-[359px]:w-16 sm:w-25" keyline />
                {/* Flat Material 3 three-shape Santa hat with clean negative-space seams (no gloss/shadow). */}
                <svg
                  aria-hidden="true"
                  viewBox="0 0 28 22"
                  fill="none"
                  className="christmas-only christmas-logo-hat pointer-events-none absolute -top-[20%] -left-[0.5%] h-auto w-[23.5%] overflow-visible"
                >
                  <path
                    className="christmas-logo-hat-crown"
                    d="M21.0 13.9 C20.3 7.1 16.7 2.8 11.6 2.8 C8.3 2.8 6.0 5.3 4.9 8.7 C6.5 8.1 8.2 8.2 9.5 9.4 C8.8 10.9 8.3 12.4 8.0 13.9 Q14.5 12.4 21.0 13.9 Z"
                  />
                  <path
                    className="christmas-logo-hat-brim"
                    d="M6.4 17.0 Q14.4 15.2 22.4 17.0"
                    strokeWidth={3.4}
                    strokeLinecap="round"
                  />
                  <circle className="christmas-logo-hat-pom" cx={3.8} cy={11.3} r={2.1} />
                </svg>
                <svg
                  aria-hidden="true"
                  viewBox="0 0 16 16"
                  fill="currentColor"
                  className="christmas-only christmas-wordmark-star pointer-events-none absolute -top-[6%] -right-[8.5%] h-auto w-[12.5%] overflow-visible"
                >
                  <path d="M8 0.6 Q9.15 6.85 15.4 8 Q9.15 9.15 8 15.4 Q6.85 9.15 0.6 8 Q6.85 6.85 8 0.6 Z" />
                </svg>
              </span>
            </Link>
            <IconButton
              ref={themeButtonRef}
              variant="on-primary"
              size="md"
              disabled={skyLocked}
              onClick={skyLocked ? undefined : toggleScheme}
              /* States the scheme on screen and the one a press gives — the tooltip follows
                 from the label. Disabled under 天空, where the time of day owns light/dark. */
              aria-label={
                skyLocked
                  ? '天空配色下已禁用深浅切换，随时间自动变化'
                  : `${SCHEME_LABEL[scheme]}，切换为${SCHEME_LABEL[nextScheme]}`
              }
              className="ml-1 touch-size"
              icon={
                /* The glyph shows the scheme you are *in*, not the one you would switch
                   to — matching the label beside it. It morphs between the two, so the
                   span only has to stay the box the theme wipe grows out of. */
                <span ref={themeIconRef} className="block">
                  <SchemeGlyph scheme={scheme} size={ICON.standard} />
                </span>
              }
            />
            <div className="flex-1" />
            {/* The fallback reserves the control's own box, moving with it — including
                through `touch-size` — so the bar does not jump by 8px on mount on a
                touch device. */}
            <Suspense fallback={<div className="h-10 w-10 touch-size" aria-hidden="true" />}>
              <SearchBar />
            </Suspense>
            {/* The count stays outside the anchor's ripple and hugs the bell's shoulder. */}
            <span className="relative ml-1 flex shrink-0">
              <Link
                ref={(node) => {
                  messagesAnchorRef.current = node;
                }}
                {...messagesAnchorProps}
                scroll={false}
                href="/messages"
                aria-label={messagesLabel}
                data-ripple="inner"
                className={cn(iconButtonClasses({ variant: 'on-primary', size: 'md' }), 'touch-size')}
              >
                <span data-ripple-host="" aria-hidden="true" />
                <BellGlyph aria-hidden="true" />
              </Link>
              <span className="pointer-events-none absolute top-1.5 right-1.5">
                <CountBadge count={totalUnread} />
              </span>
              {messagesTooltip}
            </span>
          </header>
          <BannerAnnouncementBar inert={chromeInert} />
          {maintenance && <MaintenanceNotice inert={chromeInert} />}
          <OfflineBanner inert={chromeInert} />
        </div>

        {/* The phone's modal drawer and its scrim clear the chrome band (M3's modal drawer
            covers the window and dims everything else, the app bar and banners included — a
            bright app bar above an open drawer looked live and was not). Both are fixed and
            take their own layers above the band's. The scrim is not a component fading in
            place — it is the other half of the drawer moving — so it shares whatever clock
            the panel is on, including the asymmetry. */}
        <div
          ref={scrimRef}
          data-motion-spring="overlay"
          className={cn(
            'fixed inset-0 z-drawer-scrim bg-scrim-veil transition-opacity md:hidden',
            /* A scrim only fades, so it takes the panel's *effects* spring both ways: on the
               panel's spatial clock its opacity would be clipped at 1 through the overshoot. */
            modalOpen ? 'spring-default-effects opacity-100' : 'spring-default-effects pointer-events-none opacity-0',
          )}
          onClick={closeModalDrawer}
          aria-hidden="true"
        />

        <div className="relative flex flex-1 overflow-hidden bg-surface-container-low">
          <aside
            ref={sidebarRef}
            data-motion-spring="overlay"
            data-sidebar-mode={dockedMode}
            id="app-sidebar"
            role={modalDrawerOpen ? 'dialog' : undefined}
            aria-modal={modalDrawerOpen || undefined}
            aria-label="侧边栏"
            tabIndex={-1}
            /* Hidden from assistive tech while closed, so the nav links inside are not
               reachable by Tab from behind the scrim. */
            aria-hidden={!drawerVisible ? 'true' : undefined}
            inert={!drawerVisible || undefined}
            /* **288dp, a deliberate divergence** from M3's 360dp navigation drawer: docked from
               `md` up, its width comes out of the content area — on an image gallery those
               72px are a column of thumbnails. The icon rail is 80dp.
               On a phone it is the **modal** drawer: full height above the chrome, the
               trailing corners rounded, level-1 elevation (`ModalDrawerElevation`), and never
               wider than the window less 56dp, so a 320px phone keeps a band of scrim to tap.
               Closed, it sits a little past its own width so its shadow is off screen too.

               Docked width, slide and negative margin share the layout spring. The hidden
               state retains the rail's width and moves it left by that same fixed distance,
               so opening directly into the full drawer follows the page without reversing.

               **Modal (phone): `ModalNavigationDrawer`'s pair, as `Sheet` and `SidePanel` run** —
               open = `surface-enter` (DefaultSpatial, `openMotion`; its overshoot lands on the
               left edge skirt), close = FastEffects (`closeMotion`, critically damped, so a
               panel leaving never overshoots back into view). **Docked: the layout spring** (`drawer-dock`): docked, the motion is not the
               panel but the page beside it becoming wider or narrower — bounds following a
               layout change, one clock the same both ways, never overshooting. Page content
               reflows once, then visible cards move between their old and new bounds on the
               same clock, without reflowing the gallery each frame.
               Applied per branch and per breakpoint, because a transition is governed by the
               *after-change* style — the class the element is gaining is the one whose timing
               runs, and the phone's state and the docked state move independently. */
            className={cn(
              'app-sidebar flex flex-col overflow-hidden bg-surface-container-low transition-[width,margin-right,translate]',
              'fixed inset-y-0 left-0 z-drawer w-[min(18rem,calc(100vw-3.5rem))] rounded-r-lg edge-skirt-l',
              'md:relative md:inset-auto md:z-auto md:h-full md:shrink-0 md:rounded-none md:shadow-none',
              modalOpen ? 'surface-enter translate-x-0' : 'spring-fast-effects -translate-x-[calc(100%+0.5rem)]',
              /* Docked, one curve both ways (`drawer-dock`): the margin is the content area's
                 width, and a page that widens on one curve and narrows on another reads as two
                 different motions. */
              'md:drawer-dock',
              dockedMode === 'expanded'
                ? 'md:w-72 md:translate-x-0 md:mr-0'
                : dockedMode === 'icons'
                  ? 'md:w-20 md:translate-x-0 md:mr-0'
                  : 'md:w-20 md:-translate-x-20 md:-mr-20',
            )}
          >
            {/* `w-full`, not a second width declaration. Floating pseudo-scrollbar takes zero
                layout width; `overscroll-y-contain` keeps the end of the list from chaining into
                the page behind the scrim. The top inset is the modal drawer's own (it covers the
                status bar area); docked, the chrome above has already paid it. */}
            <ScrollArea
              axis="y"
              autoHideSuspend={false}
              defer
              className="os-slot-drawer flex min-h-0 w-full flex-1"
              viewportClassName="popover-scrollbar flex min-h-0 w-full flex-1 flex-col overflow-y-auto overscroll-y-contain pt-[env(safe-area-inset-top)] pl-[env(safe-area-inset-left)] pb-[max(0.75rem,env(safe-area-inset-bottom))] md:pt-0"
            >
              <div className="p-3 pb-0">
                <OptionalTooltip label={accountTooltipLabel}>
                  {({ anchorRef: accountRef, anchorProps: accountTooltipProps }) =>
                    userInfo ? (
                      <Link
                        ref={accountRef as React.Ref<HTMLAnchorElement>}
                        {...accountTooltipProps}
                        scroll={false}
                        href={`/user/${userInfo.id}`}
                        onClick={handleMobileNavigation}
                        data-ripple
                        /* A two-line list item (avatar, name, supporting line), so the geometry
                           comes from `ListTokens` rather than the drawer's item — 16dp corner,
                           16dp leading, 40dp avatar, 12dp between. It is the drawer's *header*,
                           not a nav row: a pill is the shape the rows below use to mean "you are
                           here". The avatar starts on the same 28dp leading column as every nav
                           icon (12dp nav inset + 16dp item inset), which is the part that has to
                           agree. **64dp at every density, with `ListTokens`' own 40dp avatar.** */
                        aria-label={compactSidebar ? userInfo.username : undefined}
                        className="sidebar-account state-layer flex h-16 w-full items-center gap-3 rounded-lg px-4 focus-visible:outline-hidden focus-visible:ring-2 focus-ring"
                      >
                        <Avatar src={userInfo.avatar} name={userInfo.username} size={40} />
                        <div className="sidebar-label min-w-0 flex-1">
                          {/* `title-s` (14px, weight 500), the same size as the links below it,
                              so the drawer reads as one column. */}
                          <p className="text-title-s text-on-surface truncate">{userInfo.username}</p>
                          <div className="mt-0.5 flex items-center gap-1.5">
                            <Badge tone="primary" size="sm">
                              Lv.{userInfo.level ?? '?'}
                            </Badge>
                          </div>
                        </div>
                      </Link>
                    ) : (
                      <button
                        ref={accountRef as React.Ref<HTMLButtonElement>}
                        {...accountTooltipProps}
                        type="button"
                        onClick={() => {
                          openAuth('login');
                          handleMobileNavigation();
                        }}
                        data-ripple
                        aria-label={compactSidebar ? '点击登录' : undefined}
                        className="sidebar-account state-layer group flex h-16 w-full cursor-pointer items-center gap-3 rounded-lg px-4 text-left focus-visible:outline-hidden focus-visible:ring-2 focus-ring"
                      >
                        <Avatar size={40} />
                        <span className="sidebar-label min-w-0 flex-1">
                          <span className="text-title-s text-on-surface block truncate">未登录</span>
                          <span className="text-body-s text-on-surface-variant block truncate">点击登录</span>
                        </span>
                      </button>
                    )
                  }
                </OptionalTooltip>
              </div>
              {/* Always drawn, signed in or out: the division it marks is structural — above
                  it is who you are, below it is where you can go. `shrink-0`, or this 1px flex
                  item absorbs the column's whole overflow and collapses to nothing. On the
                  drawer's 28dp content column, like the rule inside the nav: 12dp nav inset +
                  16dp — one kind of line, one geometry. */}
              <div className="sidebar-divider bg-outline-variant mx-7 my-2 h-px shrink-0" />
              <SidebarNav
                compact={compactSidebar}
                expanded={isOverlayDrawer || dockedMode === 'expanded'}
                user={userInfo}
                backgroundPathname={backgroundPathname}
                unread={totalUnread}
                forumUnread={forumUnread}
                onNavigate={handleMobileNavigation}
                onLogout={handleSidebarLogout}
                onReselect={handleSidebarReselect}
              />
            </ScrollArea>
          </aside>
          {/* Clip the hidden home bar's 8dp translation without making the outer frame
              scrollable. Native focus and anchor jumps must only move the inner scroller. */}
          <section
            data-image-detail-host
            data-home-bar={onHome || undefined}
            inert={modalDrawerOpen || undefined}
            className={cn(
              'relative flex min-h-0 min-w-0 flex-1 flex-col overflow-clip bg-surface pr-[env(safe-area-inset-right)] sm:m-3 sm:rounded-md',
              /* The left inset is the drawer's while it is docked open beside the content. */
              (isOverlayDrawer || !dockedVisible) && 'pl-[env(safe-area-inset-left)]',
            )}
          >
            <div className="relative min-h-0 flex-1">
              {/* Seasonal winter ambience backdrop: mounted first at `--z-christmas-ambience` (0)
                  over `<section>`'s `bg-surface`, strictly underneath `<ScrollArea>` and all page
                  content, scrollbars, cross-fade clones, companions, chrome and overlays. */}
              <ChristmasAmbienceHost />
              {/* Where `PageBack` lands: the back affordance is chrome, not content. Rendered
                  inside the page it was cloned by the route snapshot and translated by the
                  shared axis. A portal keeps the page as owner of handler and label while the
                  node lives out here. **Before `main` in the DOM**, which is the tab order: it
                  is drawn first, at the top left, and after the scroller it was the last stop
                  on the page, after the whole footer. Position is unaffected (`absolute
                  inset-0`); `z-page-chrome` still orders it above the cross-fade layer and
                  below the image-detail overlay and Stage. */}
              <div
                data-page-back-slot
                /* No `aria-hidden` here, despite this being a positioning shim: what gets
                   portalled into it is a real, focusable control. */
                className="pointer-events-none absolute inset-0 z-page-chrome"
              />
              <ScrollArea
                as="main"
                axis="y"
                defer
                className="os-slot-page absolute inset-0 flex"
                slotProps={{ 'data-scroll-hidden': detailCovers ? '' : undefined }}
                viewportRef={mainRef}
                viewportClassName="app-scroller main-scrollbar relative h-full w-full min-h-0 flex-1 overflow-y-auto bg-surface outline-hidden"
                viewportProps={{
                  id: 'app-main',
                  'data-image-detail-background': '',
                  'aria-hidden': galleryInert || undefined,
                  'data-image-hero-gallery-scroll': '',
                  'data-scroll-hidden': detailCovers ? '' : undefined,
                }}
              >
                <div data-image-detail-background-visual className="flex min-h-full w-full flex-col">
                  <div
                    key={`${backgroundPathname}:${sessionEpoch}`}
                    data-page-content
                    className="animate-page-transition flex flex-1 flex-col gap-10 px-4 pt-4 sm:gap-14 sm:px-6 sm:pt-6"
                  >
                    {/* A flex column, and `[&>*]:w-full` is not optional with it. The column
                        exists so `StatusView`'s `fill` can be `flex-1` — a percentage
                        min-height resolves only against a *definite* parent height, and this
                        element's comes from flex distribution, which Chrome treats as
                        indefinite. The `w-full` is load-bearing: a flex item in a column is
                        stretched on the cross axis **unless it has an auto margin there**,
                        and every page root here is `mx-auto max-w-*`, so without it they all
                        fall back to shrink-to-fit. Safe because every route puts exactly one
                        element in here. */}
                    <div className="flex flex-1 flex-col [&>*]:w-full">{children}</div>
                    <SiteFooter pathname={backgroundPathname} />
                  </div>
                </div>
                <div data-image-hero-gallery-anchor aria-hidden="true" className="image-hero-gallery-anchor" />
              </ScrollArea>
              {/* The sibling immediately above `RouteCrossFade`, so the ordering is stated
                  rather than incidental: within one commit phase React runs siblings in
                  render order. See `lib/scrollMemory.ts`. */}
              <RouteScrollMemory search={liveSearch} />
              <RouteCrossFade pathname={backgroundPathname} enabled={crossFadeEnabled} />
              {/* Renders nothing; it exists so the swipe's hook can be mounted only once the
                  engine has arrived. Above 768px the drawer is docked and this never loads. */}
              <DrawerSwipe
                drawerRef={sidebarRef}
                scrimRef={scrimRef}
                open={modalDrawerOpen}
                onOpenChange={setModalOpen}
                enabled={isOverlayDrawer && !isImageDetailRoute && !imageHeroRuntime.background}
              />
              <HeroStage />
              {/* The slot arrives from the server as a lazy reference, and among static siblings
                  React resolves it during reconciliation and finds an element nothing marked as
                  checked — a missing-key warning on every route. As the single child of its own
                  fragment it is never in a list. No DOM node.
                  `ImageDetailSlot` tells the route fallback it is not in the page column: Next
                  gives this slot the root `loading.tsx` too, and a slot waiting on a Back drew
                  that page silhouette here, over the page (`components/ImageDetailSlot.tsx`). */}
              <ImageDetailSlot>
                <DetailOverlayTransit open={isImageDetailOpen}>
                  <Fragment>{overlay}</Fragment>
                </DetailOverlayTransit>
              </ImageDetailSlot>
            </div>
            <Suspense fallback={null}>
              {/* `isImageDetailOpen` alone is not enough: the overlay is torn down before the
                  hero flies home, so keying off it would pop the pill back in behind the
                  still-moving image. The hero runtime reports the flight itself. */}
              <TabNavBar
                onHome={onHome}
                hidden={isImageDetailOpen || Boolean(imageHeroRuntime.background)}
                inertWhenHidden={galleryInert || imageHeroRuntime.back}
                dockedOpen={!isOverlayDrawer && dockedVisible}
                forumUnread={forumUnread}
              />
            </Suspense>
          </section>
        </div>
        <AnnouncementModal />
        {confirmDialog}
      </div>
      <CompanionHost />
    </BackgroundLocationProvider>
  );
}

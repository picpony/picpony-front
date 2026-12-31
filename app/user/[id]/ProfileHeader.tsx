'use client';

import type { MouseEvent, ReactNode } from 'react';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import {
  MdAccessTime,
  MdChevronRight,
  MdEdit,
  MdEvent,
  MdFemale,
  MdMale,
  MdMessage,
  MdPerson,
  MdPets,
  MdPlace,
  MdVerified,
} from 'react-icons/md';
import Avatar from '@/components/Avatar';
import Badge from '@/components/Badge';
import BadgeWall from '@/components/BadgeWall';
import Card from '@/components/Card';
import FadeInImage from '@/components/FadeInImage';
import ProgressBar from '@/components/ProgressBar';
import RoleBadge from '@/components/RoleBadge';
import { MediaLoadingPlaceholder } from '@/components/LoadingIndicator';
import Skeleton from '@/components/Skeleton';
import UserBadge from '@/components/UserBadge';
import ButtonLink from '@/components/ButtonLink';
/* 编辑资料, the API key, the privacy switches: all of them are 账户's, and the bare address opens
   偏好 (review P5-F3). */
import { settingsHref } from '@/app/settings/tabs';
import { formatDate, lastOnlineStatus } from '@/lib/format';
import { MEDIA_SIZES } from '@/lib/mediaSize';
import { genderLabel, normalizeGender, raceLabel } from '@/lib/profileFields';
import { bioOf, derpiProfileHref, ipLocationOf } from '@/lib/profiles';
import { parseEquippedBadges, parseHeldBadges, wornBadges } from '@/lib/userBadges';
import { getAssetUrl } from '@/lib/utils';
import { ICON } from '@/lib/icons';
import type { ProfileUser } from '@/lib/types/user';

/** The banner's box, with a picture — 4:1 normally (matching the cropper) and 3:1 in compact columns so wide art stays framed. */
const BANNER_BOX = 'aspect-[4/1] max-h-80 rounded-3xl compact:aspect-[3/1] compact:rounded-2xl';

/**
 * The banner. With a picture it is the page's largest paint — /user/1's LCP element — so it loads
 * eagerly at high fetch priority (R7-041). Without one it is a short band in the brand's container
 * tone and nothing else (R7-021): the grey box it replaced was as tall as a banner and repeated
 * the avatar's glyph right above the avatar.
 */
function Banner({ profile }: { profile: ProfileUser | undefined }) {
  if (!profile) {
    return (
      <div
        data-sidebar-banner=""
        aria-hidden="true"
        className={`relative w-full overflow-hidden bg-surface-container-high ${BANNER_BOX}`}
      >
        <MediaLoadingPlaceholder variant="contained" size="md" />
      </div>
    );
  }
  const src = profile.banner ? getAssetUrl(profile.banner) : '';
  if (!src)
    return (
      <div
        data-sidebar-banner=""
        aria-hidden="true"
        className="h-32 w-full rounded-3xl bg-primary-container compact:h-24 compact:rounded-2xl"
      />
    );
  return (
    <div data-sidebar-banner="" className={`relative w-full overflow-hidden bg-surface-container-high ${BANNER_BOX}`}>
      <div data-sidebar-banner-media="" className="absolute inset-0">
        <FadeInImage
          src={src}
          alt={`${profile.username} 的主页横幅`}
          fill
          /* The detail column is 1024px at most; `fill` alone resolved to `100vw`. */
          sizes={MEDIA_SIZES.profileBanner}
          eager
          fetchPriority="high"
          className="object-cover"
        />
      </div>
    </div>
  );
}

function MetaItem({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <span className="shrink-0 [&>svg]:block" aria-hidden="true">
        {icon}
      </span>
      <span className="min-w-0 wrap-anywhere">{children}</span>
    </span>
  );
}

function genderIcon(value: unknown) {
  const stored = normalizeGender(value);
  if (stored === '男') return <MdMale size={ICON.dense} />;
  if (stored === '女') return <MdFemale size={ICON.dense} />;
  return <MdPerson size={ICON.dense} />;
}

/**
 * The bound Derpibooru account, as a link into the app's own Derpibooru profile — its uploads,
 * awards and the way out to the original site are there (R7-019). No avatar: the one this card
 * built never existed on the CDN (R7-018), and the account's real one is a read this page does
 * not need to make. The backend names an account only once the owner's API key has proved it.
 */
function DerpiAccountCard({ profile, own }: { profile: ProfileUser; own: boolean }) {
  const router = useRouter();
  const derpiHref = derpiProfileHref(profile);
  if (!derpiHref) return null;
  /* A named account is one the backend verified with the owner's key (`upstream_identity`). */
  const href = derpiHref;
  const navigate = (event: MouseEvent<HTMLAnchorElement>) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    router.push(href, { scroll: false });
  };
  const supporting = own ? 'Derpibooru 账户（已核验）' : 'Derpibooru 账户';
  return (
    <Card as="a" href={href} onClick={navigate} variant="outlined" padding="sm" interactive>
      <span className="flex items-center gap-3">
        <span
          aria-hidden="true"
          className="flex size-10 shrink-0 items-center justify-center rounded-full bg-surface-container-high"
        >
          <Image src="/img/derpi.svg" alt="" width={24} height={24} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 truncate text-title-s text-on-surface">{profile.upstream_identity?.name}</span>
          </span>
          <span className="truncate text-body-s text-on-surface-variant">{supporting}</span>
        </span>
        <MdChevronRight size={ICON.standard} aria-hidden="true" className="shrink-0 text-on-surface-variant" />
      </span>
    </Card>
  );
}

interface ProfileHeaderProps {
  /** `undefined` while the record loads: the header draws its own placeholders in place. */
  profile: ProfileUser | undefined;
  own: boolean;
  /** Owner's local setting to hide IP location immediately before the server copy refreshes. */
  hideIpLocation?: boolean;
  /** The viewer is signed in and is not the owner: 发送私信 is offered. */
  canMessage: boolean;
  /** The page's clock (see `ProfileContent`); `null` only when nothing has told the time yet. */
  now: number | null;
  onManageBadges?: () => void;
}

/**
 * The profile's header: banner, avatar, name and marks, level, the metadata line, bio, badge wall
 * and the Derpibooru account.
 *
 * **One tree for loading and loaded.** The `<h1>` is the same element in both — hidden text while
 * the record loads, the name once it lands — so a route change that focused it (AppLayout moves
 * focus to the incoming page's heading) keeps focus when the content arrives.
 *
 * **Nothing the session decides moves the layout.** The session is read after hydration, so what
 * depends on it — 发送私信, 编辑资料, 管理佩戴, the owner's wording — takes space that is already
 * there: the actions sit in the band beside the avatar, the wall's heading row keeps its height.
 */
export default function ProfileHeader({
  profile,
  own,
  hideIpLocation = false,
  canMessage,
  now,
  onManageBadges,
}: ProfileHeaderProps) {
  const held = parseHeldBadges(profile?.badges);
  const worn = profile && now !== null ? wornBadges(parseEquippedBadges(profile.equipped_badges), held, now) : [];
  const experience = profile && typeof profile.experience === 'number' ? profile.experience : null;
  const level = experience !== null ? Math.floor(experience / 100) + 1 : null;
  const xpInLevel = experience !== null ? ((experience % 100) + 100) % 100 : 0;

  const gender = profile ? genderLabel(profile.gender) : null;
  const race = profile ? raceLabel(profile.race) : null;
  const joined = profile?.created_on ? formatDate(profile.created_on) : '';
  const seen = profile?.last_online && now !== null ? lastOnlineStatus(profile.last_online, now) : null;
  const location = profile ? ipLocationOf(profile, hideIpLocation) : null;
  const bio = profile ? bioOf(profile) : '';

  return (
    <div>
      <Banner profile={profile} />
      <div className="relative pt-16 compact:pt-12">
        <div className="absolute -top-16 left-6 compact:-top-12 compact:left-4">
          {profile ? (
            /* The page's other large paint: eager, at high priority (R1-028). */
            <Avatar
              src={profile.avatar}
              name={profile.username}
              size="hero"
              priority
              className="border-4 border-surface"
            />
          ) : (
            <Skeleton className="size-32 rounded-full border-4 border-surface compact:size-24" />
          )}
        </div>
        {/* The band beside the avatar: an action appearing with the session lands in space
            that was already there (48dp compact band, 64dp otherwise, both centring a 40dp control). */}
        <div className="absolute right-0 top-3 flex gap-2 compact:top-1">
          {profile && own && (
            <ButtonLink href={settingsHref('account')} variant="tonal" icon={<MdEdit />}>
              编辑资料
            </ButtonLink>
          )}
          {profile && canMessage && (
            <ButtonLink href={`/messages?to=${profile.id}`} variant="filled" icon={<MdMessage />}>
              发送私信
            </ButtonLink>
          )}
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 compact:mt-2">
          <h1
            className={
              profile
                ? 'text-headline-m compact:text-headline-s min-w-0 max-w-full wrap-anywhere text-on-surface'
                : 'sr-only'
            }
          >
            {profile ? profile.username : '个人资料'}
          </h1>
          {!profile && <Skeleton className="h-9 w-48 compact:h-8 compact:w-40" />}
          {profile && (
            <>
              {/* Ordinary users carry no role mark (R7-015): "this person is a person" is not an
                  annotation. */}
              <RoleBadge role={profile.role} size="md" />
              {profile.upstream_identity?.name && (
                <Badge tone="success" size="md" icon={<MdVerified />}>
                  已核验
                </Badge>
              )}
              {/* The worn set — what appears beside this name everywhere else. */}
              {worn.map((badge) => (
                <UserBadge key={badge.badge_name} name={badge.badge_name} color={badge.badge_color} size="md" />
              ))}
            </>
          )}
        </div>

        {level !== null ? (
          /* The level as a labelled meter, the shape /tasks gives the same value. Capped, so a
             meter as wide as the column does not read as a divider under the name. */
          <div className="mt-3 max-w-xs">
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-label-l tabular-nums text-on-surface">Lv.{level}</span>
              <span className="text-label-m tabular-nums text-on-surface-variant">经验：{xpInLevel} / 100</span>
            </div>
            {/* The theme's accent: the level is one of 多色's accent moments. */}
            <ProgressBar value={xpInLevel} tone="tertiary" label={`等级 ${level} 经验进度`} className="mt-1.5" />
          </div>
        ) : (
          !profile && (
            <div className="mt-3 max-w-xs" aria-hidden="true">
              <div className="flex items-center justify-between gap-3">
                <Skeleton className="h-5 w-12" />
                <Skeleton className="h-4 w-20" delay={60} />
              </div>
              <Skeleton className="mt-1.5 h-1 w-full rounded-full" delay={90} />
            </div>
          )
        )}

        {profile ? (
          <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-body-m tabular-nums text-on-surface-variant">
            {gender && <MetaItem icon={genderIcon(profile.gender)}>{gender}</MetaItem>}
            {race && <MetaItem icon={<MdPets size={ICON.dense} />}>{race}</MetaItem>}
            {joined && <MetaItem icon={<MdEvent size={ICON.dense} />}>注册于 {joined}</MetaItem>}
            {seen &&
              (seen.online ? (
                /* 在线 is a state, not a time (R7-017). */
                <span className="flex items-center gap-1.5">
                  <span aria-hidden="true" className="size-2 rounded-full bg-success-fill forced-mark" />
                  在线
                </span>
              ) : (
                <MetaItem icon={<MdAccessTime size={ICON.dense} />}>上次在线：{seen.text}</MetaItem>
              ))}
            {location && <MetaItem icon={<MdPlace size={ICON.dense} />}>IP 属地：{location}</MetaItem>}
          </div>
        ) : (
          <Skeleton className="mt-4 h-5 w-full max-w-md" />
        )}

        {profile ? (
          <div className="mt-4">
            {bio ? (
              <p className="whitespace-pre-wrap wrap-anywhere text-body-m text-on-surface">{bio}</p>
            ) : (
              <p className="text-body-m text-on-surface-variant">{own ? '尚未填写个人简介' : '暂无个人简介'}</p>
            )}
          </div>
        ) : (
          <div className="mt-4 flex flex-col gap-2">
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-4/6" />
          </div>
        )}

        {profile && held.length > 0 && now !== null && (
          <div className="mt-section">
            <BadgeWall
              badges={held}
              equipped={new Set(worn.map((badge) => badge.badge_name))}
              now={now}
              onManage={own ? onManageBadges : undefined}
            />
          </div>
        )}

        {profile && derpiProfileHref(profile) && (
          <div className="mt-section">
            <DerpiAccountCard profile={profile} own={own} />
          </div>
        )}
      </div>
    </div>
  );
}

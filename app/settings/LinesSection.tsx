'use client';

import { useEffect, useState } from 'react';
import { MdRefresh } from '@/components/icons/common';
import { MdSpeed } from '@/components/icons/settings';
import Badge from '@/components/Badge';
import Button from '@/components/Button';
import Select from '@/components/Select';
import { ICON } from '@/lib/icons';
import type { MediaMethod } from '@/lib/mediaRoute';
import type {
  DetailImageSize,
  DetailVideoSize,
  GalleryImageSize,
  ResolvedDetailVideoSize,
  SlideshowImageSize,
} from '@/lib/mediaSize';
import {
  changeDetailImageSize,
  changeDetailVideoSize,
  changeGalleryImageSize,
  changeMediaAcceleration,
  changeMediaMethod,
  changeParallelMedia,
  changeSlideshowImageSize,
  useDetailImageSize,
  useDetailVideoSize,
  useGalleryImageSize,
  useParallelMedia,
  useSlideshowImageSize,
} from '@/lib/mediaSizeStore';
import { currentLineLabels, isMediaForced, refreshRoutePolicy, subscribeRouteState } from '@/lib/route';
import { useMediaAcceleration, useMediaMethod } from '@/lib/mediaSizeContext';
import { changeSyncedSetting, useSyncedSetting } from '@/lib/settingsSync';
import MediaSpeedTest from './MediaSpeedTest';
import { SettingsRow, SettingsSection, SwitchRow } from './SettingsRow';

const MEDIA_METHOD_OPTIONS: { value: MediaMethod; label: string }[] = [
  { value: 'worker', label: 'Worker A（智能放置）' },
  { value: 'relay', label: '香港服务器中转' },
];

const GALLERY_SIZE_OPTIONS: { value: GalleryImageSize; label: string }[] = [
  { value: 'small', label: '流畅（320px）' },
  { value: 'medium', label: '标准（800px）' },
];

const GALLERY_SIZE_DESCRIPTIONS: Record<GalleryImageSize, string> = {
  small: '画廊卡片优先加载小图，最省流量、速度最快（仅保存在本设备）',
  medium: '画廊卡片按屏幕像素自动优化，兼顾清晰度与流量（默认，仅保存在本设备）',
};

const IMAGE_SIZE_OPTIONS: { value: DetailImageSize; label: string }[] = [
  { value: 'medium', label: '标准（800px）' },
  { value: 'large', label: '高清（1280px）' },
];

const DETAIL_SIZE_DESCRIPTIONS: Record<DetailImageSize, string> = {
  medium: '详情页优先加载中图，加载更快、更省流量；点开大图仍可看原图（仅保存在本设备）',
  large: '详情页优先加载高清衍生图，不经二次压缩；点开大图仍可看原图（默认，仅保存在本设备）',
};

const SLIDESHOW_SIZE_DESCRIPTIONS: Record<SlideshowImageSize, string> = {
  medium: '放映时加载标准图片，节省流量（仅保存在本设备）',
  large: '放映时加载高清图片，细节更清晰（默认，仅保存在本设备）',
};

const DETAIL_IMAGE_SHORT_LABELS: Record<DetailImageSize, string> = {
  medium: '标准 800px',
  large: '高清 1280px',
};

const DETAIL_VIDEO_SIZE_OPTIONS: { value: DetailVideoSize; label: string }[] = [
  { value: 'follow', label: '跟随图片规格' },
  { value: 'medium', label: '标准（800px）' },
  { value: 'large', label: '高清（1280px）' },
  { value: 'full', label: '原画（原始分辨率）' },
];

const DETAIL_VIDEO_SIZE_DESCRIPTIONS: Record<ResolvedDetailVideoSize, string> = {
  medium: '详情页视频固定加载中清晰度，缓冲更快、更省流量（仅保存在本设备）',
  large: '详情页视频固定加载高清规格，画质与流畅度均衡（仅保存在本设备）',
  full: '详情页视频直接加载原始分辨率视频，大文件缓冲较慢（仅保存在本设备）',
};

/* What the server renders: `resolveApiLine` answers `direct` there and no policy is ever loaded,
   so `ready` is what keeps the row from claiming a line before the client has read one. */
const INITIAL = { ready: false, api: '直连', apiForced: false, mediaForced: false };

/**
 * 性能与加速. The API line in force is not only this user's business: an administrator can pin
 * the whole site (`lib/route.ts`). When pinned, the API switch hides and the section says who
 * decided; 当前线路 still reports what is in use, and 重新检测 re-reads the policy either way.
 *
 * Subscribed rather than read once, because a policy refresh or preference change can move the
 * line while this is open; state plus an effect rather than `useSyncExternalStore`, whose client
 * snapshot is read during hydration and would report the device's real line against server HTML
 * built from the SSR fallback.
 */
export default function LinesSection() {
  const [lines, setLines] = useState(INITIAL);
  useEffect(() => {
    const read = () => {
      const labels = currentLineLabels();
      setLines({
        ready: true,
        api: labels.api,
        apiForced: labels.apiForced,
        mediaForced: isMediaForced(),
      });
    };
    read();
    return subscribeRouteState(read);
  }, []);
  const [refreshing, setRefreshing] = useState(false);

  const relay = useSyncedSetting('useHongKongRelay');
  const accelerated = useMediaAcceleration();
  const method = useMediaMethod();
  const parallel = useParallelMedia();
  const gallerySize = useGalleryImageSize();
  const detailSize = useDetailImageSize();
  const slideshowSize = useSlideshowImageSize();
  const detailVideoSize = useDetailVideoSize();

  /* Re-read the site policy: the policy is fetched once per load, so without this the only way to
     notice an administrator switching lines is to reload. */
  const refresh = async () => {
    setRefreshing(true);
    await refreshRoutePolicy();
    setRefreshing(false);
  };

  const forced = lines.apiForced ? 'API 线路已由管理员统一指定' : undefined;

  return (
    <SettingsSection
      title="性能与加速"
      icon={<MdSpeed size={ICON.control} />}
      subtitle={forced}
      actions={
        <Button size="xs" variant="tonal" icon={<MdRefresh />} loading={refreshing} onClick={refresh}>
          重新检测
        </Button>
      }
    >
      {/* Which line is actually in use — not always what the switch says: an administrator can
          pin one, and a policy refresh can update it mid-session. The row reports; the switch asks. */}
      <SettingsRow
        label="当前线路"
        badge={
          lines.apiForced ? (
            <Badge tone="warning" size="sm">
              全站强制
            </Badge>
          ) : undefined
        }
        supporting={lines.ready ? `API：${lines.api}` : '检测中…'}
      />
      {!lines.apiForced && (
        <SwitchRow
          label="启用 PicPony API"
          description="通过 PicPony 中转访问 Derpibooru，关闭则直连原站"
          checked={relay}
          onChange={(on) => changeSyncedSetting('useHongKongRelay', on)}
        />
      )}
      {lines.mediaForced ? (
        <SettingsRow
          label="媒体加速"
          badge={
            <Badge tone="warning" size="sm">
              全站强制
            </Badge>
          }
          supporting="管理员已统一开启大图、高清视频和原图下载加速，失败时自动直连原站"
        />
      ) : (
        <SwitchRow
          label="媒体加速"
          description="加速大图、高清视频和原图下载，失败时自动直连原站。缩略图不走加速线路（仅保存在本设备）"
          checked={accelerated}
          onChange={changeMediaAcceleration}
        />
      )}
      {accelerated && (
        <SettingsRow
          label="媒体加速方式"
          wrap="sm"
          supporting={
            method === 'relay'
              ? '香港服务器不缓存媒体。全站每月共用 100 GB（回源和下行合计），用完后自动直连，按北京时间每月 1 日重置'
              : '默认使用 Cloudflare Worker A，可参考下方测速结果切换线路（仅保存在本设备）'
          }
          action={
            <Select
              size="sm"
              value={method}
              onChange={changeMediaMethod}
              aria-label="媒体加速方式"
              options={MEDIA_METHOD_OPTIONS}
            />
          }
        />
      )}
      <MediaSpeedTest accelerated={accelerated} method={method} />
      <SwitchRow
        label="并行加载"
        description="并发下载大原图。关闭媒体加速时两路均直连，开启时一路直连、一路使用所选加速方式。"
        checked={parallel}
        onChange={changeParallelMedia}
      />
      {/* Device-local image clarity presets: stay visible even when an admin pins request lines,
          and stay off cloud sync so a phone and a desktop can hold independent choices. */}
      <SettingsRow
        label="瀑布流图片大小"
        wrap="sm"
        supporting={GALLERY_SIZE_DESCRIPTIONS[gallerySize]}
        action={
          <Select
            size="sm"
            value={gallerySize}
            onChange={changeGalleryImageSize}
            aria-label="瀑布流图片大小"
            options={GALLERY_SIZE_OPTIONS}
          />
        }
      />
      <SettingsRow
        label="详情页图片大小"
        wrap="sm"
        supporting={DETAIL_SIZE_DESCRIPTIONS[detailSize]}
        action={
          <Select
            size="sm"
            value={detailSize}
            onChange={changeDetailImageSize}
            aria-label="详情页图片大小"
            options={IMAGE_SIZE_OPTIONS}
          />
        }
      />
      <SettingsRow
        label="详情页视频大小"
        wrap="sm"
        supporting={
          detailVideoSize === 'follow'
            ? `当前跟随详情页图片规格（${DETAIL_IMAGE_SHORT_LABELS[detailSize]}）；视频无灯箱放大，可按需单独设置（仅保存在本设备）`
            : DETAIL_VIDEO_SIZE_DESCRIPTIONS[detailVideoSize]
        }
        action={
          <Select
            size="sm"
            value={detailVideoSize}
            onChange={changeDetailVideoSize}
            aria-label="详情页视频大小"
            options={DETAIL_VIDEO_SIZE_OPTIONS}
          />
        }
      />
      <SettingsRow
        label="幻灯片图片大小"
        wrap="sm"
        supporting={SLIDESHOW_SIZE_DESCRIPTIONS[slideshowSize]}
        action={
          <Select
            size="sm"
            value={slideshowSize}
            onChange={changeSlideshowImageSize}
            aria-label="幻灯片图片大小"
            options={IMAGE_SIZE_OPTIONS}
          />
        }
      />
    </SettingsSection>
  );
}
